// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { IRunnerCheckoutRef, ITerminalJobPayload, RunnerToServer } from '@atlas/shared';
import { setEnvFile } from './env-file.js';
import { prepareCheckout } from './git.js';
import { createScreenState } from './screen-state.js';
import { createTerminalHost, readTranscript, type ITerminalHost } from './terminal.js';

// Real PTYs (node-pty) running a stand-in CLI: a node script that prints its
// argv, echoes what is typed and exits 7 on "q".

const root = mkdtempSync(join(tmpdir(), 'atlas-runner-term-'));
const bin = join(root, 'bin');
const home = join(root, 'home');
const origin = join(root, 'origin');
const workspace = join(root, 'ws');
const saved = { ...process.env };
const isWin = process.platform === 'win32';
const ok = isWin ? 'exit 0' : 'true';
const fail = isWin ? 'Write-Output "boom"; exit 3' : 'echo boom; exit 3';

beforeAll(() => {
    mkdirSync(bin, { recursive: true });
    mkdirSync(home, { recursive: true });
    writeFileSync(
        join(bin, 'fake-cli.mjs'),
        [
            "process.stdout.write('READY ' + process.argv.slice(2).join(' ') + ' base=' + (process.env.ANTHROPIC_BASE_URL ?? '-') + ' tok=' + (process.env.ATLAS_RUN_TOKEN ?? '-') + ' mcp=' + (process.env.ATLAS_MCP_URL ?? '-') + '\\r\\n');",
            'process.stdin.setRawMode?.(true);',
            // FAKE_TRUST: Claude's trust-this-folder menu first; Enter answers it and clears the screen.
            "let trusting = !!process.env.FAKE_TRUST; if (trusting) process.stdout.write('Is this a project you trust?\\r\\n> 1. Yes, I trust this folder\\r\\n  2. No, exit\\r\\n');",
            "process.stdin.on('data', (d) => { const s = d.toString(); if (trusting) { if (s.includes('\\r')) { trusting = false; process.stdout.write('\\x1b[2J\\x1b[HTRUSTED\\r\\n'); } else process.stdout.write('MENU-GOT:' + JSON.stringify(s) + '\\r\\n'); return; } process.stdout.write('GOT:' + JSON.stringify(s) + '\\r\\n'); if (s.includes('q')) process.exit(7); });",
        ].join('\n'),
    );
    for (const name of ['fake-claude', 'fake-copilot', 'fake-codex']) {
        if (isWin) writeFileSync(join(bin, `${name}.cmd`), '@node "%~dp0fake-cli.mjs" %*\r\n');
        else {
            writeFileSync(join(bin, name), `#!/bin/sh\nexec node "${join(bin, 'fake-cli.mjs')}" "$@"\n`, { mode: 0o755 });
        }
    }
    process.env['ATLAS_CLAUDE_BINARY'] = join(bin, isWin ? 'fake-claude.cmd' : 'fake-claude');
    process.env['ATLAS_COPILOT_BINARY'] = 'fake-copilot';
    process.env['ATLAS_CODEX_BINARY'] = 'fake-codex';
    process.env['PATH'] = `${bin}${delimiter}${process.env['PATH'] ?? ''}`;
    process.env['USERPROFILE'] = home;
    process.env['HOME'] = home;

    mkdirSync(origin, { recursive: true });
    const g = (...args: string[]) => execFileSync('git', ['-C', origin, ...args]);
    g('init', '-q', '-b', 'main');
    writeFileSync(join(origin, 'README.md'), '# sample\n');
    g('add', '-A');
    g('-c', 'user.name=T', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'init');
});

afterAll(() => {
    process.env = saved;
    // A killed PTY's cmd.exe can hold its cwd for a moment after it exits.
    try {
        rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
    } catch {
        /* the OS temp cleaner gets it */
    }
}, 30_000);

async function until<T>(fn: () => T | undefined | null | false, timeoutMs = 15_000): Promise<T> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
        const v = fn();
        if (v) return v;
        if (Date.now() > deadline) throw new Error('timed out waiting');
        await new Promise((r) => setTimeout(r, 20));
    }
}

