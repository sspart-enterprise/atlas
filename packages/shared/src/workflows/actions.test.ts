// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { describe, expect, it } from 'vitest';
import {
    buildHttpRequest,
    extractFromFiles,
    extractValue,
    httpErrorResult,
    httpResult,
    httpTimeoutS,
    interpretHttpResponse,
    isSafeRepoGlob,
    isSkippedExtractDir,
    leavesRoot,
    missingValuesResult,
    MAX_HTTP_BODY_BYTES,
    readCappedBody,
    type ExtractFileRead,
} from './actions.js';

describe('extractValue', () => {
    it('regex returns the first capture group of the first match, or the whole match with no group', () => {
        expect(extractValue('<P Version="1.2" Version="3">', 'regex', 'Version="([^"]+)"')).toBe('1.2');
        expect(extractValue('abc123', 'regex', '[0-9]+')).toBe('123');
        expect(extractValue('abc', 'regex', '(x)?b')).toBe('b');
        expect(extractValue('abc', 'regex', 'zzz')).toBeNull();
        expect(extractValue('abc', 'regex', '(')).toBeNull();
    });
    it('json follows a dot-path through objects and arrays', () => {
        const json = JSON.stringify({ sdk: { version: '8.0.100', n: 4, ok: true, list: [{ v: 'a' }], nil: null, obj: { a: 1 } } });
        expect(extractValue(json, 'json', 'sdk.version')).toBe('8.0.100');
        expect(extractValue(json, 'json', 'sdk.n')).toBe('4');
        expect(extractValue(json, 'json', 'sdk.ok')).toBe('true');
        expect(extractValue(json, 'json', 'sdk.list.0.v')).toBe('a');
        expect(extractValue(json, 'json', 'sdk.obj')).toBe('{"a":1}');
        expect(extractValue(json, 'json', 'sdk.nil')).toBeNull();
        expect(extractValue(json, 'json', 'sdk.nope.deeper')).toBeNull();
        expect(extractValue(json, 'json', 'sdk.version.length.x')).toBeNull();
        expect(extractValue(json, 'json', '__proto__.x')).toBeNull();
        expect(extractValue('not json', 'json', 'a')).toBeNull();
    });
    it('xml returns the trimmed text of the first element with that tag name', () => {
        const xml = '<Project><PropertyGroup><TargetFramework> net8.0 </TargetFramework><TargetFramework>x</TargetFramework></PropertyGroup></Project>';
        expect(extractValue(xml, 'xml', 'TargetFramework')).toBe('net8.0');
        expect(extractValue('<a:b x="1">t</a:b>', 'xml', 'a:b')).toBe('t');
        expect(extractValue('<TargetFramework/>', 'xml', 'TargetFramework')).toBeNull();
        expect(extractValue(xml, 'xml', 'Missing')).toBeNull();
        expect(extractValue(xml, 'xml', '.*')).toBeNull();
    });
    it('cuts a long value to 4096 characters', () => {
        expect(extractValue('x'.repeat(5000), 'regex', 'x+')).toHaveLength(4096);
    });
});

