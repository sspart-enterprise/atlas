import { describe, expect, it } from 'vitest';
import { buildHttpRequest, extractValue, interpretHttpResponse, isSafeRepoGlob } from './actions.js';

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
        const r = buildHttpRequest({ method: 'GET', url: 'https://h/{{a}}?t={{secret:NOPE}}' }, {}, {});
        expect(r).toEqual({ url: 'https://h/?t=', method: 'GET', headers: {}, missing: ['a', 'secret:NOPE'] });
        expect('body' in r).toBe(false);
        expect(buildHttpRequest({ method: 'GET', url: 'https://h/{{a}}/{{a}}/{{secret:N}}{{secret:N}}' }, {}, {}).missing).toEqual(['a', 'secret:N']);
    });
    it('never expands a secret reference that came from a variable value', () => {
        const r = buildHttpRequest({ method: 'GET', url: 'https://h/{{a}}' }, { a: '{{secret:TOK}}' }, { TOK: 's3' });
        expect(r.url).toBe('https://h/{{secret:TOK}}');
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

describe('isSafeRepoGlob', () => {
    it('accepts relative paths and globs', () => {
        for (const f of ['a.txt', '**/*.csproj', 'src/a..b/c', './x']) expect(isSafeRepoGlob(f)).toBe(true);
    });
    it('rejects absolute paths, drive paths, parent segments and empty values', () => {
        for (const f of ['/etc/passwd', '\\x', 'C:\\x', 'c:/x', '../x', 'a/../../x', 'a\\..\\x', '..', 'a\0b', '']) expect(isSafeRepoGlob(f)).toBe(false);
    });
});
