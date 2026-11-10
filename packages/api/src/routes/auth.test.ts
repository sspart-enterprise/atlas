import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { closeTestDb, testDb, truncateAll } from '../../tests/_pg-db.js';
import { TEST_ORIGIN, createTestUser } from '../../tests/_auth.js';
import { buildApp } from '../server.js';
import { hashPassword } from '../services/passwords.js';
import { createUser } from '../services/users.js';
import { decrypt } from '../services/crypto.js';
import { _resetLoginThrottleForTest } from '../services/auth.js';

let app: FastifyInstance;
const PASSWORD = 'correct horse battery';

beforeAll(async () => {
    app = await buildApp({ logger: false });
    await app.ready();
});
beforeEach(async () => {
    await truncateAll();
    _resetLoginThrottleForTest();
});
afterAll(async () => {
    await app.close();
    await closeTestDb();
});

async function breakGlass(overrides: Partial<{ email: string; status: 'active' | 'deactivated' }> = {}) {
    const u = await createUser({
        email: overrides.email ?? 'admin@example.com',
        display_name: 'Ada',
        org_role: 'admin',
        password_hash: await hashPassword(PASSWORD),
    });
    if (overrides.status) await testDb.updateTable('users').set({ status: overrides.status }).where('id', '=', u.id).execute();
    return u;
}

const login = (email: string, password: string, origin: string | null = TEST_ORIGIN) =>
    app.inject({
        method: 'POST',
        url: '/api/auth/login',
        payload: { email, password },
        headers: origin ? { origin } : {},
    });

const sessionOf = (res: { headers: Record<string, unknown> }) => String(res.headers['set-cookie']).split(';')[0] as string;

describe('GET /api/auth/config (public)', () => {
    it('says what the login page may offer', async () => {
        await testDb.updateTable('org_settings').set({ org_name: 'Acme' }).execute();
        const res = await app.inject({ method: 'GET', url: '/api/auth/config' });
        expect(res.statusCode).toBe(200);
        expect(res.json()).toEqual({ org_name: 'Acme', local_login_enabled: true, oidc_enabled: false, execution: 'local' });
        await testDb
            .updateTable('org_settings')
            .set({ oidc_issuer: 'https://idp', oidc_client_id: 'c', oidc_client_secret_enc: 'x' })
            .execute();
        expect((await app.inject({ method: 'GET', url: '/api/auth/config' })).json().oidc_enabled).toBe(true);
    });
});

describe('POST /api/auth/login (break-glass local)', () => {
    it('signs in with a HttpOnly; Secure; SameSite=Lax session and audits it', async () => {
        const u = await breakGlass();
        const res = await login('ADMIN@example.com', PASSWORD);
        expect(res.statusCode).toBe(200);
        expect(res.json()).toMatchObject({ id: u.id, email: 'admin@example.com', org_role: 'admin' });
        const cookie = String(res.headers['set-cookie']);
        expect(cookie).toContain('HttpOnly');
        expect(cookie).toContain('Secure');
        expect(cookie).toContain('SameSite=Lax');
        const row = await testDb.selectFrom('users').select('last_login_at').executeTakeFirstOrThrow();
        expect(row.last_login_at).not.toBeNull();
        const audit = await testDb.selectFrom('audit_log').select(['action', 'user_id', 'detail']).execute();
        expect(audit).toEqual([{ action: 'auth.login', user_id: u.id, detail: { method: 'local' } }]);
    });

    it.each([
        ['an unknown email', 'nobody@example.com', PASSWORD],
        ['a wrong password', 'admin@example.com', 'wrong password!!'],
    ])('answers the same 401 for %s', async (_l, email, password) => {
        await breakGlass();
        const res = await login(email, password);
        expect(res.statusCode).toBe(401);
        expect(res.json()).toEqual({ error: 'Invalid email or password', kind: 'unauthorized' });
        expect(res.headers['set-cookie']).toBeUndefined();
    });

    it('answers the same 401 for an SSO-only user (no password)', async () => {
        await createUser({ email: 'sso@example.com', display_name: 'S', org_role: 'member', oidc_subject: 'sub' });
        expect((await login('sso@example.com', PASSWORD)).json()).toEqual({ error: 'Invalid email or password', kind: 'unauthorized' });
    });

    it('answers the same 401 for a deactivated user', async () => {
        await breakGlass({ status: 'deactivated' });
        expect((await login('admin@example.com', PASSWORD)).statusCode).toBe(401);
    });

    it('answers the same 401 when local login is disabled', async () => {
        await breakGlass();
        await testDb.updateTable('org_settings').set({ local_login_enabled: false }).execute();
        expect((await login('admin@example.com', PASSWORD)).statusCode).toBe(401);
    });

    it('403s a login posted from a foreign Origin (login CSRF)', async () => {
        await breakGlass();
        expect((await login('admin@example.com', PASSWORD, 'https://evil.example')).statusCode).toBe(403);
    });
});

