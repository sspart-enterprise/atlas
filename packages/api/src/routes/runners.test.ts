import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { IRunner, IRunnerDeviceCode, IRunnerDeviceToken } from '@atlas/shared';
import { buildTestApp, createTestUser, TEST_ORIGIN } from '../../tests/_auth.js';
import { closeTestDb, testDb, truncateAll } from '../../tests/_pg-db.js';
import { DEVICE_CODE_TTL_MS, hashRunnerToken, resetDeviceCodes } from '../services/runners.js';

let app: FastifyInstance;

beforeAll(async () => {
    app = await buildTestApp({ as: 'anonymous' });
});
beforeEach(async () => {
    await truncateAll();
    resetDeviceCodes();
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

async function approve(cookie: string, userCode: string, yes = true) {
    return app.inject({ method: 'POST', url: '/api/runners/approve', headers: { cookie, origin: TEST_ORIGIN }, payload: { user_code: userCode, approve: yes } });
}

async function register(cookie: string, name = 'laptop'): Promise<{ token: string; runnerId: string }> {
    const code = await deviceCode(name);
    expect((await approve(cookie, code.user_code)).statusCode).toBe(200);
    const answer = await poll(code);
    if (answer.status !== 'approved') throw new Error(answer.status);
    return { token: answer.token, runnerId: answer.runner_id };
}

describe('runner registration (spec §7.2)', () => {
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

describe('runner token (spec §3.3)', () => {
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

    it('deactivating a user revokes their runners (spec §3.2)', async () => {
        const mia = await createTestUser();
        const admin = await createTestUser({ org_role: 'admin' });
        const { runnerId } = await register(mia.cookie);
        const res = await app.inject({ method: 'PATCH', url: `/api/admin/users/${mia.user.id}`, headers: { cookie: admin.cookie, origin: TEST_ORIGIN }, payload: { status: 'deactivated' } });
        expect(res.statusCode).toBe(200);
        expect((await testDb.selectFrom('runners').select('revoked_at').where('id', '=', runnerId).executeTakeFirstOrThrow()).revoked_at).not.toBeNull();
    });
});
