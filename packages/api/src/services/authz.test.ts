// Spec §5 authz helper: subjects for each principal kind, visible projects,
// the scope helpers, and the preHandler's fail-closed edges.
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { sql } from 'kysely';
import { buildTestApp, createTestUser, runAs } from '../../tests/_auth.js';
import { closeTestDb, testDb, truncateAll } from '../../tests/_pg-db.js';
import { insertAgent, insertProject } from '../../tests/_items.js';
import { db } from '../db/kysely-client.js';
import { keepVisible, requireProjectRole, scopeProjects, scopeProjectsOrNull, visibleProjectIds, visibleWhere } from './authz.js';
import type { IRunClaims } from './principal.js';

const rq = (principal: unknown) => ({ principal }) as unknown as FastifyRequest;
const runP = (over: Partial<IRunClaims>) => rq({ kind: 'run', run: { run_id: 'r', agent_id: 'a', user_id: null, project_id: null, exp: 0, ...over } });

let app: FastifyInstance;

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
    it('a runner token or no principal is refused outright', async () => {
        await expect(requireProjectRole(rq({ kind: 'runner', runner: { id: 'x', user_id: 'u' } }), 'p1', 'viewer')).rejects.toMatchObject({ status: 403 });
        await expect(requireProjectRole(rq(null), 'p1', 'viewer')).rejects.toMatchObject({ status: 401 });
    });

    it("a run acts as its user while they are active, confined to the run's project", async () => {
        const { user } = await createTestUser({ org_role: 'admin' });
        await expect(requireProjectRole(runP({ user_id: user.id, project_id: 'p1' }), 'p1', 'admin')).resolves.toBe('admin');
        await expect(requireProjectRole(runP({ user_id: user.id, project_id: 'p1' }), 'p2', 'viewer')).rejects.toMatchObject({ status: 404 });
        await testDb.updateTable('users').set({ status: 'deactivated' } as never).where('id', '=', user.id).execute();
        await expect(requireProjectRole(runP({ user_id: user.id }), 'p1', 'viewer')).rejects.toMatchObject({ status: 403 });
        await expect(requireProjectRole(runP({ user_id: 'no-such-user' }), 'p1', 'viewer')).rejects.toMatchObject({ status: 403 });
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
