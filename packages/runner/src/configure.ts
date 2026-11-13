import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir, hostname } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import type { CliDialect, IRunnerDeviceCode, IRunnerDeviceToken } from '@atlas/shared';
import { saveConfig, type IRunnerConfig } from './config.js';
import { ENV_FILE_HEADER } from './env-file.js';
import { probeCapabilities } from './probe.js';

export interface IConfigureOptions {
    url: string;
    name: string;
    workspace: string;
    proxyPort?: number;
    log?: (line: string) => void;
    /** Poll interval override (tests). */
    intervalMs?: number;
    /** Which AI CLIs to register the MCP server for; probed when absent. */
    clis?: Partial<Record<CliDialect, boolean>>;
    /** Home folder holding the CLIs' configs (tests); defaults to the user's. */
    home?: string;
}

async function post<T>(url: string, body: unknown): Promise<T> {
    const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    if (!res.ok) throw new Error(`${url} answered ${res.status}: ${await res.text()}`);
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
        const answer = await post<IRunnerDeviceToken>(`${base}/api/runners/device-code/token`, { device_code: code.device_code });
        if (answer.status === 'pending') continue;
        if (answer.status !== 'approved') throw new Error(answer.status === 'denied' ? 'The connection was denied in the browser.' : 'The code expired. Run configure again.');
        const config: IRunnerConfig = {
            url: base,
            name: answer.name,
            runner_id: answer.runner_id,
            token: answer.token,
            workspace: resolve(opts.workspace),
            proxy_port: opts.proxyPort ?? 4500,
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