describe('buildHttpRequest', () => {
    it('renders vars and secrets into url, headers and body', () => {
        const r = buildHttpRequest(
            { method: 'POST', url: 'https://h/{{id}}', headers: { Authorization: 'Bearer {{secret:TOK}}' }, body: '{"v":"{{v}}"}' },
            { id: '7', v: 'x' },
            { TOK: 's3' },
        );
        expect(r).toEqual({ url: 'https://h/7', method: 'POST', headers: { Authorization: 'Bearer s3' }, body: '{"v":"x"}', missing: [] });
    });
    it('omits headers and body when the step has none and lists unknown vars and secrets', () => {
        const r = buildHttpRequest({ method: 'GET', url: 'https://h/{{a}}', headers: { t: '{{secret:NOPE}}' } }, {}, {});
        expect(r).toEqual({ url: 'https://h/', method: 'GET', headers: { t: '' }, missing: ['secret:NOPE', 'a'] });
        expect('body' in buildHttpRequest({ method: 'GET', url: 'https://h' }, {}, {})).toBe(false);
        expect(buildHttpRequest({ method: 'GET', url: 'https://h/{{a}}/{{a}}', body: '{{secret:N}}{{secret:N}}' }, {}, {}).missing).toEqual(['a', 'secret:N']);
    });
    it('never puts a secret in the URL, even one that exists', () => {
        const r = buildHttpRequest({ method: 'GET', url: 'https://h/?t={{secret:TOK}}' }, {}, { TOK: 's3' });
        expect(r.url).toBe('https://h/?t=');
        expect(r.missing).toEqual(['secret:TOK in the URL']);
    });

    it('names a value missing in two places once', () => {
        expect(buildHttpRequest({ method: 'GET', url: 'https://h/{{a}}', headers: { t: '{{a}}' } }, {}, {}).missing).toEqual(['a']);
    });

    it('reports a value missing from a JSON body', () => {
        const r = buildHttpRequest({ method: 'POST', url: 'https://h/', headers: { 'Content-Type': 'application/json' }, body: '{"v":"{{gone}}","s":"{{secret:NOPE}}"}' }, {}, {});
        expect(r.missing).toEqual(['gone', 'secret:NOPE']);
    });
    it('percent-encodes var values in the URL only; headers and body stay raw', () => {
        const r = buildHttpRequest(
            { method: 'POST', url: 'https://h/{{p}}?q={{q}}', headers: { X: '{{q}}' }, body: '{{q}}' },
            { p: 'a/b c', q: 'x&y=1#z' },
            {},
        );
        expect(r.url).toBe('https://h/a%2Fb%20c?q=x%26y%3D1%23z');
        expect(r.headers).toEqual({ X: 'x&y=1#z' });
        expect(r.body).toBe('x&y=1#z');
        // A lone surrogate cannot be encoded: it becomes U+FFFD rather than throwing.
        expect(buildHttpRequest({ method: 'GET', url: 'https://h/{{v}}' }, { v: 'a\uD800b' }, {}).url).toBe('https://h/a%EF%BF%BDb');
    });
    it('never expands a secret reference that came from a variable value', () => {
        const r = buildHttpRequest({ method: 'GET', url: 'https://h/{{a}}', body: '{{a}}' }, { a: '{{secret:TOK}}' }, { TOK: 's3' });
        expect(r.url).toBe('https://h/%7B%7Bsecret%3ATOK%7D%7D');
        expect(r.body).toBe('{{secret:TOK}}');
    });
    it('JSON-escapes a value that fills a string in a JSON body, so it can never close the string', () => {
        const r = buildHttpRequest(
            { method: 'POST', url: 'https://h', body: '{"title":"{{t}}","auth":"{{secret:TOK}}"}' },
            { t: 'a "quoted"\\ line\nnext', },
            { TOK: 'p"w' },
        );
        expect(JSON.parse(r.body as string)).toEqual({ title: 'a "quoted"\\ line\nnext', auth: 'p"w' });
    });
    it('keeps a value outside a JSON string raw, so a number or an object can still be spliced in', () => {
        const r = buildHttpRequest({ method: 'POST', url: 'https://h', body: '{"n":{{n}},"o":{{o}},"s":"x{{n}}"}' }, { n: '5', o: '{"a":"b"}' }, {});
        expect(JSON.parse(r.body as string)).toEqual({ n: 5, o: { a: 'b' }, s: 'x5' });
    });
    it('tracks escaped quotes in the template when deciding what is inside a string', () => {
        const r = buildHttpRequest({ method: 'POST', url: 'https://h', body: '{"a":"say \\"{{q}}\\"","b":{{n}}}' }, { q: 'hi"', n: '1' }, {});
        expect(JSON.parse(r.body as string)).toEqual({ a: 'say "hi""', b: 1 });
    });
    it('treats a body as JSON by its Content-Type header, and leaves a non-JSON body raw', () => {
        const json = buildHttpRequest(
            { method: 'POST', url: 'https://h', headers: { 'content-type': 'application/vnd.api+json' }, body: ' ["{{q}}"]' },
            { q: 'a"b' },
            {},
        );
        expect(JSON.parse(json.body as string)).toEqual(['a"b']);
        const form = buildHttpRequest(
            { method: 'POST', url: 'https://h', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: '{"q":"{{q}}"}' },
            { q: 'a"b' },
            {},
        );
        expect(form.body).toBe('{"q":"a"b"}');
        expect(buildHttpRequest({ method: 'POST', url: 'https://h', body: 'say "{{q}}"' }, { q: 'a"b' }, {}).body).toBe('say "a"b"');
    });
});

