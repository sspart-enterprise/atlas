// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as OAuthConnections from '../services/oauth-connections.js';
import type { App } from '../http/app.js';

vi.mock('../routes/events.js', () => ({ eventsRoutes: async () => undefined, broadcastSSE: vi.fn() }));
vi.mock('../services/oauth-connections.js', async (importOriginal) => ({
    ...(await importOriginal<typeof OAuthConnections>()),
    accessToken: vi.fn(async () => 'member-oauth-token'),
}));

import { closeTestDb, testDb, truncateAll } from '../../tests/_pg-db.js';
import { insertAgent, insertProject, insertProjectRepo } from '../../tests/_items.js';
import { addMember, buildTestApp, createTestUser, ensureTestSession, runAs } from '../../tests/_auth.js';
import { open } from '../services/user-preferences.js';

// Linear routes (ADR 0046); the bridge itself is in services/linear-sync.test.ts.
const KEY = 'lin_api_testkey0000000000000000000001';
let app: App;
let refuseKey: boolean;

const fakeFetch = vi.fn(async (_u: string, init: RequestInit) => {
    const { operationName: op } = JSON.parse(String(init.body)) as { operationName: string };
    const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status });
    if (refuseKey) return json({}, 401);
    if (op === 'AtlasViewer') return json({ data: { viewer: { name: 'Pat PO', organization: { name: 'Example' } } } });
    if (op === 'AtlasTeams') return json({ data: { teams: { nodes: [{ id: 'team-eng', key: 'ENG', name: 'Engineering' }], pageInfo: { hasNextPage: false, endCursor: null } } } });
    if (op === 'AtlasIssues') return json({ data: { issues: { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } } } });
    return json({ errors: [{ message: 'unexpected' }] });
});

beforeAll(async () => {
    app = await buildTestApp({ logger: false });
    await app.ready();
});
beforeEach(async () => {
    await truncateAll();
    await ensureTestSession('admin');
    await insertProject('p1', 'ATL');
    await insertProjectRepo('p1', { id: 'r1', name: 'core' });
    refuseKey = false;
    vi.stubGlobal('fetch', fakeFetch);
});
afterEach(() => vi.unstubAllGlobals());
afterAll(async () => {
    await app.close();
    await closeTestDb();
});

const keyAudits = () =>
    testDb.selectFrom('audit_log').select('detail').where('action', '=', 'org.update').where('target_type', '=', 'org_settings').orderBy('id').execute();

describe('/api/linear/connection', () => {
    it('a/d/e/f) an org admin saves a key: GET shows the names never the key, it is sealed, and every change is audited without it', async () => {
        const put = await app.inject({ method: 'PUT', url: '/api/linear/connection', payload: { api_key: ` ${KEY} ` } });
        expect(put.statusCode).toBe(200);
        expect(put.json()).toEqual({ configured: true, workspace_name: 'Example', key_owner_name: 'Pat PO' });
        const get = await app.inject({ method: 'GET', url: '/api/linear/connection' });
        expect(get.json()).toEqual(put.json());
        expect(put.body + get.body).not.toContain(KEY);
        const row = await testDb.selectFrom('org_settings').select('linear_api_key_enc').executeTakeFirstOrThrow();
        expect(row.linear_api_key_enc).not.toBe(KEY);
        expect(open(row.linear_api_key_enc)).toBe(KEY);
        await app.inject({ method: 'PUT', url: '/api/linear/connection', payload: { api_key: KEY } });
        expect((await app.inject({ method: 'DELETE', url: '/api/linear/connection' })).statusCode).toBe(204);
        expect((await app.inject({ method: 'DELETE', url: '/api/linear/connection' })).statusCode).toBe(204);
        expect((await keyAudits()).map((a) => a.detail)).toEqual([
            { linear_api_key: { from: 'unset', to: 'set' } },
            { linear_api_key: { from: 'set', to: 'set' } },
            { linear_api_key: { from: 'set', to: 'unset' } },
        ]);
        expect(JSON.stringify(await keyAudits())).not.toContain(KEY);
    });

    it('b) a key Linear refuses is 400 and nothing is saved', async () => {
        refuseKey = true;
        const res = await app.inject({ method: 'PUT', url: '/api/linear/connection', payload: { api_key: KEY } });
        expect(res.statusCode).toBe(400);
        expect(res.json().error).toBe('Linear refused this API key');
        expect((await testDb.selectFrom('org_settings').select('linear_api_key_enc').executeTakeFirstOrThrow()).linear_api_key_enc).toBeNull();
        expect(await keyAudits()).toEqual([]);
    });

    it('c) a project admin who is not an org admin, and a run token, get 403 on PUT and DELETE', async () => {
        const pa = await createTestUser();
        await addMember('p1', pa.user.id, 'admin');
        await insertAgent({ id: 'agent-x' });
        for (const headers of [{ cookie: pa.cookie }, await runAs('agent-x')]) {
            expect((await app.inject({ method: 'PUT', url: '/api/linear/connection', payload: { api_key: KEY }, headers })).statusCode).toBe(403);
            expect((await app.inject({ method: 'DELETE', url: '/api/linear/connection', headers })).statusCode).toBe(403);
        }
        expect((await app.inject({ method: 'GET', url: '/api/linear/connection', headers: { cookie: pa.cookie } })).statusCode).toBe(200);
    });
});

