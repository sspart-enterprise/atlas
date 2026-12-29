// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import type { EventEmitter } from 'node:events';
import type * as ChildProcess from 'node:child_process';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { PassThrough } from 'node:stream';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { IAgentRunPayload, IRunnerCheckoutRef } from '@atlas/shared';

// Only the AI CLI itself (claude / copilot / codex) is faked; setup scripts, git and
// taskkill run for real.

interface IFakeChild extends EventEmitter {
    stdout: PassThrough;
    stderr: PassThrough;
    stdin: PassThrough;
    pid: number | undefined;
    stdinText: string;
}

const h = vi.hoisted(() => ({
    script: null as null | ((c: IFakeChild) => void),
    calls: [] as Array<{ cmd: string; args: string[]; opts: { env: NodeJS.ProcessEnv; windowsVerbatimArguments: boolean; cwd: string }; child: IFakeChild }>,
    pid: undefined as number | undefined,
}));

vi.mock('node:child_process', async (importOriginal) => {
    const real = await importOriginal<typeof ChildProcess>();
    const { EventEmitter: EE } = await import('node:events');
    const { PassThrough: PT } = await import('node:stream');
    return {
        ...real,
        spawn: (file: string, fileArgs: string[], opts: { env: NodeJS.ProcessEnv; windowsVerbatimArguments: boolean; cwd: string }) => {
            // On Windows cmd.exe gets one verbatim command line (`/d /v:off /s /c "<line>"`), split here quote-aware.
            const line = opts.windowsVerbatimArguments ? (fileArgs[0] ?? '').replace(/^\/d \/v:off \/s \/c "(.*)"$/s, '$1') : null;
            const [cmd = '', ...args] = line !== null ? (line.match(/"(?:\\"|[^"])*"|\S+/g) ?? []) : [file, ...fileArgs];
            if (!/claude|copilot|codex|gemini|opencode/.test(cmd)) return real.spawn(file, fileArgs, opts);
            const c = new EE() as IFakeChild;
            h.calls.push({ cmd, args, opts, child: c });
            c.stdout = new PT();
            c.stderr = new PT();
            c.stdin = new PT();
            c.pid = h.pid;
            c.stdinText = '';
            c.stdin.on('data', (d: Buffer) => (c.stdinText += d.toString()));
            const script = h.script;
            setImmediate(() => script?.(c));
            return c;
        },
    };
});

const { runAgent, runSetup, writeFiles } = await import('./agent-run.js');
const { prepareCheckout } = await import('./git.js');
const { maskEnvText, setEnvFile } = await import('./env-file.js');

const root = mkdtempSync(join(tmpdir(), 'atlas-runner-agent-'));
const origin = join(root, 'origin');
const workspace = join(root, 'ws');
const home = join(root, 'home');
const saved = { ...process.env };
const realPlatform = process.platform;
const isWin = realPlatform === 'win32';
const repo = { id: 'repo-1', name: 'sample', url: origin, default_branch: 'main' };
const ref: IRunnerCheckoutRef = { run_id: 'r', repos: [repo], branch: 'agent-b' };

beforeAll(async () => {
    mkdirSync(origin, { recursive: true });
    mkdirSync(home, { recursive: true });
    const g = (...args: string[]) => execFileSync('git', ['-C', origin, ...args]);
    g('init', '-q', '-b', 'main');
    writeFileSync(join(origin, 'README.md'), '# sample\n');
    g('add', '-A');
    g('-c', 'user.name=T', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'init');
    await prepareCheckout(workspace, { ...ref, push_upstream: false, commit_message: null }, () => undefined);
});

afterEach(() => {
    Object.defineProperty(process, 'platform', { value: realPlatform });
    process.env = { ...saved };
    h.script = null;
    h.calls.length = 0;
    h.pid = undefined;
    vi.useRealTimers();
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

const payload = (over: Partial<IAgentRunPayload> = {}): IAgentRunPayload => ({
    run_id: 'agent-run-0001',
    agent: { id: 'a', slug: 'coder', cli: 'claude', model: 'sonnet', effort: 'high' },
    item_attached: true,
    checkout: ref,
    bundle: {},
    home_files: {},
    setup: [],
    redact: [],
    run_token: 'atr_run',
    checklist_ids: [],
    ...over,
});

function ctx(aiEnabled = true) {
    const lines: Array<[string, string]> = [];
    const controller = new AbortController();
    return {
        lines,
        controller,
        ctx: { workspace, proxyUrl: 'http://127.0.0.1:4500', aiEnabled, signal: controller.signal, onLine: (s: 'stdout' | 'stderr' | 'progress', l: string) => lines.push([s, l]) },
    };
}

const ps = (body: string) => (isWin ? body : body.replace(/Write-Output/g, 'echo'));

describe('agent.run with the real CLI', () => {
    it('runs setup, then Claude with the run token, streaming redacted lines until it exits', async () => {
        process.env['USERPROFILE'] = home;
        process.env['HOME'] = home;
        h.script = (c) => {
            c.stdout.write('{"type":"system"}\n\n{"type":"assistant","text":"key-SECRET9"}\r\n{"type":"res');
            c.stdout.write('ult","subtype":"success"}\npartial');
            c.stderr.write('warn one\n\nwarn two');
            setTimeout(() => c.emit('exit', 0), 20);
        };
        const { ctx: context, lines } = ctx();
        const result = await runAgent(
            context,
            payload({
                bundle: { '.atlas/current-task.md': '# T\n' },
                home_files: { '.copilot/agents/atlas-x.md': 'body' },
                setup: [
                    { repo_id: 'not-in-run', script: 'exit 1' },
                    { repo_id: repo.id, script: ps('Write-Output setup-ran') },
                ],
                redact: ['key-SECRET9'],
            }),
        );
        expect(result).toMatchObject({ exit: 0 });
        expect('output' in result && result.output).toContain('{"type":"assistant","text":"***"}');
        expect('output' in result && result.output).toContain('partial');
        expect(lines.filter(([s]) => s === 'stderr').map(([, l]) => l)).toEqual(['[stderr] warn one', '[stderr] warn two']);
        expect(lines[0]).toEqual(['progress', expect.stringContaining('running the setup script')]);
        expect(existsSync(join(home, '.copilot', 'agents', 'atlas-x.md'))).toBe(false);

        const call = h.calls[0];
        expect(call?.cmd).toBe('claude');
        expect(call?.args).toEqual(expect.arrayContaining(['--strict-mcp-config', '--effort', 'high']));
        expect(call?.opts.env['ATLAS_RUN_TOKEN']).toBe('atr_run');
        expect(call?.opts.env['GIT_TERMINAL_PROMPT']).toBe('0');
        expect(call?.opts.windowsVerbatimArguments).toBe(isWin);
    });

    it('returns the setup failure instead of running the CLI', async () => {
        const { ctx: context } = ctx();
        const res = await runAgent(context, payload({ setup: [{ repo_id: repo.id, script: ps('Write-Output "pw-SECRET1"; exit 4') }], redact: ['pw-SECRET1'] }));
        expect(res).toEqual({ setup_failed: { kind: 'nonzero', output: '***', exit_code: 4 } });
        expect(h.calls).toHaveLength(0);
    });

    it('classifies a setup timeout and a setup that cannot start', async () => {
        process.env['ATLAS_SETUP_TIMEOUT_MS'] = '300';
        const slow = await runSetup(root, isWin ? 'Start-Sleep -Seconds 20' : 'sleep 20', []);
        expect(slow).toMatchObject({ setup_failed: { kind: 'timeout' } });
        const nowhere = await runSetup(join(root, 'no-such-dir'), 'exit 0', []);
        expect(nowhere).toMatchObject({ setup_failed: { kind: 'spawn_failed' } });
    });

    it('runs a Windows setup script as a .ps1 through powershell.exe', async () => {
        Object.defineProperty(process, 'platform', { value: 'win32' });
        const res = await runSetup(root, 'exit 0', []);
        // Off Windows there is no powershell.exe: the attempt itself proves the Windows path.
        if (isWin) expect(res).toBeNull();
        else expect(res).toMatchObject({ setup_failed: { kind: 'spawn_failed', output: expect.stringContaining('powershell.exe') } });
    });

    it('runs a posix setup script with bash', async () => {
        Object.defineProperty(process, 'platform', { value: 'linux' });
        expect(await runSetup(root, 'echo ok', [])).toBeNull();
        expect(await runSetup(root, 'echo bad-SECRET2 >&2; exit 2', ['bad-SECRET2'])).toEqual({ setup_failed: { kind: 'nonzero', output: '***', exit_code: 2 } });
    });

    it('runs Copilot with the agent prompt, denying every MCP server but Atlas on an item run', async () => {
        const copilotHome = join(root, 'copilot-home');
        mkdirSync(copilotHome, { recursive: true });
        writeFileSync(join(copilotHome, 'mcp-config.json'), JSON.stringify({ mcpServers: { atlas: {}, jira: {} } }));
        process.env['COPILOT_HOME'] = copilotHome;
        h.script = (c) => c.emit('exit', 3);
        const { ctx: context } = ctx();
        expect(await runAgent(context, payload({ agent: { id: 'a', slug: 'coder', cli: 'copilot', model: 'gpt-5', effort: null } }))).toMatchObject({ exit: 3 });
        const args = h.calls[0]?.args ?? [];
        expect(h.calls[0]?.cmd).toBe('copilot');
        expect(args.join(' ')).toContain('--deny-tool github-mcp-server --deny-tool jira');
        expect(args).not.toContain('atlas');
        expect(args[args.indexOf('--additional-mcp-config') + 1]).toMatch(/^"?@.*mcp-config\.json"?$/);
        expect(args).toContain('--effort');
        // On Windows the prompt (spaces) is quoted for cmd.exe.
        if (isWin) expect(args[1]?.startsWith('"Execute the atlas-coder agent')).toBe(true);

        // Autopilot writes its final report to the session log only: a run that ends well gets it back, masked.
        const session = '0f8fad5b-d9cb-469f-a165-70867728950e';
        mkdirSync(join(copilotHome, 'session-state', session), { recursive: true });
        writeFileSync(
            join(copilotHome, 'session-state', session, 'events.jsonl'),
            JSON.stringify({ type: 'session.task_complete', data: { summary: 'outcome: done pw-SECRET3' } }),
        );
        h.script = (c) => {
            c.stderr.emit('data', `Resume copilot --resume=${session}\n`);
            c.emit('exit', 0);
        };
        const reported = await runAgent(context, payload({ redact: ['pw-SECRET3'], agent: { id: 'a', slug: 'coder', cli: 'copilot', model: 'gpt-5', effort: null } }));
        expect(reported).toMatchObject({ exit: 0, output: expect.stringMatching(/outcome: done \*\*\*$/) });
        h.calls.length = 0;
        h.calls.push(null as never);
        h.script = (c) => c.emit('exit', 3);

        // No config file: only the built-in server is denied. Not an item run: nothing is.
        process.env['COPILOT_HOME'] = join(root, 'nowhere');
        await runAgent(context, payload({ agent: { id: 'a', slug: 'coder', cli: 'copilot', model: 'gpt-5', effort: null } }));
        expect(h.calls[1]?.args.filter((a) => a === '--deny-tool')).toHaveLength(1);
        await runAgent(context, payload({ item_attached: false, agent: { id: 'a', slug: 'coder', cli: 'copilot', model: 'gpt-5', effort: null } }));
        expect(h.calls[2]?.args).not.toContain('--deny-tool');

        // No COPILOT_HOME: ~/.copilot; a config with no servers denies only the built-in one.
        delete process.env['COPILOT_HOME'];
        process.env['USERPROFILE'] = home;
        process.env['HOME'] = home;
        mkdirSync(join(home, '.copilot'), { recursive: true });
        writeFileSync(join(home, '.copilot', 'mcp-config.json'), '{}');
        await runAgent(context, payload({ agent: { id: 'a', slug: 'coder', cli: 'copilot', model: 'gpt-5', effort: null } }));
        expect(h.calls[3]?.args.filter((a) => a === '--deny-tool')).toHaveLength(1);
    });

    it('runs Codex with the prompt on stdin and the run token only in the environment', async () => {
        h.script = (c) => setTimeout(() => c.emit('exit', 0), 20);
        const { ctx: context } = ctx();
        const p = payload({ agent: { id: 'a', slug: 'coder', cli: 'codex', model: 'gpt-5.3-codex', effort: 'low' } });
        await runAgent(context, p);
        const call = h.calls[0];
        expect(call?.cmd).toBe('codex');
        expect(call?.args.slice(0, 2)).toEqual(['exec', '--json']);
        expect(call?.args).toContain('--ignore-user-config');
        expect(call?.args.join(' ')).not.toContain(p.run_token);
        expect(call?.opts.env['ATLAS_RUN_TOKEN']).toBe(p.run_token);
        expect(call?.child.stdinText).toContain('.claude/commands/atlas-coder.md');
    });

    it('points Ollama at its local server with no effort flag and spawns without a shell off Windows', async () => {
        Object.defineProperty(process, 'platform', { value: 'linux' });
        process.env['ANTHROPIC_API_KEY'] = 'sk-should-not-leak';
        h.script = (c) => c.emit('exit', 0);
        const { ctx: context } = ctx();
        await runAgent(context, payload({ item_attached: false, agent: { id: 'a', slug: 'coder', cli: 'ollama', model: 'qwen', effort: null } }));
        process.env['ATLAS_OLLAMA_BASE_URL'] = 'http://ollama.local:1';
        await runAgent(context, payload({ checkout: null, agent: { id: 'a', slug: 'coder', cli: 'claude', model: 'opus', effort: null } }));
        const [ollama, claude] = h.calls;
        expect(ollama?.opts.env).toMatchObject({ ANTHROPIC_BASE_URL: 'http://localhost:11434', ANTHROPIC_API_KEY: '', ANTHROPIC_DEFAULT_HAIKU_MODEL: 'qwen' });
        expect(ollama?.args).not.toContain('--effort');
        expect(ollama?.args).toContain('mcp__atlas,mcp__playwright,mcp__claude_ai_Atlassian,Bash,Read,Write,Edit,Glob,Grep');
        expect(ollama?.opts.windowsVerbatimArguments).toBe(false);
        expect(claude?.args).toEqual(expect.arrayContaining(['--effort', 'medium']));
        expect(claude?.opts.env['ANTHROPIC_BASE_URL']).toBeUndefined();
    });

    it('spawns the configured CLI binaries, as terminals and one-shots do', async () => {
        process.env['ATLAS_CLAUDE_BINARY'] = join(root, 'tools', 'claude.cmd');
        process.env['ATLAS_COPILOT_BINARY'] = join(root, 'tools', 'copilot.cmd');
        h.script = (c) => c.emit('exit', 0);
        const { ctx: context } = ctx();
        await runAgent(context, payload({ agent: { id: 'a', slug: 'coder', cli: 'ollama', model: 'qwen', effort: null } }));
        await runAgent(context, payload({ agent: { id: 'a', slug: 'coder', cli: 'copilot', model: 'gpt-5', effort: null } }));
        expect(h.calls.map((c) => c.cmd)).toEqual([join(root, 'tools', 'claude.cmd'), join(root, 'tools', 'copilot.cmd')]);
    });

    it('reports a missing CLI and other spawn errors', async () => {
        const { ctx: context, lines } = ctx();
        h.script = (c) => c.emit('error', Object.assign(new Error('spawn claude ENOENT'), { code: 'ENOENT' }));
        expect(await runAgent(context, payload())).toMatchObject({ exit: 127 });
        expect(lines.at(-1)?.[1]).toContain('[error-kind:cli_not_installed:{"binary":"claude"}]');
        h.script = (c) => c.emit('error', new Error('EACCES'));
        expect(await runAgent(context, payload())).toMatchObject({ exit: 127, output: '[ERROR] EACCES' });
        // An exit after the error changes nothing.
        h.script = (c) => {
            c.emit('error', new Error('EPIPE'));
            c.emit('exit', 1);
        };
        expect(await runAgent(context, payload())).toMatchObject({ exit: 127 });
    });

    it('ends a CLI that printed its result but never exits, after the grace period', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        const { ctx: context } = ctx();
        h.script = (c) => c.stdout.write('{"type":"result","subtype":"success"}\n{"type":"result","subtype":"error"}\n');
        const okRun = runAgent(context, payload());
        await vi.advanceTimersByTimeAsync(16_000);
        expect(await okRun).toMatchObject({ exit: 0 });
        h.script = (c) => c.stdout.write('{"type":"result","subtype":"error_max_turns"}\n');
        const badRun = runAgent(context, payload());
        await vi.advanceTimersByTimeAsync(16_000);
        expect(await badRun).toMatchObject({ exit: 1 });
    });

    it('starts the grace period only for a top-level result line, not one echoed inside another event', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        const { ctx: context } = ctx();
        h.script = (c) => {
            c.stdout.write('{"type":"item.completed","item":{"type":"mcp_tool_call","arguments":{"type":"result"}}}\nnot json "type":"result"\n');
            setTimeout(() => c.emit('exit', 0), 20_000);
        };
        const run = runAgent(context, payload());
        await vi.advanceTimersByTimeAsync(21_000);
        expect(await run).toMatchObject({ exit: 0 });
    });

    it('kills the process tree on cancel (taskkill on Windows, signals elsewhere)', async () => {
        h.pid = 2_147_483_000;
        h.script = (c) => c.stdout.write('{"type":"system"}\n');
        for (const platform of ['win32', 'linux'] as const) {
            Object.defineProperty(process, 'platform', { value: platform });
            const { ctx: context, controller } = ctx();
            const run = runAgent(context, payload());
            await new Promise((r) => setTimeout(r, 50));
            controller.abort();
            expect(await run).toMatchObject({ exit: null });
        }
        h.pid = undefined;
        const { ctx: context, controller } = ctx();
        const run = runAgent(context, payload());
        await new Promise((r) => setTimeout(r, 50));
        controller.abort();
        expect(await run).toMatchObject({ exit: null });
    });
});

describe('agent.run folders and simulation', () => {
    it("refuses a run whose checkout or folder is not on this runner, and works in a given folder", async () => {
        const { ctx: context } = ctx(false);
        await expect(runAgent(context, payload({ checkout: { ...ref, branch: 'nope' } }))).rejects.toThrow(/checkout is not on this runner/);
        await expect(runAgent(context, payload({ checkout: null, cwd: join(root, 'missing') }))).rejects.toThrow(/checkout is not on this runner/);
        const folder = join(root, 'given');
        mkdirSync(folder, { recursive: true });
        const res = await runAgent(context, payload({ checkout: null, cwd: folder, bundle: { 'note.md': 'n' } }));
        expect(res).toMatchObject({ exit: 0 });
        expect('output' in res && res.output).not.toContain('checklist:');
        expect(readFileSync(join(folder, 'note.md'), 'utf8')).toBe('n');
    });

    it('stops a simulated run on cancel, at the default pace', async () => {
        process.env['ATLAS_RUNNER_SIM_STEP_MS'] = '';
        const { ctx: context, controller, lines } = ctx(false);
        const run = runAgent(context, payload({ checkout: null }));
        setTimeout(() => controller.abort(), 700);
        expect(await run).toEqual({ exit: null, output: 'Analyzing the issue context...' });
        expect(lines).toHaveLength(1);
    });
});

describe('agent.run: Gemini settings (W10 Gemini fix round)', () => {
    const geminiHome = () => {
        const dir = mkdtempSync(join(root, 'gemini-home-'));
        process.env['GEMINI_CLI_HOME'] = dir;
        return join(dir, '.gemini', 'settings.json');
    };

    it('upserts the atlas entry before spawn and passes the MCP URL and token only in the env', async () => {
        const settings = geminiHome();
        h.script = (c) => {
            // The entry is there by the time the CLI starts.
            c.stdout.write(`${JSON.stringify({ type: 'init', settings_ready: existsSync(settings) })}\n{"type":"result","status":"success"}\n`);
            setTimeout(() => c.emit('exit', 0), 20);
        };
        const { ctx: context, lines } = ctx();
        const res = await runAgent(context, payload({ agent: { id: 'g', slug: 'coder', cli: 'gemini', model: 'gemini-2.5-pro', effort: null }, run_token: 'atr_gemini_tok' }));
        expect(res).toMatchObject({ exit: 0 });
        expect(lines.some(([, l]) => l.includes('"settings_ready":true'))).toBe(true);
        const call = h.calls[0];
        expect(call?.cmd).toBe('gemini');
        expect(call?.opts.env['ATLAS_MCP_URL']).toBe('http://127.0.0.1:4500/mcp');
        expect(call?.opts.env['ATLAS_RUN_TOKEN']).toBe('atr_gemini_tok');
        expect(call?.args.join(' ')).not.toContain('atr_gemini_tok');
        const text = readFileSync(settings, 'utf8');
        expect(text).not.toContain('atr_gemini_tok');
        expect(JSON.parse(text)).toEqual({ mcpServers: { atlas: { url: '${ATLAS_MCP_URL}', type: 'http', headers: { Authorization: 'Bearer ${ATLAS_RUN_TOKEN}' } } } });
    });

    it('a settings file with comments fails the run with the message and spawns nothing', async () => {
        const settings = geminiHome();
        mkdirSync(join(settings, '..'), { recursive: true });
        writeFileSync(settings, '{ // mine\n}');
        const { ctx: context } = ctx();
        await expect(runAgent(context, payload({ agent: { id: 'g', slug: 'coder', cli: 'gemini', model: 'm', effort: null } }))).rejects.toThrow(/is not plain JSON \(comments\?\)/);
        expect(h.calls).toHaveLength(0);
    });

    it('Claude and Codex runs never touch ~/.gemini', async () => {
        const settings = geminiHome();
        h.script = (c) => c.emit('exit', 0);
        const { ctx: context } = ctx();
        await runAgent(context, payload());
        await runAgent(context, payload({ agent: { id: 'c', slug: 'coder', cli: 'codex', model: 'm', effort: null } }));
        expect(h.calls).toHaveLength(2);
        expect(existsSync(join(settings, '..'))).toBe(false);
    });
});

describe('agent.run: OpenCode (W10 Task 14b, ADR 0048)', () => {
    it('passes Atlas MCP as OPENCODE_CONFIG_CONTENT with {env:} references; the token stays in the env only', async () => {
        h.script = (c) => {
            c.stdout.write('{"type":"step_finish","part":{"reason":"stop","tokens":{"input":1,"output":1}}}\n');
            c.emit('exit', 0);
        };
        const { ctx: context } = ctx();
        const res = await runAgent(context, payload({ agent: { id: 'o', slug: 'coder', cli: 'opencode', model: 'ollama/qwen2.5:7b', effort: 'high' }, run_token: 'atr_oc_tok' }));
        expect(res).toMatchObject({ exit: 0 });
        const call = h.calls[0];
        expect(call?.cmd).toBe('opencode');
        expect(call?.args.slice(0, 6)).toEqual(['run', '--format', 'json', '-m', 'ollama/qwen2.5:7b', '--auto']);
        expect(call?.args.join(' ')).not.toContain('atr_oc_tok');
        expect(call?.opts.env['ATLAS_RUN_TOKEN']).toBe('atr_oc_tok');
        expect(call?.opts.env['ATLAS_MCP_URL']).toBe('http://127.0.0.1:4500/mcp');
        const content = call?.opts.env['OPENCODE_CONFIG_CONTENT'] ?? '';
        expect(content).not.toContain('atr_oc_tok');
        expect(JSON.parse(content)).toEqual({ mcp: { atlas: { type: 'remote', url: '{env:ATLAS_MCP_URL}', headers: { Authorization: 'Bearer {env:ATLAS_RUN_TOKEN}' } } } });
    });

    it('other CLIs get no OPENCODE_CONFIG_CONTENT', async () => {
        h.script = (c) => c.emit('exit', 0);
        const { ctx: context } = ctx();
        await runAgent(context, payload());
        expect(h.calls[0]?.opts.env['OPENCODE_CONFIG_CONTENT']).toBeUndefined();
    });
});

describe('agent.run with the env file (W11 Task 2, fix round I2)', () => {
    afterEach(() => setEnvFile({ path: '', env: {}, keys: [], warnings: [] }));
    const value = 'agent-env-secret-0123456789';

    it("the CLI env carries the file; stderr split across chunks is emitted per line and masked, an over-long line too", async () => {
        setEnvFile({ path: '/p/env', env: { AGENT_TOKEN: value, FOO: 'bar' }, keys: ['AGENT_TOKEN', 'FOO'], warnings: [] });
        h.script = (c) => {
            c.stderr.write('warn agent-env-sec');
            setTimeout(() => {
                c.stderr.write('ret-0123456789 end\n');
                // One 70 000-char stderr line with the value where the 64 KB early flush lands, its newline later.
                c.stderr.write(`${'s'.repeat(64 * 1024 - 10)}${value}${'t'.repeat(5000)}`);
                c.stderr.write('\n');
                c.emit('exit', 0);
            }, 10);
        };
        const { ctx: context, lines } = ctx();
        await runAgent(context, payload());
        expect(h.calls[0]?.opts.env['FOO']).toBe('bar');
        const err = lines.filter(([s]) => s === 'stderr').map(([, l]) => l);
        // Whole, not cut at the chunk boundary, so the client's mask on the way out sees all of it.
        expect(err[0]).toBe(`[stderr] warn ${value} end`);
        expect(maskEnvText(err[0] ?? '')).toBe('[stderr] warn *** end');
        // The long line went out in two pieces; the early flush masked it first, so no piece holds part of the value.
        expect(err).toHaveLength(3);
        expect(err.slice(1).some((l) => l.includes('agent-env'))).toBe(false);
        expect(err.slice(1).join('')).toContain('s***t');
    });

    it.skipIf(isWin)('setup output over 8 MB keeps a masked tail', async () => {
        setEnvFile({ path: '/p/env', env: { SETUP_TOKEN: value }, keys: ['SETUP_TOKEN'], warnings: [] });
        const res = await runSetup(root, `head -c 9000000 /dev/zero | tr '\\0' x; printf ' %s' "$SETUP_TOKEN"; exit 1`, []);
        const out = res && 'setup_failed' in res ? res.setup_failed.output : '';
        expect(out.endsWith('x ***')).toBe(true);
        expect(out).not.toContain(value);
        expect(out.length).toBeLessThanOrEqual(8 * 1024 * 1024);
    }, 60_000);
});

describe('writeFiles', () => {
    it('writes inside its root and refuses a path that climbs out of it', () => {
        const root = mkdtempSync(join(tmpdir(), 'atlas-write-'));
        try {
            expect(writeFiles(root, { 'a/b.md': 'x' })).toEqual([join(root, 'a/b.md')]);
            expect(() => writeFiles(root, { '../escape.md': 'x' })).toThrow(/refusing to write outside/);
            expect(existsSync(join(root, '..', 'escape.md'))).toBe(false);
        } finally {
            rmSync(root, { recursive: true, force: true });
        }
    });
});
