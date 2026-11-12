import { execFile, spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { atlasMcpConfigJson, CLI_DIALECT, CLI_DIALECTS, type IAgentRunPayload, type IAgentRunResult, type ICliDialectSpec } from '@atlas/shared';
import { killTree, redact } from './command.js';
import { checkoutLayout } from './layout.js';
import { cliBinary, shellSpawn } from './probe.js';

const exec = promisify(execFile);

export interface IAgentRunContext {
    workspace: string;
    /** The local MCP + API proxy, e.g. `http://127.0.0.1:4500`. */
    proxyUrl: string;
    /** False only when ATLAS_AI_ENABLED=false on the runner: a simulated run. */
    aiEnabled: boolean;
    onLine: (stream: 'stdout' | 'stderr' | 'progress', line: string) => void;
    signal: AbortSignal;
}

// The CLI prints its result line, then normally exits; this is how long the
// runner waits for the exit before killing the tree.
const RESULT_EXIT_GRACE_MS = 15_000;

// Codex echoes tool arguments verbatim, so the text `"type":"result"` alone is not a result line.
// Claude says `subtype`, Copilot `exitCode`, Gemini `status` (the API's `detectCliResultLine` reads the same three).
function resultLine(line: string): { subtype?: unknown; exitCode?: unknown; status?: unknown } | null {
    if (!line.includes('"type":"result"')) return null;
    try {
        const obj: unknown = JSON.parse(line);
        return obj && typeof obj === 'object' && (obj as { type?: unknown }).type === 'result' ? obj : null;
    } catch {
        return null;
    }
}

export function writeFiles(root: string, files: Record<string, string>): string[] {
    const written: string[] = [];
    for (const [rel, content] of Object.entries(files)) {
        const target = join(root, rel);
        mkdirSync(dirname(target), { recursive: true });
        writeFileSync(target, content, 'utf8');
        written.push(target);
    }
    return written;
}

export async function runSetup(cwd: string, script: string, values: readonly string[]): Promise<IAgentRunResult | null> {
    const isWin = process.platform === 'win32';
    const file = join(tmpdir(), `atlas-setup-${process.pid}-${Date.now()}.${isWin ? 'ps1' : 'sh'}`);
    // Secrets are inlined in the script: it never touches the checkout and is deleted at once.
    writeFileSync(file, script, { encoding: 'utf8', mode: 0o600 });
    try {
        await exec(isWin ? 'powershell.exe' : 'bash', isWin ? ['-NoProfile', '-NonInteractive', '-File', file] : [file], {
            cwd,
            timeout: Number(process.env['ATLAS_SETUP_TIMEOUT_MS']) || 300_000,
            maxBuffer: 8 * 1024 * 1024,
            windowsHide: true,
        });
        return null;
    } catch (err) {
        const e = err as { code?: number | string; killed?: boolean; stdout?: string; stderr?: string; message?: string };
        const output = redact(`${e.stdout ?? ''}\n${e.stderr ?? ''}`.trim() || (e.message ?? ''), values);
        if (e.killed) return { setup_failed: { kind: 'timeout', output } };
        if (typeof e.code === 'number') return { setup_failed: { kind: 'nonzero', output, exit_code: e.code } };
        return { setup_failed: { kind: 'spawn_failed', output } };
    } finally {
        rmSync(file, { force: true });
    }
}

function simulate(payload: IAgentRunPayload, ctx: IAgentRunContext): Promise<IAgentRunResult> {
    const lines = [
        'Analyzing the issue context...',
        'Reviewing the task and project requirements...',
        'Drafting structured output...',
        'Applying quality checks...',
        'Finalizing response...',
    ];
    const stepMs = Number(process.env['ATLAS_RUNNER_SIM_STEP_MS']) || 600;
    return new Promise((resolve) => {
        let i = 0;
        const output: string[] = [];
        const timer = setInterval(() => {
            if (ctx.signal.aborted) {
                clearInterval(timer);
                resolve({ exit: null, output: output.join('\n') });
                return;
            }
            const line = lines[i++];
            if (line) {
                output.push(line);
                ctx.onLine('stdout', line);
                return;
            }
            clearInterval(timer);
            // Ticks every checklist row, so strict mode lets a simulated run walk a workflow end to end.
            const checklist = payload.checklist_ids.length
                ? `\nchecklist:\n${payload.checklist_ids.map((id) => `  - id: ${id}\n    passed: true`).join('\n')}`
                : '';
            // Starts with the marker the web's isSimulatedRun sniffs; the progress lines went out as events only.
            resolve({
                exit: 0,
                output: `[SIMULATED — ATLAS_AI_ENABLED=false on the runner; unset it to use the real CLI]\n\n\`\`\`atlas-outcome\noutcome: done\nsummary: Simulated run.${checklist}\n\`\`\``,
            });
        }, stepMs);
    });
}

// The machine's own system settings file, which a settings-path env var would
// otherwise replace (the paths are Gemini CLI 0.68.0's defaults).
function systemSettingsPath(env: string): string {
    const inherited = process.env[env]?.trim();
    if (inherited) return inherited;
    if (process.platform === 'darwin') return '/Library/Application Support/GeminiCli/settings.json';
    if (process.platform === 'win32') return 'C:\\ProgramData\\gemini-cli\\settings.json';
    return '/etc/gemini-cli/settings.json';
}

/**
 * Writes the run's 0600 MCP file (in the scratch dir, never the worktree) and
 * returns the env that points the CLI at it. When that env var replaces the
 * machine's system settings, the machine's file is merged in, so an enforced
 * policy (auth type, telemetry, MCP allowlist) is not bypassed by an Atlas run.
 * The API's in-process `spawnCli` keeps a twin of this merge.
 */
export function writeMcpFile(spec: ICliDialectSpec, file: string, url: string, token: string): Record<string, string> {
    let json = spec.mcpFile.json(url, token);
    if (spec.mcpFile.env) {
        try {
            const base: unknown = JSON.parse(readFileSync(systemSettingsPath(spec.mcpFile.env), 'utf8'));
            if (base && typeof base === 'object' && !Array.isArray(base)) {
                const b = base as { mcpServers?: unknown };
                const servers = b.mcpServers && typeof b.mcpServers === 'object' ? b.mcpServers : {};
                const own = JSON.parse(json) as { mcpServers: Record<string, unknown> };
                json = JSON.stringify({ ...b, mcpServers: { ...servers, ...own.mcpServers } });
            }
        } catch {
            // ponytail: an unreadable file, or one with comments (Gemini strips them, JSON.parse does not), is skipped; ADR 0047 records it.
        }
    }
    writeFileSync(file, json, { encoding: 'utf8', mode: 0o600 });
    return spec.mcpFile.env ? { [spec.mcpFile.env]: file } : {};
}

/** An item run denies every MCP server the user registered for dialects with no strict MCP config (deny beats allow-all). */
function userMcpServers(spec: ICliDialectSpec): string[] {
    if (!spec.userMcpConfig) return [];
    const { homeEnv, homeDir, file } = spec.userMcpConfig;
    try {
        const home = process.env[homeEnv]?.trim() || join(homedir(), homeDir);
        const parsed = JSON.parse(readFileSync(join(home, file), 'utf8')) as { mcpServers?: Record<string, unknown> };
        return Object.keys(parsed.mcpServers ?? {}).filter((name) => name !== 'atlas');
    } catch {
        return [];
    }
}

function spawnCli(payload: IAgentRunPayload, cwd: string, ctx: IAgentRunContext, scratch: string): Promise<IAgentRunResult> {
    const { agent } = payload;
    const spec = CLI_DIALECTS[CLI_DIALECT[agent.cli]];
    const configJson = atlasMcpConfigJson(`${ctx.proxyUrl}/mcp`, payload.run_token);
    // The MCP config travels as a file: it holds the run token, and a JSON
    // argument would need shell quoting on Windows.
    const mcpConfig = join(scratch, 'mcp-config.json');
    const mcpEnv = writeMcpFile(spec, mcpConfig, `${ctx.proxyUrl}/mcp`, payload.run_token);
    const { args, stdin } = spec.agentRun({
        cli: agent.cli,
        model: agent.model,
        effort: agent.effort ?? 'medium',
        slug: agent.slug,
        runId: payload.run_id,
        cwd,
        itemAttached: payload.item_attached,
        mcp: { url: `${ctx.proxyUrl}/mcp`, configJson, configFile: mcpConfig },
        userMcpServers: payload.item_attached ? userMcpServers(spec) : [],
    });
    const env: NodeJS.ProcessEnv = {
        ...process.env,
        GIT_TERMINAL_PROMPT: '0',
        ATLAS_API_URL: ctx.proxyUrl,
        ATLAS_RUN_TOKEN: payload.run_token,
        ...mcpEnv,
        // After the process.env spread, so a shell ANTHROPIC_API_KEY cannot bill a local Ollama run.
        ...(agent.cli === 'ollama'
            ? {
                  ANTHROPIC_BASE_URL: process.env['ATLAS_OLLAMA_BASE_URL'] || 'http://localhost:11434',
                  ANTHROPIC_AUTH_TOKEN: 'ollama',
                  ANTHROPIC_API_KEY: '',
                  ANTHROPIC_SMALL_FAST_MODEL: agent.model,
                  ANTHROPIC_DEFAULT_HAIKU_MODEL: agent.model,
              }
            : {}),
    };
    const s = shellSpawn(cliBinary(agent.cli), args);
    const child = spawn(s.file, s.args, {
        cwd,
        env,
        shell: s.shell,
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
    });
    return new Promise((resolve) => {
        const output: string[] = [];
        let buf = '';
        let done = false;
        let grace: NodeJS.Timeout | null = null;
        const emit = (stream: 'stdout' | 'stderr', line: string) => {
            const clean = redact(line, payload.redact);
            output.push(clean);
            ctx.onLine(stream, clean);
        };
        const finish = (exit: number | null) => {
            if (done) return;
            done = true;
            if (grace) clearTimeout(grace);
            if (buf.trim()) emit('stdout', buf);
            resolve({ exit, output: output.join('\n') });
        };
        ctx.signal.addEventListener('abort', () => {
            void killTree(child.pid).then(() => finish(null));
        });
        child.stdout.on('data', (chunk: Buffer) => {
            buf += chunk.toString();
            for (let i = buf.indexOf('\n'); i !== -1; i = buf.indexOf('\n')) {
                const line = buf.slice(0, i).replace(/\r$/, '');
                buf = buf.slice(i + 1);
                if (!line.trim()) continue;
                emit('stdout', line);
                const result = grace ? null : resultLine(line);
                if (result) {
                    const ok = result.subtype === 'success' || result.exitCode === 0 || result.status === 'success';
                    grace = setTimeout(() => void killTree(child.pid).then(() => finish(ok ? 0 : 1)), RESULT_EXIT_GRACE_MS);
                }
            }
        });
        child.stderr.on('data', (chunk: Buffer) => {
            for (const line of chunk.toString().split(/\r?\n/)) if (line.trim()) emit('stderr', `[stderr] ${line}`);
        });
        child.on('exit', (code) => finish(code));
        child.on('error', (err) => {
            emit('stderr', `[ERROR] ${(err as NodeJS.ErrnoException).code === 'ENOENT' ? `[error-kind:cli_not_installed:{"binary":"${spec.binary.name}"}] ` : ''}${err.message}`);
            finish(127);
        });
        // The slash command goes on stdin: the variadic tool flags would swallow a positional.
        if (stdin !== null) child.stdin.write(stdin);
        child.stdin.end();
    });
}

/** `agent.run`: stage the bundle, run setup, then the CLI (or a simulation). */
export async function runAgent(ctx: IAgentRunContext, payload: IAgentRunPayload): Promise<IAgentRunResult> {
    const scratch = mkdtempSync(join(tmpdir(), `atlas-run-${payload.run_id.slice(0, 8)}-`));
    const layout = payload.checkout ? checkoutLayout(ctx.workspace, payload.checkout) : null;
    const cwd = layout?.cwd ?? payload.cwd ?? join(scratch, 'work');
    // Only the throwaway folder is created: a missing checkout must fail below, not run in an empty folder.
    if (!layout && !payload.cwd) mkdirSync(cwd, { recursive: true });
    const homeFiles: string[] = [];
    try {
        if ((layout || payload.cwd) && !existsSync(cwd)) throw new Error(`The run's checkout is not on this runner (${cwd})`);
        writeFiles(cwd, payload.bundle);
        homeFiles.push(...writeFiles(homedir(), payload.home_files));
        if (ctx.aiEnabled && layout) {
            for (const step of payload.setup) {
                const repoPath = layout.paths[step.repo_id];
                if (!repoPath) continue;
                ctx.onLine('progress', `[runner] running the setup script in ${repoPath}`);
                const failed = await runSetup(repoPath, step.script, payload.redact);
                if (failed) return failed;
            }
        }
        return ctx.aiEnabled ? await spawnCli(payload, cwd, ctx, scratch) : await simulate(payload, ctx);
    } finally {
        for (const f of homeFiles) rmSync(f, { force: true });
        rmSync(scratch, { recursive: true, force: true });
    }
}