describe('Linear sources and Sync now', () => {
    const base = '/api/projects/p1';

    it('f/g/i) creates a source, refuses with no key, edits it, 404s unknown ids, and deletes', async () => {
        const body = { team_id: 'team-eng', labels: ['atlas'], repo_ids: ['r1'], workflow_id: null };
        const none = await app.inject({ method: 'POST', url: `${base}/linear-sources`, payload: body });
        expect(none.statusCode).toBe(409);
        expect(none.json().error).toBe('An org admin has to connect Linear first');
        expect((await app.inject({ method: 'GET', url: `${base}/linear-teams` })).statusCode).toBe(409);

        await app.inject({ method: 'PUT', url: '/api/linear/connection', payload: { api_key: KEY } });
        expect((await app.inject({ method: 'GET', url: `${base}/linear-teams` })).json()).toEqual([{ id: 'team-eng', key: 'ENG', name: 'Engineering' }]);
        const created = await app.inject({ method: 'POST', url: `${base}/linear-sources`, payload: body });
        expect(created.statusCode).toBe(201);
        const id = created.json().id as number;
        expect(created.json()).toMatchObject({ team_key: 'ENG', team_name: 'Engineering' });
        expect((await app.inject({ method: 'GET', url: `${base}/linear-sources` })).json()).toHaveLength(1);
        expect((await app.inject({ method: 'PATCH', url: `${base}/linear-sources/${id}`, payload: { labels: ['a', 'b'] } })).json().labels).toEqual(['a', 'b']);
        expect((await app.inject({ method: 'PATCH', url: `${base}/linear-sources/${id}`, payload: {} })).json().id).toBe(id);
        for (const bad of ['999', 'abc']) {
            const r = await app.inject({ method: 'PATCH', url: `${base}/linear-sources/${bad}`, payload: { labels: ['x'] } });
            expect(r.statusCode).toBe(404);
            expect(r.json().error).toBe('Source not found');
            expect((await app.inject({ method: 'DELETE', url: `${base}/linear-sources/${bad}` })).statusCode).toBe(404);
        }
        expect((await app.inject({ method: 'PATCH', url: `${base}/linear-sources/${id}`, payload: { team_id: 'x' } })).statusCode).toBe(400);
        const synced = await app.inject({ method: 'POST', url: `${base}/linear-sync` });
        expect(synced.statusCode).toBe(200);
        expect(synced.json()).toMatchObject({ imported: 0 });
        expect((await app.inject({ method: 'DELETE', url: `${base}/linear-sources/${id}` })).statusCode).toBe(204);
        const empty = await app.inject({ method: 'POST', url: `${base}/linear-sync` });
        expect(empty.statusCode).toBe(400);
        expect(empty.json().error).toBe('Add a Linear source on this project first');
    });

    it('h) a viewer reads sources but gets 403 on writes, teams and Sync now; an unknown project is 404', async () => {
        const v = await createTestUser();
        await addMember('p1', v.user.id, 'viewer');
        const headers = { cookie: v.cookie };
        expect((await app.inject({ method: 'GET', url: `${base}/linear-sources`, headers })).statusCode).toBe(200);
        for (const [method, url] of [
            ['POST', `${base}/linear-sources`],
            ['PATCH', `${base}/linear-sources/1`],
            ['DELETE', `${base}/linear-sources/1`],
            ['GET', `${base}/linear-teams`],
            ['POST', `${base}/linear-sync`],
        ] as const) {
            expect((await app.inject({ method, url, headers, ...(method === 'GET' || method === 'DELETE' ? {} : { payload: {} }) })).statusCode, `${method} ${url}`).toBe(403);
        }
        for (const [method, url] of [
            ['GET', '/api/projects/nope/linear-sources'],
            ['GET', '/api/projects/nope/linear-teams'],
            ['POST', '/api/projects/nope/linear-sources'],
            ['PATCH', '/api/projects/nope/linear-sources/1'],
            ['DELETE', '/api/projects/nope/linear-sources/1'],
            ['POST', '/api/projects/nope/linear-sync'],
        ] as const) {
            expect((await app.inject({ method, url, ...(method === 'GET' || method === 'DELETE' ? {} : { payload: {} }) })).statusCode, `${method} ${url}`).toBe(404);
        }
    });
});

