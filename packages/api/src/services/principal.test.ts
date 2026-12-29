// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
// Principal hook helpers: who a write is attributed to, the guards,
// and the path/origin edges of the hook.
import type { App, Req } from '../http/app.js';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildTestApp, createTestUser } from '../../tests/_auth.js';
import { closeTestDb, testDb, truncateAll } from '../../tests/_pg-db.js';
import { insertAgent, insertItem, insertProject } from '../../tests/_items.js';
import { actingUserId, listRoutes, principalAgentId, publicOrigin, requireOrgAdmin, requireUser, type IRunClaims } from './principal.js';
import type { UserRow } from './users.js';

const rq = (principal: unknown) => ({ principal }) as unknown as Req;
const runReq = (over: Partial<IRunClaims>) => rq({ kind: 'run', run: { run_id: 'r1', agent_id: 'agent-coder', user_id: null, project_id: null, exp: 0, ...over } });

let app: App;
beforeAll(async () => {
    app = await buildTestApp({ as: 'anonymous' });
});
beforeEach(async () => {
    await truncateAll();
});
afterAll(async () => {
    await app.close();
    await closeTestDb();
});

describe('guards', () => {
    it('requireUser and requireOrgAdmin', () => {
        const member = { id: 'm', org_role: 'member' } as UserRow;
        const admin = { id: 'a', org_role: 'admin' } as UserRow;
        expect(() => requireUser(rq(null))).toThrow('signed-in user');
        expect(() => requireUser(runReq({}))).toThrow('signed-in user');
        expect(requireUser(rq({ kind: 'user', user: member }))).toBe(member);
        expect(() => requireOrgAdmin(rq({ kind: 'user', user: member }))).toThrow('Org admins only');
        expect(requireOrgAdmin(rq({ kind: 'user', user: admin }))).toBe(admin);
    });

    it('principalAgentId: a run’s agent; none for a terminal token or a user', () => {
        expect(principalAgentId(runReq({}))).toBe('agent-coder');
        expect(principalAgentId(runReq({ agent_id: '' }))).toBeNull();
        expect(principalAgentId(rq({ kind: 'user', user: {} }))).toBeNull();
    });

    it('listRoutes of an app built without the hook is empty; publicOrigin falls back to localhost', () => {
        expect(listRoutes({} as App)).toEqual([]);
        const saved = process.env['ATLAS_PUBLIC_URL'];
        delete process.env['ATLAS_PUBLIC_URL'];
        try {
            expect(publicOrigin()).toBe('http://localhost:4000');
        } finally {
            process.env['ATLAS_PUBLIC_URL'] = saved;
        }
    });
});

describe('actingUserId', () => {
    beforeEach(async () => {
        await insertProject('p1');
        await insertAgent();
    });

    it('a user acts for themselves; a run for its user', async () => {
        expect(await actingUserId(rq({ kind: 'user', user: { id: 'me' } }))).toBe('me');
        expect(await actingUserId(runReq({ user_id: 'u9' }))).toBe('u9');
    });

    it("a run nobody started acts for its Task's owner, or the parent Task's owner for a sub-task", async () => {
        const { user } = await createTestUser();
        const task = await insertItem({ type: 'task', project_id: 'p1', title: 'T' });
        await testDb.updateTable('items').set({ owner_user_id: user.id }).where('id', '=', task).execute();
        const sub = await insertItem({ type: 'sub_task', project_id: 'p1', title: 'S', parent_id: task, parent_type: 'task' });
        await testDb.insertInto('agent_runs').values([
            { id: 'r-task', agent_id: 'agent-coder', item_id: task, status: 'in_progress' },
            { id: 'r-sub', agent_id: 'agent-coder', item_id: sub, status: 'in_progress' },
        ] as never).execute();
        expect(await actingUserId(runReq({ run_id: 'r-task' }))).toBe(user.id);
        expect(await actingUserId(runReq({ run_id: 'r-sub' }))).toBe(user.id);
    });

    it('otherwise the oldest active org admin, and 409 when there is none', async () => {
        await expect(actingUserId(runReq({ run_id: 'no-run' }))).rejects.toMatchObject({ status: 409 });
        const { user } = await createTestUser({ org_role: 'admin' });
        expect(await actingUserId(runReq({ run_id: 'no-run' }))).toBe(user.id);
        await expect(actingUserId(rq(null))).resolves.toBe(user.id);
    });
});

describe('the hook', () => {
    it('a cookie for an unknown session is not a principal', async () => {
        expect((await app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie: 'atlas_session=nope' } })).statusCode).toBe(401);
        expect((await app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie: 'other=1' } })).statusCode).toBe(401);
    });

    it('a bearer that is neither a run nor a runner token is not a principal', async () => {
        expect((await app.inject({ method: 'GET', url: '/api/auth/me', headers: { authorization: 'Bearer junk' } })).statusCode).toBe(401);
        expect((await app.inject({ method: 'GET', url: '/api/auth/me', headers: { authorization: 'Bearer atrn_unknown' } })).statusCode).toBe(401);
    });

    it('a cookie write from another origin is refused', async () => {
        const { cookie } = await createTestUser();
        const res = await app.inject({ method: 'POST', url: '/api/auth/logout', headers: { cookie, origin: 'https://evil.example' } });
        expect(res.statusCode).toBe(403);
    });
});
