// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { closeIssue, listComments, listIssues, postComment, ghRequest } from './github-issues-api.js';
import { githubApiBase } from './github-host.js';

const BASE = githubApiBase();
const json = (data: unknown, init: ResponseInit = {}) =>
    new Response(JSON.stringify(data), { status: 200, headers: { 'content-type': 'application/json' }, ...init });
const stub = (fn: (url: string, init?: RequestInit) => Response | Promise<Response>) => {
    const m = vi.fn(async (url: string | URL, init?: RequestInit) => fn(String(url), init));
    vi.stubGlobal('fetch', m);
    return m;
};

afterEach(() => vi.unstubAllGlobals());

describe('github-issues-api', () => {
    it('a) follows Link rel="next" to the last page, past the old 5-page cap', async () => {
        const m = stub((url) => {
            const page = Number(new URL(url).searchParams.get('page') ?? '1');
            return json([{ number: page }], {
                headers: page < 7 ? { link: `<${BASE}/repos/o/r/issues?page=${page + 1}>; rel="next"` } : {},
            });
        });
        const r = await listIssues('t', 'o/r', { labels: ['a'], since: null });
        expect(m).toHaveBeenCalledTimes(7);
        expect(r.issues.map((i) => i.number)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    });

    it('a2) one page when it has no next; a failed later page fails the whole list', async () => {
        const m = stub(() => json([{ number: 1 }]));
        expect((await listIssues('t', 'o/r', { labels: ['a'], since: null })).issues).toHaveLength(1);
        expect(m).toHaveBeenCalledTimes(1);
        stub((url) =>
            new URL(url).searchParams.get('page') === '6'
                ? new Response('boom', { status: 502 })
                : json([{ number: 1 }], { headers: { link: `<${BASE}/repos/o/r/issues?page=${Number(new URL(url).searchParams.get('page') ?? '1') + 1}>; rel="next"` } }),
        );
        await expect(listIssues('t', 'o/r', { labels: ['a'], since: null })).rejects.toMatchObject({ kind: 'upstream_unavailable' });
    });

    it('a3) refuses a Link next on another host (token never leaves the API base)', async () => {
        const m = stub(() => json([], { headers: { link: '<https://evil.example/x?page=2>; rel="next"' } }));
        await expect(listIssues('t', 'o/r', { labels: ['a'], since: null })).rejects.toMatchObject({
            kind: 'upstream_unavailable',
        });
        expect(m).toHaveBeenCalledTimes(1);
    });

    it('b) state/since/labels query', async () => {
        const m = stub(() => json([]));
        await listIssues('t', 'o/r', { labels: ['good first issue', 'atlas'], since: null });
        await listIssues('t', 'o/r', { labels: ['atlas'], since: '2026-01-01T00:00:00Z' });
        const u1 = String(m.mock.calls[0]![0]);
        const u2 = String(m.mock.calls[1]![0]);
        expect(u1).toContain('labels=good%20first%20issue,atlas');
        expect(u1).toContain('state=open');
        expect(u1).not.toContain('since=');
        expect(u2).toContain('state=all');
        expect(u2).toContain('since=2026-01-01T00%3A00%3A00Z');
        expect(u1.startsWith(`${BASE}/repos/o/r/issues?`)).toBe(true);
    });

    it('c) 403 with x-ratelimit-remaining: 0, 429 and retry-after are rate_limited', async () => {
        for (const res of [
            () => new Response('{}', { status: 403, headers: { 'x-ratelimit-remaining': '0' } }),
            () => new Response('{}', { status: 429 }),
            () => new Response('{}', { status: 403, headers: { 'retry-after': '30' } }),
        ]) {
            stub(res);
            await expect(ghRequest('t', 'GET', '/x')).rejects.toMatchObject({ kind: 'rate_limited' });
        }
    });

    it('d) 403 without that header is credentials_invalid; 404 not_found; 500 upstream; 422 validation', async () => {
        const kinds: [number, string][] = [
            [401, 'credentials_invalid'],
            [403, 'credentials_invalid'],
            [404, 'not_found'],
            [502, 'upstream_unavailable'],
            [422, 'validation_error'],
        ];
        for (const [status, kind] of kinds) {
            stub(() => json({ message: 'nope' }, { status }));
            await expect(ghRequest('t', 'GET', '/x')).rejects.toMatchObject({ kind });
        }
    });

    it('d2) network failure is upstream_unavailable', async () => {
        vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('boom')));
        await expect(ghRequest('t', 'GET', '/x')).rejects.toMatchObject({
            kind: 'upstream_unavailable',
            message: expect.stringContaining('GitHub is unreachable'),
        });
    });

    it('e) closeIssue PATCHes closed/completed', async () => {
        const m = stub(() => json({}));
        await closeIssue('t', 'o/r', 7);
        const [url, init] = m.mock.calls[0]!;
        expect(String(url)).toBe(`${BASE}/repos/o/r/issues/7`);
        expect(init?.method).toBe('PATCH');
        expect(JSON.parse(String(init?.body))).toEqual({ state: 'closed', state_reason: 'completed' });
    });

    it('e2) postComment returns the new id; listComments asks for 100', async () => {
        const m = stub((_u, init) => (init?.method === 'POST' ? json({ id: 99 }, { status: 201 }) : json([{ id: 1 }])));
        expect(await postComment('t', 'o/r', 3, 'hi')).toBe(99);
        expect(await listComments('t', 'o/r', 3)).toEqual([{ id: 1 }]);
        expect(String(m.mock.calls[1]![0])).toContain('/repos/o/r/issues/3/comments?per_page=100');
    });

    it('f) the token is never part of a thrown message', async () => {
        const token = 'ghp_SECRET123';
        for (const f of [
            () => Promise.reject(new Error(`bad ${token}`)),
            () => Promise.resolve(json({ message: 'x' }, { status: 403 })),
            () => Promise.resolve(json({ message: 'x' }, { status: 422 })),
        ]) {
            vi.stubGlobal('fetch', vi.fn(f));
            const err = await ghRequest(token, 'GET', '/x').catch((e: Error) => e);
            expect((err as Error).message).not.toContain(token);
        }
    });
    it('postComment throws when GitHub answers without a comment id (e.g. a redirect re-sent as GET)', async () => {
        stub(() => json([]));
        await expect(postComment('t', 'o/r', 1, 'hi')).rejects.toMatchObject({ kind: 'upstream_unavailable' });
    });
    it('a refusal without a JSON message says "request refused"; a non-Error network failure still reads', async () => {
        stub(() => new Response('not json', { status: 422 }));
        await expect(ghRequest('t', 'GET', '/x?y=1')).rejects.toMatchObject({
            kind: 'validation_error',
            message: 'GitHub 422 on /x: request refused',
        });
        vi.stubGlobal('fetch', vi.fn().mockRejectedValue('socket hang up'));
        await expect(ghRequest('ghp_tok', 'GET', '/x')).rejects.toMatchObject({ message: 'GitHub is unreachable: socket hang up' });
    });

    it('a 204 answer resolves with no data', async () => {
        stub(() => new Response(null, { status: 204 }));
        await expect(ghRequest('t', 'PATCH', '/x', { a: 1 })).resolves.toEqual({ data: undefined, next: null });
    });
});
