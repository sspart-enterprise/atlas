// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { App } from '../http/app.js';

vi.mock('../routes/events.js', () => ({
    eventsRoutes: async () => undefined,
    broadcastSSE: vi.fn(),
}));

import { TEST_USER_ID, addMember, buildTestApp, createTestUser } from '../../tests/_auth.js';
import { closeTestDb, testDb, truncateAll } from '../../tests/_pg-db.js';
import { insertProject, insertProjectRepo } from '../../tests/_items.js';
import { credentialsService } from '../services/credentials.js';
import { githubHost } from '../services/github-host.js';

const TOKEN = 'ghp_canary_token_123';
const URL_ = '/api/projects/p1/github-issue-sources';
let app: App;
let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(async () => {
    await truncateAll();
    app = await buildTestApp({ logger: false });
    await app.ready();
    const cred = await credentialsService.create({
        label: 'GH',
        host: 'github',
        kind: 'pat',
        username: 'octo',
        token: TOKEN,
        scope: 'repo',
        expires_at: null,
    } as never);
    await insertProject('p1', 'ATL', { git_url: `https://${githubHost()}/acme/core.git`, credential_id: cred.id });
    await insertProjectRepo('p1', { id: 'bare', name: 'bare', git_url: `https://${githubHost()}/acme/bare.git` });
    await insertProjectRepo('p1', { id: 'gl', name: 'gl', git_url: 'https://gitlab.example.com/acme/x.git' });
    fetchMock = vi.fn(async () => new Response('[]', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
    vi.unstubAllGlobals();
});

afterAll(async () => {
    if (app) await app.close();
    await closeTestDb();
});

const create = (payload: unknown, headers?: Record<string, string>) =>
    app.inject({ method: 'POST', url: URL_, payload: payload as object, ...(headers ? { headers } : {}) });

describe('/api/projects/:projectId/github-issue-sources', () => {
    it('a) creates a source owned by the caller and lists it with owner_name', async () => {
        const made = await create({ repo_id: 'p1', labels: ['atlas'] });
        expect(made.statusCode).toBe(201);
        expect(made.json()).toMatchObject({
            project_id: 'p1',
            repo_id: 'p1',
            labels: ['atlas'],
            workflow_id: null,
            owner_user_id: TEST_USER_ID.admin,
            last_sync_at: null,
            last_sync_ok: null,
            last_sync_message: null,
        });
        // The probe asks for one issue of that repo, with the repo's own token.
        const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
        expect(url).toMatch(/\/repos\/acme\/core\/issues\?per_page=1$/);
        expect(JSON.stringify(init.headers)).toContain(TOKEN);
        const list = await app.inject({ method: 'GET', url: URL_ });
        expect(list.statusCode).toBe(200);
        const rows = list.json() as { owner_name: string | null }[];
        expect(rows).toHaveLength(1);
        expect(rows[0]?.owner_name).toBeTruthy();
    });

    it('b) refuses a repo with no credential: 409 and the Repos-tab message', async () => {
        const res = await create({ repo_id: 'bare', labels: ['atlas'] });
        expect(res.statusCode).toBe(409);
        expect(res.json().error).toBe('Attach a GitHub credential to bare on the Repos tab first');
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('refuses a repo outside the project and one that is not on GitHub, in that order', async () => {
        const out = await create({ repo_id: 'nope', labels: ['atlas'] });
        expect(out.statusCode).toBe(400);
        expect(out.json().error).toBe('Repo nope is not in this project');
        const gl = await create({ repo_id: 'gl', labels: ['atlas'] });
        expect(gl.statusCode).toBe(400);
        expect(gl.json().error).toBe('gl is not a GitHub repo');
    });

    it('refuses the 21st source', async () => {
        await testDb
            .insertInto('github_issue_sources')
            .values(Array.from({ length: 20 }, () => ({ project_id: 'p1', repo_id: 'p1', labels: '["x"]' })))
            .execute();
        const res = await create({ repo_id: 'p1', labels: ['atlas'] });
        expect(res.statusCode).toBe(409);
        expect(res.json().error).toBe('A project holds at most 20 GitHub Issues sources');
    });

    it('c) refuses when GitHub answers 404 to the probe: 400 "…needs read and write access to Issues."', async () => {
        fetchMock.mockImplementation(async () => new Response('{}', { status: 404 }));
        const res = await create({ repo_id: 'p1', labels: ['atlas'] });
        expect(res.statusCode).toBe(400);
        expect(res.json().error).toBe(
            "GitHub refused acme/core with this repo's credential. It needs read and write access to Issues.",
        );
        expect((await app.inject({ method: 'GET', url: URL_ })).json()).toEqual([]);
    });

    it('d) saves when GitHub is unreachable', async () => {
        fetchMock.mockImplementation(async () => {
            throw new Error('connect ECONNREFUSED');
        });
        const res = await create({ repo_id: 'p1', labels: ['atlas'] });
        expect(res.statusCode).toBe(201);
    });

    it('e) a project viewer can GET but gets 403 on POST, PATCH and DELETE', async () => {
        const made = (await create({ repo_id: 'p1', labels: ['atlas'] })).json() as { id: number };
        const viewer = await createTestUser({ display_name: 'Viewer' });
        await addMember('p1', viewer.user.id, 'viewer');
        const h = { cookie: viewer.cookie };
        expect((await app.inject({ method: 'GET', url: URL_, headers: h })).statusCode).toBe(200);
        expect((await create({ repo_id: 'p1', labels: ['atlas'] }, h)).statusCode).toBe(403);
        const one = `${URL_}/${made.id}`;
        expect((await app.inject({ method: 'PATCH', url: one, payload: { labels: ['y'] }, headers: h })).statusCode).toBe(403);
        expect((await app.inject({ method: 'DELETE', url: one, headers: h })).statusCode).toBe(403);
    });

    it('f) PATCH changes labels and workflow_id; clearing the workflow with null sticks', async () => {
        await testDb.insertInto('workflows').values({ id: 'wf', project_id: 'p1', name: 'Build', input_kind: 'item' } as never).execute();
        const made = (await create({ repo_id: 'p1', labels: ['atlas'] })).json() as { id: number };
        const one = `${URL_}/${made.id}`;
        const set = await app.inject({ method: 'PATCH', url: one, payload: { labels: ['a', 'b'], workflow_id: 'wf' } });
        expect(set.statusCode).toBe(200);
        expect(set.json()).toMatchObject({ labels: ['a', 'b'], workflow_id: 'wf' });
        const cleared = await app.inject({ method: 'PATCH', url: one, payload: { workflow_id: null } });
        expect(cleared.json()).toMatchObject({ labels: ['a', 'b'], workflow_id: null });
        expect((await app.inject({ method: 'GET', url: URL_ })).json()).toMatchObject([{ workflow_id: null }]);

        const missing = await app.inject({ method: 'PATCH', url: `${URL_}/99999`, payload: { labels: ['x'] } });
        expect(missing.statusCode).toBe(404);
        expect(missing.json().error).toBe('Source not found');
        expect((await app.inject({ method: 'DELETE', url: one })).statusCode).toBe(204);
        const gone = await app.inject({ method: 'DELETE', url: one });
        expect(gone.statusCode).toBe(404);
        expect(gone.json().error).toBe('Source not found');
    });

    it("creates a source with a workflow, refusing another project's workflow", async () => {
        await insertProject('p2', 'TWO');
        await testDb.insertInto('workflows').values({ id: 'wf', project_id: 'p1', name: 'Build', input_kind: 'item' } as never).execute();
        await testDb.insertInto('workflows').values({ id: 'other', project_id: 'p2', name: 'Theirs', input_kind: 'item' } as never).execute();
        const bad = await create({ repo_id: 'p1', labels: ['atlas'], workflow_id: 'other' });
        expect(bad.statusCode).toBe(400);
        expect(bad.json().error).toBe('Theirs belongs to a different project');
        const made = await create({ repo_id: 'p1', labels: ['atlas'], workflow_id: 'wf' });
        expect(made.statusCode).toBe(201);
        expect(made.json()).toMatchObject({ workflow_id: 'wf' });
    });

    it('an empty PATCH returns the source unchanged; a non-numeric id is 404', async () => {
        const made = (await create({ repo_id: 'p1', labels: ['atlas'] })).json() as { id: number };
        const same = await app.inject({ method: 'PATCH', url: `${URL_}/${made.id}`, payload: {} });
        expect(same.statusCode).toBe(200);
        expect(same.json()).toMatchObject({ id: made.id, labels: ['atlas'] });
        expect((await app.inject({ method: 'PATCH', url: `${URL_}/99999`, payload: {} })).statusCode).toBe(404);
        expect((await app.inject({ method: 'PATCH', url: `${URL_}/abc`, payload: { labels: ['x'] } })).statusCode).toBe(404);
        expect((await app.inject({ method: 'DELETE', url: `${URL_}/abc` })).statusCode).toBe(404);
        expect((await app.inject({ method: 'GET', url: URL_ })).json()).toHaveLength(1);
    });

    it('404s every verb on an unknown project', async () => {
        const base = '/api/projects/nope/github-issue-sources';
        const res = await Promise.all([
            app.inject({ method: 'GET', url: base }),
            app.inject({ method: 'POST', url: base, payload: { repo_id: 'p1', labels: ['atlas'] } }),
            app.inject({ method: 'PATCH', url: `${base}/1`, payload: { labels: ['x'] } }),
            app.inject({ method: 'DELETE', url: `${base}/1` }),
        ]);
        for (const r of res) {
            expect(r.statusCode).toBe(404);
            expect(r.json()).toMatchObject({ error: 'Project not found' });
        }
    });

    it('g) no response body contains the credential token', async () => {
        const bodies: string[] = [];
        const made = await create({ repo_id: 'p1', labels: ['atlas'] });
        bodies.push(made.body);
        const id = (made.json() as { id: number }).id;
        bodies.push((await app.inject({ method: 'GET', url: URL_ })).body);
        bodies.push((await app.inject({ method: 'PATCH', url: `${URL_}/${id}`, payload: { labels: ['z'] } })).body);
        fetchMock.mockImplementation(async () => {
            throw new Error(`boom ${TOKEN}`);
        });
        bodies.push((await create({ repo_id: 'p1', labels: ['atlas'] })).body);
        fetchMock.mockImplementation(async () => new Response(JSON.stringify({ message: TOKEN }), { status: 401 }));
        bodies.push((await create({ repo_id: 'p1', labels: ['atlas'] })).body);
        for (const b of bodies) expect(b).not.toContain(TOKEN);
    });
});

describe('POST /api/projects/:projectId/github-issues-sync', () => {
    const SYNC = '/api/projects/p1/github-issues-sync';

    it('j) returns the result; 400 with no sources; 403 for a project member', async () => {
        const none = await app.inject({ method: 'POST', url: SYNC });
        expect(none.statusCode).toBe(400);
        expect(none.json().error).toBe('Add a GitHub Issues source on this project first');

        await create({ repo_id: 'p1', labels: ['atlas'] });
        const res = await app.inject({ method: 'POST', url: SYNC });
        expect(res.statusCode).toBe(200);
        expect(res.json()).toEqual({ imported: 0, queued: 0, needs_workflow: 0, updated: 0, comments_posted: 0 });
        expect(res.body).not.toContain(TOKEN);

        const member = await createTestUser({ display_name: 'Member' });
        await addMember('p1', member.user.id, 'member');
        expect((await app.inject({ method: 'POST', url: SYNC, headers: { cookie: member.cookie } })).statusCode).toBe(403);
        expect((await app.inject({ method: 'POST', url: '/api/projects/nope/github-issues-sync' })).statusCode).toBe(404);
    });
});
