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
import { gitlabApiBase, gitlabHost } from '../services/git-providers/gitlab.js';
import { githubHost } from '../services/github-host.js';

const TOKEN = 'glpat-canary-token-123';
const URL_ = '/api/projects/p1/gitlab-issue-sources';
let app: App;
let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(async () => {
    await truncateAll();
    app = await buildTestApp({ logger: false });
    await app.ready();
    const cred = await credentialsService.create({
        label: 'GL',
        host: 'gitlab',
        kind: 'pat',
        username: 'oauth2',
        token: TOKEN,
        scope: 'api',
        expires_at: null,
    } as never);
    await insertProject('p1', 'ATL', { git_url: `https://${gitlabHost()}/acme/platform/core.git`, credential_id: cred.id });
    await insertProjectRepo('p1', { id: 'bare', name: 'bare', git_url: `https://${gitlabHost()}/acme/bare.git` });
    await insertProjectRepo('p1', { id: 'gh', name: 'gh', git_url: `https://${githubHost()}/acme/x.git` });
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

describe('/api/projects/:projectId/gitlab-issue-sources', () => {
    it('a) creates a source owned by the caller, probing with the repo token at the GitLab API base only', async () => {
        const made = await create({ repo_id: 'p1', labels: ['atlas'] });
        expect(made.statusCode).toBe(201);
        expect(made.json()).toMatchObject({ project_id: 'p1', repo_id: 'p1', labels: ['atlas'], workflow_id: null, owner_user_id: TEST_USER_ID.admin });
        const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
        expect(url).toBe(`${gitlabApiBase()}/projects/acme%2Fplatform%2Fcore/issues?per_page=1`);
        expect((init.headers as Record<string, string>)['PRIVATE-TOKEN']).toBe(TOKEN);
        const list = (await app.inject({ method: 'GET', url: URL_ })).json() as unknown[];
        expect(list).toHaveLength(1);
        // GitHub's sources are a separate list.
        expect((await app.inject({ method: 'GET', url: '/api/projects/p1/github-issue-sources' })).json()).toEqual([]);
    });

    it('b) refuses a repo with no credential, and a GitHub repo, with the GitLab wording', async () => {
        const bare = await create({ repo_id: 'bare', labels: ['atlas'] });
        expect(bare.statusCode).toBe(409);
        expect(bare.json().error).toBe('Attach a GitLab credential to bare on the Repos tab first');
        const gh = await create({ repo_id: 'gh', labels: ['atlas'] });
        expect(gh.statusCode).toBe(400);
        expect(gh.json().error).toBe('gh is not a GitLab repo');
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it("c) refuses when GitLab answers 403 to the probe with the role hint", async () => {
        fetchMock.mockImplementation(async () => new Response('{}', { status: 403 }));
        const res = await create({ repo_id: 'p1', labels: ['atlas'] });
        expect(res.statusCode).toBe(400);
        expect(res.json().error).toBe(
            "GitLab refused acme/platform/core with this repo's credential. It needs the api scope and the Reporter role or higher.",
        );
        expect((await app.inject({ method: 'GET', url: URL_ })).json()).toEqual([]);
    });

    it('refuses the label filters GitLab reads as wildcards, and a comma, on create and on edit', async () => {
        for (const labels of [['None'], ['any'], ['a,b']]) {
            const res = await create({ repo_id: 'p1', labels });
            expect(res.statusCode).toBe(400);
            expect(res.json().error).toBe('A GitLab label cannot be None or Any, or contain a comma');
        }
        const made = (await create({ repo_id: 'p1', labels: ['atlas'] })).json() as { id: number };
        const bad = await app.inject({ method: 'PATCH', url: `${URL_}/${made.id}`, payload: { labels: ['atlas', 'Any'] } });
        expect(bad.statusCode).toBe(400);
        const ok = await app.inject({ method: 'PATCH', url: `${URL_}/${made.id}`, payload: { labels: ['team::core'] } });
        expect(ok.json()).toMatchObject({ labels: ['team::core'] });
    });

    it('a project viewer can GET but not write; no body carries the token', async () => {
        const made = await create({ repo_id: 'p1', labels: ['atlas'] });
        const viewer = await createTestUser({ display_name: 'Viewer' });
        await addMember('p1', viewer.user.id, 'viewer');
        const h = { cookie: viewer.cookie };
        expect((await app.inject({ method: 'GET', url: URL_, headers: h })).statusCode).toBe(200);
        expect((await create({ repo_id: 'p1', labels: ['atlas'] }, h)).statusCode).toBe(403);
        const one = `${URL_}/${(made.json() as { id: number }).id}`;
        expect((await app.inject({ method: 'PATCH', url: one, payload: { labels: ['y'] }, headers: h })).statusCode).toBe(403);
        expect((await app.inject({ method: 'DELETE', url: one, headers: h })).statusCode).toBe(403);
        fetchMock.mockImplementation(async () => new Response(JSON.stringify({ message: TOKEN }), { status: 401 }));
        const refused = await create({ repo_id: 'p1', labels: ['atlas'] });
        for (const b of [made.body, refused.body]) expect(b).not.toContain(TOKEN);
        expect((await app.inject({ method: 'DELETE', url: one })).statusCode).toBe(204);
        expect(await testDb.selectFrom('gitlab_issue_sources').selectAll().execute()).toHaveLength(0);
    });
});

describe('POST /api/projects/:projectId/gitlab-issues-sync', () => {
    const SYNC = '/api/projects/p1/gitlab-issues-sync';

    it('returns the result; 400 with no sources; 403 for a project member', async () => {
        const none = await app.inject({ method: 'POST', url: SYNC });
        expect(none.statusCode).toBe(400);
        expect(none.json().error).toBe('Add a GitLab Issues source on this project first');
        await create({ repo_id: 'p1', labels: ['atlas'] });
        const res = await app.inject({ method: 'POST', url: SYNC });
        expect(res.statusCode).toBe(200);
        expect(res.json()).toEqual({ imported: 0, queued: 0, needs_workflow: 0, updated: 0, comments_posted: 0 });
        const member = await createTestUser({ display_name: 'Member' });
        await addMember('p1', member.user.id, 'member');
        expect((await app.inject({ method: 'POST', url: SYNC, headers: { cookie: member.cookie } })).statusCode).toBe(403);
        expect((await app.inject({ method: 'POST', url: '/api/projects/nope/gitlab-issues-sync' })).statusCode).toBe(404);
    });
});
