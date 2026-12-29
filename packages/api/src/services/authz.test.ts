// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
// Authz helper: subjects for each principal kind, visible projects,
// the scope helpers, and the preHandler's fail-closed edges.
import type { App, Req } from '../http/app.js';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { sql } from 'kysely';
import { buildTestApp, createTestUser, runAs } from '../../tests/_auth.js';
import { closeTestDb, testDb, truncateAll } from '../../tests/_pg-db.js';
import { insertAgent, insertItem, insertProject } from '../../tests/_items.js';
import { db } from '../db/kysely-client.js';
import {
    itemWorkCols,
    keepVisible,
    requireProjectRole,
    runSpendCols,
    scopeProjects,
    scopeProjectsOrNull,
    viewerOf,
    visibleProjectIds,
    visibleWhere,
    workflowRunWorkCols,
    workWhere,
} from './authz.js';
import type { IRunClaims } from './principal.js';

const rq = (principal: unknown) => ({ principal }) as unknown as Req;
const runP = (over: Partial<IRunClaims>) => rq({ kind: 'run', run: { run_id: 'r', agent_id: 'a', user_id: null, project_id: null, exp: 0, ...over } });

let app: App;

beforeAll(async () => {
    app = await buildTestApp({ as: 'anonymous' });
    app.get('/api/__unclassified', async () => ({ ok: true }));
    await app.ready();
});
beforeEach(async () => {
    await truncateAll();
    await insertProject('p1');
    await insertProject('p2', 'BBB');
});
afterAll(async () => {
    await app.close();
    await closeTestDb();
});

describe('subjects', () => {
    it('a runner token, a SCIM token or no principal is refused outright', async () => {
        await expect(requireProjectRole(rq({ kind: 'runner', runner: { id: 'x', user_id: 'u' } }), 'p1', 'viewer')).rejects.toMatchObject({ status: 403 });
        await expect(requireProjectRole(rq({ kind: 'scim' }), 'p1', 'viewer')).rejects.toMatchObject({ status: 403, message: 'A SCIM token only opens /api/scim/v2' });
        await expect(requireProjectRole(rq(null), 'p1', 'viewer')).rejects.toMatchObject({ status: 401 });
    });

    it("a run acts as its user while they are active, confined to the run's project", async () => {
        const { user } = await createTestUser({ org_role: 'admin' });
        await expect(requireProjectRole(runP({ user_id: user.id, project_id: 'p1' }), 'p1', 'member')).resolves.toBe('member');
        await expect(requireProjectRole(runP({ user_id: user.id, project_id: 'p1' }), 'p2', 'viewer')).rejects.toMatchObject({ status: 404 });
        await testDb.updateTable('users').set({ status: 'deactivated' } as never).where('id', '=', user.id).execute();
        await expect(requireProjectRole(runP({ user_id: user.id }), 'p1', 'viewer')).rejects.toMatchObject({ status: 403 });
        await expect(requireProjectRole(runP({ user_id: 'no-such-user' }), 'p1', 'viewer')).rejects.toMatchObject({ status: 403 });
    });

    it('an org admin’s agent run is no org admin: no project admin, no viewerOf bypass; their Assistant turn still is', async () => {
        const { user } = await createTestUser({ org_role: 'admin' });
        await expect(requireProjectRole(runP({ user_id: user.id, project_id: 'p1' }), 'p1', 'admin')).rejects.toMatchObject({ status: 403 });
        await expect(requireProjectRole(runP({ user_id: user.id }), 'p2', 'admin')).rejects.toMatchObject({ status: 403 });
        await expect(viewerOf(runP({ user_id: user.id, project_id: 'p1' }))).resolves.toEqual({ id: user.id, orgAdmin: false });
        await expect(viewerOf(rq({ kind: 'user', user }))).resolves.toEqual({ id: user.id, orgAdmin: true });
        await expect(requireProjectRole(runP({ user_id: user.id, agent_id: '', via: 'assistant' }), 'p2', 'admin')).resolves.toBe('admin');
        await testDb.insertInto('project_members').values({ project_id: 'p1', user_id: user.id, role: 'admin' }).execute();
        await expect(requireProjectRole(runP({ user_id: user.id, project_id: 'p1' }), 'p1', 'admin')).resolves.toBe('admin');
    });

    it('a member run of a non-admin user gets their membership role; too low is 403', async () => {
        const { user } = await createTestUser();
        await testDb.insertInto('project_members').values({ project_id: 'p1', user_id: user.id, role: 'viewer' }).execute();
        await expect(requireProjectRole(runP({ user_id: user.id }), 'p1', 'viewer')).resolves.toBe('viewer');
        await expect(requireProjectRole(runP({ user_id: user.id }), 'p1', 'member')).rejects.toMatchObject({ status: 403 });
    });

    it('a run nobody started is a member of its own project; an org-level one of every project', async () => {
        await expect(requireProjectRole(runP({ project_id: 'p1' }), 'p1', 'member')).resolves.toBe('member');
        await expect(requireProjectRole(runP({ project_id: 'p1' }), 'p2', 'viewer')).rejects.toMatchObject({ status: 404 });
        await expect(requireProjectRole(runP({}), 'p2', 'member')).resolves.toBe('member');
    });
});

