import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { IRunner, IRunnerDeviceCode, IRunnerDeviceToken } from '@atlas/shared';
import { buildTestApp, createTestUser, TEST_ORIGIN } from '../../tests/_auth.js';
import { sql } from 'kysely';
import { connectFake, makeSharedRunner, until } from '../../tests/_fake-runner.js';
import { closeTestDb, testDb, truncateAll } from '../../tests/_pg-db.js';
import { DEVICE_CODE_TTL_MS, hashRunnerToken, runnerByToken } from '../services/runners.js';
import { replicaState, setReplicaState } from '../services/replica.js';

let app: FastifyInstance;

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
        const audit = await testDb.selectFrom('audit_log').select(['action', 'user_id', 'target_id']).execute();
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
        const audit = await testDb.selectFrom('audit_log').select(['action', 'user_id', 'target_id', 'detail']).execute();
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

    it('re-approving a personal name drops the socket on the old token', async () => {
        const { user, cookie } = await createTestUser();
        const first = await register(cookie, 'laptop');
        const sock = await connectFake({ id: first.runnerId, user_id: user.id, name: 'laptop', max_parallel_jobs: 1 });
        expect(sock.closed).toBeNull();
        const second = await register(cookie, 'laptop');
        expect(second.runnerId).toBe(first.runnerId);
        expect(sock.closed).not.toBeNull();
    });

    it('re-approving a shared name drops the socket on the old token', async () => {
        const { cookie } = await createTestUser({ org_role: 'admin' });
        const first = await register(cookie, 'build-01', shared());
        const sock = await connectFake({ id: first.runnerId, user_id: null, name: 'build-01', max_parallel_jobs: 1 });
        expect(sock.closed).toBeNull();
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
                const { rows } = await sql<{ n: number }>`select count(*)::int as n from pg_stat_activity where wait_event_type = 'Lock' and query ilike 'insert into "runners"%'`.execute(testDb);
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
        const audit = await testDb.selectFrom('audit_log').select(['action', 'user_id', 'target_id']).where('action', '=', 'runner.revoke').execute();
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
        const audit = await testDb.selectFrom('audit_log').select(['action', 'user_id', 'target_id', 'detail']).where('action', '=', 'runner.update').execute();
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