describe('interpretHttpResponse', () => {
    const spec = { method: 'GET', url: 'https://h' } as const;
    it('passes on 2xx with status, body and picked values', () => {
        const r = interpretHttpResponse(
            { ...spec, pick: { ver: 'version.name', n: 'n', gone: 'no.where' } },
            200,
            '{"version":{"name":"10"},"n":5}',
        );
        expect(r).toEqual({ kind: 'pass', vars: { status: '200', body: '{"version":{"name":"10"},"n":5}', ver: '10', n: '5' } });
    });
    it('fails on a non-2xx status unless route_on_status is false', () => {
        expect(interpretHttpResponse(spec, 500, 'oops').kind).toBe('fail');
        expect(interpretHttpResponse(spec, 199, '').kind).toBe('fail');
        expect(interpretHttpResponse(spec, 300, '').kind).toBe('fail');
        expect(interpretHttpResponse({ ...spec, route_on_status: false }, 500, 'oops')).toEqual({ kind: 'pass', vars: { status: '500', body: 'oops' } });
        expect(interpretHttpResponse({ ...spec, route_on_status: true }, 404, '').kind).toBe('fail');
    });
    it('truncates the body to 4096 characters and skips picks on a non-JSON body', () => {
        const r = interpretHttpResponse({ ...spec, pick: { a: 'a' } }, 200, 'y'.repeat(5000));
        expect(r.vars['body']).toHaveLength(4096);
        expect('a' in r.vars).toBe(false);
    });
});

describe('httpTimeoutS', () => {
    it('defaults to 30 and clamps to 1-300', () => {
        expect(httpTimeoutS({})).toBe(30);
        expect(httpTimeoutS({ timeout_s: 45 })).toBe(45);
        expect(httpTimeoutS({ timeout_s: 0 })).toBe(1);
        expect(httpTimeoutS({ timeout_s: -5 })).toBe(1);
        expect(httpTimeoutS({ timeout_s: 9999 })).toBe(300);
        expect(httpTimeoutS({ timeout_s: 2.9 })).toBe(2);
        expect(httpTimeoutS({ timeout_s: Number.NaN })).toBe(30);
    });
});

describe('missingValuesResult and httpErrorResult', () => {
    it('names the missing values', () => {
        expect(missingValuesResult(['a', 'secret:B'])).toEqual({ kind: 'unavailable', reason: 'no value for `a`, `secret:B`' });
    });
    it('reports only the kind of a fetch error', () => {
        expect(httpErrorResult({ name: 'TimeoutError' }, 7)).toEqual({ kind: 'unavailable', reason: 'the request timed out after 7s' });
        expect(httpErrorResult({ name: 'AbortError' }, 7)).toEqual({ kind: 'unavailable', reason: 'the step was stopped' });
        expect(httpErrorResult({ name: 'TypeError', cause: { code: 'ECONNREFUSED' } }, 7)).toEqual({ kind: 'unavailable', reason: 'the request could not be made (ECONNREFUSED)' });
        expect(httpErrorResult({ name: 'TypeError' }, 7)).toEqual({ kind: 'unavailable', reason: 'the request could not be made (TypeError)' });
        expect(httpErrorResult({}, 7)).toEqual({ kind: 'unavailable', reason: 'the request could not be made (error)' });
        expect(httpErrorResult(null, 7)).toEqual({ kind: 'unavailable', reason: 'the request could not be made (error)' });
    });
});

describe('httpResult', () => {
    const spec = { method: 'GET', url: 'https://h/{{x}}' } as const;
    it('summarises the step with the URL as written, not as sent', () => {
        expect(httpResult(spec, 200, { text: 'ok', truncated: false })).toEqual({ kind: 'pass', vars: { status: '200', body: 'ok' }, summary: 'GET https://h/{{x}} returned 200' });
    });
    it('keeps the start of a body over the cap, and fails a step that picks from it', () => {
        const big = `{"a":"${'z'.repeat(5000)}`;
        expect(httpResult(spec, 200, { text: big, truncated: true })).toEqual({ kind: 'pass', vars: { status: '200', body: big.slice(0, 4096) }, summary: 'GET https://h/{{x}} returned 200' });
        expect(httpResult({ ...spec, pick: { a: 'a' } }, 200, { text: big, truncated: true })).toEqual({
            kind: 'fail',
            vars: { status: '200', body: big.slice(0, 4096) },
            summary: 'GET https://h/{{x}} returned 200; the body is over 1 MiB, so nothing was picked from it',
        });
        expect(httpResult({ ...spec, pick: {} }, 500, { text: 'x', truncated: true }).kind).toBe('fail');
    });
});

