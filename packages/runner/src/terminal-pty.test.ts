// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as Os from 'node:os';
import type { ITerminalJobPayload, RunnerToServer } from '@atlas/shared';

// The PTY seam (node-pty) and the OS release are stubbed here to reach what a
// real Windows 11 PTY cannot show: other platforms, old Windows builds, a PTY
// that will not die, and a spawn failure that is not "not found".

const h = vi.hoisted(() => ({
    release: '10.0.26200',
    spawnError: null as Error | null,
    killThrows: false,
    spawned: [] as Array<{ file: string; args: string[]; data: (d: string) => void; exit: (e: { exitCode: number }) => void }>,
}));

vi.mock('node:os', async (importOriginal) => {
    const real = await importOriginal<typeof Os>();
    return { ...real, release: () => h.release };
});

vi.mock('node-pty', () => ({
    spawn: (file: string, args: string[]) => {
        if (h.spawnError) throw h.spawnError;
        const entry = { file, args, data: (_d: string) => undefined as void, exit: (_e: { exitCode: number }) => undefined as void };
        h.spawned.push(entry);
        return {
            onData: (cb: (d: string) => void) => (entry.data = cb),
            onExit: (cb: (e: { exitCode: number }) => void) => (entry.exit = cb),
            write: () => undefined,
            kill: () => {
                if (h.killThrows) throw new Error('already gone');
            },
        };
    },
}));

const root = mkdtempSync(join(tmpdir(), 'atlas-runner-pty-'));
// The host looks a CLI up on PATH before spawning; these stand in for it.
const bin = join(root, 'bin');
mkdirSync(bin);
for (const f of ['claude', 'copilot', 'claude.cmd', 'claude.exe']) writeFileSync(join(bin, f), '');
const realPlatform = process.platform;
const saved = { ...process.env };

