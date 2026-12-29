// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { completeTask, listProjects, listSections, listTasks, me, postStory } from './asana-api.js';

const fixture = (name: string) => JSON.parse(readFileSync(new URL(`./__fixtures__/${name}`, import.meta.url), 'utf8')) as Record<string, unknown>;
const TOKEN = 'asana_testtoken0000000000000000000001';

interface Call {
    url: string;
    init: RequestInit;
    body: unknown;
}
let calls: Call[] = [];

/** Stub fetch; `answer` gets each call and returns [status, json body, headers?]. */
function stub(answer: (c: Call, n: number) => [number, unknown, Record<string, string>?]) {
    calls = [];
    vi.stubGlobal(
        'fetch',
        vi.fn(async (url: string, init: RequestInit) => {
            const c: Call = { url, init, body: init.body ? JSON.parse(String(init.body)) : undefined };
            calls.push(c);
            const [status, body, headers] = answer(c, calls.length - 1);
            return new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
        }),
    );
}
const query = (c: Call | undefined) => Object.fromEntries(new URL(c?.url ?? 'http://x').searchParams);
const ME = { data: { gid: 'u1', name: 'Pat PO', workspaces: [{ gid: 'w1', name: 'Example' }] } };

afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
});

describe('asanaRequest', () => {
    it('a) Bearer token, no redirects, default base; a first list asks for incomplete tasks with the task fields', async () => {
        stub(() => [200, fixture('asana-tasks.json')]);
        const tasks = await listTasks(TOKEN, { projectGid: 'p1', since: null });
        expect(tasks.map((t) => t.gid)).toEqual(['1200000000000012']);
        const c = calls[0] as Call;
        expect(c.url.startsWith('https://app.asana.com/api/1.0/projects/p1/tasks?')).toBe(true);
        expect((c.init.headers as Record<string, string>)['Authorization']).toBe(`Bearer ${TOKEN}`);
        expect(c.init.redirect).toBe('manual');
        expect(query(c)).toEqual({
            completed_since: 'now',
            opt_fields: 'name,notes,permalink_url,modified_at,completed,memberships.section.gid,memberships.section.name,tags.name,assignee.gid',
            limit: '100',
        });
    });

    it('b) with since, asks for tasks modified and completed since it', async () => {
        stub(() => [200, { data: [], next_page: null }]);
        await listTasks(TOKEN, { projectGid: 'p1', since: '2026-03-01T00:00:00.000Z' });
        expect(query(calls[0])).toMatchObject({ completed_since: '2026-03-01T00:00:00.000Z', modified_since: '2026-03-01T00:00:00.000Z' });
    });

    it('c) HTTP 429 is rate_limited; 401 is credentials_invalid; a 403 is a refusal, not a bad token', async () => {
        stub(() => [429, fixture('asana-error.json'), { 'retry-after': '30' }]);
        await expect(me(TOKEN)).rejects.toMatchObject({ kind: 'rate_limited', status: 502 });
        stub(() => [401, { errors: [{ message: 'Not Authorized' }] }]);
        await expect(me(TOKEN)).rejects.toMatchObject({ kind: 'credentials_invalid', status: 400, message: 'Asana refused the token' });
        stub(() => [403, { errors: [{ message: 'Forbidden' }] }]);
        await expect(me(TOKEN)).rejects.toMatchObject({ kind: 'validation_error', message: 'Asana: Forbidden' });
    });

    it('d) a 404 is not_found with Asana\'s message; another 4xx is validation_error; no message reads the status', async () => {
        stub(() => [404, fixture('asana-error.json')]);
        await expect(postStory(TOKEN, 't', 'x')).rejects.toMatchObject({ kind: 'not_found', status: 404, message: 'Asana: task: Not a recognized ID: 1200000000000999' });
        stub(() => [400, { errors: [{ message: 'text: Missing input' }] }]);
        await expect(postStory(TOKEN, 't', 'x')).rejects.toMatchObject({ kind: 'validation_error', message: 'Asana: text: Missing input' });
        stub(() => [400, {}]);
        await expect(me(TOKEN)).rejects.toMatchObject({ message: 'Asana: answered 400' });
    });

    it('any 3xx is "redirect refused"; a 5xx and a timeout are upstream_unavailable', async () => {
        for (const s of [301, 302, 307, 308]) {
            stub(() => [s, undefined]);
            await expect(me(TOKEN)).rejects.toMatchObject({ kind: 'upstream_unavailable', message: `Asana answered ${s}: redirect refused` });
        }
        stub(() => [503, {}]);
        await expect(me(TOKEN)).rejects.toMatchObject({ kind: 'upstream_unavailable', message: 'Asana answered 503' });
        vi.stubGlobal(
            'fetch',
            vi.fn(async (_u: string, init: RequestInit) => {
                expect(init.signal).toBeInstanceOf(AbortSignal);
                throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
            }),
        );
        await expect(me(TOKEN)).rejects.toMatchObject({ kind: 'upstream_unavailable', status: 502, message: expect.stringMatching(/^Asana is unreachable: .*timeout/) });
    });

    it('a 2xx with no data is validation_error', async () => {
        stub(() => [200, {}]);
        await expect(me(TOKEN)).rejects.toMatchObject({ kind: 'validation_error', message: 'Asana answered 200 without data' });
        vi.stubGlobal('fetch', vi.fn(async () => new Response('not json', { status: 200 })));
        await expect(me(TOKEN)).rejects.toMatchObject({ message: 'Asana answered 200 without data' });
    });

    it('the token never appears in a thrown message, and messages are at most 300 chars', async () => {
        vi.stubGlobal(
            'fetch',
            vi.fn(async () => {
                throw new Error(`connect failed for ${TOKEN}`);
            }),
        );
        const e1 = await me(TOKEN).catch((e: Error) => e);
        expect(e1.message).not.toContain(TOKEN);
        expect(e1.message).toContain('***');
        stub(() => [400, { errors: [{ message: `bad ${TOKEN} ${'x'.repeat(500)}` }] }]);
        const e2 = await me(TOKEN).catch((e: Error) => e);
        expect(e2.message).not.toContain(TOKEN);
        expect(e2.message.length).toBeLessThanOrEqual(300);
    });

    it('ATLAS_ASANA_API_URL: loopback honoured on a test run, a non-loopback override refused', async () => {
        vi.stubEnv('ATLAS_ASANA_API_URL', 'http://127.0.0.1:6088/api/1.0/');
        stub(() => [200, ME]);
        expect(await me(TOKEN)).toEqual({ key_owner_name: 'Pat PO', workspaces: [{ gid: 'w1', name: 'Example' }] });
        expect(calls[0]?.url).toBe('http://127.0.0.1:6088/api/1.0/users/me?opt_fields=name,workspaces.name');
        vi.stubEnv('ATLAS_ASANA_API_URL', 'https://evil.example/api/1.0');
        await expect(me(TOKEN)).rejects.toThrow(/ATLAS_ASANA_API_URL is a test-only override/);
        vi.stubEnv('ATLAS_ASANA_API_URL', 'http://127.0.0.1:6088/api/1.0');
        vi.stubEnv('NODE_ENV', 'production');
        vi.stubEnv('ATLAS_E2E', '1');
        await expect(me(TOKEN)).rejects.toThrow(/test-only override/);
    });
});