function host() {
    const sent: RunnerToServer[] = [];
    const allowed: string[] = [];
    const revoked: string[] = [];
    const h: ITerminalHost = createTerminalHost({
        workspace,
        proxyUrl: 'http://127.0.0.1:1',
        allowToken: (t) => allowed.push(t),
        revokeToken: (t) => revoked.push(t),
        send: (m) => sent.push(m),
    });
    /** Everything a viewer was sent, decoded. */
    const seen = (viewer: string) =>
        sent
            .filter((m): m is Extract<RunnerToServer, { type: 'pty.data' }> => m.type === 'pty.data' && m.viewers.includes(viewer))
            .map((m) => (m.text ? m.data : Buffer.from(m.data, 'base64').toString('utf8')))
            .join('');
    const status = (id: string, s: string) => sent.find((m) => m.type === 'session.status' && m.session_id === id && m.status === s);
    return { h, sent, allowed, revoked, seen, status };
}

type StartPayload = Extract<ITerminalJobPayload, { action: 'start' | 'resume' }>;
const start = (over: Partial<StartPayload>): StartPayload => ({
    action: 'start',
    session_id: 'sess-0000',
    cli: 'claude',
    model: 'sonnet',
    cli_session_id: 'cli-0',
    checkout: null,
    folder: root,
    bundle: {},
    setup: [],
    redact: [],
    initial_prompt: null,
    session_token: 'ats_0',
    idle_ms: 60_000,
    ...over,
});

