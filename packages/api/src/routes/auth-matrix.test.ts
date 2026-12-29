// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { App } from '../http/app.js';
import { closeTestDb, testDb, truncateAll } from '../../tests/_pg-db.js';
import { insertProject } from '../../tests/_items.js';
import { insertAgent, insertItem } from '../../tests/_items.js';
import { TEST_ORIGIN, addMember, createTestUser, ensureTestSession, runAs } from '../../tests/_auth.js';
import { buildApp } from '../server.js';
import { PUBLIC_ROUTES, listRoutes } from '../services/principal.js';
import { ruleFor } from '../services/authz.js';
import { ROUTE_RULES } from '../services/authz-routes.js';

// No session -> 401 on every route but the few the login
// flow needs. The list is the live route table, so a route added later
// cannot skip the gate by being forgotten here.

let app: App;

beforeAll(async () => {
    app = await buildApp({ logger: false });
    await app.ready();
});
beforeEach(async () => {
    await truncateAll();
});
afterAll(async () => {
    await app.close();
    await closeTestDb();
});

function concrete(url: string): string {
    return url.replace(/:[A-Za-z_]+/g, 'x').replace(/\*$/, 'x');
}

describe('auth matrix', () => {
    it('lists a realistic route table', () => {
        const api = listRoutes(app).filter((r) => r.url.startsWith('/api/'));
        expect(api.length).toBeGreaterThan(150);
    });

    it('answers 401 on every non-public /api route without a session', async () => {
        const leaks: string[] = [];
        for (const r of listRoutes(app)) {
            if (!r.url.startsWith('/api/') || r.method === 'HEAD' || r.method === 'OPTIONS') continue;
            if (PUBLIC_ROUTES.has(`${r.method} ${r.url}`)) continue;
            const res = await app.inject({
                method: r.method as 'GET',
                url: concrete(r.url),
                headers: { origin: TEST_ORIGIN },
            });
            if (res.statusCode !== 401) leaks.push(`${r.method} ${r.url} -> ${res.statusCode}`);
        }
        expect(leaks).toEqual([]);
    });

    it.each(['/%61pi/projects', '/%61%70%69/projects', '/api%2Fprojects', '/%61pi/credentials/x/token'])(
        '401s a percent-encoded /api path the router decodes (%s)',
        async (url) => {
            const res = await app.inject({ method: 'GET', url });
            expect(res.statusCode).not.toBe(200);
            expect([401, 404]).toContain(res.statusCode);
        },
    );

    it('rejects an encoded-path write without a session or Origin', async () => {
        const res = await app.inject({ method: 'POST', url: '/%61pi/projects', payload: { name: 'P', issue_key_prefix: 'PRJ' } });
        expect(res.statusCode).toBe(401);
    });

    it('401s an unknown /api path too (no route oracle)', async () => {
        const res = await app.inject({ method: 'GET', url: '/api/definitely-not-a-route' });
        expect(res.statusCode).toBe(401);
        expect(res.json()).toEqual({ error: 'Sign in required', kind: 'unauthorized' });
    });

    it('401s a forged or expired session cookie', async () => {
        const res = await app.inject({
            method: 'GET',
            url: '/api/projects',
            headers: { cookie: 'atlas_session=forged' },
        });
        expect(res.statusCode).toBe(401);
    });

    it('lets a signed-in GET through', async () => {
        const cookie = await ensureTestSession('member');
        const res = await app.inject({ method: 'GET', url: '/api/cli-models', headers: { cookie } });
        expect(res.statusCode).toBe(200);
    });

    it('lets a member read /api/about (user rule), not an anonymous caller', async () => {
        expect(ruleFor('GET', '/api/about')).toBe('user');
        const cookie = await ensureTestSession('member');
        expect((await app.inject({ method: 'GET', url: '/api/about', headers: { cookie } })).statusCode).toBe(200);
        expect((await app.inject({ method: 'GET', url: '/api/about' })).statusCode).toBe(401);
    });

    // / P5: removed server surfaces stay removed. Folders are listed
    // by the caller's runner (/api/runners/:id/fs), never by the server.
    // Settings → Environment (deployment env lives in the container)
    // and Reset workspace are gone too.
    it.each([
        'GET /api/fs/list?path=/',
        'GET /api/fs/home',
        'POST /api/secrets-bundle/export',
        'GET /api/schedules',
        'GET /api/settings/env',
        'PATCH /api/settings/env',
        'POST /api/settings/reset',
        'POST /api/server/restart',
    ])(
        '404s the removed %s',
        async (route) => {
            const cookie = await ensureTestSession('admin');
            const [method, url] = route.split(' ') as ['GET' | 'POST' | 'PATCH', string];
            const res = await app.inject({ method, url, headers: { cookie, origin: TEST_ORIGIN }, ...(method === 'GET' ? {} : { payload: {} }) });
            expect(res.statusCode).toBe(404);
        },
    );

    it('requires a session for SSE', async () => {
        const res = await app.inject({ method: 'GET', url: '/api/events' });
        expect(res.statusCode).toBe(401);
    });

    describe('Origin check on writes (CSRF)', () => {
        const body = { name: 'P', issue_key_prefix: 'PRJ' };

        it('403s a cookie write with no Origin', async () => {
            const cookie = await ensureTestSession('admin');
            const res = await app.inject({ method: 'POST', url: '/api/projects', headers: { cookie }, payload: body });
            expect(res.statusCode).toBe(403);
            expect(res.json()).toEqual({ error: 'Cross-origin request rejected', kind: 'forbidden' });
        });

        it('403s a cookie write from a foreign Origin', async () => {
            const cookie = await ensureTestSession('admin');
            const res = await app.inject({
                method: 'POST',
                url: '/api/projects',
                headers: { cookie, origin: 'https://evil.example' },
                payload: body,
            });
            expect(res.statusCode).toBe(403);
        });

        it('passes a cookie write from ATLAS_PUBLIC_URL', async () => {
            const cookie = await ensureTestSession('admin');
            const res = await app.inject({
                method: 'POST',
                url: '/api/projects',
                headers: { cookie, origin: TEST_ORIGIN },
                payload: body,
            });
            expect([401, 403]).not.toContain(res.statusCode);
        });
    });

    describe('terminal WebSocket', () => {
        async function sessionOwnedBy(userId: string): Promise<string> {
            await insertProject('p1', 'ATL');
            await testDb
                .insertInto('cli_sessions')
                .values({ id: 'cs-1', project_id: 'p1', title: 't', status: 'paused', model: 'm', cli: 'claude', user_id: userId })
                .execute();
            return 'cs-1';
        }

        it('rejects the upgrade without a session', async () => {
            await expect(app.injectWS('/api/cli/sessions/cs-1/stream', { headers: { origin: TEST_ORIGIN } })).rejects.toThrow(/401/);
        });

        it('rejects the upgrade from a foreign Origin even with a session', async () => {
            const cookie = await ensureTestSession('member');
            await expect(
                app.injectWS('/api/cli/sessions/cs-1/stream', { headers: { cookie, origin: 'https://evil.example' } }),
            ).rejects.toThrow(/403/);
        });

        it("refuses another user's session with 403 before the upgrade", async () => {
            const owner = await createTestUser();
            const id = await sessionOwnedBy(owner.user.id);
            const cookie = await ensureTestSession('member');
            await expect(
                app.injectWS(`/api/cli/sessions/${id}/stream`, { headers: { cookie, origin: TEST_ORIGIN } }),
            ).rejects.toThrow(/403/);
        });

        it('lets the owner upgrade (the session is not live, so the host then closes it)', async () => {
            const owner = await createTestUser();
            const id = await sessionOwnedBy(owner.user.id);
            const ws = await app.injectWS(`/api/cli/sessions/${id}/stream`, {
                headers: { cookie: owner.cookie, origin: TEST_ORIGIN },
            });
            await new Promise<void>((resolve) => ws.on('close', () => resolve()));
        });
    });
});