describe('extractFromFiles', () => {
    const spec = { file: '**/*.txt', mode: 'regex' as const, pattern: 'v=(\\d+)', var: 'v' };
    const reader = (files: Record<string, ExtractFileRead>) => async (f: string) => files[f] as ExtractFileRead;
    const summaryOf = (r: Awaited<ReturnType<typeof extractFromFiles>>) => ('summary' in r ? r.summary : r.reason);
    it('reads files in sorted order and takes the first match', async () => {
        const r = await extractFromFiles(spec, ['b.txt', 'a.txt'], reader({ 'a.txt': { content: 'v=1' }, 'b.txt': { content: 'v=2' } }));
        expect(r).toEqual({ kind: 'pass', vars: { v: '1' }, summary: 'v = 1 (from a.txt)' });
    });
    it('says no file matched', async () => {
        expect(await extractFromFiles(spec, [], reader({}))).toEqual({ kind: 'fail', vars: {}, summary: 'no file matches **/*.txt' });
    });
    it('says a lone file was skipped for its size, not that it had no match', async () => {
        expect(await extractFromFiles(spec, ['a.txt'], reader({ 'a.txt': { skipped: 'too_large' } }))).toEqual({ kind: 'fail', vars: {}, summary: 'skipped 1 file over 1 MiB' });
        expect(summaryOf(await extractFromFiles(spec, ['a.txt', 'b.txt'], reader({ 'a.txt': { skipped: 'too_large' }, 'b.txt': { skipped: 'too_large' } })))).toBe('skipped 2 files over 1 MiB');
    });
    it('counts the files read apart from the ones skipped', async () => {
        const r = await extractFromFiles(spec, ['a.txt', 'b.txt', 'c.txt'], reader({ 'a.txt': { skipped: 'too_large' }, 'b.txt': { content: 'none' }, 'c.txt': { skipped: 'unreadable' } }));
        expect(r).toEqual({ kind: 'fail', vars: {}, summary: 'no regex match for v=(\\d+) in 2 files; skipped 1 file over 1 MiB' });
        expect(summaryOf(await extractFromFiles(spec, ['b.txt'], reader({ 'b.txt': { content: 'none' } })))).toBe('no regex match for v=(\\d+) in 1 file');
    });
    it('stops between files once aborted', async () => {
        let n = 0;
        const r = await extractFromFiles(spec, ['a.txt', 'b.txt'], async () => ({ content: 'x' }), () => n++ > 0);
        expect(r).toEqual({ kind: 'unavailable', reason: 'the step was stopped' });
    });
});

describe('isSkippedExtractDir', () => {
    it('matches node_modules and .git by name or Dirent', () => {
        expect(isSkippedExtractDir('node_modules')).toBe(true);
        expect(isSkippedExtractDir({ name: '.git' })).toBe(true);
        expect(isSkippedExtractDir({ name: 'src' })).toBe(false);
        expect(isSkippedExtractDir({})).toBe(false);
        expect(isSkippedExtractDir(null)).toBe(false);
    });
});

describe('leavesRoot', () => {
    it('is true for .. and paths under it, and absolute paths', () => {
        for (const r of ['..', '../x', '..\\x', '/etc', '\\x', 'C:\\x']) expect(leavesRoot(r)).toBe(true);
    });
    it('keeps a file named ..foo inside', () => {
        for (const r of ['..foo', '..foo/bar', 'a/..b', '', 'x']) expect(leavesRoot(r)).toBe(false);
    });
});

