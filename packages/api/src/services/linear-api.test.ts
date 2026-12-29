// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { firstCompletedState, issueFilter, listComments, listIssues, listTeams, moveIssue, postComment, viewer } from './linear-api.js';

const fixture = (name: string) => JSON.parse(readFileSync(new URL(`./__fixtures__/${name}`, import.meta.url), 'utf8')) as Record<string, unknown>;
const KEY = 'lin_api_testkey0000000000000000000001';

interface Call {
    url: string;
    init: RequestInit;
    body: { operationName: string; query: string; variables: Record<string, unknown> };
}
let calls: Call[] = [];

/** Stub fetch; `answer` gets each call and returns [status, json body] or throws. */
function stub(answer: (c: Call, n: number) => [number, unknown]) {
    calls = [];
    vi.stubGlobal(
        'fetch',
        vi.fn(async (url: string, init: RequestInit) => {
            const c: Call = { url, init, body: JSON.parse(String(init.body)) as Call['body'] };
            calls.push(c);
            const [status, body] = answer(c, calls.length - 1);
            return new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
        }),
    );
}
const page = (nodes: unknown[], endCursor: string | null) => ({ data: { issues: { nodes, pageInfo: { hasNextPage: endCursor !== null, endCursor } } } });

afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
});

describe('linearRequest', () => {
    it('a) bare Authorization, an operationName, one label filter per label; default URL', async () => {
        stub(() => [200, fixture('linear-issues.json')]);
        const r = await listIssues(KEY, { teamId: 't1', labels: ['Atlas', 'bug'], since: null });
        expect(r.issues.map((i) => i.identifier)).toEqual(['ENG-12']);
        expect(calls).toHaveLength(1);
        const c = calls[0] as Call;
        expect(c.url).toBe('https://api.linear.app/graphql');
        expect((c.init.headers as Record<string, string>)['Authorization']).toBe(KEY);
        expect(c.init.redirect).toBe('manual');
        expect(c.body.operationName).toBe('AtlasIssues');
        const filter = c.body.variables['filter'] as { and: unknown[]; team: unknown };
        expect(filter.team).toEqual({ id: { eq: 't1' } });
        expect(filter.and).toEqual([{ labels: { some: { name: { eqIgnoreCase: 'Atlas' } } } }, { labels: { some: { name: { eqIgnoreCase: 'bug' } } } }]);
    });

    it('b) a first sync skips triage/completed/canceled; with since it filters updatedAt and no state', async () => {
        stub(() => [200, page([], null)]);
        await listIssues(KEY, { teamId: 't1', labels: ['a'], since: null });
        await listIssues(KEY, { teamId: 't1', labels: ['a'], since: '2026-03-01T00:00:00Z' });
        expect(calls[0]?.body.variables['filter']).toMatchObject({ state: { type: { nin: ['triage', 'completed', 'canceled'] } } });
        expect(calls[1]?.body.variables['filter']).toMatchObject({ updatedAt: { gt: '2026-03-01T00:00:00Z' } });
        expect(calls[1]?.body.variables['filter']).not.toHaveProperty('state');
    });

    it('a team-wide personal scope (no labels) sends no label clause', () => {
        expect(issueFilter({ teamId: 't', labels: [], since: null })).not.toHaveProperty('and');
    });

    it('c/F20) RATELIMITED (fixture, on a 200 or a 4xx) and HTTP 429 are rate_limited', async () => {
        for (const [status, body] of [
            [200, fixture('linear-error-ratelimited.json')],
            [400, fixture('linear-error-ratelimited.json')],
            [429, {}],
        ] as const) {
            stub(() => [status, body]);
            await expect(viewer(KEY)).rejects.toMatchObject({ kind: 'rate_limited', status: 502 });
        }
    });

    it('d) HTTP 401/403 and AUTHENTICATION_ERROR/FORBIDDEN are credentials_invalid', async () => {
        const answers: Array<[number, unknown]> = [
            [401, {}],
            [403, {}],
            [400, { errors: [{ message: 'x', extensions: { code: 'AUTHENTICATION_ERROR' } }] }],
            [200, { errors: [{ message: 'x', extensions: { code: 'FORBIDDEN' } }] }],
        ];
        for (const a of answers) {
            stub(() => a);
            await expect(viewer(KEY)).rejects.toMatchObject({ kind: 'credentials_invalid', status: 400, message: 'Linear refused the API key' });
        }
    });

    it('F20) any 3xx is upstream_unavailable "redirect refused"; a 5xx too', async () => {
        for (const s of [301, 302, 307, 308]) {
            stub(() => [s, undefined]);
            await expect(viewer(KEY)).rejects.toMatchObject({ kind: 'upstream_unavailable', message: `Linear answered ${s}: redirect refused` });
        }
        stub(() => [503, {}]);
        await expect(viewer(KEY)).rejects.toMatchObject({ kind: 'upstream_unavailable', message: 'Linear answered 503' });
    });

    it('F20) the 15 s timeout is upstream_unavailable', async () => {
        vi.stubGlobal(
            'fetch',
            vi.fn(async (_u: string, init: RequestInit) => {
                expect(init.signal).toBeInstanceOf(AbortSignal);
                throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
            }),
        );
        await expect(viewer(KEY)).rejects.toMatchObject({ kind: 'upstream_unavailable', status: 502, message: expect.stringMatching(/^Linear is unreachable: .*timeout/) });
    });

    it('g) the key never appears in a thrown message, and messages are at most 300 chars', async () => {
        vi.stubGlobal(
            'fetch',
            vi.fn(async () => {
                throw new Error(`connect failed for ${KEY}`);
            }),
        );
        const e1 = await viewer(KEY).catch((e: Error) => e);
        expect(e1.message).not.toContain(KEY);
        expect(e1.message).toContain('***');
        vi.stubGlobal('fetch', vi.fn(async () => {
            throw 'plain string';
        }));
        await expect(viewer(KEY)).rejects.toMatchObject({ message: 'Linear is unreachable: plain string' });
        stub(() => [400, { errors: [{ message: `bad key ${KEY} ${'x'.repeat(500)}` }] }]);
        const e2 = await viewer(KEY).catch((e: Error) => e);
        expect(e2.message).not.toContain(KEY);
        expect(e2.message.length).toBeLessThanOrEqual(300);
        expect(e2).toMatchObject({ kind: 'validation_error', status: 400 });
    });

    it('M3) "Entity not found" or NOT_FOUND is not_found 404; other errors stay validation_error; a non-string message reads "request refused"', async () => {
        stub(() => [200, { errors: [{ message: 'Entity not found: Issue' }] }]);
        await expect(viewer(KEY)).rejects.toMatchObject({ kind: 'not_found', status: 404 });
        stub(() => [200, { errors: [{ message: 7, extensions: { code: 'NOT_FOUND' } }] }]);
        await expect(viewer(KEY)).rejects.toMatchObject({ kind: 'not_found', message: 'Linear: request refused' });
        stub(() => [200, { errors: [{ message: 'Argument invalid' }] }]);
        await expect(viewer(KEY)).rejects.toMatchObject({ kind: 'validation_error', message: 'Linear: Argument invalid' });
    });

    it('a 4xx with no errors, or a body with no data, is validation_error', async () => {
        stub(() => [404, {}]);
        await expect(viewer(KEY)).rejects.toMatchObject({ kind: 'validation_error', message: 'Linear answered 404 without data' });
        vi.stubGlobal('fetch', vi.fn(async () => new Response('not json', { status: 200 })));
        await expect(viewer(KEY)).rejects.toMatchObject({ message: 'Linear answered 200 without data' });
    });

    it('h) ATLAS_LINEAR_API_URL: loopback honoured on a test run, a non-loopback override refused', async () => {
        vi.stubEnv('ATLAS_LINEAR_API_URL', 'http://127.0.0.1:6090/graphql/');
        stub(() => [200, { data: { viewer: { name: 'Pat PO', organization: { name: 'Example' } } } }]);
        expect(await viewer(KEY)).toEqual({ key_owner_name: 'Pat PO', workspace_name: 'Example' });
        expect(calls[0]?.url).toBe('http://127.0.0.1:6090/graphql');
        vi.stubEnv('ATLAS_LINEAR_API_URL', 'https://evil.example/graphql');
        await expect(viewer(KEY)).rejects.toThrow(/ATLAS_LINEAR_API_URL is a test-only override/);
        vi.stubEnv('ATLAS_LINEAR_API_URL', 'http://127.0.0.1:6090/graphql');
        vi.stubEnv('NODE_ENV', 'production');
        vi.stubEnv('ATLAS_E2E', '1');
        await expect(viewer(KEY)).rejects.toThrow(/test-only override/);
    });
});

