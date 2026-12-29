// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import type { App } from '../http/app.js';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { IRunner, IRunnerDeviceCode, IRunnerDeviceToken } from '@atlas/shared';
import { createHash } from 'node:crypto';
import { addMember, buildTestApp, createTestUser, runAs, TEST_ORIGIN } from '../../tests/_auth.js';
import { insertAgent, insertItem, insertProject } from '../../tests/_items.js';
import { sql } from 'kysely';
import { connectFake, makeSharedRunner, until } from '../../tests/_fake-runner.js';
import { closeTestDb, testDb, truncateAll } from '../../tests/_pg-db.js';
import { DEVICE_CODE_TTL_MS, hashRunnerToken, runnerByToken } from '../services/runners.js';
import { replicaState, setReplicaState } from '../services/replica.js';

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

async function deviceCode(name = 'laptop'): Promise<IRunnerDeviceCode> {
    // No Origin and no cookie: this is the CLI talking.
    const res = await app.inject({ method: 'POST', url: '/api/runners/device-code', payload: { name, hostname: 'box', os: 'linux' } });
    expect(res.statusCode).toBe(201);
    return res.json();
}

async function poll(code: IRunnerDeviceCode): Promise<IRunnerDeviceToken> {
    return (await app.inject({ method: 'POST', url: '/api/runners/device-code/token', payload: { device_code: code.device_code } })).json();
}

async function approve(cookie: string, userCode: string, yes = true, extra: Record<string, unknown> = {}) {
    return app.inject({ method: 'POST', url: '/api/runners/approve', headers: { cookie, origin: TEST_ORIGIN }, payload: { user_code: userCode, approve: yes, ...extra } });
}

async function register(cookie: string, name = 'laptop', extra: Record<string, unknown> = {}): Promise<{ token: string; runnerId: string }> {
    const code = await deviceCode(name);
    expect((await approve(cookie, code.user_code, true, extra)).statusCode).toBe(200);
    const answer = await poll(code);
    if (answer.status !== 'approved') throw new Error(answer.status);
    return { token: answer.token, runnerId: answer.runner_id };
}

describe('runner registration', () => {
    it('issues a device code the user approves; the runner gets its token once and only its hash is stored', async () => {
        const { user, cookie } = await createTestUser();
        const code = await deviceCode();
        expect(code.user_code).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
        expect(code.verification_url).toBe(`${TEST_ORIGIN}/runners/connect?code=${code.user_code}`);
        expect(code.expires_in).toBe(DEVICE_CODE_TTL_MS / 1000);
        expect(await poll(code)).toEqual({ status: 'pending' });

        const pending = await app.inject({ method: 'GET', url: `/api/runners/connect-requests/${code.user_code.replace('-', '').toLowerCase()}`, headers: { cookie } });
        expect(pending.json()).toEqual({ user_code: code.user_code, name: 'laptop', hostname: 'box', os: 'linux' });

        const ok = await approve(cookie, code.user_code);
        expect(ok.json()).toMatchObject({ approved: true });
        const answer = await poll(code);
        expect(answer).toMatchObject({ status: 'approved', name: 'laptop' });
        if (answer.status !== 'approved') return;
        expect(answer.token).toMatch(/^atrn_/);
        expect(await poll(code)).toEqual({ status: 'expired' });

        const row = await testDb.selectFrom('runners').selectAll().executeTakeFirstOrThrow();
        expect(row).toMatchObject({ user_id: user.id, name: 'laptop', token_hash: hashRunnerToken(answer.token), status: 'offline' });
        const audit = await testDb.selectFrom('audit_log').select(['action', 'user_id', 'target_id']).orderBy('id').execute();
        expect(audit).toEqual([{ action: 'runner.register', user_id: user.id, target_id: row.id }]);
    });

    it('lets the user deny a code, and refuses unknown ones', async () => {
        const { cookie } = await createTestUser();
        const code = await deviceCode();
        expect((await approve(cookie, code.user_code, false)).json()).toEqual({ approved: false, runner_id: null });
        expect(await poll(code)).toEqual({ status: 'denied' });
        expect((await approve(cookie, 'ZZZZ-ZZZZ')).statusCode).toBe(404);
        expect((await app.inject({ method: 'GET', url: '/api/runners/connect-requests/ZZZZ-ZZZZ', headers: { cookie } })).statusCode).toBe(404);
    });

    it('needs a signed-in person to approve', async () => {
        const code = await deviceCode();
        const res = await app.inject({ method: 'POST', url: '/api/runners/approve', headers: { origin: TEST_ORIGIN }, payload: { user_code: code.user_code, approve: true } });
        expect(res.statusCode).toBe(401);
    });

    it('re-configuring a name rotates that runner’s token instead of adding a runner', async () => {
        const { cookie } = await createTestUser();
        const first = await register(cookie);
        const second = await register(cookie);
        expect(second.runnerId).toBe(first.runnerId);
        expect(second.token).not.toBe(first.token);
        expect(await testDb.selectFrom('runners').select('id').execute()).toHaveLength(1);
    });
});

