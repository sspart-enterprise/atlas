// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
// A real `src/main.ts` replica as a child process, and the small TCP front
// that stands in for a load balancer. Shared by `two-replicas.e2e.ts` and the
// load harness (`tests/load/`). Must not import `_harness.ts` (it makes a
// scratch dir at import) or vitest.
//
// Process rules: a child is stopped only through its spawn handle (SIGTERM,
// then SIGKILL after 30 s). Never by name or port. The parent-watch preload
// makes an orphaned child (the harness was SIGKILLed) stop itself.
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, connect, type AddressInfo, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const API_DIR = fileURLToPath(new URL('../..', import.meta.url));
const PARENT_WATCH = pathToFileURL(fileURLToPath(new URL('../load/_parent-watch.mjs', import.meta.url))).href;
const STOP_GRACE_MS = 30_000;

export async function until<T>(what: string, fn: () => Promise<T | null | undefined | false> | T | null | undefined | false, timeoutMs = 60_000): Promise<T> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
        const v = await fn();
        if (v) return v;
        if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
        await new Promise((r) => setTimeout(r, 100));
    }
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function freePort(): Promise<number> {
    return new Promise((resolve) => {
        const s = createServer();
        s.listen(0, '127.0.0.1', () => {
            const p = (s.address() as AddressInfo).port;
            s.close(() => resolve(p));
        });
    });
}

// The owner's dev web/API (4100, 4101), its MCP host (4500), Postgres (5500),
// the e2e servers and fakes (6000-6099) and the drill (18090-18092).
function isDevPort(port: number): boolean {
    return [4100, 4101, 4500, 5500].includes(port) || (port >= 6000 && port <= 6099) || (port >= 18090 && port <= 18092);
}

/** Throws on a port the owner's dev stack or another suite uses; else returns it. */
export function assertNotDevPort(port: number): number {
    if (isDevPort(port)) throw new Error(`refusing port ${port}: it belongs to the dev stack or another suite`);
    return port;
}

export interface IReplicaProcess {
    port: number;
    pid: number;
    url: string;
    out: () => string;
    /** SIGKILL through the handle: a crash. */
    kill: () => void;
    /** SIGTERM through the handle and wait for the drain; SIGKILL after 30 s. */
    stop: () => Promise<void>;
    exited: Promise<void>;
}

/**
 * Boots `src/main.ts` on `port` and resolves once `/api/ready` answers 200.
 * The child env is this process's, scrubbed of the owner's debug,
 * test-mode, proxy and git-host exports (set to '' so the root `.env` cannot
 * fill them back in), with its own data and workspace dirs (removed when it
 * exits) and its own MCP port. `opts.env` is spread over that, but never over
 * the ports, the bind host, DATABASE_URL or ATLAS_MASTER_KEY: those are
 * always set here, so the child's dotenv can never fill them from the root
 * `.env` (the dev `atlas` DB and the real key). Never sets NODE_ENV=production
 * (cookie and loopback rules change).
 */
