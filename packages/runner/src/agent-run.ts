// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';
import { atlasMcpConfigJson, CLI_DIALECT, CLI_DIALECTS, copilotFinalReport, type IAgentRunPayload, type IAgentRunResult, type ICliDialectSpec } from '@atlas/shared';
import { killTree, redact } from './command.js';
import { lineBuffer, longestMaskedValue, maskEnvText, withJobEnv } from './env-file.js';
import { ensureGeminiAtlasServer } from './gemini-home.js';
import { checkoutLayout } from './layout.js';
import { cliBinary, shellSpawn } from './probe.js';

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
        // The paths come from the server: none may land outside `root` (the checkout or the home folder).
        if (!resolve(target).startsWith(resolve(root) + sep)) throw new Error(`refusing to write outside ${root}: ${rel}`);
        mkdirSync(dirname(target), { recursive: true });
        writeFileSync(target, content, 'utf8');
        written.push(target);
    }
    return written;
}

/** Collected setup output past this drops its head, as execFile's maxBuffer used to bound it. */
const SETUP_OUTPUT_MAX = 8 * 1024 * 1024;

/**
 * A repo's setup script (secrets already substituted) in `cwd`; null when it passed. Each output line,
 * masked with `values`, also goes to `onLine` as it is printed ("Test setup on my runner").
 */
export async function runSetup(cwd: string, script: string, values: readonly string[], onLine?: (line: string) => void): Promise<IAgentRunResult | null> {
    const isWin = process.platform === 'win32';
    const file = join(tmpdir(), `atlas-setup-${process.pid}-${Date.now()}.${isWin ? 'ps1' : 'sh'}`);
    // Secrets are inlined in the script: it never touches the checkout and is deleted at once.
    writeFileSync(file, script, { encoding: 'utf8', mode: 0o600 });
    const timeoutMs = Number(process.env['ATLAS_SETUP_TIMEOUT_MS']) || 300_000;
    let collected = '';
    try {
        const ended = await new Promise<{ code: number | null; timedOut: boolean; error: string | null }>((resolve) => {
            const child = spawn(isWin ? 'powershell.exe' : 'bash', isWin ? ['-NoProfile', '-NonInteractive', '-File', file] : [file], {
                cwd,
                env: withJobEnv(process.env),
                windowsHide: true,
                // Its own process group, so a timeout ends everything the script started.
                detached: !isWin,
            });
            let timedOut = false;
            const timer = setTimeout(() => {
                timedOut = true;
                void killTree(child.pid);
            }, timeoutMs);
            // Per stream and per line, so a value cut between two chunks is still masked (F11).
            const stream = () =>
                lineBuffer(
                    (line) => {
                        // Masked before the head is cut (review I2).
                        collected = (collected + maskEnvText(redact(line, values)) + '\n').slice(-SETUP_OUTPUT_MAX);
                        onLine?.(redact(line, values));
                    },
                    (text) => maskEnvText(redact(text, values)),
                    () => Math.max(longestMaskedValue(), ...values.map((v) => v.length)),
                );
            const out = stream();
            const err = stream();
            child.stdout.setEncoding('utf8').on('data', out.push);
            child.stderr.setEncoding('utf8').on('data', err.push);
            child.on('error', (e) => {
                clearTimeout(timer);
                resolve({ code: null, timedOut: false, error: e.message });
            });
            child.on('close', (code) => {
                clearTimeout(timer);
                out.end();
                err.end();
                resolve({ code, timedOut, error: null });
            });
        });
        if (ended.code === 0 && !ended.timedOut) return null;
        const output = redact(collected.trim() || (ended.error ?? ''), values);
        if (ended.timedOut) return { setup_failed: { kind: 'timeout', output } };
        if (ended.error !== null) return { setup_failed: { kind: 'spawn_failed', output } };
        return { setup_failed: { kind: 'nonzero', output, ...(ended.code !== null ? { exit_code: ended.code } : {}) } };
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
    writeFileSync(mcpConfig, configJson, { encoding: 'utf8', mode: 0o600 });
    // Gemini reads Atlas MCP from its own user settings instead (ADR 0047 decision 14).
    if (CLI_DIALECT[agent.cli] === 'gemini') ensureGeminiAtlasServer();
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
    // After the process.env spread and the env file, so neither can bill a local Ollama run or redirect Atlas.
    const env = withJobEnv(process.env, {
        GIT_TERMINAL_PROMPT: '0',
        ATLAS_API_URL: ctx.proxyUrl,
        ATLAS_RUN_TOKEN: payload.run_token,
        // Expanded by Gemini's `atlas` settings entry and OpenCode's mcpEnv; the other CLIs get the URL by file or flag.
        ATLAS_MCP_URL: `${ctx.proxyUrl}/mcp`,
        ...spec.mcpEnv,
        ...(agent.cli === 'ollama'
            ? {
                  ANTHROPIC_BASE_URL: process.env['ATLAS_OLLAMA_BASE_URL'] || 'http://localhost:11434',
                  ANTHROPIC_AUTH_TOKEN: 'ollama',
                  ANTHROPIC_API_KEY: '',
                  ANTHROPIC_SMALL_FAST_MODEL: agent.model,
                  ANTHROPIC_DEFAULT_HAIKU_MODEL: agent.model,
              }
            : {}),
    });
    const s = shellSpawn(cliBinary(agent.cli), args);
    const child = spawn(s.file, s.args, {
        cwd,
        env,
        windowsVerbatimArguments: s.verbatim,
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
        // Per line, not per chunk: a value split across two chunks would escape the mask (F11).
        const stderr = lineBuffer(
            (line) => {
                if (line.trim()) emit('stderr', `[stderr] ${line}`);
            },
            (text) => maskEnvText(redact(text, payload.redact)),
            () => Math.max(longestMaskedValue(), ...payload.redact.map((v) => v.length)),
        );
        const finish = (exit: number | null) => {
            if (done) return;
            done = true;
            if (grace) clearTimeout(grace);
            stderr.end();
            if (buf.trim()) emit('stdout', buf);
            if (exit === 0 && agent.cli === 'copilot') {
                const home = process.env['COPILOT_HOME']?.trim() || join(homedir(), '.copilot');
                const report = copilotFinalReport(output.join('\n'), (id) => readFileSync(join(home, 'session-state', id, 'events.jsonl'), 'utf8'));
                if (report) emit('stdout', report);
            }
            resolve({ exit, output: output.join('\n') });
        };
        ctx.signal.addEventListener('abort', () => {
            void killTree(child.pid).then(() => finish(null));
        });
        // stdout stays whole-line with no cap: a stream-json line is parsed by the server and can be megabytes.
        child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
            buf += chunk;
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
        child.stderr.setEncoding('utf8').on('data', stderr.push);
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
