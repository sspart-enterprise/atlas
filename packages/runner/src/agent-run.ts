import { execFile, spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import type { IAgentRunPayload, IAgentRunResult } from '@atlas/shared';
import { redact } from './command.js';
import { checkoutLayout } from './layout.js';

const exec = promisify(execFile);

export interface IAgentRunContext {
    workspace: string;
    /** The local MCP + API proxy, e.g. `http://127.0.0.1:4500`. */
    proxyUrl: string;
    /** ATLAS_AI_ENABLED on the runner; off = a simulated run (spec §12). */
    aiEnabled: boolean;
    onLine: (stream: 'stdout' | 'stderr' | 'progress', line: string) => void;
    signal: AbortSignal;
}

// The CLI prints its result line, then normally exits; this is how long the
// runner waits for the exit before killing the tree.
const RESULT_EXIT_GRACE_MS = 15_000;

async function killTree(pid: number | undefined): Promise<void> {
    if (pid === undefined) return;
    try {
        if (process.platform === 'win32') await exec('taskkill', ['/T', '/F', '/PID', String(pid)], { timeout: 10_000 });
        else {
            try { process.kill(pid, 'SIGTERM'); } catch { /* gone */ }
            await new Promise((r) => setTimeout(r, 2_000));
            try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ }
        }
    } catch {
        /* already gone */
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
                output: `[SIMULATED — set ATLAS_AI_ENABLED=true on the runner to use the real CLI]\n\n\`\`\`atlas-outcome\noutcome: done\nsummary: Simulated run.${checklist}\n\`\`\``,
            });
        }, stepMs);
    });
}

/** Copilot has no strict MCP config: an item run denies every MCP server the user registered (deny beats allow-all). */
function copilotDenyArgs(itemAttached: boolean): string[] {
    if (!itemAttached) return [];
    const servers = new Set(['github-mcp-server']);
    try {
        const home = process.env['COPILOT_HOME']?.trim() || join(homedir(), '.copilot');
        const parsed = JSON.parse(readFileSync(join(home, 'mcp-config.json'), 'utf8')) as { mcpServers?: Record<string, unknown> };
        for (const name of Object.keys(parsed.mcpServers ?? {})) if (name !== 'atlas') servers.add(name);
    } catch {
        /* no config: the built-in server is still denied */
    }
    return [...servers].flatMap((s) => ['--deny-tool', s]);
}

function quoteForCmd(arg: string): string {
    return /[\s"&|<>^]/.test(arg) ? `"${arg.replace(/"/g, '\\"')}"` : arg;
}

function spawnCli(payload: IAgentRunPayload, cwd: string, ctx: IAgentRunContext, scratch: string): Promise<IAgentRunResult> {
    const { agent } = payload;
    const dialect = agent.cli === 'copilot' ? 'copilot' : 'claude';
    const effortArgs = agent.cli === 'ollama' ? [] : ['--effort', agent.effort ?? 'medium'];
    // The MCP config travels as a file: it holds the run token, and a JSON
    // argument would need shell quoting on Windows.
    const mcpConfig = join(scratch, 'mcp-config.json');
    writeFileSync(
        mcpConfig,
        JSON.stringify({ mcpServers: { atlas: { type: 'http', url: `${ctx.proxyUrl}/mcp`, headers: { Authorization: `Bearer ${payload.run_token}` } } } }),
        { encoding: 'utf8', mode: 0o600 },
    );
    const tools = 'Bash,Read,Write,Edit,Glob,Grep';
    const args =
        dialect === 'claude'
            ? [
                  '--print',
                  '--verbose',
                  ...(payload.item_attached ? ['--setting-sources', 'project,local', '--strict-mcp-config'] : []),
                  '--mcp-config',
                  mcpConfig,
                  '--model',
                  agent.model,
                  ...effortArgs,
                  '--output-format',
                  'stream-json',
                  '--allowedTools',
                  payload.item_attached ? `mcp__atlas,mcp__playwright,${tools}` : `mcp__atlas,mcp__playwright,mcp__claude_ai_Atlassian,${tools}`,
                  '--disallowedTools',
                  'Task,WebFetch,WebSearch',
              ]
            : [
                  '-p',
                  `Execute the atlas-${agent.slug} agent — read .atlas/constitution.md, .atlas/current-task.md, .atlas/outcome.md, and the relevant template, then complete the work.`,
                  '--agent',
                  `atlas-${payload.run_id}`,
                  '--model',
                  agent.model,
                  ...effortArgs,
                  '--allow-all-tools',
                  ...copilotDenyArgs(payload.item_attached),
                  '--autopilot',
                  '--max-autopilot-continues',
                  '30',
                  '--add-dir',
                  cwd,
                  '--no-color',
              ];
    const env: NodeJS.ProcessEnv = {
        ...process.env,
        GIT_TERMINAL_PROMPT: '0',
        ATLAS_API_URL: ctx.proxyUrl,
        ATLAS_RUN_TOKEN: payload.run_token,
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
    const isWin = process.platform === 'win32';
    const child = spawn(dialect, isWin ? args.map(quoteForCmd) : args, {
        cwd,
        env,
        shell: isWin,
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
                if (!grace && line.includes('"type":"result"')) {
                    const ok = /"subtype":"success"|"exitCode":0\b/.test(line);
                    grace = setTimeout(() => void killTree(child.pid).then(() => finish(ok ? 0 : 1)), RESULT_EXIT_GRACE_MS);
                }
            }
        });
        child.stderr.on('data', (chunk: Buffer) => {
            for (const line of chunk.toString().split(/\r?\n/)) if (line.trim()) emit('stderr', `[stderr] ${line}`);
        });
        child.on('exit', (code) => finish(code));
        child.on('error', (err) => {
            emit('stderr', `[ERROR] ${(err as NodeJS.ErrnoException).code === 'ENOENT' ? `[error-kind:cli_not_installed:{"binary":"${dialect}"}] ` : ''}${err.message}`);
            finish(127);
        });
        // The slash command goes on stdin: the variadic tool flags would swallow a positional.
        if (dialect === 'claude') child.stdin.write(`/atlas-${agent.slug}`);
        child.stdin.end();
    });
}

/** Spec §7.4 `agent.run`: stage the bundle, run setup, then the CLI (or a simulation). */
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