describe('paging and the rest of the client', () => {
    it('e) follows next_page.offset to the last page; a failed page fails the list', async () => {
        stub((_c, n) => [200, { data: [{ gid: `t${n}`, name: `N${n}` }], next_page: n < 6 ? { offset: `o${n}` } : null }]);
        expect((await listProjects(TOKEN, 'w1')).map((p) => p.gid)).toEqual(['t0', 't1', 't2', 't3', 't4', 't5', 't6']);
        expect(calls.map((c) => query(c)['offset'])).toEqual([undefined, 'o0', 'o1', 'o2', 'o3', 'o4', 'o5']);
        expect(query(calls[0])).toEqual({ archived: 'false', opt_fields: 'name', limit: '100' });
        expect(calls[0]?.url).toContain('/workspaces/w1/projects?');
        stub((_c, n) => (n === 3 ? [500, {}] : [200, { data: [{ gid: `t${n}` }], next_page: { offset: `o${n}` } }]));
        await expect(listProjects(TOKEN, 'w1')).rejects.toThrow();
    });

    it('lists sections, posts a story and completes a task, each body wrapped in { data }', async () => {
        stub(() => [200, { data: [{ gid: 's1', name: 'Ready', resource_type: 'section' }], next_page: null }]);
        expect(await listSections(TOKEN, 'p1')).toEqual([{ gid: 's1', name: 'Ready' }]);
        expect(calls[0]?.url).toContain('/projects/p1/sections?');
        stub(() => [201, { data: { gid: 'st1', text: 'hi' } }]);
        expect(await postStory(TOKEN, 't1', 'hi')).toBe('st1');
        expect(calls[0]).toMatchObject({ body: { data: { text: 'hi' } }, init: { method: 'POST' } });
        expect(calls[0]?.url).toBe('https://app.asana.com/api/1.0/tasks/t1/stories');
        stub(() => [200, { data: { gid: 't1', completed: true } }]);
        await completeTask(TOKEN, 't1');
        expect(calls[0]).toMatchObject({ body: { data: { completed: true } }, init: { method: 'PUT' } });
        expect(calls[0]?.url).toBe('https://app.asana.com/api/1.0/tasks/t1');
    });

    it('fixtures carry no real token', () => {
        for (const f of ['asana-tasks.json', 'asana-error.json']) expect(JSON.stringify(fixture(f))).not.toMatch(/asana_testtoken/);
    });
});
