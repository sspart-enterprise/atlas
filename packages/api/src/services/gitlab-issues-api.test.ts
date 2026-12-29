// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { accessLevel, closeIssue, listIssues, listNotes, postNote } from './gitlab-issues-api.js';
import { gitlabApiBase } from './git-providers/gitlab.js';

const BASE = gitlabApiBase();
const TOKEN = 'glpat-canary-0001';
const json = (data: unknown, init: ResponseInit = {}) =>
    new Response(JSON.stringify(data), { status: 200, headers: { 'content-type': 'application/json' }, ...init });
const stub = (fn: (url: string, init?: RequestInit) => Response | Promise<Response>) => {
    const m = vi.fn(async (url: string | URL, init?: RequestInit) => fn(String(url), init));
    vi.stubGlobal('fetch', m);
    return m;
};

afterEach(() => vi.unstubAllGlobals());

describe('gitlab-issues-api', () => {
    it('a) pages on x-next-page to the last page (past the old 5-page cap), sends state=opened or updated_after', async () => {
        const m = stub((url) => {
            const page = Number(new URL(url).searchParams.get('page') ?? '1');
            return json([{ iid: page }], { headers: { 'x-next-page': page < 7 ? String(page + 1) : '' } });
        });
        const r = await listIssues(TOKEN, 'acme/platform/api', { labels: ['good first', 'atlas'], since: null });
        expect(m).toHaveBeenCalledTimes(7);
        expect(r.issues.map((i) => i.iid)).toEqual([1, 2, 3, 4, 5, 6, 7]);
        const first = String(m.mock.calls[0]![0]);
        expect(first.startsWith(`${BASE}/projects/acme%2Fplatform%2Fapi/issues?`)).toBe(true);
        expect(first).toContain('labels=good%20first,atlas');
        expect(first).toContain('order_by=updated_at&sort=desc&per_page=100');
        expect(first).toContain('state=opened');
        expect(first).not.toContain('updated_after');
        expect(String(m.mock.calls[1]![0])).toContain('page=2');
        // The token travels only as PRIVATE-TOKEN to the API base.
        expect((m.mock.calls[0]![1]!.headers as Record<string, string>)['PRIVATE-TOKEN']).toBe(TOKEN);

        const m2 = stub(() => json([{ iid: 1 }], { headers: { 'x-next-page': '' } }));
        const r2 = await listIssues(TOKEN, 'acme/api', { labels: ['atlas'], since: '2026-01-01T00:00:00Z' });
        expect(r2.issues).toHaveLength(1);
        expect(m2).toHaveBeenCalledTimes(1);
        const u2 = String(m2.mock.calls[0]![0]);
        expect(u2).toContain('updated_after=2026-01-01T00%3A00%3A00Z');
        expect(u2).not.toContain('state=');
    });

    it('b) 429 → rate_limited; 403 → credentials_invalid; the token is in no message', async () => {
        const cases: [() => Response, string][] = [
            [() => new Response('{}', { status: 429 }), 'rate_limited'],
            [() => new Response('{}', { status: 500, headers: { 'retry-after': '30' } }), 'rate_limited'],
            [() => new Response('{}', { status: 403 }), 'credentials_invalid'],
            [() => new Response('{}', { status: 401 }), 'credentials_invalid'],
            [() => new Response('{}', { status: 404 }), 'not_found'],
            [() => new Response('{}', { status: 502 }), 'upstream_unavailable'],
            [() => new Response(JSON.stringify({ message: `bad ${TOKEN}` }), { status: 422 }), 'validation_error'],
        ];
        for (const [res, kind] of cases) {
            stub(res);
            const err = await listNotes(TOKEN, 'acme/api', 1).catch((e: unknown) => e);
            expect(err).toMatchObject({ kind });
            expect(String((err as Error).message)).not.toContain(TOKEN);
        }
        stub(() => new Response('{}', { status: 429 }));
        expect(await listNotes(TOKEN, 'acme/api', 1).catch((e: Error) => e.message)).toBe('GitLab rate limit reached; the next sync retries');
        stub(() => {
            throw new TypeError(`fetch failed for ${TOKEN}`);
        });
        const offline = await listNotes(TOKEN, 'acme/api', 1).catch((e: unknown) => e);
        expect(offline).toMatchObject({ kind: 'upstream_unavailable' });
        expect((offline as Error).message).toMatch(/^GitLab is unreachable: /);
        expect((offline as Error).message).not.toContain(TOKEN);
    });

    it('refuses a redirect instead of following it with the token', async () => {
        const m = stub(() => new Response('', { status: 302, headers: { location: 'https://evil.example/x' } }));
        const err = await listNotes(TOKEN, 'acme/api', 1).catch((e: unknown) => e);
        expect(err).toMatchObject({ kind: 'upstream_unavailable' });
        // GitLab answers a moved or renamed project's old path with a redirect.
        expect((err as Error).message).toContain('moved or renamed');
        expect(m).toHaveBeenCalledTimes(1);
        expect(m.mock.calls[0]![1]!.redirect).toBe('manual');
    });

    it('notes, member access, post and close hit the documented paths', async () => {
        const m = stub((url, init) => {
            if (url.includes('/members/all/7')) return new Response('{}', { status: 404 });
            if (url.includes('/members/all/')) return json({ access_level: 30 });
            if (init?.method === 'POST') return json({ id: 77 }, { status: 201 });
            return json([]);
        });
        await listNotes(TOKEN, 'acme/api', 3);
        expect(String(m.mock.calls[0]![0])).toBe(`${BASE}/projects/acme%2Fapi/issues/3/notes?sort=asc&order_by=created_at&per_page=100`);
        expect(await accessLevel(TOKEN, 'acme/api', 5)).toBe(30);
        expect(await accessLevel(TOKEN, 'acme/api', 7)).toBe(0);
        expect(await postNote(TOKEN, 'acme/api', 3, 'hi')).toBe(77);
        const post = m.mock.calls.at(-1)!;
        expect(String(post[0])).toBe(`${BASE}/projects/acme%2Fapi/issues/3/notes`);
        expect(JSON.parse(String(post[1]!.body))).toEqual({ body: 'hi' });
        await closeIssue(TOKEN, 'acme/api', 3);
        const put = m.mock.calls.at(-1)!;
        expect(put[1]!.method).toBe('PUT');
        expect(String(put[0])).toBe(`${BASE}/projects/acme%2Fapi/issues/3`);
        expect(JSON.parse(String(put[1]!.body))).toEqual({ state_event: 'close' });
    });

    it('postNote refuses an answer without a note id', async () => {
        stub(() => json({}, { status: 201 }));
        await expect(postNote(TOKEN, 'acme/api', 3, 'hi')).rejects.toMatchObject({ kind: 'upstream_unavailable' });
    });
});