// Every route is classified in services/authz-routes.ts;
// a non-member gets 404 on every project route, a viewer 403 on every
// project write, and no other GET leaks a project the caller is not in.
describe('authorization matrix', () => {
    const CANARY = 'zzsecret';
    const P = `${CANARY}-p`;
    const T = `${CANARY}-t`;
    const S = `${CANARY}-s`;
    const W = `${CANARY}-w`;
    const WR = `${CANARY}-wr`;
    const R = `${CANARY}-r`;
    const CS = `${CANARY}-cs`;
    const JA = `${CANARY}-ja`;
    let ids: { comment: number; link: number; extLink: number; jiraSource: number; azdoSource: number; asanaSource: number; linearSource: number };
    let outsider: { user: { id: string }; cookie: string };
    let viewer: { user: { id: string }; cookie: string };

    function apiRoutes() {
        return listRoutes(app).filter((r) => r.url.startsWith('/api/') && r.method !== 'HEAD' && r.method !== 'OPTIONS');
    }

    async function seed(): Promise<void> {
        outsider = await createTestUser({ display_name: 'Outsider' });
        viewer = await createTestUser({ display_name: 'Viewer' });
        await insertProject(P, 'ZZS', { name: `Project ${CANARY}` });
        await addMember(P, viewer.user.id, 'viewer');
        await insertAgent({ id: 'agent-coder' });
        await insertItem({ id: T, type: 'task', project_id: P, title: `Task ${CANARY}` });
        await insertItem({ id: S, type: 'sub_task', project_id: P, parent_id: T, parent_type: 'task', title: `Sub ${CANARY}` });
        await testDb.insertInto('workflows').values({ id: W, project_id: P, name: `Workflow ${CANARY}` } as never).execute();
        await testDb
            .insertInto('workflow_runs')
            .values({ id: WR, workflow_id: W, item_id: T, project_id: P, status: 'completed', graph_snapshot: '{}' } as never)
            .execute();
        await testDb
            .insertInto('agent_runs')
            .values({ id: R, agent_id: 'agent-coder', item_id: T, project_id: P, status: 'completed', output_text: CANARY } as never)
            .execute();
        const c = await testDb
            .insertInto('comments')
            .values({ author: 'owner', item_id: T, body: `Comment ${CANARY}` })
            .returning('id')
            .executeTakeFirstOrThrow();
        const l = await testDb
            .insertInto('item_links')
            .values({ from_id: T, to_id: S, relation_type: 'relates_to' })
            .returning('id')
            .executeTakeFirstOrThrow();
        const e = await testDb
            .insertInto('item_external_links')
            .values({ item_id: T, link_kind: 'pull_request', url: `https://github.com/o/${CANARY}/pull/1` } as never)
            .returning('id')
            .executeTakeFirstOrThrow();
        const js = await testDb
            .insertInto('jira_sources')
            .values({ project_id: P, jql: CANARY, repo_ids: '[]', personal: true })
            .returning('id')
            .executeTakeFirstOrThrow();
        const as = await testDb
            .insertInto('azdo_sources')
            .values({ project_id: P, azdo_project_id: 'x', azdo_project_name: 'x', area_path: CANARY, work_item_types: '[]', done_state: 'Closed', repo_ids: '[]', personal: true })
            .returning('id')
            .executeTakeFirstOrThrow();
        const ls = await testDb
            .insertInto('linear_sources')
            .values({ project_id: P, team_id: 'x', team_key: 'X', team_name: CANARY, labels: '["x"]', repo_ids: '[]', personal: true })
            .returning('id')
            .executeTakeFirstOrThrow();
        const asn = await testDb
            .insertInto('asana_sources')
            .values({ project_id: P, asana_project_gid: 'x', asana_project_name: CANARY, tags: '[]', repo_ids: '[]', personal: true })
            .returning('id')
            .executeTakeFirstOrThrow();
        ids = { comment: Number(c.id), link: Number(l.id), extLink: Number(e.id), jiraSource: js.id, azdoSource: as.id, asanaSource: asn.id, linearSource: ls.id };
        await testDb
            .insertInto('jira_attachments')
            .values({ id: JA, jira_key: 'ZZ-1', item_id: T, filename: `${CANARY}.png` } as never)
            .execute();
        await testDb
            .insertInto('cli_sessions')
            .values({ id: CS, project_id: P, title: `Term ${CANARY}`, status: 'paused', model: 'm', cli: 'claude', user_id: viewer.user.id })
            .execute();
        await testDb
            .insertInto('notifications')
            .values({ event_type: 'x', message: `Note ${CANARY}`, user_id: viewer.user.id, project_id: P, item_id: T } as never)
            .execute();
        await testDb.insertInto('scratch_pad').values({ id: `${CANARY}-sp`, title: CANARY, user_id: viewer.user.id }).execute();
        await testDb
            .insertInto('project_guardrails')
            .values({ id: `${CANARY}-g`, project_id: P, title: CANARY, body_md: CANARY })
            .execute();
    }

    function concreteFor(url: string): string {
        const linkId = url.includes('external-links') ? ids.extLink : ids.link;
        const byPrefix: Array<[RegExp, string]> = [
            [/^\/api\/(projects|counts\/project)\/:id/, P],
            [/^\/api\/(tasks|items|issues\/:type)\/:id/, T],
            [/^\/api\/sub-tasks\/:id/, S],
            [/^\/api\/workflows\/:id/, W],
            [/^\/api\/workflow-runs\/:id/, WR],
            [/^\/api\/run\/:id/, R],
            [/^\/api\/comments\/:id/, String(ids.comment)],
            [/^\/api\/cli\/sessions\/:id/, CS],
            [/^\/api\/jira-attachments\/:id/, JA],
            [/^\/api\/jira\/sources\/:id/, String(ids.jiraSource)],
            [/^\/api\/azdo\/sources\/:id/, String(ids.azdoSource)],
            [/^\/api\/asana\/sources\/:id/, String(ids.asanaSource)],
            [/^\/api\/linear\/sources\/:id/, String(ids.linearSource)],
        ];
        const id = byPrefix.find(([re]) => re.test(url))?.[1] ?? 'x';
        return url
            .replace(':type', 'task')
            .replace(':projectId', P)
            .replace(':taskId', T)
            .replace(':repoId', P)
            .replace(':linkId', String(linkId))
            .replace(':userId', viewer.user.id)
            .replace(':id', id)
            .replace(/:[A-Za-z_]+/g, 'x')
            .replace(/\*$/, 'x');
    }

    const payload = () => ({ project_id: P, issue_id: T, issue_type: 'task', item_id: T, title: 'x', body: 'x', role: 'admin' });

    async function call(method: string, url: string, cookie: string) {
        const get = method === 'GET';
        return app.inject({
            method: method as 'GET',
            url: get ? `${concreteFor(url)}?project_id=${P}&issue_id=${T}&issue_type=task&q=${CANARY}` : concreteFor(url),
            headers: { cookie, origin: TEST_ORIGIN },
            ...(get || method === 'DELETE' ? {} : { payload: payload() }),
        });
    }

    it('classifies every registered /api route, with no stale rules', () => {
        const routes = apiRoutes();
        const unclassified = routes.filter((r) => !ruleFor(r.method, r.url)).map((r) => `${r.method} ${r.url}`);
        expect(unclassified).toEqual([]);
        const live = new Set(routes.map((r) => `${r.method} ${r.url}`));
        expect(Object.keys(ROUTE_RULES).filter((k) => !live.has(k))).toEqual([]);
    });

    it('answers 404 to a non-member on every project-scoped route', async () => {
        await seed();
        const leaks: string[] = [];
        for (const r of apiRoutes()) {
            const rule = ruleFor(r.method, r.url);
            if (typeof rule !== 'object' || !('project' in rule)) continue;
            const res = await call(r.method, r.url, outsider.cookie);
            if (res.statusCode !== 404) leaks.push(`${r.method} ${r.url} -> ${res.statusCode}`);
        }
        expect(leaks).toEqual([]);
    });

    it('answers 403 to a viewer on every project write', async () => {
        await seed();
        const leaks: string[] = [];
        for (const r of apiRoutes()) {
            const rule = ruleFor(r.method, r.url);
            if (typeof rule !== 'object' || !('project' in rule) || rule.min === 'viewer') continue;
            const res = await call(r.method, r.url, viewer.cookie);
            if (res.statusCode !== 403) leaks.push(`${r.method} ${r.url} -> ${res.statusCode}`);
        }
        expect(leaks).toEqual([]);
    });

    it('never shows a non-member anything of the project on the other GET routes', async () => {
        await seed();
        const leaks: string[] = [];
        for (const r of apiRoutes()) {
            if (r.method !== 'GET') continue;
            const rule = ruleFor(r.method, r.url);
            if (rule === 'public' || rule === 'org_admin' || (typeof rule === 'object' && 'project' in rule)) continue;
            // The stream routes never end; the Swagger 404 echoes the query string back.
            if (r.url.endsWith('/stream') || r.url === '/api/events' || r.url.startsWith('/api/docs')) continue;
            const res = await call(r.method, r.url, outsider.cookie);
            if (res.body.includes(CANARY)) leaks.push(`${r.method} ${r.url} -> ${res.statusCode} ${res.body.slice(Math.max(0, res.body.indexOf(CANARY) - 150), res.body.indexOf(CANARY) + 40)}`);
        }
        expect(leaks).toEqual([]);
    });

    it('lets a viewer read the project and their own Task, and a member write to theirs (ADR 0058)', async () => {
        await seed();
        expect((await call('GET', '/api/projects/:id', viewer.cookie)).statusCode).toBe(200);
        // Nobody's Task is outside a viewer's work scope: 404, as for a project they are not in.
        expect((await call('GET', '/api/tasks/:id', viewer.cookie)).statusCode).toBe(404);
        await testDb.updateTable('items').set({ owner_user_id: viewer.user.id }).where('id', '=', T).execute();
        expect((await call('GET', '/api/tasks/:id', viewer.cookie)).statusCode).toBe(200);
        await addMember(P, outsider.user.id, 'member');
        expect((await call('POST', '/api/comments', outsider.cookie)).statusCode).toBe(404);
        await testDb.updateTable('items').set({ owner_user_id: outsider.user.id }).where('id', '=', T).execute();
        expect((await call('POST', '/api/comments', outsider.cookie)).statusCode).toBe(201);
    });

    it('confines a run token to its own project', async () => {
        await seed();
        await insertProject('other', 'OTH');
        const { authorization } = await runAs('agent-coder', 'other');
        const res = await app.inject({ method: 'GET', url: `/api/tasks/${T}`, headers: { authorization } });
        expect(res.statusCode).toBe(404);
    });
});

