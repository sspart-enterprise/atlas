// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { homedir, hostname } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import type { CliDialect, IRunnerDeviceCode, IRunnerDeviceToken } from '@atlas/shared';
import { runnerHome, savedIdentities, saveConfig, type IGitIdentity, type IRunnerConfig } from './config.js';
import { ENV_FILE_HEADER } from './env-file.js';
import { probeCapabilities } from './probe.js';

export interface IConfigureOptions {
    url: string;
    name: string;
    workspace: string;
    proxyPort?: number;
    /** Added to the identities this name already has. */
    gitIdentities?: IGitIdentity[];
    log?: (line: string) => void;
    /** Poll interval override (tests). */
    intervalMs?: number;
    /** Which AI CLIs to register the MCP server for; probed when absent. */
    clis?: Partial<Record<CliDialect, boolean>>;
    /** Home folder holding the CLIs' configs (tests); defaults to the user's. */
    home?: string;
}

/** One identity per name: a new one replaces the old one with its name. */
export function withIdentities(saved: IGitIdentity[], added: IGitIdentity[]): IGitIdentity[] {
    return [...new Map([...saved, ...added].map((i) => [i.name, i])).values()];
}

async function post<T>(url: string, body: unknown): Promise<T> {
    const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    if (!res.ok) throw Object.assign(new Error(`${url} answered ${res.status}: ${await res.text()}`), { status: res.status });
    return (await res.json()) as T;
}

type McpWrite = 'registered' | 'kept' | 'unreadable';

function writeAtlasMcp(file: string, url: string): McpWrite {
    let cfg: { mcpServers?: Record<string, unknown> } = {};
    const raw = existsSync(file) ? readFileSync(file, 'utf8') : '';
    if (raw.trim()) {
        let parsed: unknown;
        try {
            parsed = JSON.parse(raw);
        } catch {
            return 'unreadable';
        }
        // Never rewrite a file we do not understand: it is the user's CLI config.
        if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return 'unreadable';
        cfg = parsed as typeof cfg;
    }
    const entry = { type: 'http', url };
    if (JSON.stringify(cfg.mcpServers?.['atlas']) === JSON.stringify(entry)) return 'kept';
    cfg.mcpServers = { ...cfg.mcpServers, atlas: entry };
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, `${JSON.stringify(cfg, null, 2)}
`, 'utf8');
    return 'registered';
}

const MCP_CONFIG_FILE: Record<CliDialect, (home: string) => string | null> = {
    claude: (home) => join(process.env['CLAUDE_CONFIG_DIR']?.trim() || home, '.claude.json'),
    copilot: (home) => join(process.env['COPILOT_HOME']?.trim() || join(home, '.copilot'), 'mcp-config.json'),
    // Codex runs and terminals get the Atlas server by `-c` flags, and a Codex
    // session outside Atlas would get 401 from the proxy: nothing to register.
    codex: () => null,
    // Nothing at configure time: each Gemini run and terminal upserts its own
    // `atlas` entry into ~/.gemini/settings.json first (ADR 0047 decisions 14, 21).
    gemini: () => null,
    // Nothing at configure time: each OpenCode run and terminal gets its `atlas` entry from OPENCODE_CONFIG_CONTENT (ADR 0048).
    opencode: () => null,
};

/**
 * The `atlas` MCP entry the repo bootstrap scripts used to add now
 * points at this runner's local proxy, for each AI CLI found on the machine.
 * Ollama runs the claude binary, so it shares claude's entry.
 */
async function registerMcp(config: IRunnerConfig, opts: IConfigureOptions, log: (line: string) => void): Promise<void> {
    if (config.proxy_port === 0) {
        log('MCP not registered: port 0 picks a free port each run. Configure with --proxy-port <port> to register the atlas MCP server.');
        return;
    }
    const clis = opts.clis ?? (await probeCapabilities(false));
    const home = opts.home ?? homedir();
    const url = `http://127.0.0.1:${config.proxy_port}/mcp`;
    for (const cli of Object.keys(MCP_CONFIG_FILE) as CliDialect[]) {
        const file = MCP_CONFIG_FILE[cli](home);
        if (file === null) continue;
        if (!clis[cli]) {
            log(`${cli} not found; skipped its MCP registration.`);
            continue;
        }
        const result = writeAtlasMcp(file, url);
        log(
            result === 'unreadable'
                ? `Could not read ${file} as a JSON object; add the atlas MCP server (${url}) by hand.`
                : `atlas MCP server ${result === 'kept' ? 'already registered' : 'registered'} for ${cli}: ${file}`,
        );
    }
}

