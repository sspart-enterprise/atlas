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

// Azure DevOps routes (ADR 0054); the bridge itself is in services/azdo-sync.test.ts.
const TOKEN = 'azdopat0000000000000000000000000000000000000001';
const ORG = 'https://dev.azure.com/example';
let app: App;
let refuseKey: boolean;

const fakeFetch = vi.fn(async (url: string) => {
    const path = new URL(url).pathname;
    const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status });
    if (refuseKey) return new Response('', { status: 401 });
    if (path.endsWith('/_apis/connectionData')) return json({ authenticatedUser: { providerDisplayName: 'Pat PO' } });
    if (path.endsWith('/_apis/projects')) return json({ value: [{ id: 'proj-1', name: 'Fabrikam' }] });
    if (path.includes('/classificationnodes/areas')) return json({ name: 'Fabrikam', children: [{ name: 'Web' }] });
    if (path.includes('/workitemtypes/')) return json({ value: [{ name: 'New' }, { name: 'Closed' }] });
    if (path.endsWith('/_apis/wit/wiql')) return json({ workItems: [] });
    return json({ message: 'unexpected' }, 404);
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
const connect = () => app.inject({ method: 'PUT', url: '/api/azdo/connection', payload: { org_url: ORG, token: TOKEN } });

describe('/api/azdo/connection', () => {
    it('an org admin saves a token: GET shows the org and owner never the token, it is sealed, and every change is audited without it', async () => {
        const put = await app.inject({ method: 'PUT', url: '/api/azdo/connection', payload: { org_url: `${ORG}/`, token: ` ${TOKEN} ` } });
        expect(put.statusCode).toBe(200);
        expect(put.json()).toEqual({ configured: true, org_url: ORG, key_owner_name: 'Pat PO' });
        const get = await app.inject({ method: 'GET', url: '/api/azdo/connection' });
        expect(get.json()).toEqual(put.json());
        expect(put.body + get.body).not.toContain(TOKEN);
        const row = await testDb.selectFrom('org_settings').select('azdo_token_enc').executeTakeFirstOrThrow();
        expect(open(row.azdo_token_enc)).toBe(TOKEN);
        await connect();
        expect((await app.inject({ method: 'DELETE', url: '/api/azdo/connection' })).statusCode).toBe(204);
        expect((await app.inject({ method: 'DELETE', url: '/api/azdo/connection' })).statusCode).toBe(204);
        expect((await keyAudits()).map((a) => a.detail)).toEqual([
            { azdo_token: { from: 'unset', to: 'set' } },
            { azdo_token: { from: 'set', to: 'set' } },
            { azdo_token: { from: 'set', to: 'unset' } },
        ]);
        expect(JSON.stringify(await keyAudits())).not.toContain(TOKEN);
    });

    it('accepts a visualstudio.com org; refuses any other URL with 400', async () => {
        const vs = await app.inject({ method: 'PUT', url: '/api/azdo/connection', payload: { org_url: 'https://example.visualstudio.com', token: TOKEN } });
        expect(vs.json()).toMatchObject({ org_url: 'https://example.visualstudio.com' });
        for (const org_url of ['http://dev.azure.com/example', 'https://dev.azure.com/', 'https://evil.example.com/example', 'https://dev.azure.com/example/project']) {
            const r = await app.inject({ method: 'PUT', url: '/api/azdo/connection', payload: { org_url, token: TOKEN } });
            expect(r.statusCode, org_url).toBe(400);
        }
    });

    it('a token Azure DevOps refuses is 400 and nothing is saved', async () => {
        refuseKey = true;
        const res = await connect();
        expect(res.statusCode).toBe(400);
        expect(res.json().error).toBe('Azure DevOps refused this access token');
        expect((await testDb.selectFrom('org_settings').select('azdo_token_enc').executeTakeFirstOrThrow()).azdo_token_enc).toBeNull();
        expect(await keyAudits()).toEqual([]);
    });

    it('a project admin who is not an org admin, and a run token, get 403 on PUT and DELETE', async () => {
        const pa = await createTestUser();
        await addMember('p1', pa.user.id, 'admin');
        await insertAgent({ id: 'agent-x' });
        for (const headers of [{ cookie: pa.cookie }, await runAs('agent-x')]) {
            expect((await app.inject({ method: 'PUT', url: '/api/azdo/connection', payload: { org_url: ORG, token: TOKEN }, headers })).statusCode).toBe(403);
            expect((await app.inject({ method: 'DELETE', url: '/api/azdo/connection', headers })).statusCode).toBe(403);
        }
        expect((await app.inject({ method: 'GET', url: '/api/azdo/connection', headers: { cookie: pa.cookie } })).statusCode).toBe(200);
    });
});