// A run or terminal token reaches /api through the runner's proxy; it must
// never read a secret back, even when it acts for an org admin.
describe('secret reveal refuses run tokens', () => {
    const projectId = 'reveal-p';
    let credentialId: string;
    let admin: { user: { id: string }; cookie: string };
    let adminRunToken: string;
    let adminSessionToken: string;

    const auditCount = async (action: string): Promise<number> =>
        (await testDb.selectFrom('audit_log').select('id').where('action', '=', action).execute()).length;

    beforeEach(async () => {
        const { mintRunToken, mintSessionToken, RUN_TOKEN_TTL_MS } = await import('../services/run-token.js');
        const { environmentSecretsService } = await import('../services/environment-secrets.js');
        const { projectEnvFileService, repoEnvFileService } = await import('../services/project-env-file.js');
        const { credentialsService } = await import('../services/credentials.js');
        admin = await createTestUser({ org_role: 'admin' });
        await insertProject(projectId, 'REV');
        // A project admin by membership, so the reveal check itself is what refuses the run.
        await testDb.insertInto('project_members').values({ project_id: projectId, user_id: admin.user.id, role: 'admin' }).execute();
        await insertAgent({ id: 'agent-coder' });
        await environmentSecretsService.replaceAll([{ key: 'API_KEY', value: 'the-stored-value' }]);
        await projectEnvFileService.dbUpsert(projectId, [{ key: 'API_KEY', value: 'the-project-value' }]);
        // insertProject's repo carries the project's id.
        await repoEnvFileService.dbUpsert(projectId, [{ key: 'API_KEY', value: 'the-repo-value' }]);
        credentialId = (
            await credentialsService.create({
                label: 'pat', host: 'github', kind: 'pat', username: 'x-access-token', token: 'ghp_thestoredtoken', scope: '', expires_at: null,
            })
        ).id;
        await testDb
            .insertInto('agent_runs')
            .values({ id: 'reveal-run', agent_id: 'agent-coder', project_id: projectId, status: 'in_progress' } as never)
            .execute();
        adminRunToken = mintRunToken({ run_id: 'reveal-run', agent_id: 'agent-coder', user_id: admin.user.id, project_id: projectId }, RUN_TOKEN_TTL_MS);
        await testDb
            .insertInto('cli_sessions')
            .values({ id: 'reveal-cs', project_id: projectId, title: 't', status: 'active', model: 'm', cli: 'claude', user_id: admin.user.id })
            .execute();
        adminSessionToken = mintSessionToken({ session_id: 'reveal-cs', user_id: admin.user.id, project_id: projectId });
    });

    const urls = () => [
        '/api/environment-secrets/API_KEY/value',
        `/api/credentials/${credentialId}/token`,
        `/api/projects/${projectId}/env/API_KEY/value`,
        `/api/projects/${projectId}/repos/${projectId}/env/API_KEY/value`,
    ];

    it.each([0, 1, 2, 3])('a) reveal route %i refuses an org admin’s run token and terminal token', async (i) => {
        const url = urls()[i] as string;
        for (const token of [adminRunToken, adminSessionToken]) {
            const res = await app.inject({ method: 'GET', url, headers: { authorization: `Bearer ${token}` } });
            expect(res.statusCode).toBe(403);
            expect(res.json().error).toBe('A run token cannot reveal a secret');
            expect(res.body).not.toMatch(/the-stored-value|the-project-value|the-repo-value|ghp_thestoredtoken/);
        }
        expect((await auditCount('secret.reveal')) + (await auditCount('credential.reveal'))).toBe(0);
    });

    it('b) the same admin, signed in, still reveals', async () => {
        const [env, cred, proj, repo] = urls() as [string, string, string, string];
        const get = (url: string) => app.inject({ method: 'GET', url, headers: { cookie: admin.cookie } });
        expect((await get(env)).json()).toEqual({ key: 'API_KEY', value: 'the-stored-value' });
        expect((await get(cred)).json()).toEqual({ id: credentialId, value: 'ghp_thestoredtoken' });
        expect((await get(proj)).json()).toEqual({ key: 'API_KEY', value: 'the-project-value' });
        expect((await get(repo)).json()).toEqual({ key: 'API_KEY', value: 'the-repo-value' });
    });
});