describe('me / logout', () => {
    it('GET /api/auth/me returns the signed-in user; logout deletes the session', async () => {
        const u = await breakGlass();
        const cookie = sessionOf(await login('admin@example.com', PASSWORD));
        const me = await app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie } });
        expect(me.statusCode).toBe(200);
        expect(me.json()).toMatchObject({ id: u.id, has_password: true });

        const out = await app.inject({ method: 'POST', url: '/api/auth/logout', headers: { cookie, origin: TEST_ORIGIN } });
        expect(out.statusCode).toBe(204);
        expect(String(out.headers['set-cookie'])).toContain('Max-Age=0');
        expect((await app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie } })).statusCode).toBe(401);
        expect(await testDb.selectFrom('sessions').select('id_hash').execute()).toEqual([]);
        const actions = (await testDb.selectFrom('audit_log').select('action').orderBy('id').execute()).map((r) => r.action);
        expect(actions).toEqual(['auth.login', 'auth.logout']);
    });

    it('GET /api/auth/me without a session is 401', async () => {
        expect((await app.inject({ method: 'GET', url: '/api/auth/me' })).statusCode).toBe(401);
    });
});

describe('PUT /api/admin/sso', () => {
    const sso = {
        issuer: 'https://login.example.com',
        client_id: 'atlas',
        client_secret: 'sso-secret',
        allowed_domains: ['Example.com'],
        admin_group: 'atlas-admins',
    };

    it('is org-admin only', async () => {
        const { cookie } = await createTestUser({ org_role: 'member' });
        const res = await app.inject({ method: 'PUT', url: '/api/admin/sso', payload: sso, headers: { cookie, origin: TEST_ORIGIN } });
        expect(res.statusCode).toBe(403);
    });

    it('saves the config, never echoes or audits the secret, and keeps it when omitted', async () => {
        const { user, cookie } = await createTestUser({ org_role: 'admin' });
        const put = (payload: unknown) =>
            app.inject({ method: 'PUT', url: '/api/admin/sso', payload: payload as object, headers: { cookie, origin: TEST_ORIGIN } });
        const res = await put(sso);
        expect(res.statusCode).toBe(200);
        expect(res.json()).toMatchObject({ oidc_issuer: 'https://login.example.com', oidc_client_secret_set: true, oidc_allowed_domains: ['example.com'] });
        expect(res.body).not.toContain('sso-secret');
        const { client_secret: _s, ...withoutSecret } = sso;
        expect((await put({ ...withoutSecret, admin_group: 'admins-2' })).statusCode).toBe(200);
        const org = await testDb.selectFrom('org_settings').selectAll().executeTakeFirstOrThrow();
        expect(decrypt(org.oidc_client_secret_enc as string)).toBe('sso-secret');
        expect(org.oidc_admin_group).toBe('admins-2');
        const audit = await testDb.selectFrom('audit_log').select(['action', 'user_id', 'detail']).execute();
        expect(audit.map((a) => a.action)).toEqual(['sso.update', 'sso.update']);
        expect(audit[0]?.user_id).toBe(user.id);
        expect(JSON.stringify(audit)).not.toContain('sso-secret');
    });

    it('saves the groups scope and claim only when sent, and audits them', async () => {
        const { cookie } = await createTestUser({ org_role: 'admin' });
        const put = (payload: object) => app.inject({ method: 'PUT', url: '/api/admin/sso', payload, headers: { cookie, origin: TEST_ORIGIN } });
        expect((await put({ ...sso, groups_scope: '', groups_claim: 'roles' })).json()).toMatchObject({ oidc_groups_scope: '', oidc_groups_claim: 'roles' });
        expect((await put(sso)).json()).toMatchObject({ oidc_groups_scope: '', oidc_groups_claim: 'roles' });
        expect((await put({ ...sso, groups_scope: 'groups"' })).statusCode).toBe(400);
        const audit = await testDb.selectFrom('audit_log').select('detail').where('action', '=', 'sso.update').orderBy('created_at').execute();
        expect(audit[0]?.detail).toMatchObject({ groups_scope: '', groups_claim: 'roles' });
        expect(audit[1]?.detail).not.toHaveProperty('groups_claim');
    });

    it('refuses to disable local login while SSO is unconfigured', async () => {
        const { cookie } = await createTestUser({ org_role: 'admin' });
        const { client_secret: _s, ...noSecret } = sso;
        const res = await app.inject({
            method: 'PUT',
            url: '/api/admin/sso',
            payload: { ...noSecret, local_login_enabled: false },
            headers: { cookie, origin: TEST_ORIGIN },
        });
        expect(res.statusCode).toBe(409);
    });
});

describe('break-glass login abuse controls', () => {
    it('audits a failed login with the email, never the password', async () => {
        await breakGlass();
        await login('admin@example.com', 'wrong password!!');
        const rows = await testDb.selectFrom('audit_log').select(['action', 'user_id', 'detail']).execute();
        expect(rows).toEqual([{ action: 'auth.login_failed', user_id: null, detail: { email: 'admin@example.com', method: 'local' } }]);
        expect(JSON.stringify(rows)).not.toContain('wrong password');
    });

    it('locks an email out after 10 failures from one address, even with the right password', async () => {
        await breakGlass();
        for (let i = 0; i < 10; i++) expect((await login('admin@example.com', `wrong password ${i}!`)).statusCode).toBe(401);
        const locked = await login('admin@example.com', PASSWORD);
        expect(locked.statusCode).toBe(429);
        expect(locked.json().kind).toBe('rate_limited');
        expect(locked.headers['set-cookie']).toBeUndefined();
    });
});
