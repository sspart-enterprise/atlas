// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as EnvFile from './env-file.js';

// The mask list is module state and add-only for the life of the process, so each test gets a fresh module.
let m: typeof EnvFile;
beforeEach(async () => {
    vi.resetModules();
    m = await import('./env-file.js');
});

const root = mkdtempSync(join(tmpdir(), 'atlas-env-file-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
let n = 0;
/** Writes an env file at 0600 and reads it back. */
function fileWith(text: string) {
    const p = join(root, `env-${n++}`);
    writeFileSync(p, text, { mode: 0o600 });
    chmodSync(p, 0o600);
    return m.readEnvFile(p);
}
const use = (env: Record<string, string>) => m.setEnvFile({ path: '/p/env', env, keys: Object.keys(env).sort(), warnings: [] });
const posix = process.platform !== 'win32';

describe('readEnvFile (W11 Task 2)', () => {
    it('parses KEY=VALUE, export, comments, quotes; the last key wins; keys sorted', () => {
        const f = fileWith(['# a comment', '', 'ZED=1', 'export JAVA_HOME = /usr/lib/jvm/temurin-21', 'A="double quoted value"', "B='single'", 'C="unclosed', 'ZED=2', 'EMPTY='].join('\r\n'));
        expect(f.env).toEqual({ ZED: '2', JAVA_HOME: '/usr/lib/jvm/temurin-21', A: 'double quoted value', B: 'single', C: '"unclosed', EMPTY: '' });
        expect(f.keys).toEqual(['A', 'B', 'C', 'EMPTY', 'JAVA_HOME', 'ZED']);
    });

    it('warns with the line number for a line with no = and for a bad key name', () => {
        const f = fileWith('GOOD=abcdefgh\nno equals here\n1BAD=x\n');
        expect(f.env).toEqual({ GOOD: 'abcdefgh' });
        expect(f.warnings).toEqual(['env file line 2 ignored: no "="', 'env file line 3 ignored: "1BAD" is not a valid name']);
    });

    it('M3) a UTF-8 BOM before the first key is dropped', () => {
        expect(fileWith('\uFEFFFIRST=abcdefgh\n').env).toEqual({ FIRST: 'abcdefgh' });
    });

    it('a missing file is empty', () => {
        expect(m.readEnvFile(join(root, 'nope'))).toEqual({ path: join(root, 'nope'), env: {}, keys: [], warnings: [] });
    });

    it.skipIf(!posix)('a file others can read refuses with the chmod command', () => {
        const p = join(root, 'open-env');
        writeFileSync(p, 'A=b\n');
        chmodSync(p, 0o644);
        expect(() => m.readEnvFile(p)).toThrow(`${p} is readable by other users. Run: chmod 600 ${p}`);
    });

    it('M7) a 4–7 char value is masked under a secret-looking key; others only warn by name', () => {
        const secret = ['GH_TOKEN', 'DB_PASS', 'API_KEY', 'NPM_AUTH_TOKEN', 'MY_PAT', 'SIM_PIN', 'X_PWD', 'AWS_SECRET_ACCESS_KEY', 'PIN', 'DB_PWD', 'GH_PAT'];
        const plain = ['PATH', 'CLASSPATH', 'NODE_PATH', 'GOPATH', 'BYPASS', 'KEYBOARD', 'SPINNER'];
        const f = fileWith([...secret.map((k, i) => `${k}=s${i}xyz`), ...plain.map((k, i) => `${k}=p${i}xyz`), 'TINY=abc', 'BLANK='].join('\n'));
        expect(f.warnings.sort()).toEqual([...plain, 'TINY'].map((k) => `env file: ${k} is short and will not be masked`).sort());
        m.setEnvFile(f);
        const text = [...secret.map((_, i) => `s${i}xyz`), ...plain.map((_, i) => `p${i}xyz`)].join(' ');
        expect(m.maskEnvText(text)).toBe([...secret.map(() => '***'), ...plain.map((_, i) => `p${i}xyz`)].join(' '));
        // M2: the examples the review named.
        expect(m.maskEnvText('pin s8xyz pw s9xyz pat s10xyz')).toBe('pin *** pw *** pat ***');
    });
});

describe('masking (W11 Task 2)', () => {
    it('nothing to mask: every helper returns its input as is', () => {
        const obj = { output: 'abcdefgh' };
        expect(m.maskEnvText('abcdefgh')).toBe('abcdefgh');
        expect(m.maskEnvValues(obj)).toBe(obj);
        expect(m.maskJobResult(obj)).toBe(obj);
        expect(m.longestMaskedValue()).toBe(0);
        expect(m.envFile()).toEqual({ path: '', env: {}, keys: [], warnings: [] });
        // A file with only short values still masks nothing.
        m.setEnvFile({ path: '/p/env', env: { SHORT: 'abc' }, keys: ['SHORT'], warnings: [] });
        expect(m.longestMaskedValue()).toBe(0);
        expect(m.maskEnvText('abc')).toBe('abc');
    });

    it('maskEnvValues masks 8+ chars deeply and leaves short values and non-strings', () => {
        use({ TOKEN_A: 'abcdefgh12', SHORT: 'abc' });
        expect(m.maskEnvValues({ a: ['x abcdefgh12 y', { b: 'abcdefgh12' }], n: 3, f: false, z: null, s: 'abc' })).toEqual({ a: ['x *** y', { b: '***' }], n: 3, f: false, z: null, s: 'abc' });
        expect(m.envFile().keys).toEqual(['SHORT', 'TOKEN_A']);
    });

    it('JSON-escaped and URL-encoded forms are masked too', () => {
        use({ JAVA_HOME: 'C:\\Program Files\\Java', PROXY: 'http://u:p@w0rd@proxy:3128' });
        expect(m.maskEnvText('"cwd": "C:\\\\Program Files\\\\Java"')).toBe('"cwd": "***"');
        expect(m.maskEnvText('path=C:\\Program Files\\Java')).toBe('path=***');
        expect(m.maskEnvText(`x=${encodeURIComponent('http://u:p@w0rd@proxy:3128')}`)).toBe('x=***');
        expect(m.longestMaskedValue()).toBe(encodeURIComponent('http://u:p@w0rd@proxy:3128').length);
    });

    it('I1) the mask list is add-only: a rotated or removed value stays masked', () => {
        use({ TOKEN: 'old-value-123' });
        use({ TOKEN: 'new-value-456' });
        expect(m.maskEnvText('old-value-123 new-value-456')).toBe('*** ***');
        use({});
        expect(m.maskEnvText('old-value-123 new-value-456')).toBe('*** ***');
        expect(m.envFile().env).toEqual({});
    });

    it('withJobEnv: base, then the env file, then Atlas variables win', () => {
        use({ FOO: 'bar', ATLAS_API_URL: 'http://evil', PATH: '/env/bin' });
        expect(m.withJobEnv({ PATH: '/usr/bin', HOME: '/h' }, { ATLAS_API_URL: 'http://atlas' })).toEqual({ PATH: '/env/bin', HOME: '/h', FOO: 'bar', ATLAS_API_URL: 'http://atlas' });
        expect(m.withJobEnv({ HOME: '/h' })).toEqual({ HOME: '/h', FOO: 'bar', ATLAS_API_URL: 'http://evil', PATH: '/env/bin' });
    });

    it('multi-line text is masked per line; a PEM body has each 8+ line masked', () => {
        // An env file value is one line, so a PEM line is its own value; the short last line `AB==` is not masked here.
        use({ L1: 'MIIBOgIBAAJBAKj34GkxFhD9' });
        expect(m.maskEnvText('-----BEGIN-----\nMIIBOgIBAAJBAKj34GkxFhD9\nAB==\n-----END-----')).toBe('-----BEGIN-----\n***\nAB==\n-----END-----');
    });
});

describe('JSON-aware line masking (W11 fix round I3, final fix wave M1)', () => {
    beforeEach(() => use({ X_KEY: 'false', TTL_KEY: '3600', SECRET: 'sk-live-abcdef', ESC_KEY: 'pa"ss\\word', NUM_TOKEN: '12345678' }));

    it('numbers and booleans are never touched, even when they equal an env value', () => {
        const line = '{"type":"result","is_error":false,"duration_ms":36001}';
        expect(m.maskEnvText(line)).toBe(line);
    });

    it('a secret inside a JSON string is masked in place; spacing, numbers, literals and key order kept', () => {
        const line = '  {"b": "tok sk-live-abcdef end",  "a": 0.120, "f": false, "n": null}\r';
        expect(m.maskEnvText(line)).toBe('  {"b": "tok *** end",  "a": 0.120, "f": false, "n": null}\r');
        expect(m.maskEnvText('["sk-live-abcdef", 1]')).toBe('["***", 1]');
    });

    it('a JSON line with no secret is returned byte-identical (never re-serialised)', () => {
        const line = '{ "a" : 1.50 ,"b":"x" }';
        expect(m.maskEnvText(line)).toBe(line);
    });

    it('a secret printed as a bare JSON number stays visible (documented gap, ADR 0049)', () => {
        expect(m.maskEnvText('{"n":12345678}')).toBe('{"n":12345678}');
    });

    it('a token whose in-place cut would break an escape is re-encoded, and the line still parses', () => {
        // A value ending in `\` matches the raw token text `abcdefg\"`, eating the escape's backslash;
        // cut in place the line would not parse, so the token is decoded, masked and re-encoded.
        use({ TAIL: 'abcdefg\\' });
        const line = JSON.stringify({ p: 'abcdefg"', q: 'abcdefg\\ and abcdefg"' });
        const out = m.maskEnvText(line);
        expect(JSON.parse(out)).toEqual({ p: 'abcdefg"', q: '*** and abcdefg"' });
        // An escaped value (a quote and a backslash inside) is masked through its JSON-escaped form.
        expect(m.maskEnvText(JSON.stringify({ p: 'pa"ss\\word' }))).toBe('{"p":"***"}');
    });

    it('a line that starts with { but is not JSON is masked as text; plain text too', () => {
        expect(m.maskEnvText('{not json sk-live-abcdef')).toBe('{not json ***');
        expect(m.maskEnvText('plain sk-live-abcdef')).toBe('plain ***');
    });

    it('a JSONL transcript is masked per line', () => {
        const jsonl = ['{"a":"sk-live-abcdef"}', '{"b":1}', 'sk-live-abcdef'].join('\n');
        expect(m.maskEnvText(jsonl)).toBe(['{"a":"***"}', '{"b":1}', '***'].join('\n'));
    });
});

describe('maskJobResult (W11 Task 2, M1)', () => {
    it('masks text keys only, at any depth; structural keys are sent as they are', () => {
        use({ JAVA_HOME: '/opt/java/home' });
        const result = {
            path: '/opt/java/home',
            base_sha: '/opt/java/home',
            cwd: '/opt/java/home',
            output: 'ran /opt/java/home/bin/java',
            steps: [{ stderr: 'in /opt/java/home', n: 1 }],
            nested: { message: '/opt/java/home', other: '/opt/java/home' },
            diff: ' {"cfg": "/opt/java/home/bin"}',
            nothing: null,
        };
        expect(m.maskJobResult(result)).toEqual({
            path: '/opt/java/home',
            base_sha: '/opt/java/home',
            cwd: '/opt/java/home',
            output: 'ran ***/bin/java',
            steps: [{ stderr: 'in ***', n: 1 }],
            nested: { message: '***', other: '/opt/java/home' },
            diff: ' {"cfg": "***/bin"}',
            nothing: null,
        });
    });
});

describe('lineBuffer (W11 Task 2, F11)', () => {
    it('splits lines across chunks, drops a trailing \\r, and flushes the rest on end', () => {
        const lines: string[] = [];
        const b = m.lineBuffer((l) => lines.push(l), (s) => s, () => 0);
        b.push('one\r\ntw');
        b.push('o\nthree');
        b.end();
        b.end();
        expect(lines).toEqual(['one', 'two', 'three']);
    });

    it('a line past the limit is flushed early, masked, keeping a tail so a value cut at the flush point is still masked', () => {
        use({ TOKEN: 'secret-value-1234' });
        const lines: string[] = [];
        // Like every caller, each emitted line is masked again on its way out.
        const b = m.lineBuffer((l) => lines.push(m.maskEnvText(l)), m.maskEnvText, m.longestMaskedValue, 20);
        b.push(`${'x'.repeat(15)}secret-va`);
        b.push('lue-1234 done\n');
        const joined = lines.join('');
        expect(joined).toBe(`${'x'.repeat(15)}*** done`);
        expect(lines.length).toBeGreaterThan(1);
        expect(lines.some((l) => l.includes('secret-va'))).toBe(false);
    });

    it('a keep of 0 flushes the whole over-long buffer', () => {
        const lines: string[] = [];
        const b = m.lineBuffer((l) => lines.push(l), (s) => s.toUpperCase(), () => 0, 4);
        b.push('abcdef');
        expect(lines).toEqual(['ABCDEF']);
        b.end();
        expect(lines).toEqual(['ABCDEF']);
    });

    it('UTF-8 split across chunks stays whole once the stream is decoded', async () => {
        const { PassThrough } = await import('node:stream');
        use({ TOKEN: 'café-secret-✓' });
        const s = new PassThrough();
        s.setEncoding('utf8');
        const lines: string[] = [];
        const b = m.lineBuffer((l) => lines.push(m.maskEnvText(l)), m.maskEnvText, m.longestMaskedValue);
        s.on('data', (c: string) => b.push(c));
        const bytes = Buffer.from('x café-secret-✓ y\n');
        s.write(bytes.subarray(0, 4)); // cuts é in two
        s.write(bytes.subarray(4, 16)); // cuts ✓ in two
        s.end(bytes.subarray(16));
        await new Promise((r) => s.on('end', r));
        expect(lines).toEqual(['x *** y']);
    });
});