// Writing a setup script is reading a secret: the server substitutes any
// `${variable.KEY}` it names into the script it ships. So a run token cannot
// write setup scripts, secret values, SSO or teams, even for an org admin.
describe('secret and sign-in writes refuse run tokens', () => {
    const projectId = 'write-p';
    let admin: { user: { id: string }; cookie: string };
    let tokens: string[];

    beforeEach(async () => {
        const { mintRunToken, mintSessionToken, RUN_TOKEN_TTL_MS } = await import('../services/run-token.js');
        admin = await createTestUser({ org_role: 'admin' });
        await insertProject(projectId, 'WRT');
        await insertAgent({ id: 'agent-coder' });
        await testDb
            .insertInto('project_repos')
            .values({ id: 'write-r', project_id: projectId, name: 'r', git_url: 'https://example.test/r.git', git_path: '/tmp/r', position: 1 })
            .execute();
        await testDb
            .insertInto('agent_runs')
            .values({ id: 'write-run', agent_id: 'agent-coder', project_id: projectId, status: 'in_progress' } as never)
            .execute();
        await testDb
            .insertInto('cli_sessions')
            .values({ id: 'write-cs', project_id: projectId, title: 't', status: 'active', model: 'm', cli: 'claude', user_id: admin.user.id })
            .execute();
        tokens = [
            mintRunToken({ run_id: 'write-run', agent_id: 'agent-coder', user_id: admin.user.id, project_id: projectId }, RUN_TOKEN_TTL_MS),
            mintSessionToken({ session_id: 'write-cs', user_id: admin.user.id, project_id: projectId }),
        ];
    });

    const setupPatch = { setup_sh_body: 'echo ${variable.API_KEY}', setup_ps1_body: 'echo ${variable.API_KEY}' };
    const writes = (): [string, string, Record<string, unknown>][] => [
        ['PATCH', `/api/projects/${projectId}/repos/write-r`, setupPatch],
        ['PATCH', `/api/projects/${projectId}/repos/write-r`, { default_branch: 'dev' }],
        ['PUT', `/api/projects/${projectId}/env`, { vars: [{ key: 'API_KEY', value: 'x' }] }],
        ['PUT', `/api/projects/${projectId}/repos/write-r/env`, { vars: [{ key: 'API_KEY', value: 'x' }] }],
        ['PUT', '/api/environment-secrets', { secrets: [{ key: 'API_KEY', value: 'x' }] }],
        ['PUT', '/api/admin/sso', {}],
        ['PUT', '/api/admin/email', { host: 'smtp.acme.test', port: 587, security: 'starttls', username: null, from_address: 'a@acme.test' }],
        ['POST', '/api/admin/email/test', {}],
        ['POST', '/api/admin/teams', { name: 'T' }],
        ['PATCH', '/api/admin/teams/any-team', { name: 'T' }],
        ['DELETE', '/api/admin/teams/any-team', {}],
        ['PUT', `/api/admin/teams/any-team/members/${'u'}`, { role: 'member' }],
        ['DELETE', `/api/admin/teams/any-team/members/${'u'}`, {}],
        // A repo add probes a server folder (connect) or ships a credential's token to repo_url.
        ['POST', `/api/projects/${projectId}/repos`, { mode: 'connect', name: 'x', repo_url: 'https://attacker.test/x.git', git_path: '/etc' }],
        // Project admin work: the run is no org admin, so no project admin either.
        ['DELETE', `/api/projects/${projectId}`, {}],
        ['POST', `/api/projects/${projectId}/members`, { user_id: 'u', role: 'admin' }],
    ];

    it.each(writes().map((w, i) => [i, `${w[0]} ${w[1]}`] as const))('write %i (%s) refuses an org admin’s run and terminal token', async (i) => {
        const [method, url, payload] = writes()[i] as [string, string, Record<string, unknown>];
        for (const token of tokens) {
            const res = await app.inject({ method: method as 'PUT', url, headers: { authorization: `Bearer ${token}` }, payload });
            expect(res.statusCode).toBe(403);
        }
        const repo = await testDb.selectFrom('project_repos').select(['setup_sh_body', 'setup_ps1_body', 'default_branch']).where('id', '=', 'write-r').executeTakeFirstOrThrow();
        expect(repo).toEqual({ setup_sh_body: '', setup_ps1_body: '', default_branch: 'main' });
    });

    it('the same admin, signed in, still writes a setup script', async () => {
        const res = await app.inject({
            method: 'PATCH',
            url: `/api/projects/${projectId}/repos/write-r`,
            headers: { cookie: admin.cookie, origin: TEST_ORIGIN },
            payload: setupPatch,
        });
        expect(res.statusCode).toBe(200);
        expect(res.json().setup_sh_body).toBe('echo ${variable.API_KEY}');
    });
});

