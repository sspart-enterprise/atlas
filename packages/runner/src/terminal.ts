// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { accessSync, chmodSync, closeSync, constants, existsSync, mkdtempSync, openSync, readdirSync, readFileSync, readSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir, release, tmpdir } from 'node:os';
import { basename, delimiter, dirname, isAbsolute, join, resolve } from 'node:path';
import { spawn as ptySpawn, type IPty } from 'node-pty';
import { atlasMcpConfigJson, CLI_DIALECT, CLI_DIALECTS, TERMINAL_COLS, TERMINAL_ROWS, type AgentCli, type CliDialect, type ITerminalJobPayload, type ITerminalJobResult, type RunnerToServer } from '@atlas/shared';
import { runSetup, writeFiles } from './agent-run.js';
import { withJobEnv } from './env-file.js';
import { ensureGeminiAtlasServer, geminiSessionResumable } from './gemini-home.js';
import { checkoutLayout } from './layout.js';
import { CMD_SWITCHES, cliBinary, quoteForCmd } from './probe.js';
import { createScreenState, type IScreenState, type IWindowsPtyInfo } from './screen-state.js';

// `terminal`: the PTY runs here, on the user's machine, and its
// bytes travel runner → server → browser. Same behaviour as the server's
// in-process `cli-session-host` (pinned geometry, a headless mirror for the
// attach snapshot, auto-prompt, idle detection), with viewers named by id:
// the server owns the browser sockets and fans `pty.data` out to them.

const IDLE_CHECK_MS = 5_000;
const MAX_TRANSCRIPT_BYTES = 10 * 1024 * 1024;

function windowsPtyInfo(): IWindowsPtyInfo | undefined {
    if (process.platform !== 'win32') return undefined;
    const build = Number.parseInt(release().split('.')[2] ?? '', 10);
    if (!Number.isInteger(build)) return { backend: 'winpty' };
    return { backend: build >= 18309 ? 'conpty' : 'winpty', buildNumber: build };
}

const PTY_WINDOWS = windowsPtyInfo();
const PTY_INFO_FRAME = JSON.stringify({ cmd: 'ptyInfo', ...(PTY_WINDOWS ? { windowsPty: PTY_WINDOWS } : {}) });

/** npm@7 `.cmd` shims need cmd.exe to parse them; a concrete path or .exe spawns directly. */
function windowsSpawn(binary: string, args: string[]): { binary: string; args: string[] | string } {
    if (process.platform !== 'win32' || /[\\/]/.test(binary) || binary.toLowerCase().endsWith('.exe')) return { binary, args };
    // One verbatim command line: node-pty only quotes args with spaces, so `&` in an arg would start a second command.
    return { binary: 'cmd.exe', args: `${CMD_SWITCHES} "${[binary, ...args].map(quoteForCmd).join(' ')}"` };
}

// node-pty on macOS/Linux spawns a missing binary without throwing (the child
// just exits 127), so look it up first or a missing CLI reads as a dead terminal.
function onPath(bin: string): boolean {
    if (/[\\/]/.test(bin)) return existsSync(bin);
    const exts = process.platform === 'win32' ? ['', ...(process.env['PATHEXT'] ?? '.EXE;.CMD;.BAT').split(';')] : [''];
    // The env file may put the CLI's folder on PATH.
    return (withJobEnv(process.env)['PATH'] ?? '').split(delimiter).some((dir) => dir && exts.some((ext) => existsSync(join(dir, bin + ext))));
}

/**
 * npm unpacks node-pty's macOS `spawn-helper` without its execute bit, and every
 * PTY then dies with "posix_spawnp failed." Done here, not in a postinstall:
 * npm skips install scripts that were not allowed.
 */
export function restoreSpawnHelper(ptyDir = dirname(createRequire(import.meta.url).resolve('node-pty/package.json'))): void {
    const helper = join(ptyDir, 'prebuilds', `${process.platform}-${process.arch}`, 'spawn-helper');
    if (!existsSync(helper)) return;
    try {
        accessSync(helper, constants.X_OK);
    } catch {
        try {
            chmodSync(helper, 0o755);
        } catch {
            throw new Error(`${helper} is not executable. Run: sudo chmod +x "${helper}"`);
        }
    }
}