describe('visibleProjectIds', () => {
    it('per subject', async () => {
        const { user } = await createTestUser();
        await testDb.insertInto('project_members').values({ project_id: 'p2', user_id: user.id, role: 'member' }).execute();
        const admin = (await createTestUser({ org_role: 'admin' })).user;
        expect(await visibleProjectIds(rq({ kind: 'user', user: admin }))).toBeNull();
        expect(await visibleProjectIds(rq({ kind: 'user', user }))).toEqual(['p2']);
        expect(await visibleProjectIds(runP({}))).toBeNull();
        expect(await visibleProjectIds(runP({ project_id: 'p1' }))).toEqual(['p1']);
        // A run of a user who is not a member of the run's project sees nothing.
        expect(await visibleProjectIds(runP({ project_id: 'p1', user_id: user.id }))).toEqual([]);
        expect(await visibleProjectIds(runP({ project_id: 'p2', user_id: user.id }))).toEqual(['p2']);
    });
});

describe('scope helpers', () => {
    const q = () => db.selectFrom('items').select('id');
    it('scopeProjects and scopeProjectsOrNull compile the three cases', () => {
        expect(scopeProjects(q(), 'project_id', null).compile().sql).not.toContain('where');
        expect(scopeProjects(q(), 'project_id', []).compile().sql).toContain('false');
        expect(scopeProjects(q(), 'project_id', ['p1']).compile().parameters).toEqual(['p1']);
        expect(scopeProjectsOrNull(q(), 'project_id', null).compile().sql).not.toContain('where');
        expect(scopeProjectsOrNull(q(), 'project_id', []).compile().sql).toContain('is null');
        const both = scopeProjectsOrNull(q(), 'project_id', ['p1', 'p2']).compile();
        expect(both.sql).toContain('is null');
        expect(both.parameters).toEqual(['p1', 'p2']);
    });

    it('keepVisible keeps rows in the visible set, and org-level rows only when asked', () => {
        const rows = [{ p: 'p1' }, { p: 'p2' }, { p: null }];
        expect(keepVisible(rows, null, (r) => r.p)).toHaveLength(3);
        expect(keepVisible(rows, ['p1'], (r) => r.p)).toEqual([{ p: 'p1' }]);
        expect(keepVisible(rows, ['p1'], (r) => r.p, true)).toEqual([{ p: 'p1' }, { p: null }]);
    });

    it('visibleWhere filters for real', async () => {
        const run = async (ids: string[] | null, orphans = false) =>
            (await db.selectFrom('projects').select('id').where(visibleWhere('id', ids, orphans)).orderBy('id').execute()).map((r) => r.id);
        expect(await run(null)).toEqual(['p1', 'p2']);
        expect(await run([])).toEqual([]);
        expect(await run(['p2'])).toEqual(['p2']);
        expect(await run([], true)).toEqual([]);
        expect(await run(['p1'], true)).toEqual(['p1']);
        expect((await sql<{ n: number }>`select 1 as n where ${visibleWhere('null::text', [], true)}`.execute(db)).rows).toHaveLength(1);
    });
});

describe('the preHandler', () => {
    it('fails closed on a route with no access rule', async () => {
        const { cookie } = await createTestUser({ org_role: 'admin' });
        const res = await app.inject({ method: 'GET', url: '/api/__unclassified', headers: { cookie } });
        expect(res.statusCode).toBe(403);
        expect(res.json().error).toContain('no access rule');
    });

    it('a run token is refused on a signed-in-user route; HEAD is judged as GET', async () => {
        await insertAgent();
        const { authorization } = await runAs('agent-coder', 'p1');
        expect((await app.inject({ method: 'GET', url: '/api/auth/me', headers: { authorization } })).statusCode).toBe(403);
        const { cookie } = await createTestUser();
        expect((await app.inject({ method: 'HEAD', url: '/api/auth/me', headers: { cookie } })).statusCode).toBe(200);
    });

    it('an org admin’s run token is refused on an org_admin route; the admin in person is not', async () => {
        const { user, cookie } = await createTestUser({ org_role: 'admin' });
        await insertAgent();
        await testDb.insertInto('agent_runs').values({ id: 'adm-run', agent_id: 'agent-coder', project_id: null, status: 'in_progress' } as never).execute();
        const { mintRunToken } = await import('./run-token.js');
        const authorization = `Bearer ${mintRunToken({ run_id: 'adm-run', agent_id: 'agent-coder', user_id: user.id, project_id: null }, 60_000)}`;
        const res = await app.inject({ method: 'GET', url: '/api/admin/users', headers: { authorization } });
        expect(res.statusCode).toBe(403);
        expect(res.json().error).toContain('run token cannot do org-admin work');
        expect((await app.inject({ method: 'GET', url: '/api/admin/users', headers: { cookie } })).statusCode).toBe(200);
    });

    it('a runner token opens nothing but the gateway', async () => {
        const { user } = await createTestUser();
        const { createHash } = await import('node:crypto');
        const token = 'atrn_test-runner-token';
        await testDb.insertInto('runners').values({ id: 'rn', user_id: user.id, name: 'r', token_hash: createHash('sha256').update(token).digest('hex') }).execute();
        const res = await app.inject({ method: 'GET', url: '/api/projects', headers: { authorization: `Bearer ${token}` } });
        expect(res.statusCode).toBe(403);
        expect(res.json().error).toContain('runner gateway');
    });
});