describe('paging', () => {
    it('e) pages by endCursor to the last page, past the old 5-page cap; a failed page fails the list', async () => {
        stub((_c, n) => [200, page([{ id: `i${n}` }], n < 6 ? `c${n}` : null)]);
        const r = await listIssues(KEY, { teamId: 't', labels: [], since: null });
        expect(r.issues.map((i) => i.id)).toEqual(['i0', 'i1', 'i2', 'i3', 'i4', 'i5', 'i6']);
        expect(calls.map((c) => c.body.variables['after'])).toEqual([null, 'c0', 'c1', 'c2', 'c3', 'c4', 'c5']);
        stub((_c, n) => (n === 5 ? [500, { errors: [{ message: 'boom' }] }] : [200, page([{ id: `i${n}` }], `c${n}`)]));
        await expect(listIssues(KEY, { teamId: 't', labels: [], since: null })).rejects.toThrow();
    });

    it('M7) listTeams follows endCursor and stops at hasNextPage false or no endCursor, past the old 10-page cap', async () => {
        stub((_c, n) => [200, { data: { teams: { nodes: [{ id: `t${n}`, key: `K${n}`, name: `N${n}` }], pageInfo: { hasNextPage: n < 2, endCursor: n < 2 ? `c${n}` : null } } } }]);
        expect((await listTeams(KEY)).map((t) => t.id)).toEqual(['t0', 't1', 't2']);
        expect(calls.map((c) => c.body.variables['after'])).toEqual([null, 'c0', 'c1']);
        stub((_c, n) => [200, { data: { teams: { nodes: [{ id: `t${n}` }], pageInfo: { hasNextPage: true, endCursor: n < 11 ? `c${n}` : null } } } }]);
        expect(await listTeams(KEY)).toHaveLength(12);
    });
});