function encodeClaudeProjectDir(absPath: string): string {
    return absPath.replace(/[^a-zA-Z0-9-]/g, '-');
}

/** Claude files a project under its symlink-resolved cwd; resolve the longest prefix that still exists. */
function recordedCwd(absPath: string): string {
    let head = absPath;
    const tail: string[] = [];
    for (;;) {
        try {
            return join(realpathSync(head), ...tail);
        } catch {
            const parent = dirname(head);
            if (parent === head) return absPath;
            tail.unshift(basename(head));
            head = parent;
        }
    }
}

const TRANSCRIPT_FILES: Record<CliDialect, (cliSessionId: string, cwd: string | null, since: number | null) => string[]> = {
    claude: (cliSessionId, cwd) =>
        cwd ? [recordedCwd(cwd), cwd].map((c) => join(homedir(), '.claude', 'projects', encodeClaudeProjectDir(c), `${cliSessionId}.jsonl`)) : [],
    copilot: (cliSessionId) => [join(homedir(), '.copilot', 'session-state', cliSessionId, 'events.jsonl')],
    // Codex cannot be given a session id, so its rollout is found by the folder
    // it ran in (Decision 9: `resume --last` is scoped the same way).
    codex: (_cliSessionId, cwd, since) => {
        if (!cwd) return [];
        const sessions = join(process.env['CODEX_HOME']?.trim() || join(homedir(), '.codex'), 'sessions');
        let names: string[];
        try {
            names = readdirSync(sessions, { recursive: true, encoding: 'utf8' });
        } catch {
            return [];
        }
        const cwds = new Set([cwd, recordedCwd(cwd)]);
        // Only plain `.jsonl`: a `.jsonl.zst` (codex's opt-in compression) is
        // skipped, because the server parses the transcript as JSONL text.
        const files = names
            .filter((n) => /(^|[\\/])rollout-[^\\/]*\.jsonl$/.test(n))
            // `YYYY/MM/DD/rollout-<timestamp>-…` sorts by creation, so only the newest names are statted.
            .sort()
            .reverse()
            .slice(0, 200)
            .map((n) => join(sessions, n))
            .map((file) => ({ file, mtime: mtimeOf(file) }))
            // A rollout last written before this terminal started is an earlier session's
            // (2 s of slack for coarse filesystem mtimes). Unknown after a runner restart.
            .filter(({ mtime }) => since === null || mtime >= since - 2_000)
            .sort((a, b) => b.mtime - a.mtime)
            // ponytail: scans the newest 50 rollouts; index by thread id if terminals ever need an exact match
            .slice(0, 50);
        const buf = Buffer.alloc(1024 * 1024);
        const match = files.find(({ file }) => {
            const meta = firstLineJson(file, buf);
            const payload = meta?.['payload'] as { cwd?: unknown } | undefined;
            return meta?.['type'] === 'session_meta' && typeof payload?.cwd === 'string' && cwds.has(payload.cwd);
        });
        return match ? [match.file] : [];
    },
    // Gemini files a session under a short id from its own registry
    // (~/.gemini/projects.json), not a hash of the folder, so the chat file
    // cannot be derived from the cwd alone (ADR 0047 decision 19). Gemini terminals ship
    // with no transcript and no cost; pilot P11 checks whether the
    // `--session-id` prefix in the file name is enough to find it.
    gemini: () => [],
    // OpenCode keeps sessions in one SQLite database ($XDG_DATA_HOME/opencode/opencode.db), not in
    // per-session files, so there is nothing to tail (ADR 0048).
    opencode: () => [],
};

function mtimeOf(file: string): number {
    try {
        return statSync(file).mtimeMs;
    } catch {
        return 0;
    }
}

/** A rollout's first line is its `session_meta`; it carries the base instructions, so allow it 1 MiB. */
function firstLineJson(file: string, buf: Buffer): Record<string, unknown> | null {
    let fd: number | null = null;
    try {
        fd = openSync(file, 'r');
        const n = readSync(fd, buf, 0, buf.length, 0);
        const text = buf.subarray(0, n).toString('utf8');
        const end = text.indexOf('\n');
        return JSON.parse(end === -1 ? text : text.slice(0, end)) as Record<string, unknown>;
    } catch {
        return null;
    } finally {
        if (fd !== null) closeSync(fd);
    }
}

