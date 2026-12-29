// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { IPromptOneshotPayload } from '@atlas/shared';
import { setEnvFile } from './env-file.js';
import { promptOneshot } from './oneshot.js';

// A stand-in `claude` on PATH: echoes its argv, stdin and Ollama env as JSON,
// or fails / says nothing / hangs, per FAKE_MODE.
const root = mkdtempSync(join(tmpdir(), 'atlas-runner-oneshot-'));
const bin = join(root, 'bin');
const isWin = process.platform === 'win32';
const saved = { ...process.env };

beforeAll(() => {
    mkdirSync(bin, { recursive: true });
    writeFileSync(
        join(bin, 'fake.mjs'),
        `let input = '';
process.stdin.on('data', (d) => (input += d));
process.stdin.on('end', () => {
    const mode = process.env.FAKE_MODE;
    if (mode === 'fail') { process.stderr.write('bad things\\n'); process.exit(2); }
    if (mode === 'empty') process.exit(0);
    if (mode === 'hang') { setTimeout(() => undefined, 60_000); return; }
    if (mode === 'signal') process.kill(process.pid, 'SIGKILL');
    if (mode === 'leak') {
        // 1000 chars, then the env value with its ✓ (3 bytes) split across two writes.
        const b = Buffer.from('x'.repeat(1000) + ' ' + process.env.LEAK_VALUE + ' tail');
        process.stderr.write(b.subarray(0, 1006));
        setTimeout(() => { process.stderr.write(b.subarray(1006)); process.exit(2); }, 50);
        return;
    }
    process.stdout.write(JSON.stringify({ args: process.argv.slice(2), input, base: process.env.ANTHROPIC_BASE_URL ?? null }));
});
`,
    );
    if (isWin) writeFileSync(join(bin, 'claude.cmd'), '@node "%~dp0fake.mjs" %*\r\n');
    else writeFileSync(join(bin, 'claude'), `#!/bin/sh\nexec node "${join(bin, 'fake.mjs')}" "$@"\n`, { mode: 0o755 });
});
afterEach(() => {
    process.env = { ...saved, PATH: `${bin}${delimiter}${saved['PATH'] ?? ''}` };
    delete process.env['ATLAS_CLAUDE_BINARY'];
});
afterAll(() => {
    process.env = saved;
    rmSync(root, { recursive: true, force: true });
});

const p = (over: Partial<IPromptOneshotPayload> = {}): IPromptOneshotPayload => ({ prompt: 'summarise this', cli: 'claude', model: 'haiku', format: 'text', ...over });
const signal = () => new AbortController().signal;

describe('prompt.oneshot with AI on', () => {
    it('asks claude once with the prompt on stdin', async () => {
        process.env['PATH'] = `${bin}${delimiter}${saved['PATH'] ?? ''}`;
        const res = await promptOneshot(p(), true, signal());
        expect(res.simulated).toBe(false);
        const echoed = JSON.parse('text' in res ? res.text : '{}') as { args: string[]; input: string; base: string | null };
        expect(echoed).toEqual({ args: ['--print', '--model', 'haiku', '--output-format', 'text'], input: 'summarise this', base: null });
    });

    it('adds --verbose for stream-json and points Ollama at its server', async () => {
        process.env['ATLAS_CLAUDE_BINARY'] = join(bin, isWin ? 'claude.cmd' : 'claude');
        const stream = await promptOneshot(p({ format: 'stream-json', cli: 'ollama' }), true, signal());
        const echoed = JSON.parse('text' in stream ? stream.text : '{}') as { args: string[]; base: string };
        expect(echoed.args.at(-1)).toBe('--verbose');
        expect(echoed.base).toBe('http://localhost:11434');
        process.env['ATLAS_OLLAMA_BASE_URL'] = 'http://ollama.local:1';
        const custom = await promptOneshot(p({ cli: 'ollama' }), true, signal());
        expect(JSON.parse('text' in custom ? custom.text : '{}')).toMatchObject({ base: 'http://ollama.local:1' });
    });

    it('rejects on a failed exit, an empty answer and a cancel', async () => {
        process.env['ATLAS_CLAUDE_BINARY'] = join(bin, isWin ? 'claude.cmd' : 'claude');
        process.env['FAKE_MODE'] = 'fail';
        await expect(promptOneshot(p(), true, signal())).rejects.toThrow('claude exited 2: bad things');
        process.env['FAKE_MODE'] = 'empty';
        await expect(promptOneshot(p(), true, signal())).rejects.toThrow(/^claude exited 0$/);
        process.env['FAKE_MODE'] = 'hang';
        const controller = new AbortController();
        const run = promptOneshot(p(), true, controller.signal);
        setTimeout(() => controller.abort(), 300);
        await expect(run).rejects.toThrow(/could not spawn claude: .*abort/i);
    });

    it.skipIf(isWin)('a CLI killed by a signal says it exited without a code', async () => {
        process.env['ATLAS_CLAUDE_BINARY'] = join(bin, 'claude');
        process.env['FAKE_MODE'] = 'signal';
        await expect(promptOneshot(p(), true, signal())).rejects.toThrow(/^claude exited without a code$/);
    });
});

describe('prompt.oneshot with the env file (W11 Task 2, fix round I2)', () => {
    afterEach(() => setEnvFile({ path: '', env: {}, keys: [], warnings: [] }));

    it('the CLI gets the env file; a value in the last 400 chars of stderr is masked, decoded whole across chunks', async () => {
        process.env['ATLAS_CLAUDE_BINARY'] = join(bin, isWin ? 'claude.cmd' : 'claude');
        process.env['FAKE_MODE'] = 'leak';
        setEnvFile({ path: '/p/env', env: { LEAK_VALUE: 'tok-✓-oneshot-12345' }, keys: ['LEAK_VALUE'], warnings: [] });
        const err = await promptOneshot(p(), true, signal()).then(
            () => null,
            (e: Error) => e,
        );
        expect(err?.message.endsWith(' *** tail')).toBe(true);
        expect(err?.message).not.toContain('oneshot-12345');
        expect(err?.message).toMatch(/^claude exited 2: x+ \*\*\* tail$/);
        expect(err?.message.length).toBe('claude exited 2: '.length + 400);
    });
});