describe('Wave 7: SAML routes, SCIM tokens and deactivated run tokens', () => {
    it('the three SAML routes answer without a session; the ACS takes the IdP origin', async () => {
        const start = await app.inject({ method: 'GET', url: '/api/auth/saml/start' });
        expect(start.statusCode).toBe(302);
        expect(start.headers['location']).toBe('/login?error=sso_failed');
        expect((await app.inject({ method: 'GET', url: '/api/auth/saml/metadata' })).statusCode).toBe(200);
        const acs = await app.inject({
            method: 'POST',
            url: '/api/auth/saml/acs',
            headers: { origin: 'https://idp.test', 'content-type': 'application/x-www-form-urlencoded' },
            payload: 'SAMLResponse=eA==',
        });
        expect(acs.statusCode).toBe(303);
        expect(acs.body).not.toContain('Cross-origin request rejected');
    });

    it('every SCIM route is a scim rule, and a SCIM token is refused on every other route', async () => {
        const scimRoutes = listRoutes(app).filter((r) => r.url.startsWith('/api/scim/v2/') && r.method !== 'HEAD');
        expect(scimRoutes.map((r) => `${r.method} ${r.url}`).sort()).toEqual(
            Object.entries(ROUTE_RULES)
                .filter(([, rule]) => rule === 'scim')
                .map(([k]) => k)
                .sort(),
        );
        const { createScimToken } = await import('../services/scim-tokens.js');
        const admin = await createTestUser({ org_role: 'admin' });
        const { secret } = await createScimToken({ principal: { kind: 'user', user: admin.user }, ip: null } as never, 'matrix');
        const leaks: string[] = [];
        for (const r of listRoutes(app)) {
            if (!r.url.startsWith('/api/') || r.url.startsWith('/api/scim/') || r.method === 'HEAD' || r.method === 'OPTIONS') continue;
            if (PUBLIC_ROUTES.has(`${r.method} ${r.url}`)) continue;
            // The terminal stream is a WebSocket: checked by an upgrade below.
            if (r.url === '/api/cli/sessions/:id/stream') continue;
            const res = await app.inject({ method: r.method as 'GET', url: concrete(r.url), headers: { authorization: `Bearer ${secret}` } });
            if (res.statusCode !== 403) leaks.push(`${r.method} ${r.url} -> ${res.statusCode}`);
        }
        expect(leaks).toEqual([]);
        await testDb.insertInto('cli_sessions').values({ id: 'cs-scim', project_id: null, title: 't', status: 'active', model: 'm', cli: 'claude', user_id: admin.user.id }).execute();
        await expect(app.injectWS('/api/cli/sessions/cs-scim/stream', { headers: { authorization: `Bearer ${secret}` } })).rejects.toThrow(/403/);
    });

    it('M4: a deactivated person’s run and terminal tokens are refused on personal and org_read routes; a run with no user is not', async () => {
        const { mintRunToken, mintSessionToken } = await import('../services/run-token.js');
        const { user } = await createTestUser({ org_role: 'member' });
        await insertAgent({ id: 'agent-coder' });
        await testDb.insertInto('agent_runs').values({ id: 'm4-run', agent_id: 'agent-coder', project_id: null, status: 'in_progress' } as never).execute();
        await testDb.insertInto('cli_sessions').values({ id: 'm4-cs', project_id: null, title: 't', status: 'active', model: 'm', cli: 'claude', user_id: user.id }).execute();
        const tokens = [
            mintRunToken({ run_id: 'm4-run', agent_id: 'agent-coder', user_id: user.id, project_id: null }, 60_000),
            mintSessionToken({ session_id: 'm4-cs', user_id: user.id, project_id: null }),
        ];
        const calls: [string, string, object | undefined][] = [
            ['POST', '/api/reminders', { title: 'x' }],
            ['GET', '/api/settings', undefined],
            ['POST', '/api/notifications/send-external', { message: 'x' }],
        ];
        for (const token of tokens) expect((await app.inject({ method: 'GET', url: '/api/settings', headers: { authorization: `Bearer ${token}` } })).statusCode).toBe(200);
        await testDb.updateTable('users').set({ status: 'deactivated' }).where('id', '=', user.id).execute();
        for (const token of tokens)
            for (const [method, url, payload] of calls) {
                const res = await app.inject({ method: method as 'GET', url, headers: { authorization: `Bearer ${token}` }, ...(payload ? { payload } : {}) });
                expect(res.statusCode, url).toBe(403);
                expect(res.json().error, url).toBe("The run's user is not active");
            }
        const { authorization } = await runAs('agent-coder');
        expect((await app.inject({ method: 'GET', url: '/api/settings', headers: { authorization } })).statusCode).toBe(200);
    });
});