describe('Azure DevOps sources, pickers and Sync now', () => {
    const base = '/api/projects/p1';

    it('creates a source with defaults, refuses with no token, edits it, 404s unknown ids, and deletes', async () => {
        const body = { azdo_project_id: 'proj-1', area_path: 'Fabrikam\\Web', repo_ids: ['r1'] };
        const none = await app.inject({ method: 'POST', url: `${base}/azdo-sources`, payload: body });
        expect(none.statusCode).toBe(409);
        expect(none.json().error).toBe('An org admin has to connect Azure DevOps first');
        expect((await app.inject({ method: 'GET', url: `${base}/azdo-projects` })).statusCode).toBe(409);

        await connect();
        expect((await app.inject({ method: 'GET', url: `${base}/azdo-projects` })).json()).toEqual([{ id: 'proj-1', name: 'Fabrikam' }]);
        expect((await app.inject({ method: 'GET', url: `${base}/azdo-areas?azdo_project=proj-1` })).json()).toEqual(['Fabrikam', 'Fabrikam\\Web']);
        expect((await app.inject({ method: 'GET', url: `${base}/azdo-areas` })).statusCode).toBe(400);
        expect((await app.inject({ method: 'GET', url: `${base}/azdo-states?azdo_project=proj-1&types=Task,Bug` })).json()).toEqual(['New', 'Closed']);
        expect((await app.inject({ method: 'GET', url: `${base}/azdo-states?azdo_project=proj-1` })).json()).toEqual([]);

        const created = await app.inject({ method: 'POST', url: `${base}/azdo-sources`, payload: body });
        expect(created.statusCode).toBe(201);
        const id = created.json().id as number;
        expect(created.json()).toMatchObject({ azdo_project_name: 'Fabrikam', work_item_types: ['Task', 'Bug', 'User Story'], done_state: 'Closed', workflow_id: null });
        expect((await app.inject({ method: 'GET', url: `${base}/azdo-sources` })).json()).toHaveLength(1);
        expect((await app.inject({ method: 'PATCH', url: `${base}/azdo-sources/${id}`, payload: { work_item_types: ['Bug'] } })).json().work_item_types).toEqual(['Bug']);
        expect((await app.inject({ method: 'PATCH', url: `${base}/azdo-sources/${id}`, payload: {} })).json().id).toBe(id);
        for (const bad of ['999', 'abc']) {
            const r = await app.inject({ method: 'PATCH', url: `${base}/azdo-sources/${bad}`, payload: { done_state: 'Closed' } });
            expect(r.statusCode).toBe(404);
            expect(r.json().error).toBe('Source not found');
            expect((await app.inject({ method: 'DELETE', url: `${base}/azdo-sources/${bad}` })).statusCode).toBe(404);
        }
        expect((await app.inject({ method: 'PATCH', url: `${base}/azdo-sources/${id}`, payload: { azdo_project_id: 'x' } })).statusCode).toBe(400);
        const synced = await app.inject({ method: 'POST', url: `${base}/azdo-sync` });
        expect(synced.statusCode).toBe(200);
        expect(synced.json()).toMatchObject({ imported: 0 });
        expect((await app.inject({ method: 'DELETE', url: `${base}/azdo-sources/${id}` })).statusCode).toBe(204);
        const empty = await app.inject({ method: 'POST', url: `${base}/azdo-sync` });
        expect(empty.statusCode).toBe(400);
        expect(empty.json().error).toBe('Add an Azure DevOps source on this project first');
    });

    it('a viewer reads sources but gets 403 on writes, pickers and Sync now; an unknown project is 404', async () => {
        const v = await createTestUser();
        await addMember('p1', v.user.id, 'viewer');
        const headers = { cookie: v.cookie };
        expect((await app.inject({ method: 'GET', url: `${base}/azdo-sources`, headers })).statusCode).toBe(200);
        for (const [method, url] of [
            ['POST', `${base}/azdo-sources`],
            ['PATCH', `${base}/azdo-sources/1`],
            ['DELETE', `${base}/azdo-sources/1`],
            ['GET', `${base}/azdo-projects`],
            ['GET', `${base}/azdo-areas?azdo_project=p`],
            ['GET', `${base}/azdo-states?azdo_project=p&types=Task`],
            ['POST', `${base}/azdo-sync`],
        ] as const) {
            expect((await app.inject({ method, url, headers, ...(method === 'GET' || method === 'DELETE' ? {} : { payload: {} }) })).statusCode, `${method} ${url}`).toBe(403);
        }
        for (const [method, url] of [
            ['GET', '/api/projects/nope/azdo-sources'],
            ['GET', '/api/projects/nope/azdo-projects'],
            ['GET', '/api/projects/nope/azdo-areas?azdo_project=p'],
            ['GET', '/api/projects/nope/azdo-states?azdo_project=p'],
            ['POST', '/api/projects/nope/azdo-sources'],
            ['PATCH', '/api/projects/nope/azdo-sources/1'],
            ['DELETE', '/api/projects/nope/azdo-sources/1'],
            ['POST', '/api/projects/nope/azdo-sync'],
        ] as const) {
            expect((await app.inject({ method, url, ...(method === 'GET' || method === 'DELETE' ? {} : { payload: {} }) })).statusCode, `${method} ${url}`).toBe(404);
        }
    });
});