describe('terminal host', () => {
    it('runs a CLI in a PTY: attach snapshot, auto-prompt, queued input, idle, exit and transcript', async () => {
        const { h, allowed, revoked, seen, status, sent } = host();
        const id = 'sess-1-abcdef';
        const result = await h.run(start({ session_id: id, cli_session_id: 'cli-1', initial_prompt: 'hello there', session_token: 'ats_1', idle_ms: 50 }));
        expect(result).toEqual({ cwd: root });
        expect(allowed).toEqual(['ats_1']);
        expect(h.live()).toEqual([id]);
        await expect(h.run(start({ session_id: id }))).rejects.toThrow(/already running/);

        h.attach(id, 'v1');
        expect(seen('v1')).toContain('"cmd":"ptyInfo"');
        // A viewer that leaves before its snapshot gets nothing more.
        h.attach(id, 'gone');
        h.detach(id, 'gone');
        h.input(id, 'early');
        h.input(id, '{"cmd":"resize","cols":10,"rows":5}');
        await until(() => seen('v1').includes('READY --session-id cli-1 --mcp-config'));
        expect(seen('v1')).toContain('tok=ats_1');
        // A viewer arriving now gets the screen so far as its snapshot.
        h.attach(id, 'v2');
        await until(() => seen('v2').includes('READY --session-id cli-1'));
        h.detach(id, 'v2');
        // The prompt goes in after the welcome screen, Enter separately, then what was typed meanwhile.
        // Under load the CLI may read several writes as one chunk, so only their order is checked.
        await until(() => seen('v1').includes('early"'));
        const out = seen('v1');
        expect(out.indexOf('hello there')).toBeLessThan(out.indexOf('\\r'));
        expect(out.indexOf('\\r')).toBeLessThan(out.indexOf('early"'));
        expect(out).not.toContain('resize');
        expect(seen('gone')).not.toContain('READY');

        h.input(id, '{typed');
        await until(() => seen('v1').includes('GOT:"{typed"'));
        await until(() => status(id, 'idle'), 12_000);
        h.input(id, 'x');

        const transcriptDir = join(home, '.claude', 'projects', root.replace(/[^a-zA-Z0-9-]/g, '-'));
        mkdirSync(transcriptDir, { recursive: true });
        writeFileSync(join(transcriptDir, 'cli-1.jsonl'), '{"type":"user"}\n');

        h.detach(id, 'v1');
        h.input(id, 'q');
        await until(() => status(id, 'exited'));
        expect(sent.find((m) => m.type === 'session.status' && m.status === 'exited')).toMatchObject({ exit_code: 7 });
        expect(revoked).toEqual(['ats_1']);
        expect(h.live()).toEqual([]);
        // Gone already: kill just reads the transcript.
        expect(await h.run({ action: 'kill', session_id: id, cli: 'claude', cli_session_id: 'cli-1', cwd: root })).toEqual({ transcript: '{"type":"user"}\n' });
        h.input(id, 'ignored');
        h.attach(id, 'late');
        expect(status(id, 'not_live')).toMatchObject({ viewer: 'late' });
    });

    it('holds the initial prompt while Claude asks to trust the folder, then types it', async () => {
        process.env['FAKE_TRUST'] = '1';
        try {
            const { h, seen } = host();
            const id = 'sess-trust-abcdef';
            await h.run(start({ session_id: id, cli_session_id: 'cli-t', initial_prompt: 'hello there', session_token: 'ats_t' }));
            h.attach(id, 'v');
            await until(() => seen('v').includes('trust this folder'));
            await new Promise((r) => setTimeout(r, 2_500));
            // Neither the prompt nor its Enter reached the menu.
            expect(seen('v')).not.toContain('MENU-GOT');
            expect(seen('v')).not.toContain('TRUSTED');
            h.input(id, '\r');
            await until(() => seen('v').includes('TRUSTED'));
            await until(() => seen('v').includes('GOT:"hello there"'));
            await h.run({ action: 'kill', session_id: id, cli: 'claude', cli_session_id: 'cli-t', cwd: root });
        } finally {
            delete process.env['FAKE_TRUST'];
        }
    });

    it('resumes Copilot through cmd.exe, runs Ollama against its base URL, and pause / killAll end PTYs', async () => {
        const { h, seen, status } = host();
        await h.run(start({ action: 'resume', session_id: 'cop-1', cli: 'copilot', model: 'gpt-5', cli_session_id: 'cli-2', initial_prompt: 'ignored on resume' }));
        h.attach('cop-1', 'v');
        await until(() => seen('v').includes('READY --resume cli-2 --model gpt-5 --allow-all-tools --additional-mcp-config @'));
        h.dropViewers();
        h.input('cop-1', 'after-drop');
        await new Promise((r) => setTimeout(r, 300));
        expect(seen('v')).not.toContain('after-drop');
        expect(await h.run({ action: 'pause', session_id: 'cop-1' })).toEqual({});
        expect(status('cop-1', 'exited')).toBeTruthy();

        await h.run(start({ session_id: 'oll-1', cli: 'ollama', model: 'qwen' }));
        process.env['ATLAS_OLLAMA_BASE_URL'] = 'http://ollama.local:1';
        await h.run(start({ session_id: 'oll-2', cli: 'ollama', model: 'qwen' }));
        delete process.env['ATLAS_OLLAMA_BASE_URL'];
        h.attach('oll-1', 'a');
        h.attach('oll-2', 'b');
        await until(() => seen('a').includes('base=http://localhost:11434') && seen('b').includes('base=http://ollama.local:1'));
        h.killAll();
        await until(() => status('oll-1', 'exited') && status('oll-2', 'exited'));
        h.killAll();
    });

    it('starts a Codex PTY with no session id flag and resumes with `resume --last`', async () => {
        const { h, seen, status } = host();
        await h.run(start({ session_id: 'cdx-1', cli: 'codex', model: 'gpt-5.3-codex', cli_session_id: 'cli-3' }));
        h.attach('cdx-1', 'v');
        const startLine = await until(() => seen('v').match(/READY [^\r]*/)?.[0]);
        expect(startLine).not.toContain('--session-id');
        expect(startLine).not.toContain('cli-3');
        expect(startLine).toContain('mcp_servers.atlas.bearer_token_env_var=ATLAS_RUN_TOKEN');
        expect(startLine).toContain('tok=ats_0');
        expect(await h.run({ action: 'pause', session_id: 'cdx-1' })).toEqual({});
        await until(() => status('cdx-1', 'exited'));

        await h.run(start({ action: 'resume', session_id: 'cdx-2', cli: 'codex', model: 'gpt-5.3-codex', cli_session_id: 'cli-3' }));
        h.attach('cdx-2', 'w');
        await until(() => seen('w').includes('READY resume --last --model gpt-5.3-codex -c web_search=disabled -c mcp_servers.atlas.url='));
        h.killAll();
        await until(() => status('cdx-2', 'exited'));
    });

    it('refuses bad folders, a missing CLI and a missing checkout', async () => {
        const { h, revoked } = host();
        await expect(h.run(start({ folder: 'relative/dir' }))).rejects.toThrow('folder_path must be an absolute path');
        await expect(h.run(start({ folder: join(root, 'missing') }))).rejects.toThrow('folder not found');
        writeFileSync(join(root, 'a-file'), 'x');
        await expect(h.run(start({ folder: join(root, 'a-file') }))).rejects.toThrow('folder_path is not a directory');
        await expect(h.run(start({ folder: null }))).rejects.toThrow('A terminal needs a checkout or a folder');
        const ref: IRunnerCheckoutRef = { run_id: 'r', repos: [{ id: 'repo-x', name: 'x', url: origin, default_branch: 'main' }], branch: 'never' };
        await expect(h.run(start({ checkout: ref }))).rejects.toThrow(/checkout is not on this runner/);

        process.env['ATLAS_CLAUDE_BINARY'] = join(bin, isWin ? 'missing.exe' : 'missing');
        try {
            await expect(h.run(start({ session_id: 'miss-1', session_token: 'ats_miss' }))).rejects.toThrow(/claude CLI not on PATH|PTY spawn failed/);
            expect(revoked).toEqual(['ats_miss']);
        } finally {
            process.env['ATLAS_CLAUDE_BINARY'] = join(bin, isWin ? 'fake-claude.cmd' : 'fake-claude');
        }
    });

    it("starts in a run's checkout: stages the bundle and runs setup on start only", async () => {
        const { h, status } = host();
        const repo = { id: 'repo-1', name: 'sample', url: origin, default_branch: 'main' };
        const ref: IRunnerCheckoutRef = { run_id: 'r', repos: [repo], branch: 'term-co' };
        const { cwd } = await prepareCheckout(workspace, { ...ref, push_upstream: false, commit_message: null }, () => undefined);

        await expect(h.run(start({ session_id: 'co-0', checkout: ref, setup: [{ repo_id: repo.id, script: fail }] }))).rejects.toThrow(/project setup script failed: boom/);

        const res = await h.run(
            start({ session_id: 'co-1', checkout: ref, bundle: { '.atlas/current-task.md': '# T\n' }, setup: [{ repo_id: 'other', script: fail }, { repo_id: repo.id, script: ok }] }),
        );
        expect(res).toEqual({ cwd });
        expect(readFileSync(join(cwd, '.atlas', 'current-task.md'), 'utf8')).toBe('# T\n');
        // Resume skips setup, so a failing script does not matter.
        await h.run(start({ action: 'resume', session_id: 'co-2', checkout: ref, setup: [{ repo_id: repo.id, script: fail }] }));
        await h.run({ action: 'kill', session_id: 'co-1', cli: 'claude', cli_session_id: null, cwd: null });
        await h.run({ action: 'kill', session_id: 'co-2', cli: 'claude', cli_session_id: null, cwd: null });
        expect(status('co-1', 'exited') && status('co-2', 'exited')).toBeTruthy();
    });
});