describe('the rest of the client', () => {
    it('f) firstCompletedState picks the lowest-position completed state; none is null', async () => {
        stub(() => [
            200,
            {
                data: {
                    team: {
                        states: {
                            nodes: [
                                { id: 'c2', type: 'completed', position: 2 },
                                { id: 's', type: 'started', position: 0 },
                                { id: 'c1', type: 'completed', position: 1 },
                            ],
                        },
                    },
                },
            },
        ]);
        expect(await firstCompletedState(KEY, 't')).toBe('c1');
        expect(calls[0]?.body.operationName).toBe('AtlasCompletedStates');
        stub(() => [200, { data: { team: { states: { nodes: [{ id: 's', type: 'started', position: 0 }] } } } }]);
        expect(await firstCompletedState(KEY, 't')).toBeNull();
    });

    it('lists comments, posts one and moves an issue; an unsuccessful mutation is refused', async () => {
        stub(() => [200, { data: { issue: { comments: { nodes: [{ id: 'cm1', body: 'hi', createdAt: 'x', user: null }] } } } }]);
        expect((await listComments(KEY, 'i1')).map((c) => c.id)).toEqual(['cm1']);
        expect(calls[0]?.body.variables).toEqual({ id: 'i1' });
        stub(() => [200, { data: { commentCreate: { success: true, comment: { id: 'cm2' } } } }]);
        expect(await postComment(KEY, 'i1', 'body')).toBe('cm2');
        expect(calls[0]?.body.variables).toEqual({ input: { issueId: 'i1', body: 'body' } });
        stub(() => [200, { data: { commentCreate: { success: false, comment: null } } }]);
        await expect(postComment(KEY, 'i1', 'b')).rejects.toMatchObject({ message: 'Linear: the comment was not created' });
        stub(() => [200, { data: { issueUpdate: { success: true } } }]);
        await moveIssue(KEY, 'i1', 'st');
        expect(calls[0]?.body.variables).toEqual({ id: 'i1', input: { stateId: 'st' } });
        stub(() => [200, { data: { issueUpdate: { success: false } } }]);
        await expect(moveIssue(KEY, 'i1', 'st')).rejects.toMatchObject({ message: 'Linear: the issue was not moved' });
    });

    it('fixtures carry no real key', () => {
        for (const f of ['linear-issues.json', 'linear-error-ratelimited.json']) expect(JSON.stringify(fixture(f))).not.toMatch(/lin_api/i);
    });
});