describe('runner token', () => {
    it('is refused on every route but the gateway', async () => {
        const { cookie } = await createTestUser();
        const { token } = await register(cookie);
        for (const url of ['/api/projects', '/api/runners', '/api/notifications', '/api/auth/me']) {
            const res = await app.inject({ method: 'GET', url, headers: { authorization: `Bearer ${token}` } });
            expect([403], url).toContain(res.statusCode);
        }
        // A forged runner token is no principal at all.
        expect((await app.inject({ method: 'GET', url: '/api/projects', headers: { authorization: 'Bearer atrn_forged' } })).statusCode).toBe(401);
    });

    it('a draining replica refuses the gateway with 503, so the runner retries elsewhere', async () => {
        const { cookie } = await createTestUser();
        const { token } = await register(cookie);
        const before = replicaState();
        setReplicaState('draining');
        try {
            const res = await app.inject({ method: 'GET', url: '/api/runners/connect', headers: { authorization: `Bearer ${token}` } });
            expect(res.statusCode).toBe(503);
        } finally {
            setReplicaState(before);
        }
    });

    it('a session cannot open the gateway', async () => {
        const { cookie } = await createTestUser();
        const res = await app.inject({ method: 'GET', url: '/api/runners/connect', headers: { cookie, origin: TEST_ORIGIN } });
        expect(res.statusCode).toBe(403);
    });
});

describe('My runners / Admin → Runners / Revoke', () => {
    it('lists only my runners, all of them for an admin, and revokes them', async () => {
        const mia = await createTestUser({ display_name: 'Mia' });
        const bob = await createTestUser({ display_name: 'Bob' });
        const admin = await createTestUser({ org_role: 'admin' });
        const { runnerId, token } = await register(mia.cookie, 'mia-laptop');
        await register(bob.cookie, 'bob-laptop');

        const mine = (await app.inject({ method: 'GET', url: '/api/runners', headers: { cookie: mia.cookie } })).json() as IRunner[];
        expect(mine.map((r) => r.name)).toEqual(['mia-laptop']);
        expect(mine[0]).toMatchObject({ status: 'offline', user_display_name: 'Mia', live_jobs: [], revoked_at: null });
        expect(mine[0]).not.toHaveProperty('token_hash');
        expect((await app.inject({ method: 'GET', url: '/api/admin/runners', headers: { cookie: mia.cookie } })).statusCode).toBe(403);
        const all = (await app.inject({ method: 'GET', url: '/api/admin/runners', headers: { cookie: admin.cookie } })).json() as IRunner[];
        expect(all.map((r) => r.name).sort()).toEqual(['bob-laptop', 'mia-laptop']);

        // Someone else's runner does not exist for you.
        expect((await app.inject({ method: 'DELETE', url: `/api/runners/${runnerId}`, headers: { cookie: bob.cookie, origin: TEST_ORIGIN } })).statusCode).toBe(404);
        expect((await app.inject({ method: 'DELETE', url: `/api/runners/${runnerId}`, headers: { cookie: mia.cookie, origin: TEST_ORIGIN } })).statusCode).toBe(204);
        const row = await testDb.selectFrom('runners').select('revoked_at').where('id', '=', runnerId).executeTakeFirstOrThrow();
        expect(row.revoked_at).not.toBeNull();
        // A revoked token is no principal any more.
        expect((await app.inject({ method: 'GET', url: '/api/runners/connect', headers: { authorization: `Bearer ${token}` } })).statusCode).toBe(401);
        expect((await testDb.selectFrom('audit_log').select('action').where('action', '=', 'runner.revoke').execute())).toHaveLength(1);
    });

    it("a personal runner whose user is deactivated (even unrevoked) is no principal", async () => {
        const mia = await createTestUser();
        const { token } = await register(mia.cookie);
        await testDb.updateTable('users').set({ status: 'deactivated' }).where('id', '=', mia.user.id).execute();
        expect((await testDb.selectFrom('runners').select('revoked_at').executeTakeFirstOrThrow()).revoked_at).toBeNull();
        expect(await runnerByToken(token)).toBeNull();
        expect((await app.inject({ method: 'GET', url: '/api/runners/connect', headers: { authorization: `Bearer ${token}` } })).statusCode).toBe(401);
    });

    it('deactivating a user revokes their runners', async () => {
        const mia = await createTestUser();
        const admin = await createTestUser({ org_role: 'admin' });
        const { runnerId } = await register(mia.cookie);
        const res = await app.inject({ method: 'PATCH', url: `/api/admin/users/${mia.user.id}`, headers: { cookie: admin.cookie, origin: TEST_ORIGIN }, payload: { status: 'deactivated' } });
        expect(res.statusCode).toBe(200);
        expect((await testDb.selectFrom('runners').select('revoked_at').where('id', '=', runnerId).executeTakeFirstOrThrow()).revoked_at).not.toBeNull();
    });
});