export async function startReplicaProcess(opts: { port: number; publicUrl: string; env?: NodeJS.ProcessEnv }): Promise<IReplicaProcess> {
    const databaseUrl = opts.env?.['DATABASE_URL'] ?? process.env['DATABASE_URL'];
    const masterKey = opts.env?.['ATLAS_MASTER_KEY'] ?? process.env['ATLAS_MASTER_KEY'];
    if (!databaseUrl || !masterKey) throw new Error('startReplicaProcess needs DATABASE_URL and ATLAS_MASTER_KEY: unset, the child would read them from the root .env');
    const apiPort = assertNotDevPort(opts.port);
    const mcpPort = assertNotDevPort(await freePort());
    // After the port checks, so a refused port leaves no dir behind.
    const dir = mkdtempSync(join(tmpdir(), 'atlas-replica-'));
    const env: NodeJS.ProcessEnv = {
        ...process.env,
        ATLAS_ENV: '',
        ATLAS_PTY_DUMP: '',
        ATLAS_REQUEST_LOG: '',
        ATLAS_LAN_ACCESS: '',
        ATLAS_MCP_TOKEN: '',
        ATLAS_E2E: '',
        ATLAS_TRUST_PROXY: '',
        ATLAS_PERF: '',
        ATLAS_GITHUB_HOST: '',
        ATLAS_GITLAB_HOST: '',
        ATLAS_BITBUCKET_DC_HOST: '',
        ATLAS_DATA_DIR: join(dir, 'data'),
        ATLAS_WORKSPACE_PATH: join(dir, 'workspace'),
        ATLAS_EXECUTION: 'runner',
        ATLAS_PUBLIC_URL: opts.publicUrl,
        ATLAS_LOG_FILE: 'off',
        ...opts.env,
        ATLAS_BIND_HOST: '127.0.0.1',
        API_PORT: String(apiPort),
        ATLAS_MCP_PORT: String(mcpPort),
        DATABASE_URL: databaseUrl,
        ATLAS_MASTER_KEY: masterKey,
        // Read only by the parent-watch preload: the dir an orphan removes on exit.
        ATLAS_REPLICA_TMP: dir,
    };
    const child = spawn(process.execPath, ['--import', 'tsx', '--import', PARENT_WATCH, 'src/main.ts'], { cwd: API_DIR, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let out = '';
    const keep = (c: Buffer) => {
        out = (out + c.toString()).slice(-200_000);
    };
    child.stdout.on('data', keep);
    child.stderr.on('data', keep);
    let gone = false;
    const exited = new Promise<void>((resolve) =>
        child.on('exit', () => {
            gone = true;
            rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
            resolve();
        }),
    );
    try {
        await until(
            `replica on ${opts.port} ready`,
            async () => {
                if (gone) throw new Error(`replica on ${opts.port} exited during boot:\n${out}`);
                return (await fetch(`http://127.0.0.1:${opts.port}/api/ready`).catch(() => null))?.status === 200;
            },
            120_000,
        );
    } catch (err) {
        // The caller never gets a handle, so nothing else could stop it.
        child.kill('SIGKILL');
        throw err;
    }
    // Set by spawn once the process started, which /api/ready answering proves.
    const pid = child.pid as number;
    const stop = async (): Promise<void> => {
        if (gone) return;
        child.kill('SIGTERM');
        const timer = setTimeout(() => {
            if (!gone) child.kill('SIGKILL');
        }, STOP_GRACE_MS);
        await exited;
        clearTimeout(timer);
    };
    return { port: opts.port, pid, url: `http://127.0.0.1:${opts.port}`, out: () => out, kill: () => void child.kill('SIGKILL'), stop, exited };
}

export interface IFront {
    url: string;
    prefer: (port: number) => void;
    close: () => Promise<void>;
}

/**
 * Each new connection goes to the preferred target, or to the next one that
 * accepts. With `roundRobin`, each new connection starts at the next target in
 * turn instead (still falling through to the next one that accepts).
 */
export function front(targets: number[], opts: { roundRobin?: boolean } = {}): Promise<IFront> {
    let preferred = targets[0] as number;
    let turn = 0;
    const open = new Set<Socket>();
    const server = createServer((down) => {
        down.pause();
        open.add(down);
        down.on('close', () => open.delete(down));
        down.on('error', () => undefined);
        const first = opts.roundRobin ? (targets[turn++ % targets.length] as number) : preferred;
        const order = [first, ...targets.filter((t) => t !== first)];
        const attempt = (i: number): void => {
            const target = order[i];
            if (target === undefined) {
                down.destroy();
                return;
            }
            const up = connect(target, '127.0.0.1');
            up.once('error', () => attempt(i + 1));
            up.once('connect', () => {
                up.removeAllListeners('error');
                open.add(up);
                up.on('error', () => down.destroy());
                up.on('close', () => {
                    open.delete(up);
                    down.destroy();
                });
                down.on('close', () => up.destroy());
                down.pipe(up);
                up.pipe(down);
            });
        };
        attempt(0);
    });
    return new Promise((resolve, reject) =>
        server.listen(0, '127.0.0.1', () => {
            const port = (server.address() as AddressInfo).port;
            if (isDevPort(port)) {
                server.close();
                reject(new Error(`refusing front port ${port}`));
                return;
            }
            resolve({
                url: `http://127.0.0.1:${port}`,
                prefer: (p) => {
                    preferred = p;
                },
                close: () =>
                    new Promise<void>((r) => {
                        for (const s of open) s.destroy();
                        server.close(() => r());
                    }),
            });
        }),
    );
}