describe.skipIf(isWin)('terminal host: Gemini (W10 Gemini fix round, W11 Task 2)', () => {
    it('finds a CLI only on the env-file PATH, upserts settings, passes ATLAS_MCP_URL, and resumes only a session with a message', async () => {
        const { h, seen, status } = host();
        const gemHome = mkdtempSync(join(root, 'gem-'));
        const envBin = join(root, 'env-bin');
        mkdirSync(envBin, { recursive: true });
        writeFileSync(join(envBin, 'fake-gemini'), `#!/bin/sh\nexec node "${join(bin, 'fake-cli.mjs')}" "$@"\n`, { mode: 0o755 });
        process.env['GEMINI_CLI_HOME'] = gemHome;
        process.env['ATLAS_GEMINI_BINARY'] = 'fake-gemini';
        try {
            // Not on the runner's PATH: refused.
            await expect(h.run(start({ session_id: 'gem-0', cli: 'gemini' }))).rejects.toThrow(/gemini CLI not on PATH/);
            setEnvFile({ path: '/p/env', env: { PATH: `${envBin}${delimiter}${process.env['PATH'] ?? ''}` }, keys: ['PATH'], warnings: [] });

            await h.run(start({ session_id: 'gem-1', cli: 'gemini', model: 'gemini-2.5-pro', cli_session_id: 'abcd1234-0000-4000-8000-000000000001' }));
            h.attach('gem-1', 'a');
            await until(() => seen('a').includes('READY --session-id abcd1234-0000-4000-8000-000000000001 -m gemini-2.5-pro base=- tok=ats_0 mcp=http://127.0.0.1:1/mcp'));
            expect(JSON.parse(readFileSync(join(gemHome, '.gemini', 'settings.json'), 'utf8'))).toMatchObject({ mcpServers: { atlas: { url: '${ATLAS_MCP_URL}' } } });

            // Resume of a session that never got a message starts it fresh with the same id.
            await h.run(start({ action: 'resume', session_id: 'gem-2', cli: 'gemini', model: 'm', cli_session_id: 'abcd1234-0000-4000-8000-000000000001' }));
            h.attach('gem-2', 'b');
            await until(() => seen('b').includes('READY --session-id abcd1234-0000-4000-8000-000000000001 -m m'));

            const chats = join(gemHome, '.gemini', 'tmp', 'p1', 'chats');
            mkdirSync(chats, { recursive: true });
            writeFileSync(join(chats, 'session-2026-11-12-abcd1234.jsonl'), '{"sessionId":"abcd1234-0000-4000-8000-000000000001"}\n{"type":"user","content":"hi"}\n');
            await h.run(start({ action: 'resume', session_id: 'gem-3', cli: 'gemini', model: 'm', cli_session_id: 'abcd1234-0000-4000-8000-000000000001' }));
            h.attach('gem-3', 'c');
            await until(() => seen('c').includes('READY --resume abcd1234-0000-4000-8000-000000000001 -m m'));
            expect(readTranscript('gemini', 'abcd1234-0000-4000-8000-000000000001', root)).toBeNull();
            h.killAll();
            await until(() => status('gem-1', 'exited') && status('gem-2', 'exited') && status('gem-3', 'exited'));
        } finally {
            setEnvFile({ path: '', env: {}, keys: [], warnings: [] });
            delete process.env['ATLAS_GEMINI_BINARY'];
            delete process.env['GEMINI_CLI_HOME'];
        }
    });

    it('a settings file with comments fails the start before any scratch folder is made', async () => {
        const { h, allowed } = host();
        const gemHome = mkdtempSync(join(root, 'gem-bad-'));
        mkdirSync(join(gemHome, '.gemini'));
        writeFileSync(join(gemHome, '.gemini', 'settings.json'), '{ // mine\n}');
        process.env['GEMINI_CLI_HOME'] = gemHome;
        const scratch = () => readdirSync(tmpdir()).filter((n) => n.startsWith('atlas-term-gembad01'));
        try {
            await expect(h.run(start({ session_id: 'gembad01', cli: 'gemini', session_token: 'ats_bad' }))).rejects.toThrow(/is not plain JSON \(comments\?\)/);
            expect(scratch()).toEqual([]);
            expect(allowed).not.toContain('ats_bad');
            expect(existsSync(join(gemHome, '.gemini', 'settings.json'))).toBe(true);
        } finally {
            delete process.env['GEMINI_CLI_HOME'];
        }
    });
});