describe('shared runners', () => {
    const shared = (labels: string[] = []) => ({ shared: true, labels });

    it('a) an org admin approves a code as shared: no owner, labels kept, audited', async () => {
        const { user: admin, cookie } = await createTestUser({ org_role: 'admin' });
        const code = await deviceCode('build-01');
        expect((await approve(cookie, code.user_code, true, shared(['linux', 'gpu']))).statusCode).toBe(200);
        const row = await testDb.selectFrom('runners').selectAll().where('name', '=', 'build-01').executeTakeFirstOrThrow();
        expect(row).toMatchObject({ user_id: null, labels: ['linux', 'gpu'] });
        const audit = await testDb.selectFrom('audit_log').select(['action', 'user_id', 'target_id', 'detail']).orderBy('id').execute();
        expect(audit).toEqual([{ action: 'runner.register', user_id: admin.id, target_id: row.id, detail: { name: 'build-01', shared: true, labels: ['linux', 'gpu'] } }]);
    });

    it('b) a member cannot approve as shared', async () => {
        const { cookie } = await createTestUser();
        const code = await deviceCode('build-01');
        const res = await approve(cookie, code.user_code, true, { shared: true });
        expect(res.statusCode).toBe(403);
        expect(await testDb.selectFrom('runners').select('id').execute()).toEqual([]);
        expect(await poll(code)).toEqual({ status: 'pending' });
    });

    it('labels without shared are refused', async () => {
        const { cookie } = await createTestUser({ org_role: 'admin' });
        const code = await deviceCode('build-01');
        expect((await approve(cookie, code.user_code, true, { labels: ['linux'] })).statusCode).toBe(400);
        expect(await poll(code)).toEqual({ status: 'pending' });
    });

    it('c) re-approving a shared name rotates its token: one row, new labels, un-revoked', async () => {
        const { cookie } = await createTestUser({ org_role: 'admin' });
        const first = await register(cookie, 'build-01', shared(['linux']));
        expect((await app.inject({ method: 'DELETE', url: `/api/runners/${first.runnerId}`, headers: { cookie, origin: TEST_ORIGIN } })).statusCode).toBe(204);
        const second = await register(cookie, 'build-01', shared(['mac']));
        expect(second.runnerId).toBe(first.runnerId);
        const rows = await testDb.selectFrom('runners').select(['id', 'revoked_at', 'labels', 'token_hash']).execute();
        expect(rows).toEqual([{ id: first.runnerId, revoked_at: null, labels: ['mac'], token_hash: hashRunnerToken(second.token) }]);
        expect((await app.inject({ method: 'GET', url: '/api/runners/connect', headers: { authorization: `Bearer ${first.token}` } })).statusCode).toBe(401);
    });

    it('re-approving a shared name without labels keeps the labels it has', async () => {
        const { cookie } = await createTestUser({ org_role: 'admin' });
        const first = await register(cookie, 'build-01', shared(['linux']));
        await register(cookie, 'build-01', shared());
        expect((await testDb.selectFrom('runners').select('labels').where('id', '=', first.runnerId).executeTakeFirstOrThrow()).labels).toEqual(['linux']);
    });

    it('never rotates a personal runner that is online; once it reads offline, re-approving drops any socket on the old token', async () => {
        const { user, cookie } = await createTestUser();
        const first = await register(cookie, 'laptop');
        const sock = await connectFake({ id: first.runnerId, user_id: user.id, name: 'laptop', max_parallel_jobs: 1 });
        const code = await deviceCode('laptop');
        const refused = await approve(cookie, code.user_code);
        expect(refused.statusCode).toBe(409);
        expect(refused.json().error).toMatch(/is connected right now/);
        expect(await poll(code)).toEqual({ status: 'pending' });
        expect(sock.closed).toBeNull();
        await testDb.updateTable('runners').set({ status: 'offline' }).where('id', '=', first.runnerId).execute();
        const second = await register(cookie, 'laptop');
        expect(second.runnerId).toBe(first.runnerId);
        expect(sock.closed).not.toBeNull();
    });

    it('never rotates a shared runner that is online; once it reads offline, re-approving drops any socket on the old token', async () => {
        const { cookie } = await createTestUser({ org_role: 'admin' });
        const first = await register(cookie, 'build-01', shared());
        const sock = await connectFake({ id: first.runnerId, user_id: null, name: 'build-01', max_parallel_jobs: 1 });
        const code = await deviceCode('build-01');
        expect((await approve(cookie, code.user_code, true, shared())).statusCode).toBe(409);
        expect(sock.closed).toBeNull();
        await testDb.updateTable('runners').set({ status: 'offline' }).where('id', '=', first.runnerId).execute();
        await register(cookie, 'build-01', shared());
        expect(sock.closed).not.toBeNull();
    });

    it('a shared approval that loses a race for its name answers 409', async () => {
        const { cookie } = await createTestUser({ org_role: 'admin' });
        const code = await deviceCode('build-01');
        let res: Awaited<ReturnType<typeof approve>> | undefined;
        // An uncommitted rival row: the approval's lookup misses it and its insert waits on the unique index.
        await testDb.transaction().execute(async (trx) => {
            await trx.insertInto('runners').values({ id: 'rival', user_id: null, name: 'build-01', token_hash: 'h-rival' }).execute();
            const pending = approve(cookie, code.user_code, true, shared()).then((r) => (res = r));
            await until(async () => {
                const { rows } = await sql<{ n: number }>`select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock' and query ilike 'insert into "runners"%'`.execute(testDb);
                return rows[0]!.n > 0;
            }, 'the approval to wait on the rival row');
            void pending;
        });
        await until(() => res !== undefined, 'the approval to answer');
        expect(res!.statusCode).toBe(409);
        expect(await testDb.selectFrom('runners').select('id').execute()).toEqual([{ id: 'rival' }]);
        expect(await poll(code)).toEqual({ status: 'pending' });
    });

    it('d) a shared and a personal runner may share a name', async () => {
        const { user: admin, cookie } = await createTestUser({ org_role: 'admin' });
        const personal = await register(cookie, 'box');
        const sharedBox = await register(cookie, 'box', shared());
        expect(sharedBox.runnerId).not.toBe(personal.runnerId);
        const rows = await testDb.selectFrom('runners').select(['id', 'user_id']).orderBy('created_at').execute();
        expect(rows.map((r) => r.user_id).sort()).toEqual([admin.id, null]);
        // Re-approving the personal name still rotates the personal row, not the shared one.
        expect((await register(cookie, 'box')).runnerId).toBe(personal.runnerId);
    });

    it('e) deactivating the approving admin leaves the shared runner connected-capable', async () => {
        const first = await createTestUser({ org_role: 'admin' });
        const second = await createTestUser({ org_role: 'admin' });
        const { token, runnerId } = await register(first.cookie, 'build-01', shared());
        const res = await app.inject({ method: 'PATCH', url: `/api/admin/users/${first.user.id}`, headers: { cookie: second.cookie, origin: TEST_ORIGIN }, payload: { status: 'deactivated' } });
        expect(res.statusCode).toBe(200);
        expect(await runnerByToken(token)).toMatchObject({ id: runnerId, user_id: null });
        expect((await testDb.selectFrom('runners').select('revoked_at').executeTakeFirstOrThrow()).revoked_at).toBeNull();
        // An owner-less runner token acts as no one: it opens the gateway and nothing else.
        for (const url of ['/api/projects', '/api/runners', '/api/auth/me']) {
            expect((await app.inject({ method: 'GET', url, headers: { authorization: `Bearer ${token}` } })).statusCode, url).toBe(403);
        }
    });

    it('f) only an org admin revokes a shared runner', async () => {
        const admin = await createTestUser({ org_role: 'admin' });
        const member = await createTestUser();
        const { runnerId } = await register(admin.cookie, 'build-01', shared());
        const del = (cookie: string) => app.inject({ method: 'DELETE', url: `/api/runners/${runnerId}`, headers: { cookie, origin: TEST_ORIGIN } });
        const refused = await del(member.cookie);
        expect(refused.statusCode).toBe(404);
        expect(refused.json()).toMatchObject({ error: 'Runner not found' });
        expect((await del(admin.cookie)).statusCode).toBe(204);
        const audit = await testDb.selectFrom('audit_log').select(['action', 'user_id', 'target_id']).where('action', '=', 'runner.revoke').orderBy('id').execute();
        expect(audit).toEqual([{ action: 'runner.revoke', user_id: admin.user.id, target_id: runnerId }]);
    });

    it('g) PATCH /api/admin/runners/:id sets labels and slots, audited; members get 403', async () => {
        const admin = await createTestUser({ org_role: 'admin' });
        const member = await createTestUser();
        const { runnerId: id } = await register(admin.cookie, 'build-01', shared(['linux']));
        await testDb.updateTable('runners').set({ max_parallel_jobs: 2 }).where('id', '=', id).execute();
        const patch = (cookie: string, payload: unknown, runner = id) =>
            app.inject({ method: 'PATCH', url: `/api/admin/runners/${runner}`, headers: { cookie, origin: TEST_ORIGIN }, payload: payload as Record<string, unknown> });

        const res = await patch(admin.cookie, { labels: ['mac'], max_parallel_jobs: 6 });
        expect(res.statusCode).toBe(200);
        expect(res.json()).toMatchObject({ id, labels: ['mac'], max_parallel_jobs: 6, user_id: null });
        const audit = await testDb.selectFrom('audit_log').select(['action', 'user_id', 'target_id', 'detail']).where('action', '=', 'runner.update').orderBy('id').execute();
        expect(audit).toEqual([{ action: 'runner.update', user_id: admin.user.id, target_id: id, detail: { labels: { from: ['linux'], to: ['mac'] }, max_parallel_jobs: { from: 2, to: 6 } } }]);

        // A no-op patch writes no audit row.
        expect((await patch(admin.cookie, { labels: ['mac'] })).statusCode).toBe(200);
        expect(await testDb.selectFrom('audit_log').select('id').where('action', '=', 'runner.update').execute()).toHaveLength(1);

        expect((await patch(admin.cookie, { labels: ['BAD LABEL'] })).statusCode).toBe(400);
        expect((await patch(admin.cookie, { max_parallel_jobs: 33 })).statusCode).toBe(400);
        expect((await patch(admin.cookie, { user_id: admin.user.id })).statusCode).toBe(400);
        const missing = await patch(admin.cookie, { labels: [] }, 'nope');
        expect(missing.statusCode).toBe(404);
        expect(missing.json()).toMatchObject({ error: 'Runner not found' });
        expect((await patch(member.cookie, { labels: [] })).statusCode).toBe(403);
        expect(await testDb.selectFrom('runners').select(['labels', 'max_parallel_jobs']).where('id', '=', id).executeTakeFirstOrThrow()).toEqual({ labels: ['mac'], max_parallel_jobs: 6 });
    });

    it('h) GET /api/runners (mine) never lists a shared runner; GET /api/admin/runners lists it with no owner', async () => {
        const admin = await createTestUser({ org_role: 'admin', display_name: 'Ada' });
        await register(admin.cookie, 'ada-laptop');
        await register(admin.cookie, 'build-01', shared(['linux']));
        const mine = (await app.inject({ method: 'GET', url: '/api/runners', headers: { cookie: admin.cookie } })).json() as IRunner[];
        expect(mine.map((r) => r.name)).toEqual(['ada-laptop']);
        const all = (await app.inject({ method: 'GET', url: '/api/admin/runners', headers: { cookie: admin.cookie } })).json() as IRunner[];
        expect(all.find((r) => r.name === 'build-01')).toMatchObject({ user_id: null, user_display_name: null, labels: ['linux'] });
        expect(all.find((r) => r.name === 'ada-laptop')).toMatchObject({ user_display_name: 'Ada', labels: [] });
    });

    it('c) nobody browses a shared runner’s folders', async () => {
        const admin = await createTestUser({ org_role: 'admin' });
        const member = await createTestUser();
        const shared = await makeSharedRunner();
        const sock = await connectFake(shared);
        for (const { cookie } of [member, admin]) {
            const res = await app.inject({ method: 'GET', url: `/api/runners/${shared.id}/fs?op=home`, headers: { cookie } });
            expect(res.statusCode).toBe(404);
            expect(res.json()).toMatchObject({ error: 'Runner not found' });
        }
        expect(sock.of('job.start')).toEqual([]);
        sock.close();
    });
});