/** The CLI's own on-disk transcript of the session (the server parses cost and history from it). */
const TRUST_PROMPT = /trust this folder|trust the files in this folder/i;

export function readTranscript(cli: AgentCli, cliSessionId: string | null, cwd: string | null, since: number | null = null): string | null {
    if (!cliSessionId) return null;
    const candidates = TRANSCRIPT_FILES[CLI_DIALECT[cli]](cliSessionId, cwd, since);
    for (const file of candidates) {
        try {
            if (statSync(file).size > MAX_TRANSCRIPT_BYTES) return null;
            return readFileSync(file, 'utf8');
        } catch {
            /* try the next */
        }
    }
    return null;
}

interface ISession {
    id: string;
    pty: IPty | null;
    screen: IScreenState | null;
    viewers: Set<string>;
    /** Viewers whose snapshot is not sent yet: live bytes skip them (they arrive in the snapshot). */
    pending: Set<string>;
    autoPromptPending: boolean;
    queued: string[];
    lastActivityAt: number | null;
    idleNotified: boolean;
    idleMs: number;
    idleTimer: NodeJS.Timeout | null;
    token: string;
    scratch: string;
    exited: Promise<void>;
    startedAt: number;
}

export interface ITerminalContext {
    workspace: string;
    proxyUrl: string;
    allowToken: (token: string) => void;
    revokeToken: (token: string) => void;
    send: (msg: RunnerToServer) => void;
}

export interface ITerminalHost {
    run(payload: ITerminalJobPayload): Promise<ITerminalJobResult>;
    attach(sessionId: string, viewer: string): void;
    detach(sessionId: string, viewer: string): void;
    input(sessionId: string, data: string): void;
    /** Sessions with a live PTY (hello / heartbeat `live_sessions`). */
    live(): string[];
    /** The server connection dropped: its viewers are gone with it. */
    dropViewers(): void;
    killAll(): void;
}

function folderOf(folder: string): string {
    if (!isAbsolute(folder)) throw new Error('folder_path must be an absolute path');
    const path = resolve(folder);
    let isDir = false;
    try {
        isDir = statSync(path).isDirectory();
    } catch {
        throw new Error(`folder not found: ${path}`);
    }
    if (!isDir) throw new Error(`folder_path is not a directory: ${path}`);
    return path;
}