describe.skipIf(isWin)('terminal host: OpenCode (W10 Task 14d, ADR 0048)', () => {
    it('starts with -m, resumes with --continue, carries OPENCODE_CONFIG_CONTENT, and has no transcript', async () => {
        const { h, seen, status } = host();
        writeFileSync(
            join(bin, 'fake-oc.mjs'),
            "process.stdout.write('OC ' + process.argv.slice(2).join(' ') + ' cfg=' + (process.env.OPENCODE_CONFIG_CONTENT ?? '-') + '\\r\\n'); setInterval(() => {}, 1000);",
        );
        writeFileSync(join(bin, 'fake-opencode'), `#!/bin/sh\nexec node "${join(bin, 'fake-oc.mjs')}" "$@"\n`, { mode: 0o755 });
        process.env['ATLAS_OPENCODE_BINARY'] = join(bin, 'fake-opencode');
        try {
            await h.run(start({ session_id: 'oc-1', cli: 'opencode', model: 'ollama/qwen2.5:7b' }));
            h.attach('oc-1', 'a');
            await until(() => seen('a').includes('OC -m ollama/qwen2.5:7b cfg={"mcp":{"atlas":{"type":"remote","url":"{env:ATLAS_MCP_URL}"'));
            await h.run(start({ action: 'resume', session_id: 'oc-2', cli: 'opencode', model: 'm' }));
            h.attach('oc-2', 'b');
            await until(() => seen('b').includes('OC --continue -m m cfg='));
            expect(seen('a')).not.toContain('ats_0');
            expect(readTranscript('opencode', 'u', root)).toBeNull();
            h.killAll();
            await until(() => status('oc-1', 'exited') && status('oc-2', 'exited'));
        } finally {
            delete process.env['ATLAS_OPENCODE_BINARY'];
        }
    });
});