// Wave 11: the Runner page, Re-check and a person's own labels (F27).
describe('Runner page (GET/PATCH /api/runners/:id, POST /api/runners/:id/probe)', () => {
    const GRAPH = JSON.stringify({ nodes: [], edges: [] });
    const get = (cookie: string, id: string) => app.inject({ method: 'GET', url: `/api/runners/${id}`, headers: { cookie } });
    const patch = (headers: Record<string, string>, id: string, payload: unknown) =>
        app.inject({ method: 'PATCH', url: `/api/runners/${id}`, headers: { origin: TEST_ORIGIN, ...headers }, payload: payload as Record<string, unknown> });
    const probe = (headers: Record<string, string>, id: string) => app.inject({ method: 'POST', url: `/api/runners/${id}/probe`, headers: { origin: TEST_ORIGIN, ...headers } });
    const scimBearer = async (createdBy: string) => {
        await testDb
            .insertInto('scim_tokens')
            .values({ id: 'st1', label: 'idp', token_hash: createHash('sha256').update('atsc_runner_page').digest('hex'), created_by: createdBy })
            .execute();
        return { authorization: 'Bearer atsc_runner_page' };
    };

    let mia: Awaited<ReturnType<typeof createTestUser>>;
    let bob: Awaited<ReturnType<typeof createTestUser>>;
    let admin: Awaited<ReturnType<typeof createTestUser>>;
    let runnerId: string;

    beforeEach(async () => {
        mia = await createTestUser({ display_name: 'Mia' });
        bob = await createTestUser({ display_name: 'Bob' });
        admin = await createTestUser({ org_role: 'admin' });
        runnerId = (await register(mia.cookie, 'mia-laptop')).runnerId;
        await insertProject('p1', 'ATL', { name: 'Seen' });
        await insertProject('p2', 'OTH', { name: 'Hidden' });
        await addMember('p1', mia.user.id, 'member');
        await testDb
            .insertInto('workflows')
            .values([
                { id: 'wf1', project_id: 'p1', name: 'Dev', input_kind: 'item' },
                { id: 'wf2', project_id: 'p2', name: 'Other', input_kind: 'item' },
                { id: 'wf-org', project_id: null, name: 'Org', input_kind: 'none', use_worktree: false },
            ])
            .execute();
        await insertItem({ id: 'ATL-1', type: 'task', project_id: 'p1', title: 'A task' });
        await insertItem({ id: 'ATL-2', type: 'sub_task', project_id: 'p1', title: 'A sub-task', parent_id: 'ATL-1', parent_type: 'task' });
        await testDb
            .insertInto('runner_checkouts')
            .values([
                { runner_id: runnerId, repo_id: 'p1', path: '/w/p1', clone_status: 'ready' },
                { runner_id: runnerId, repo_id: 'p2', path: '/w/p2', clone_status: 'ready' },
            ] as never)
            .execute();
        const run = (id: string, workflow_id: string, over: Record<string, unknown>, started: string) =>
            testDb
                .insertInto('workflow_runs')
                .values({ id, workflow_id, item_id: null, project_id: 'p1', status: 'completed', graph_snapshot: GRAPH, runner_id: runnerId, started_at: started, ...over } as never)
                .execute();
        await run('task-run', 'wf1', { item_id: 'ATL-1' }, '2026-11-01T00:00:01Z');
        await run('sub-run', 'wf1', { item_id: 'ATL-2' }, '2026-11-01T00:00:02Z');
        await run('project-run', 'wf1', {}, '2026-11-01T00:00:03Z');
        await run('hidden-run', 'wf2', { project_id: 'p2' }, '2026-11-01T00:00:04Z');
        await run('mia-org-run', 'wf-org', { project_id: null, started_by_user_id: mia.user.id }, '2026-11-01T00:00:05Z');
        await run('bob-org-run', 'wf-org', { project_id: null, started_by_user_id: bob.user.id }, '2026-11-01T00:00:06Z');
    });

    it('the owner sees checkouts and runs only from visible projects, plus their own project-less runs, and the CLI commands', async () => {
        const res = await get(mia.cookie, runnerId);
        expect(res.statusCode).toBe(200);
        const body = res.json();
        expect(body).toMatchObject({ id: runnerId, name: 'mia-laptop', user_display_name: 'Mia' });
        expect(body.checkouts).toEqual([{ repo_id: 'p1', repo_name: 'repo', project_id: 'p1', project_name: 'Seen', path: '/w/p1', clone_status: 'ready', last_fetch_at: null }]);
        expect(body.recent_runs.map((r: { id: string }) => r.id)).toEqual(['mia-org-run', 'project-run', 'sub-run', 'task-run']);
        // M13: recent_runs[].item_type tells the web which page to link.
        const byId = Object.fromEntries(body.recent_runs.map((r: { id: string }) => [r.id, r]));
        expect(byId['task-run']).toMatchObject({ item_type: 'task', item_title: 'A task', workflow_name: 'Dev', status: 'completed', started_at: '2026-11-01T00:00:01.000Z', finished_at: null });
        expect(byId['sub-run']).toMatchObject({ item_type: 'sub_task', item_title: 'A sub-task' });
        expect(byId['project-run']).toMatchObject({ item_type: null, item_title: null });
        expect(body.cli_commands.claude).toEqual({ install: 'npm i -g @anthropic-ai/claude-code', login: 'claude auth login' });
        expect(body.cli_commands.gh).toEqual({ install: null, login: 'gh auth login' });
    });

    it('an owner with no visible project still gets their own project-less runs and no checkouts (M13)', async () => {
        await testDb.deleteFrom('project_members').where('user_id', '=', mia.user.id).execute();
        const body = (await get(mia.cookie, runnerId)).json();
        expect(body.checkouts).toEqual([]);
        expect(body.recent_runs.map((r: { id: string }) => r.id)).toEqual(['mia-org-run']);
    });

    it('only the last 10 runs', async () => {
        for (let i = 0; i < 12; i++) {
            await testDb
                .insertInto('workflow_runs')
                .values({ id: `bulk-${i}`, workflow_id: 'wf1', item_id: null, project_id: 'p1', status: 'completed', graph_snapshot: GRAPH, runner_id: runnerId, started_at: `2026-11-02T00:00:${String(i).padStart(2, '0')}Z` } as never)
                .execute();
        }
        const body = (await get(mia.cookie, runnerId)).json();
        expect(body.recent_runs).toHaveLength(10);
        expect(body.recent_runs[0].id).toBe('bulk-11');
    });

    it('an org admin sees every project; another member, a run token and a SCIM token do not get in', async () => {
        const body = (await get(admin.cookie, runnerId)).json();
        expect(body.checkouts.map((c: { repo_id: string }) => c.repo_id)).toEqual(['p2', 'p1']);
        expect(body.recent_runs.map((r: { id: string }) => r.id)).toEqual(['bob-org-run', 'mia-org-run', 'hidden-run', 'project-run', 'sub-run', 'task-run']);
        expect((await get(bob.cookie, runnerId)).statusCode).toBe(404);
        expect((await get(mia.cookie, 'nope')).statusCode).toBe(404);
        await insertAgent();
        const run = await runAs('agent-coder', 'p1');
        expect((await app.inject({ method: 'GET', url: `/api/runners/${runnerId}`, headers: run })).statusCode).toBe(403);
        expect((await probe(run, runnerId)).statusCode).toBe(403);
        expect((await patch(run, runnerId, { labels: ['x'] })).statusCode).toBe(404);
        const scim = await scimBearer(admin.user.id);
        expect((await app.inject({ method: 'GET', url: `/api/runners/${runnerId}`, headers: scim })).statusCode).toBe(403);
        expect((await probe(scim, runnerId)).statusCode).toBe(403);
        expect((await patch(scim, runnerId, { labels: ['x'] })).statusCode).toBe(403);
    });

    it('PATCH: the owner edits labels (audited, runner.update); nothing else; an admin or another member 404; a shared runner 404 (F27)', async () => {
        const ok = await patch({ cookie: mia.cookie }, runnerId, { labels: ['mac', 'gpu'] });
        expect(ok.statusCode).toBe(200);
        expect(ok.json()).toMatchObject({ labels: ['mac', 'gpu'] });
        const audit = await testDb.selectFrom('audit_log').select(['action', 'user_id', 'target_id', 'detail']).where('action', '=', 'runner.update').orderBy('id').execute();
        expect(audit).toEqual([{ action: 'runner.update', user_id: mia.user.id, target_id: runnerId, detail: { labels: { from: [], to: ['mac', 'gpu'] } } }]);
        expect((await patch({ cookie: mia.cookie }, runnerId, { max_parallel_jobs: 4 })).statusCode).toBe(400);
        expect((await patch({ cookie: mia.cookie }, runnerId, { labels: ['BAD LABEL'] })).statusCode).toBe(400);
        expect((await patch({ cookie: admin.cookie }, runnerId, { labels: [] })).statusCode).toBe(404);
        expect((await patch({ cookie: bob.cookie }, runnerId, { labels: [] })).statusCode).toBe(404);
        const sharedRunner = await makeSharedRunner('build-01');
        expect((await patch({ cookie: admin.cookie }, sharedRunner.id, { labels: [] })).statusCode).toBe(404);
        expect(await testDb.selectFrom('runners').select('labels').where('id', '=', runnerId).executeTakeFirstOrThrow()).toEqual({ labels: ['mac', 'gpu'] });
    });

    it('Re-check: an online runner gets a probe and the call answers 202; an offline one 409 runner_offline', async () => {
        const off = await probe({ cookie: mia.cookie }, runnerId);
        expect(off.statusCode).toBe(409);
        expect(off.json()).toMatchObject({ kind: 'conflict', details: { code: 'runner_offline' }, error: 'Waiting for runner mia-laptop: start it, then try again.' });
        const row = await testDb.selectFrom('runners').select(['id', 'user_id', 'name', 'max_parallel_jobs']).where('id', '=', runnerId).executeTakeFirstOrThrow();
        const sock = await connectFake(row);
        const res = await probe({ cookie: mia.cookie }, runnerId);
        expect(res.statusCode).toBe(202);
        expect(res.json()).toEqual({ ok: true });
        expect(sock.sent.filter((m) => m.type === 'probe')).toEqual([{ type: 'probe' }]);
        // An org admin may press Re-check on anyone's runner; another member may not.
        expect((await probe({ cookie: admin.cookie }, runnerId)).statusCode).toBe(202);
        expect((await probe({ cookie: bob.cookie }, runnerId)).statusCode).toBe(404);
        sock.close();
    });
});