export function createTerminalHost(ctx: ITerminalContext): ITerminalHost {
    const sessions = new Map<string, ISession>();

    const sendBytes = (s: ISession, viewers: string[], data: string, text = false) => {
        if (viewers.length) ctx.send({ type: 'pty.data', session_id: s.id, viewers, data: text ? data : Buffer.from(data, 'utf8').toString('base64'), ...(text ? { text } : {}) });
    };
    const live = (s: ISession) => [...s.viewers].filter((v) => !s.pending.has(v));

    const stopIdle = (s: ISession) => {
        if (s.idleTimer) clearInterval(s.idleTimer);
        s.idleTimer = null;
    };

    async function spawn(p: Extract<ITerminalJobPayload, { action: 'start' | 'resume' }>): Promise<ITerminalJobResult> {
        if (sessions.get(p.session_id)?.pty) throw new Error(`Session ${p.session_id} is already running`);
        let cwd: string;
        if (p.checkout) {
            cwd = checkoutLayout(ctx.workspace, p.checkout).cwd;
            if (!existsSync(cwd)) throw new Error(`The session's checkout is not on this runner (${cwd})`);
            writeFiles(cwd, p.bundle);
            if (p.action === 'start') {
                const layout = checkoutLayout(ctx.workspace, p.checkout);
                for (const step of p.setup) {
                    const repoPath = layout.paths[step.repo_id];
                    const failed = repoPath ? await runSetup(repoPath, step.script, p.redact) : null;
                    if (failed && 'setup_failed' in failed) throw new Error(`project setup script failed: ${failed.setup_failed.output || failed.setup_failed.kind}`);
                }
            }
        } else if (p.folder) cwd = folderOf(p.folder);
        else throw new Error('A terminal needs a checkout or a folder');

        const gemini = CLI_DIALECT[p.cli] === 'gemini';
        // Gemini reads Atlas MCP from its own user settings (ADR 0047 decision 14).
        if (gemini) ensureGeminiAtlasServer();

        // The token travels in a 0600 file: argv is visible to every process on the machine.
        const scratch = mkdtempSync(join(tmpdir(), `atlas-term-${p.session_id.slice(0, 8)}-`));
        const config = join(scratch, 'mcp-config.json');
        writeFileSync(config, atlasMcpConfigJson(`${ctx.proxyUrl}/mcp`, p.session_token), { encoding: 'utf8', mode: 0o600 });
        const args = CLI_DIALECTS[CLI_DIALECT[p.cli]].terminal({
            model: p.model,
            cliSessionId: p.cli_session_id,
            // A Gemini session that never got a message cannot be resumed (exit 42): start it fresh with the same id.
            resume: p.action === 'resume' && (!gemini || geminiSessionResumable(p.cli_session_id)),
            mcp: { url: `${ctx.proxyUrl}/mcp`, configFile: config },
        });

        ctx.allowToken(p.session_token);
        const bin = cliBinary(p.cli);
        let pty: IPty;
        try {
            if (!onPath(bin)) throw new Error(`ENOENT: ${bin}`);
            restoreSpawnHelper();
            const spec = windowsSpawn(bin, args);
            pty = ptySpawn(spec.binary, spec.args, {
                name: 'xterm-256color',
                cols: TERMINAL_COLS,
                rows: TERMINAL_ROWS,
                cwd,
                env: withJobEnv(process.env, {
                    ...(p.cli === 'ollama'
                        ? {
                              ANTHROPIC_BASE_URL: process.env['ATLAS_OLLAMA_BASE_URL'] || 'http://localhost:11434',
                              ANTHROPIC_AUTH_TOKEN: 'ollama',
                              ANTHROPIC_API_KEY: '',
                              ANTHROPIC_SMALL_FAST_MODEL: p.model,
                              ANTHROPIC_DEFAULT_HAIKU_MODEL: p.model,
                          }
                        : {}),
                    TERM: 'xterm-256color',
                    COLORTERM: 'truecolor',
                    ATLAS_CLI_SESSION_ID: p.session_id,
                    ATLAS_API_URL: ctx.proxyUrl,
                    ATLAS_RUN_TOKEN: p.session_token,
                    ATLAS_MCP_URL: `${ctx.proxyUrl}/mcp`,
                    ...CLI_DIALECTS[CLI_DIALECT[p.cli]].mcpEnv,
                }) as Record<string, string>,
            });
        } catch (err) {
            ctx.revokeToken(p.session_token);
            rmSync(scratch, { recursive: true, force: true });
            const msg = (err as Error).message ?? String(err);
            throw new Error(/ENOENT|not found/i.test(msg) ? `${p.cli} CLI not on PATH: ${msg}` : `PTY spawn failed: ${msg}`);
        }

        const screen = createScreenState(TERMINAL_COLS, TERMINAL_ROWS, PTY_WINDOWS);
        const prompt = p.action === 'start' && p.initial_prompt?.trim() ? p.initial_prompt : null;
        let markExited: () => void = () => undefined;
        const s: ISession = {
            id: p.session_id,
            pty,
            screen,
            viewers: new Set(),
            pending: new Set(),
            autoPromptPending: prompt !== null,
            queued: [],
            lastActivityAt: null,
            idleNotified: false,
            idleMs: p.idle_ms,
            idleTimer: null,
            token: p.session_token,
            scratch,
            exited: new Promise((r) => {
                markExited = r;
            }),
            startedAt: Date.now(),
        };
        sessions.set(s.id, s);
        pty.onData((data) => {
            screen.feed(data, () => {
                sendBytes(s, live(s), data);
                s.lastActivityAt = Date.now();
            });
        });
        pty.onExit(({ exitCode }) => {
            s.pty = null;
            stopIdle(s);
            const notice = `\r\n[atlas-terminal] PTY exited with code ${exitCode}\r\n`;
            screen.feed(notice, () => {
                sendBytes(s, live(s), notice);
                screen.dispose();
            });
            s.screen = null;
            ctx.revokeToken(s.token);
            rmSync(s.scratch, { recursive: true, force: true });
            if (sessions.get(s.id) === s) sessions.delete(s.id);
            ctx.send({ type: 'session.status', session_id: s.id, status: 'exited', exit_code: exitCode });
            markExited();
        });
        s.idleTimer = setInterval(() => {
            if (!s.pty || s.lastActivityAt === null || s.idleNotified) return;
            if (Date.now() - s.lastActivityAt < s.idleMs) return;
            s.idleNotified = true;
            ctx.send({ type: 'session.status', session_id: s.id, status: 'idle' });
        }, IDLE_CHECK_MS);
        s.idleTimer.unref();
        if (prompt) {
            // The welcome screen eats input typed too early; Enter goes separately or it reads as a pasted newline.
            const typePrompt = (): void => {
                if (s.pty && TRUST_PROMPT.test(s.screen?.visibleText() ?? '')) {
                    // Claude's trust-this-folder menu: typed text + Enter would answer it ("No, exit").
                    // Let the person's keys through, and type once it is gone.
                    s.autoPromptPending = false;
                    for (const chunk of s.queued) s.pty.write(chunk);
                    s.queued.length = 0;
                    setTimeout(typePrompt, 500);
                    return;
                }
                s.pty?.write(prompt);
                setTimeout(() => {
                    s.pty?.write('\r');
                    s.autoPromptPending = false;
                    for (const chunk of s.queued) s.pty?.write(chunk);
                    s.queued.length = 0;
                }, 500);
            };
            setTimeout(typePrompt, 1_500);
        }
        return { cwd };
    }

    async function kill(sessionId: string): Promise<void> {
        const s = sessions.get(sessionId);
        if (!s?.pty) return;
        try {
            s.pty.kill();
        } catch {
            /* already gone */
        }
        // Give the CLI a moment to flush its transcript before it is read.
        await Promise.race([s.exited, new Promise((r) => setTimeout(r, 3_000))]);
    }

    return {
        async run(p) {
            if (p.action === 'start' || p.action === 'resume') return spawn(p);
            const startedAt = sessions.get(p.session_id)?.startedAt ?? null;
            await kill(p.session_id);
            return p.action === 'kill' ? { transcript: readTranscript(p.cli, p.cli_session_id, p.cwd, startedAt) } : {};
        },
        attach(sessionId, viewer) {
            const s = sessions.get(sessionId);
            const screen = s?.screen;
            if (!s?.pty || !screen) {
                ctx.send({ type: 'session.status', session_id: sessionId, status: 'not_live', viewer });
                return;
            }
            s.viewers.add(viewer);
            sendBytes(s, [viewer], PTY_INFO_FRAME, true);
            s.pending.add(viewer);
            screen.whenFlushed(() => {
                s.pending.delete(viewer);
                if (!s.viewers.has(viewer)) return;
                const snapshot = screen.snapshot();
                if (snapshot) sendBytes(s, [viewer], snapshot);
            });
        },
        detach(sessionId, viewer) {
            const s = sessions.get(sessionId);
            s?.viewers.delete(viewer);
            s?.pending.delete(viewer);
        },
        input(sessionId, data) {
            const s = sessions.get(sessionId);
            if (!s?.pty) return;
            if (data.startsWith('{')) {
                try {
                    // Geometry is pinned: a resize envelope is consumed, never typed into the shell.
                    if ((JSON.parse(data) as { cmd?: string }).cmd === 'resize') return;
                } catch {
                    /* typed text that starts with "{" */
                }
            }
            if (s.autoPromptPending) {
                s.queued.push(data);
                return;
            }
            s.pty.write(data);
            s.lastActivityAt = Date.now();
            s.idleNotified = false;
        },
        live: () => [...sessions.values()].filter((s) => s.pty).map((s) => s.id),
        dropViewers() {
            for (const s of sessions.values()) {
                s.viewers.clear();
                s.pending.clear();
            }
        },
        killAll() {
            for (const s of sessions.values()) {
                try {
                    s.pty?.kill();
                } catch {
                    /* gone */
                }
            }
        },
    };
}