describe('/api/azdo/sources/:id/my-query', () => {
    it('a member saves, reads, tests and deletes their own query on a personal source; a viewer and an outsider are refused', async () => {
        await connect();
        const created = await app.inject({
            method: 'POST',
            url: '/api/projects/p1/azdo-sources',
            payload: { azdo_project_id: 'proj-1', area_path: 'Fabrikam', repo_ids: ['r1'], personal: true },
        });
        expect(created.json()).toMatchObject({ personal: true });
        const url = `/api/azdo/sources/${created.json().id as number}/my-query`;
        const m = await createTestUser();
        await addMember('p1', m.user.id, 'member');
        const headers = { cookie: m.cookie };
        expect((await app.inject({ method: 'GET', url, headers })).statusCode).toBe(404);
        const put = await app.inject({ method: 'PUT', url, headers, payload: { wiql: '[System.AssignedTo] = @Me' } });
        expect(put.statusCode).toBe(200);
        expect(put.json()).toMatchObject({ wiql: '[System.AssignedTo] = @Me', workflow_id: null, last_sync_at: null });
        expect((await app.inject({ method: 'GET', url, headers })).json()).toMatchObject({ wiql: '[System.AssignedTo] = @Me' });
        // The admin's own row is separate.
        expect((await app.inject({ method: 'GET', url })).statusCode).toBe(404);
        expect((await app.inject({ method: 'POST', url: `${url}/test`, headers, payload: {} })).json()).toMatchObject({ count: 0, items: [] });
        expect((await app.inject({ method: 'PUT', url, headers, payload: { wiql: '' } })).statusCode).toBe(400);

        const v = await createTestUser();
        await addMember('p1', v.user.id, 'viewer');
        const outsider = await createTestUser();
        for (const h of [{ cookie: v.cookie }, { cookie: outsider.cookie }]) {
            expect((await app.inject({ method: 'PUT', url, headers: h, payload: { wiql: 'x = 1' } })).statusCode).toBeGreaterThanOrEqual(403);
            expect((await app.inject({ method: 'GET', url, headers: h })).statusCode).toBeGreaterThanOrEqual(403);
        }
        expect((await app.inject({ method: 'GET', url: '/api/azdo/sources/999/my-query', headers })).statusCode).toBe(404);
        expect((await app.inject({ method: 'DELETE', url, headers })).statusCode).toBe(204);
        expect((await app.inject({ method: 'DELETE', url, headers })).statusCode).toBe(404);
    });
});