// The predicates are written as `col = $u OR (col IS NULL AND fk IN (…))`, not
// `coalesce(col, (select …)) = $u`; these rows pin each branch of the coalesce.
describe('work-scope predicates (ADR 0058)', () => {
    it('pick the items, agent runs and workflow runs their owner/project rules name', async () => {
        const me = (await createTestUser()).user.id;
        const other = (await createTestUser()).user.id;
        await insertAgent();
        await insertItem({ id: 't1', type: 'task', project_id: 'p1' });
        await insertItem({ id: 's1', type: 'sub_task', project_id: 'p1', parent_id: 't1', parent_type: 'task' });
        await insertItem({ id: 't2', type: 'task', project_id: 'p1' });
        await insertItem({ id: 's2', type: 'sub_task', project_id: 'p1', parent_id: 't2', parent_type: 'task' });
        await insertItem({ id: 't3', type: 'task', project_id: 'p2' });
        await testDb.updateTable('items').set({ owner_user_id: me }).where('id', '=', 't1').execute();
        await testDb.updateTable('items').set({ owner_user_id: other }).where('id', '=', 't2').execute();
        const scope = { userId: me, projectIds: ['p2'] };

        const items = await db.selectFrom('items as x').select('x.id').where(workWhere(scope, ...itemWorkCols('x'))).orderBy('x.id').execute();
        // s1 follows t1 (mine), s2 follows t2 (not mine), t3 is in an overseen project.
        expect(items.map((r) => r.id)).toEqual(['s1', 't1', 't3']);

        const run = (id: string, item_id: string | null, project_id: string | null, by: string | null) =>
            testDb.insertInto('agent_runs').values({ id, agent_id: 'agent-coder', item_id, project_id, status: 'completed', triggered_by_user_id: by } as never).execute();
        await run('r-item-owner', 't1', null, null); // nobody triggered it: its item's owner
        await run('r-trigger-wins', 't1', null, other); // who triggered it wins over the item's owner
        await run('r-mine-elsewhere', 't2', null, me);
        await run('r-subtask-item', 's1', null, null); // an ownerless sub-task follows its Task (mine)
        await run('r-item-project', 't3', 'p1', other); // the item's project wins over the run's
        await run('r-run-project', null, 'p2', other); // no item: the run's own project
        await run('r-no-item-p1', null, 'p1', other);
        const runs = await db.selectFrom('agent_runs as a').select('a.id').where(workWhere(scope, ...runSpendCols('a'))).orderBy('a.id').execute();
        expect(runs.map((r) => r.id)).toEqual(['r-item-owner', 'r-item-project', 'r-mine-elsewhere', 'r-run-project', 'r-subtask-item']);

        await testDb
            .insertInto('workflows')
            .values([
                { id: 'w1', name: 'w1', project_id: 'p1' },
                { id: 'w2', name: 'w2', project_id: 'p2' },
            ] as never)
            .execute();
        const wr = (id: string, workflow_id: string, item_id: string | null, project_id: string | null, by: string | null) =>
            testDb
                .insertInto('workflow_runs')
                .values({ id, workflow_id, item_id, project_id, status: 'completed', graph_snapshot: '{}', started_by_user_id: by } as never)
                .execute();
        await wr('wr-item-owner', 'w1', 't1', null, other); // its item's owner wins over who started it
        await wr('wr-owned-item-other', 'w1', 't2', null, me);
        await wr('wr-ownerless-item', 'w1', 's1', null, me); // an item with no owner: who started it
        await wr('wr-no-item', 'w1', null, null, me);
        await wr('wr-via-workflow', 'w2', null, null, other); // no project of its own: its workflow's
        await wr('wr-own-project', 'w2', null, 'p1', other); // its own project wins over its workflow's
        const wruns = await db.selectFrom('workflow_runs as w').select('w.id').where(workWhere(scope, ...workflowRunWorkCols('w'))).orderBy('w.id').execute();
        expect(wruns.map((r) => r.id)).toEqual(['wr-item-owner', 'wr-no-item', 'wr-ownerless-item', 'wr-via-workflow']);
    });
});