describe('readTranscript', () => {
    it('reads Copilot and Claude transcripts, skips huge ones, and tolerates folders that are gone', () => {
        const copilot = join(home, '.copilot', 'session-state', 'cop-s', 'events.jsonl');
        mkdirSync(join(copilot, '..'), { recursive: true });
        writeFileSync(copilot, 'events');
        expect(readTranscript('copilot', 'cop-s', null)).toBe('events');

        const big = join(home, '.copilot', 'session-state', 'big', 'events.jsonl');
        mkdirSync(join(big, '..'), { recursive: true });
        writeFileSync(big, Buffer.alloc(10 * 1024 * 1024 + 1));
        expect(readTranscript('copilot', 'big', null)).toBeNull();

        // A cwd that no longer exists is resolved through its nearest existing parent.
        const goneCwd = join(root, 'deleted', 'deeper');
        const dir = join(home, '.claude', 'projects', goneCwd.replace(/[^a-zA-Z0-9-]/g, '-'));
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, 'c-1.jsonl'), 'claude');
        expect(readTranscript('claude', 'c-1', goneCwd)).toBe('claude');
        expect(readTranscript('ollama', 'c-2', isWin ? 'Q:\\nowhere\\at\\all' : '/nowhere/at/all')).toBeNull();
    });

    it('finds a Codex transcript by the session folder, newest first, and ignores other folders and compressed rollouts', () => {
        const codexHome = join(root, 'codex-home');
        const day = join(codexHome, 'sessions', '2026', '11', '10');
        mkdirSync(day, { recursive: true });
        const dir = join(root, 'codex-cwd');
        mkdirSync(dir, { recursive: true });
        const meta = (cwd: string) => JSON.stringify({ type: 'session_meta', payload: { cwd } });
        const write = (name: string, body: string, ageS: number) => {
            writeFileSync(join(day, name), body);
            const t = Date.now() / 1000 - ageS;
            utimesSync(join(day, name), t, t);
        };
        write('rollout-a.jsonl', `${meta('/other')}\n"A"`, 1);
        write('rollout-b.jsonl', `${meta(dir)}\n"B"`, 30);
        write('rollout-c.jsonl', `${meta(dir)}\n"C"`, 20);
        write('rollout-d.jsonl.zst', 'zstd bytes', 0);
        process.env['CODEX_HOME'] = codexHome;
        try {
            expect(readTranscript('codex', 'ignored-uuid', dir)).toContain('"C"');
            expect(readTranscript('codex', 'ignored-uuid', join(dir, 'nowhere'))).toBeNull();
            expect(readTranscript('codex', 'ignored-uuid', null)).toBeNull();
            // A rollout last written before this terminal started belongs to an earlier session.
            expect(readTranscript('codex', 'u', dir, Date.now() - 25_000)).toContain('"C"');
            expect(readTranscript('codex', 'u', dir, Date.now() - 10_000)).toBeNull();
            process.env['CODEX_HOME'] = join(root, 'no-codex-home');
            expect(readTranscript('codex', 'u', dir)).toBeNull();
        } finally {
            delete process.env['CODEX_HOME'];
        }
    });

    it('stats only the 200 newest Codex rollouts by name, so a long history is not scanned', () => {
        const codexHome = join(root, 'codex-long');
        const day = join(codexHome, 'sessions', '2026', '11', '10');
        mkdirSync(day, { recursive: true });
        const dir = join(root, 'codex-long-cwd');
        writeFileSync(join(day, 'rollout-2026-11-10T00-00-00-old.jsonl'), JSON.stringify({ type: 'session_meta', payload: { cwd: dir } }));
        for (let i = 0; i < 200; i++) {
            const name = join(day, `rollout-2026-11-10T01-00-${String(i).padStart(3, '0')}-x.jsonl`);
            writeFileSync(name, JSON.stringify({ type: 'session_meta', payload: { cwd: '/other' } }));
            utimesSync(name, 1, 1);
        }
        process.env['CODEX_HOME'] = codexHome;
        try {
            expect(readTranscript('codex', 'u', dir)).toBeNull();
        } finally {
            delete process.env['CODEX_HOME'];
        }
    });
});

describe('screen state', () => {
    it('mirrors output and goes quiet once disposed', async () => {
        const screen = createScreenState(40, 5);
        await new Promise<void>((r) => screen.feed('hello', r));
        await new Promise<void>((r) => screen.whenFlushed(r));
        expect(screen.snapshot()).toContain('hello');
        screen.dispose();
        screen.dispose();
        let called = false;
        screen.feed('more', () => (called = true));
        screen.whenFlushed(() => (called = true));
        expect(screen.snapshot()).toBe('');
        await new Promise((r) => setTimeout(r, 50));
        expect(called).toBe(false);
    });
});
