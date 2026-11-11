// Shared by the runner e2e files: the fake CLIs on a scratch PATH, a "machine"
// per runner, the real `atlas-runner` process, its device-code registration,
// and the Delivery fixtures. Each test file gets its own copy of this module
// (and its own scratch dir).
import { spawn, type ChildProcess } from 'node:child_process';
import { chmodSync, copyFileSync, linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { delimiter, join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import type { FastifyInstance } from 'fastify';
import { expect } from 'vitest';
import { TEST_ORIGIN } from '../_auth.js';
import { testDb } from '../_pg-db.js';
import { insertAgent, insertItem } from '../_items.js';
import { workflowsService } from '../../src/services/workflows.js';
import { isRunnerOnline } from '../../src/services/runner-rpc.js';

const RUNNER_BIN = fileURLToPath(new URL('../../../runner/bin/atlas-runner.mjs', import.meta.url));
const FAKE_CLAUDE = fileURLToPath(new URL('./fake-claude.mjs', import.meta.url));
const FAKE_CODEX = fileURLToPath(new URL('./fake-codex.mjs', import.meta.url));
const FAKE_GH = fileURLToPath(new URL('./fake-gh.cjs', import.meta.url));
const FAKE_GLAB = fileURLToPath(new URL('./fake-glab.cjs', import.meta.url));
const IS_WIN = process.platform === 'win32';

export const scratch = mkdtempSync(join(tmpdir(), 'atlas-runner-e2e-'));
const fakeBin = join(scratch, 'bin');
const fakeClaude = join(fakeBin, IS_WIN ? 'claude.cmd' : 'claude');
const fakeCodex = join(fakeBin, IS_WIN ? 'codex.cmd' : 'codex');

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

/** `claude`, `codex`, `gh` and `glab` on the runners' PATH are the fakes in this folder. */
export function installFakeClis(): void {
    mkdirSync(fakeBin, { recursive: true });
    for (const [shim, script] of [
        [fakeClaude, FAKE_CLAUDE],
        [fakeCodex, FAKE_CODEX],
    ] as const) {
        if (IS_WIN) writeFileSync(shim, `@echo off\r\n"${process.execPath}" "${script}" %*\r\n`);
        else {
            writeFileSync(shim, `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`);
            chmodSync(shim, 0o755);
        }
    }
    for (const [bin, script] of [
        ['gh', FAKE_GH],
        ['glab', FAKE_GLAB],
    ] as const) {
        if (IS_WIN) {
            try {
                linkSync(process.execPath, join(fakeBin, `${bin}.exe`));
            } catch {
                copyFileSync(process.execPath, join(fakeBin, `${bin}.exe`));
            }
        } else {
            writeFileSync(join(fakeBin, bin), `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`);
            chmodSync(join(fakeBin, bin), 0o755);
        }
    }
}

/** A machine: its own HOME (CLI configs, transcripts), runner config root, workspace and proxy port. */
export interface IMachine {
    home: string;
    workspace: string;
    proxyPort: number;
    env: NodeJS.ProcessEnv;
}

export async function machine(label: string): Promise<IMachine> {
    const home = join(scratch, `home-${label}`);
    mkdirSync(home, { recursive: true });
    const pathKey = Object.keys(process.env).find((k) => k.toUpperCase() === 'PATH') ?? 'PATH';
    const env: NodeJS.ProcessEnv = { ...process.env };
    for (const k of ['DATABASE_URL', 'TEST_DATABASE_URL', 'ATLAS_EXECUTION', 'CLAUDE_CONFIG_DIR', 'ATLAS_RUNNER_SIM_STEP_MS']) delete env[k];
    Object.assign(env, {
        [pathKey]: `${fakeBin}${delimiter}${process.env[pathKey] ?? ''}`,
        HOME: home,
        USERPROFILE: home,
        COPILOT_HOME: join(home, '.copilot'),
        CODEX_HOME: join(home, '.codex'),
        ATLAS_RUNNER_HOME: join(home, '.atlas-runner'),
        ATLAS_AI_ENABLED: 'true',
        ATLAS_CLAUDE_BINARY: fakeClaude,
        ATLAS_CODEX_BINARY: fakeCodex,
        GIT_AUTHOR_NAME: `Runner ${label}`,
        GIT_AUTHOR_EMAIL: `${label}@runner.test`,
        GIT_COMMITTER_NAME: `Runner ${label}`,
        GIT_COMMITTER_EMAIL: `${label}@runner.test`,
    });
    // gh.exe and glab.exe are node.exe (see fake-gh.cjs): each preload makes one of them its CLI, and is a no-op in every other node.
    if (IS_WIN) env['NODE_OPTIONS'] = [env['NODE_OPTIONS'] ?? '', ...[FAKE_GH, FAKE_GLAB].map((f) => `--require "${f.split('\\').join('/')}"`)].join(' ').trim();
    return { home, workspace: join(home, 'work'), proxyPort: await freePort(), env };
}

export class RunnerProcess {
    out = '';
    readonly exited: Promise<number | null>;
    private readonly child: ChildProcess;

    constructor(args: string[], m: IMachine) {
        this.child = spawn(process.execPath, [RUNNER_BIN, ...args], { env: m.env, cwd: m.home, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
        this.child.stdout?.on('data', (c: Buffer) => (this.out += c.toString()));
        this.child.stderr?.on('data', (c: Buffer) => (this.out += c.toString()));
        this.exited = new Promise((resolve) => this.child.on('exit', (code) => resolve(code)));
    }

    /** Hard kill (TerminateProcess / SIGKILL): no graceful shutdown, like a crash or a closed laptop lid. */
    async kill(): Promise<void> {
        if (this.child.exitCode !== null || this.child.signalCode !== null) return;
        this.child.kill('SIGKILL');
        await this.exited;
    }

    count(re: RegExp): number {
        return this.out.match(new RegExp(re.source, 'g'))?.length ?? 0;
    }
}

const live: RunnerProcess[] = [];

export function runRunner(name: string, m: IMachine): RunnerProcess {
    const p = new RunnerProcess(['run', '--name', name], m);
    live.push(p);
    return p;
}

/** afterAll: every runner process this file started, then the scratch dir. */
export async function cleanupRunners(): Promise<void> {
    for (const p of live) await p.kill();
    rmSync(scratch, { recursive: true, force: true, maxRetries: 5 });
}

export interface IRegistered {
    name: string;
    runnerId: string;
    token: string;
    m: IMachine;
    proc: RunnerProcess;
}

/** `atlas-runner configure` → code on stdout → the user approves (on `app`) → token saved; then `atlas-runner run`. */
export async function register(app: FastifyInstance, cookie: string, name: string, m: IMachine, serverUrl: string, shared?: { labels: string[] }): Promise<IRegistered> {
    const configure = new RunnerProcess(['configure', '--url', serverUrl, '--name', name, '--workspace', m.workspace, '--proxy-port', String(m.proxyPort)], m);
    const code = await until('the device code on stdout', () => /enter code\s+(\S+)/.exec(configure.out)?.[1]);
    const payload = { user_code: code, approve: true, ...(shared ? { shared: true, labels: shared.labels } : {}) };
    const approve = await app.inject({ method: 'POST', url: '/api/runners/approve', headers: { cookie, origin: TEST_ORIGIN }, payload });
    expect(approve.statusCode).toBe(200);
    expect(await configure.exited).toBe(0);
    expect(configure.out).toContain(`Runner "${name}" is connected.`);
    const config = JSON.parse(readFileSync(join(m.home, '.atlas-runner', name, 'config.json'), 'utf8')) as { runner_id: string; token: string };
    const proc = runRunner(name, m);
    await until(`runner ${name} online`, () => proc.out.includes(`${name} is online`) && isRunnerOnline(config.runner_id));
    return { name, runnerId: config.runner_id, token: config.token, m, proc };
}

export function cookieOf(res: { headers: Record<string, unknown> }): string {
    const raw = res.headers['set-cookie'];
    const first = (Array.isArray(raw) ? raw[0] : raw) as string;
    return first.split(';')[0] as string;
}

export async function deliveryWorkflow(projectId: string): Promise<string> {
    // raises_pr off: only the PR case turns it on.
    for (const id of workflowsService.templateAgentIds('delivery')) await insertAgent({ id, status: 'active' });
    const wf = await workflowsService.createFromTemplate('delivery', projectId);
    const graph = {
        ...wf.graph,
        nodes: wf.graph.nodes.map((n) => (n.type === 'script' ? { ...n, command: n.id === 'check-tests' ? 'node --test' : 'node -e "console.log(1)"' } : n)),
    };
    await testDb
        .updateTable('workflows')
        .set({ graph: JSON.stringify(graph), raises_pr: false, push_code: true, status: 'active', trigger: 'item_ready' })
        .where('id', '=', wf.id)
        .execute();
    return wf.id;
}

export async function queueTask(projectId: string, workflowId: string, ownerId: string, title: string, status: 'ready' | 'draft' = 'ready'): Promise<string> {
    const repo = await testDb.selectFrom('project_repos').select('id').where('project_id', '=', projectId).executeTakeFirstOrThrow();
    const id = await insertItem({ type: 'task', project_id: projectId, title, status, repo_ids: [repo.id] });
    await testDb.updateTable('items').set({ owner_user_id: ownerId, workflow_id: workflowId }).where('id', '=', id).execute();
    return id;
}

/** A repo's setup script, the same body for both OSes (`''` clears it). `${variable.KEY}` resolves from the org and project secrets. */
export async function setupScript(repoId: string, body: string): Promise<void> {
    await testDb.updateTable('project_repos').set({ setup_sh_body: body, setup_ps1_body: body }).where('id', '=', repoId).execute();
}

export async function runOf(itemId: string) {
    return testDb.selectFrom('workflow_runs').selectAll().where('item_id', '=', itemId).where('parent_workflow_run_id', 'is', null).executeTakeFirst();
}

/** The fake CLI's knobs for the next agent step on that machine. */
export function tuneFakeClaude(m: IMachine, control: { lines?: number; sleepMs?: number }): void {
    writeFileSync(join(m.home, 'fake-claude.json'), JSON.stringify(control));
}