describe('isSafeRepoGlob', () => {
    it('rejects brace expansions that reach a parent directory', () => {
        for (const f of ['{..,x}/secret', 'a/{x,..}/b', '{.,x}./secret', '{a..c}/x', '{+../}/x', 'a/{{.,b}.,c}/d', '{x,{..,y}}', 'a{/x,/../y}', 'x/{a/{..,b}', 'x/{a/{.,b}./c']) {
            expect(isSafeRepoGlob(f), f).toBe(false);
        }
    });
    it('accepts ordinary brace globs', () => {
        for (const f of ['**/*.{csproj,fsproj}', 'src/{a,b}/c.json', '{x}', 'x/{a,b', 'a}b', 'x/{a,b/{c']) expect(isSafeRepoGlob(f), f).toBe(true);
    });
    it('refuses a brace glob that expands too far', () => {
        expect(isSafeRepoGlob('{a,b}{a,b}{a,b}{a,b}{a,b}{a,b}{a,b}{a,b}{a,b}')).toBe(false);
        expect(isSafeRepoGlob('{a,b}{a,b}{a,b}{a,b}{a,b}{a,b}{a,b}{a,b}')).toBe(true);
        expect(isSafeRepoGlob('x{{a,b}{a,b}{a,b}{a,b}{a,b}{a,b}{a,b}{a,b}{a,b}')).toBe(false);
    });
    it('rejects a brace that expands to an absolute path', () => {
        expect(isSafeRepoGlob('{/etc,x}/passwd')).toBe(false);
        expect(isSafeRepoGlob('{\\x,y}')).toBe(false);
        expect(isSafeRepoGlob('{C:,y}/x')).toBe(false);
    });
    it('accepts relative paths and globs', () => {
        for (const f of ['a.txt', '**/*.csproj', 'src/a..b/c', './x']) expect(isSafeRepoGlob(f)).toBe(true);
    });
    it('rejects absolute paths, drive paths, parent segments and empty values', () => {
        for (const f of ['/etc/passwd', '\\x', 'C:\\x', 'c:/x', '../x', 'a/../../x', 'a\\..\\x', '..', 'a\0b', '']) expect(isSafeRepoGlob(f)).toBe(false);
    });
});

describe('readCappedBody', () => {
    /** A body that hands out `chunks` one read at a time and records a cancel. */
    const bodyOf = (chunks: Uint8Array[], cancel: () => Promise<void> = async () => undefined) => {
        const state = { cancelled: false, reads: 0 };
        const reader = {
            read: async () => {
                state.reads++;
                const value = chunks.shift();
                return value ? { done: false as const, value } : { done: true as const };
            },
            cancel: async () => {
                state.cancelled = true;
                await cancel();
            },
        };
        return { res: { body: { getReader: () => reader } }, state };
    };
    const bytes = (s: string) => Uint8Array.from(s, (c) => c.charCodeAt(0));

    it('reads no body as empty', async () => {
        expect(await readCappedBody({ body: null })).toEqual({ text: '', truncated: false });
    });

    it('joins the chunks, a character split across two of them included', async () => {
        const euro = Uint8Array.of(0xe2, 0x82, 0xac);
        const { res, state } = bodyOf([bytes('a'), euro.subarray(0, 1), euro.subarray(1), bytes('b')]);
        expect(await readCappedBody(res)).toEqual({ text: 'a€b', truncated: false });
        expect(state.cancelled).toBe(false);
    });

    it('stops at the cap and cancels the rest of the stream', async () => {
        const { res, state } = bodyOf([new Uint8Array(MAX_HTTP_BODY_BYTES - 2).fill(120), bytes('yzzz'), bytes('never read')]);
        const r = await readCappedBody(res);
        expect(r.truncated).toBe(true);
        expect(r.text).toHaveLength(MAX_HTTP_BODY_BYTES);
        expect(r.text.endsWith('xyz')).toBe(true);
        expect(state).toEqual({ cancelled: true, reads: 2 });
    });

    it('keeps a body of exactly the cap whole', async () => {
        const { res } = bodyOf([new Uint8Array(MAX_HTTP_BODY_BYTES).fill(120)]);
        expect(await readCappedBody(res)).toMatchObject({ truncated: false });
    });

    it('a cancel that fails changes nothing', async () => {
        const { res } = bodyOf([new Uint8Array(MAX_HTTP_BODY_BYTES + 1)], async () => {
            throw new Error('already closed');
        });
        expect(await readCappedBody(res)).toMatchObject({ truncated: true });
    });
});
