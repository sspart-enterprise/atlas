// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as OAuthConnections from '../services/oauth-connections.js';
import type { App } from '../http/app.js';

vi.mock('../routes/events.js', () => ({ eventsRoutes: async () => undefined, broadcastSSE: vi.fn() }));
vi.mock('../services/oauth-connections.js', async (importOriginal) => ({
    ...(await importOriginal<typeof OAuthConnections>()),
    accessToken: vi.fn(async () => 'member-oauth-token'),
    connectedAccount: vi.fn(async () => ({ account_id: 'u-me', account_name: 'Me' })),
}));

import { closeTestDb, testDb, truncateAll } from '../../tests/_pg-db.js';
import { insertAgent, insertProject, insertProjectRepo } from '../../tests/_items.js';
import { addMember, buildTestApp, createTestUser, ensureTestSession, runAs } from '../../tests/_auth.js';
import { open } from '../services/user-preferences.js';

// Asana routes (ADR 0053); the bridge itself is in services/asana-sync.test.ts.
const TOKEN = 'asana_testtoken0000000000000000000001';
let app: App;
let refuseToken: boolean;

const fakeFetch = vi.fn(async (raw: string) => {
    const path = new URL(raw).pathname.replace(/^\/api\/1\.0/, '');
    const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status });
    if (refuseToken) return json({ errors: [{ message: 'Not Authorized' }] }, 401);
    if (path === '/users/me') return json({ data: { gid: 'u1', name: 'Pat PO', workspaces: [{ gid: 'ws-1', name: 'Example' }] } });
    if (path === '/workspaces/ws-1/projects') return json({ data: [{ gid: 'proj-1', name: 'Roadmap' }], next_page: null });
    if (path === '/projects/proj-1/sections') return json({ data: [{ gid: 'sec-1', name: 'Ready' }], next_page: null });
    if (path === '/projects/proj-1/tasks') return json({ data: [], next_page: null });
    return json({ errors: [{ message: 'unexpected' }] }, 400);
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
    refuseToken = false;
    vi.stubGlobal('fetch', fakeFetch);
});
afterEach(() => vi.unstubAllGlobals());
afterAll(async () => {
    await app.close();
    await closeTestDb();
});

const tokenAudits = () =>
    testDb.selectFrom('audit_log').select('detail').where('action', '=', 'org.update').where('target_type', '=', 'org_settings').orderBy('id').execute();

describe('/api/asana/connection', () => {
    it('an org admin saves a token: GET shows the names never the token, it is sealed, and every change is audited without it', async () => {
        const put = await app.inject({ method: 'PUT', url: '/api/asana/connection', payload: { token: ` ${TOKEN} ` } });
        expect(put.statusCode).toBe(200);
        expect(put.json()).toEqual({ configured: true, workspace_name: 'Example', key_owner_name: 'Pat PO' });
        const get = await app.inject({ method: 'GET', url: '/api/asana/connection' });
        expect(get.json()).toEqual(put.json());
        expect(put.body + get.body).not.toContain(TOKEN);
        const row = await testDb.selectFrom('org_settings').select(['asana_token_enc', 'asana_workspace_gid']).executeTakeFirstOrThrow();
        expect(row.asana_token_enc).not.toBe(TOKEN);
        expect(open(row.asana_token_enc)).toBe(TOKEN);
        expect(row.asana_workspace_gid).toBe('ws-1');
        await app.inject({ method: 'PUT', url: '/api/asana/connection', payload: { token: TOKEN, workspace_gid: 'ws-1' } });
        expect((await app.inject({ method: 'DELETE', url: '/api/asana/connection' })).statusCode).toBe(204);
        expect((await app.inject({ method: 'DELETE', url: '/api/asana/connection' })).statusCode).toBe(204);
        expect((await tokenAudits()).map((a) => a.detail)).toEqual([
            { asana_token: { from: 'unset', to: 'set' } },
            { asana_token: { from: 'set', to: 'set' } },
            { asana_token: { from: 'set', to: 'unset' } },
        ]);
        expect(JSON.stringify(await tokenAudits())).not.toContain(TOKEN);
    });

    it('a token Asana refuses, or an unknown workspace, is 400 and nothing is saved', async () => {
        refuseToken = true;
        const res = await app.inject({ method: 'PUT', url: '/api/asana/connection', payload: { token: TOKEN } });
        expect(res.statusCode).toBe(400);
        expect(res.json().error).toBe('Asana refused this token');
        refuseToken = false;
        const ws = await app.inject({ method: 'PUT', url: '/api/asana/connection', payload: { token: TOKEN, workspace_gid: 'ws-9' } });
        expect(ws.statusCode).toBe(400);
        expect((await testDb.selectFrom('org_settings').select('asana_token_enc').executeTakeFirstOrThrow()).asana_token_enc).toBeNull();
        expect(await tokenAudits()).toEqual([]);
        expect((await app.inject({ method: 'PUT', url: '/api/asana/connection', payload: { token: TOKEN, extra: 1 } })).statusCode).toBe(400);
    });

    it('a project admin who is not an org admin, and a run token, get 403 on PUT and DELETE', async () => {
        const pa = await createTestUser();
        await addMember('p1', pa.user.id, 'admin');
        await insertAgent({ id: 'agent-x' });
        for (const headers of [{ cookie: pa.cookie }, await runAs('agent-x')]) {
            expect((await app.inject({ method: 'PUT', url: '/api/asana/connection', payload: { token: TOKEN }, headers })).statusCode).toBe(403);
            expect((await app.inject({ method: 'DELETE', url: '/api/asana/connection', headers })).statusCode).toBe(403);
        }
        expect((await app.inject({ method: 'GET', url: '/api/asana/connection', headers: { cookie: pa.cookie } })).statusCode).toBe(200);
    });
});