beforeEach(() => {
    process.env['PATH'] = bin;
});
afterEach(() => {
    Object.defineProperty(process, 'platform', { value: realPlatform });
    process.env = { ...saved };
    h.spawnError = null;
    h.killThrows = false;
    h.spawned.length = 0;
    vi.resetModules();
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

async function load(platform: NodeJS.Platform, release: string) {
    Object.defineProperty(process, 'platform', { value: platform });
    h.release = release;
    vi.resetModules();
    const { createTerminalHost } = await import('./terminal.js');
    const sent: RunnerToServer[] = [];
    const host = createTerminalHost({ workspace: root, proxyUrl: 'http://127.0.0.1:1', allowToken: () => undefined, revokeToken: () => undefined, send: (m) => sent.push(m) });
    return { host, sent };
}

const payload = (cli: 'claude' | 'copilot', id = 's-1'): Extract<ITerminalJobPayload, { action: 'start' | 'resume' }> => ({
        action: 'start',
        session_id: id,
        cli,
        model: 'm',
        cli_session_id: 'c',
        checkout: null,
        folder: root,
        bundle: {},
        setup: [],
        redact: [],
        initial_prompt: null,
        session_token: 't',
        idle_ms: 1000,
    });

const ptyInfo = (sent: RunnerToServer[]) => {
    const frame = sent.find((m): m is Extract<RunnerToServer, { type: 'pty.data' }> => m.type === 'pty.data' && m.text === true);
    return frame ? (JSON.parse(frame.data) as { cmd: string; windowsPty?: unknown }) : null;
};

describe('terminal host idle detection', () => {
    it('reports idle only after output and a quiet stretch, sends an empty screen as no snapshot, and tolerates a double exit', async () => {
        const { host, sent } = await load('linux', '6.8.0');
        await host.run({ ...payload('claude', 'quiet'), idle_ms: 10 });
        await host.run({ ...payload('claude', 'busy'), idle_ms: 600_000 });
        await host.run({ ...payload('claude', 'chatty'), idle_ms: 10 });
        host.attach('quiet', 'v');
        h.spawned[1]?.data('working');
        h.spawned[2]?.data('done');
        await new Promise((r) => setTimeout(r, 5_600));
        const idle = sent.filter((m) => m.type === 'session.status' && m.status === 'idle').map((m) => (m as { session_id: string }).session_id);
        expect(idle).toEqual(['chatty']);
        // The quiet session's screen was empty: only the ptyInfo frame went to its viewer.
        expect(sent.filter((m) => m.type === 'pty.data' && m.session_id === 'quiet')).toHaveLength(1);

        h.spawned[0]?.exit({ exitCode: 0 });
        h.spawned[0]?.exit({ exitCode: 0 });
        expect(sent.filter((m) => m.type === 'session.status' && m.status === 'exited')).toHaveLength(2);
        host.killAll();
    }, 15_000);
});

describe('terminal host on other platforms', () => {
    it('spawns the CLI directly off Windows and reports no windowsPty', async () => {
        delete process.env['ATLAS_CLAUDE_BINARY'];
        delete process.env['ATLAS_COPILOT_BINARY'];
        const { host, sent } = await load('linux', '6.8.0');
        await host.run(payload('claude'));
        await host.run(payload('copilot', 's-2'));
        expect(h.spawned.map((s) => s.file)).toEqual(['claude', 'copilot']);
        host.attach('s-1', 'v');
        expect(ptyInfo(sent)).toEqual({ cmd: 'ptyInfo' });
    });

    it('wraps a bare CLI name in cmd.exe on Windows and picks winpty on old builds', async () => {
        delete process.env['ATLAS_CLAUDE_BINARY'];
        const old = await load('win32', '10.0.17134');
        await old.host.run(payload('claude'));
        expect(h.spawned[0]?.file).toBe('cmd.exe');
        expect(h.spawned[0]?.args).toMatch(/^\/d \/v:off \/s \/c "claude --session-id c /);
        old.host.attach('s-1', 'v');
        expect(ptyInfo(old.sent)).toEqual({ cmd: 'ptyInfo', windowsPty: { backend: 'winpty', buildNumber: 17134 } });

        const odd = await load('win32', 'unknown');
        process.env['ATLAS_CLAUDE_BINARY'] = join(bin, 'claude.exe');
        await odd.host.run(payload('claude'));
        expect(h.spawned.at(-1)?.file).toBe(join(bin, 'claude.exe'));
        odd.host.attach('s-1', 'v');
        expect(ptyInfo(odd.sent)).toEqual({ cmd: 'ptyInfo', windowsPty: { backend: 'winpty' } });
    });

    it('refuses a bare CLI name that is on no PATH entry, without spawning', async () => {
        delete process.env['ATLAS_COPILOT_BINARY'];
        process.env['PATH'] = `${join(root, 'nowhere')}${delimiter}${delimiter}`;
        const { host } = await load('linux', '6.8.0');
        await expect(host.run(payload('copilot'))).rejects.toThrow('copilot CLI not on PATH');
        expect(h.spawned).toHaveLength(0);
    });

    it('finds a bare CLI through PATHEXT on Windows', async () => {
        delete process.env['ATLAS_CLAUDE_BINARY'];
        process.env['PATHEXT'] = '.COM;.cmd';
        const { host } = await load('win32', '10.0.26200');
        await host.run(payload('claude'));
        expect(h.spawned[0]?.args).toMatch(/^\/d \/v:off \/s \/c "claude /);
    });

    it('quotes a cmd metacharacter in a Windows terminal argument instead of running a second command', async () => {
        delete process.env['ATLAS_CLAUDE_BINARY'];
        const { host } = await load('win32', '10.0.26200');
        await host.run({ ...payload('claude'), model: 'sonnet&calc' });
        expect(h.spawned[0]?.args).toContain('--model "sonnet&calc"');
        await expect(host.run({ ...payload('claude', 's-2'), model: '%COMSPEC%' })).rejects.toThrow(/Refusing a Windows command argument/);
    });

    it('reports a spawn failure that is not a missing binary, and survives a PTY that will not die', async () => {
        const { host } = await load('linux', '6.8.0');
        h.spawnError = new Error('out of handles');
        await expect(host.run(payload('copilot'))).rejects.toThrow('PTY spawn failed: out of handles');
        h.spawnError = null;

        await host.run(payload('claude'));
        h.killThrows = true;
        host.killAll();
        // kill gives the CLI 3 s to flush its transcript, then reads it anyway.
        expect(await host.run({ action: 'kill', session_id: 's-1', cli: 'claude', cli_session_id: null, cwd: null })).toEqual({ transcript: null });
    });
});

describe.skipIf(realPlatform === 'win32')('restoreSpawnHelper', () => {
    it('makes the helper npm unpacked without its execute bit executable', async () => {
        const { restoreSpawnHelper } = await import('./terminal.js');
        const dir = join(root, 'node-pty');
        const helper = join(dir, 'prebuilds', `${process.platform}-${process.arch}`, 'spawn-helper');
        expect(() => restoreSpawnHelper(dir)).not.toThrow(); // no prebuild (Linux): nothing to do
        mkdirSync(join(helper, '..'), { recursive: true });
        writeFileSync(helper, '', { mode: 0o644 });
        restoreSpawnHelper(dir);
        expect(statSync(helper).mode & 0o777).toBe(0o755);
    });
});