// Above the Atlas API's own MCP host (4500, ADR 0006), so a runner on the
// server's machine never collides with it.
const FIRST_PROXY_PORT = 4510;

function savedProxyPorts(): Map<string, number> {
    const ports = new Map<string, number>();
    const home = runnerHome();
    if (!existsSync(home)) return ports;
    for (const name of readdirSync(home)) {
        try {
            const port = (JSON.parse(readFileSync(join(home, name, 'config.json'), 'utf8')) as IRunnerConfig).proxy_port;
            if (port) ports.set(name, port);
        } catch {
            // Not a runner folder, or a config we cannot read: it holds no port.
        }
    }
    return ports;
}

function isFree(port: number): Promise<boolean> {
    return new Promise((done) => {
        const probe = createServer();
        probe.once('error', () => done(false));
        probe.listen(port, '127.0.0.1', () => probe.close(() => done(true)));
    });
}

/**
 * No --proxy-port: keep this name's saved port when it is still free (the AI
 * CLIs' `atlas` entry stays valid), else the first free port from 4510 that no
 * other runner on this machine has saved.
 */
async function pickProxyPort(name: string): Promise<number> {
    const saved = savedProxyPorts();
    const own = saved.get(name);
    saved.delete(name);
    const taken = new Set(saved.values());
    if (own && !taken.has(own) && (await isFree(own))) return own;
    for (let port = FIRST_PROXY_PORT; port < 65536; port++) {
        if (!taken.has(port) && (await isFree(port))) return port;
    }
    throw new Error('No free port for the runner proxy. Configure with --proxy-port <port>.');
}

/**
 * `atlas-runner configure`: a device-code flow, so no secret is
 * ever copied by hand. The user approves the code in a browser where they are
 * already signed in; the runner then receives its long-lived token.
 */
export async function configureRunner(opts: IConfigureOptions): Promise<IRunnerConfig> {
    const log = opts.log ?? ((line: string) => process.stdout.write(`${line}\n`));
    const base = opts.url.replace(/\/+$/, '');
    const code = await post<IRunnerDeviceCode>(`${base}/api/runners/device-code`, { name: opts.name, hostname: hostname(), os: process.platform });
    log(`Open ${code.verification_url} and enter code  ${code.user_code}`);
    const deadline = Date.now() + code.expires_in * 1000;
    const interval = opts.intervalMs ?? code.interval * 1000;
    while (Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, interval));
        let answer: IRunnerDeviceToken;
        try {
            answer = await post<IRunnerDeviceToken>(`${base}/api/runners/device-code/token`, { device_code: code.device_code });
        } catch (err) {
            // A server restarting or a proxy in between (no answer, 502-504) is
            // not the user's answer: keep waiting until the code expires.
            const status = (err as { status?: number }).status;
            if (status === undefined || status === 502 || status === 503 || status === 504) continue;
            throw err;
        }
        if (answer.status === 'pending') continue;
        if (answer.status !== 'approved') throw new Error(answer.status === 'denied' ? 'The connection was denied in the browser.' : 'The code expired. Run configure again.');
        const config: IRunnerConfig = {
            url: base,
            name: answer.name,
            runner_id: answer.runner_id,
            token: answer.token,
            workspace: resolve(opts.workspace),
            proxy_port: opts.proxyPort ?? (await pickProxyPort(answer.name)),
            git_identities: withIdentities(savedIdentities(answer.name), opts.gitIdentities ?? []),
        };
        const file = saveConfig(config);
        const envPath = join(dirname(file), 'env');
        try {
            // 'wx': never overwrite the user's own env file on a re-configure.
            writeFileSync(envPath, ENV_FILE_HEADER, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
        } catch (err) {
            if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
        }
        log(`Machine-only variables for this runner's jobs (JAVA_HOME, HTTPS_PROXY, …): ${envPath}`);
        await registerMcp(config, opts, log);
        log(`Runner "${config.name}" is connected. Config: ${file}`);
        log('Agent steps run your real AI CLIs (set ATLAS_AI_ENABLED=false when you start it to simulate them).');
        log(`Start it with: atlas-runner run --name ${config.name}`);
        return config;
    }
    throw new Error('The code expired. Run configure again.');
}