describe('Asana sources and Sync now', () => {
    const base = '/api/projects/p1';

    it('creates a source, refuses with no token, edits it, 404s unknown ids, and deletes', async () => {
        const body = { asana_project_gid: 'proj-1', section_gid: 'sec-1', tags: ['atlas'], repo_ids: ['r1'], workflow_id: null };
        const none = await app.inject({ method: 'POST', url: `${base}/asana-sources`, payload: body });
        expect(none.statusCode).toBe(409);
        expect(none.json().error).toBe('An org admin has to connect Asana first');
        expect((await app.inject({ method: 'GET', url: `${base}/asana-projects` })).statusCode).toBe(409);

        await app.inject({ method: 'PUT', url: '/api/asana/connection', payload: { token: TOKEN } });
        expect((await app.inject({ method: 'GET', url: `${base}/asana-projects` })).json()).toEqual([{ gid: 'proj-1', name: 'Roadmap' }]);
        expect((await app.inject({ method: 'GET', url: `${base}/asana-projects/proj-1/sections` })).json()).toEqual([{ gid: 'sec-1', name: 'Ready' }]);
        const created = await app.inject({ method: 'POST', url: `${base}/asana-sources`, payload: body });
        expect(created.statusCode).toBe(201);
        const id = created.json().id as number;
        expect(created.json()).toMatchObject({ asana_project_name: 'Roadmap', section_name: 'Ready', tags: ['atlas'] });
        const minimal = await app.inject({ method: 'POST', url: `${base}/asana-sources`, payload: { asana_project_gid: 'proj-1', repo_ids: ['r1'] } });
        expect(minimal.json()).toMatchObject({ section_gid: null, tags: [], workflow_id: null });
        expect((await app.inject({ method: 'GET', url: `${base}/asana-sources` })).json()).toHaveLength(2);
        expect((await app.inject({ method: 'PATCH', url: `${base}/asana-sources/${id}`, payload: { tags: ['a', 'b'] } })).json().tags).toEqual(['a', 'b']);
        expect((await app.inject({ method: 'PATCH', url: `${base}/asana-sources/${id}`, payload: {} })).json().id).toBe(id);
        for (const bad of ['999', 'abc']) {
            const r = await app.inject({ method: 'PATCH', url: `${base}/asana-sources/${bad}`, payload: { tags: ['x'] } });
            expect(r.statusCode).toBe(404);
            expect(r.json().error).toBe('Source not found');
            expect((await app.inject({ method: 'DELETE', url: `${base}/asana-sources/${bad}` })).statusCode).toBe(404);
        }
        expect((await app.inject({ method: 'PATCH', url: `${base}/asana-sources/${id}`, payload: { section_gid: 'x' } })).statusCode).toBe(400);
        const synced = await app.inject({ method: 'POST', url: `${base}/asana-sync` });
        expect(synced.statusCode).toBe(200);
        expect(synced.json()).toMatchObject({ imported: 0 });
        expect((await app.inject({ method: 'DELETE', url: `${base}/asana-sources/${id}` })).statusCode).toBe(204);
        expect((await app.inject({ method: 'DELETE', url: `${base}/asana-sources/${minimal.json().id as number}` })).statusCode).toBe(204);
        const empty = await app.inject({ method: 'POST', url: `${base}/asana-sync` });
        expect(empty.statusCode).toBe(400);
        expect(empty.json().error).toBe('Add an Asana source on this project first');
    });

    it('a viewer reads sources but gets 403 on writes, pickers and Sync now; an unknown project is 404', async () => {
        const v = await createTestUser();
        await addMember('p1', v.user.id, 'viewer');
        const headers = { cookie: v.cookie };
        expect((await app.inject({ method: 'GET', url: `${base}/asana-sources`, headers })).statusCode).toBe(200);
        for (const [method, url] of [
            ['POST', `${base}/asana-sources`],
            ['PATCH', `${base}/asana-sources/1`],
            ['DELETE', `${base}/asana-sources/1`],
            ['GET', `${base}/asana-projects`],
            ['GET', `${base}/asana-projects/proj-1/sections`],
            ['POST', `${base}/asana-sync`],
        ] as const) {
            expect((await app.inject({ method, url, headers, ...(method === 'GET' || method === 'DELETE' ? {} : { payload: {} }) })).statusCode, `${method} ${url}`).toBe(403);
        }
        for (const [method, url] of [
            ['GET', '/api/projects/nope/asana-sources'],
            ['GET', '/api/projects/nope/asana-projects'],
            ['GET', '/api/projects/nope/asana-projects/proj-1/sections'],
            ['POST', '/api/projects/nope/asana-sources'],
            ['PATCH', '/api/projects/nope/asana-sources/1'],
            ['DELETE', '/api/projects/nope/asana-sources/1'],
            ['POST', '/api/projects/nope/asana-sync'],
        ] as const) {
            expect((await app.inject({ method, url, ...(method === 'GET' || method === 'DELETE' ? {} : { payload: {} }) })).statusCode, `${method} ${url}`).toBe(404);
        }
    });
});