describe('/api/linear/sources/:id/my-query', () => {
    it('a member saves, reads, tests and deletes their own filter on a personal source; a viewer and an outsider are refused', async () => {
        await app.inject({ method: 'PUT', url: '/api/linear/connection', payload: { api_key: KEY } });
        const created = await app.inject({
            method: 'POST',
            url: '/api/projects/p1/linear-sources',
            payload: { team_id: 'team-eng', labels: ['atlas'], repo_ids: ['r1'], personal: true },
        });
        expect(created.json()).toMatchObject({ personal: true });
        const url = `/api/linear/sources/${created.json().id as number}/my-query`;
        const m = await createTestUser();
        await addMember('p1', m.user.id, 'member');
        const headers = { cookie: m.cookie };
        const ME = '{"assignee":{"isMe":{"eq":true}}}';
        expect((await app.inject({ method: 'GET', url, headers })).statusCode).toBe(404);
        const put = await app.inject({ method: 'PUT', url, headers, payload: { filter: ME } });
        expect(put.statusCode).toBe(200);
        expect(put.json()).toMatchObject({ filter: ME, workflow_id: null, last_sync_at: null });
        expect((await app.inject({ method: 'GET', url, headers })).json()).toMatchObject({ filter: ME });
        // The admin's own row is separate.
        expect((await app.inject({ method: 'GET', url })).statusCode).toBe(404);
        expect((await app.inject({ method: 'POST', url: `${url}/test`, headers, payload: {} })).json()).toMatchObject({ count: 0, count_capped: false, items: [] });
        for (const bad of ['', 'assignee = me', '[1]', 'null']) {
            expect((await app.inject({ method: 'PUT', url, headers, payload: { filter: bad } })).statusCode, bad).toBe(400);
        }

        const v = await createTestUser();
        await addMember('p1', v.user.id, 'viewer');
        const outsider = await createTestUser();
        for (const h of [{ cookie: v.cookie }, { cookie: outsider.cookie }]) {
            expect((await app.inject({ method: 'PUT', url, headers: h, payload: { filter: ME } })).statusCode).toBeGreaterThanOrEqual(403);
            expect((await app.inject({ method: 'GET', url, headers: h })).statusCode).toBeGreaterThanOrEqual(403);
        }
        expect((await app.inject({ method: 'GET', url: '/api/linear/sources/999/my-query', headers })).statusCode).toBe(404);
        expect((await app.inject({ method: 'DELETE', url, headers })).statusCode).toBe(204);
        expect((await app.inject({ method: 'DELETE', url, headers })).statusCode).toBe(404);
    });
});