describe('/api/asana/sources/:id/my-query', () => {
    it('a member saves, reads, tests and deletes their own filter on a personal source; a viewer and an outsider are refused', async () => {
        await app.inject({ method: 'PUT', url: '/api/asana/connection', payload: { token: TOKEN } });
        const created = await app.inject({
            method: 'POST',
            url: '/api/projects/p1/asana-sources',
            payload: { asana_project_gid: 'proj-1', repo_ids: ['r1'], personal: true },
        });
        expect(created.json()).toMatchObject({ personal: true });
        const id = created.json().id as number;
        const url = `/api/asana/sources/${id}/my-query`;
        const m = await createTestUser();
        await addMember('p1', m.user.id, 'member');
        const headers = { cookie: m.cookie };
        expect((await app.inject({ method: 'GET', url, headers })).statusCode).toBe(404);
        expect((await app.inject({ method: 'GET', url: `/api/asana/sources/${id}/sections`, headers })).json()).toEqual([{ gid: 'sec-1', name: 'Ready' }]);
        const put = await app.inject({ method: 'PUT', url, headers, payload: { filter: '{"assignee":"me"}' } });
        expect(put.statusCode).toBe(200);
        // Stored normalized: every key present.
        expect(put.json()).toMatchObject({ filter: '{"assignee":"me","tags":[],"section":null}', workflow_id: null, last_sync_at: null });
        expect((await app.inject({ method: 'GET', url, headers })).json()).toMatchObject({ filter: '{"assignee":"me","tags":[],"section":null}' });
        // The admin's own row is separate.
        expect((await app.inject({ method: 'GET', url })).statusCode).toBe(404);
        expect((await app.inject({ method: 'POST', url: `${url}/test`, headers, payload: {} })).json()).toEqual({ count: 0, tasks: [] });
        for (const bad of ['', 'nope', '{}', '{"assignee":null,"tags":[],"section":null}', '{"assignee":"you"}', '{"where":1}']) {
            expect((await app.inject({ method: 'PUT', url, headers, payload: { filter: bad } })).statusCode).toBe(400);
        }

        const v = await createTestUser();
        await addMember('p1', v.user.id, 'viewer');
        const outsider = await createTestUser();
        for (const h of [{ cookie: v.cookie }, { cookie: outsider.cookie }]) {
            expect((await app.inject({ method: 'PUT', url, headers: h, payload: { filter: '{"assignee":"me"}' } })).statusCode).toBeGreaterThanOrEqual(403);
            expect((await app.inject({ method: 'GET', url, headers: h })).statusCode).toBeGreaterThanOrEqual(403);
        }
        expect((await app.inject({ method: 'GET', url: '/api/asana/sources/999/my-query', headers })).statusCode).toBe(404);
        expect((await app.inject({ method: 'DELETE', url, headers })).statusCode).toBe(204);
        expect((await app.inject({ method: 'DELETE', url, headers })).statusCode).toBe(404);
    });
});
