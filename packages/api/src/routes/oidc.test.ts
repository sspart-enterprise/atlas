import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { closeTestDb, testDb, truncateAll } from '../../tests/_pg-db.js';
import { startMockIssuer, type IMockIssuer } from '../../tests/_mock-oidc.js';
import { testLicense } from '../../tests/_license.js';
import { installLicense, loadLicense } from '../services/license.js';
import { buildApp } from '../server.js';
import { encrypt } from '../services/crypto.js';
import { hashPassword } from '../services/passwords.js';
import { createUser } from '../services/users.js';

vi.mock('../services/license-key.js', async () => ({
    LICENSE_PUBLIC_KEY_PEM: (await import('../../tests/_license.js')).TEST_LICENSE_PUBLIC_KEY_PEM,
}));

// Spec §3.2 / §12: OIDC authorization code + PKCE against a mock issuer, JIT
// provisioning, allowed domains and admin-group mapping.

let app: FastifyInstance;
let idp: IMockIssuer;

beforeAll(async () => {
    idp = await startMockIssuer();
    app = await buildApp({ logger: false });
    await app.ready();
});
beforeEach(async () => {
    await truncateAll();
    await testDb
        .updateTable('org_settings')
        .set({
            oidc_issuer: idp.issuer,
            oidc_client_id: idp.clientId,
            oidc_client_secret_enc: encrypt(idp.clientSecret),
            oidc_allowed_domains: ['example.com'],
            oidc_admin_group: 'atlas-admins',
        })
        .execute();
    await loadLicense();
});
afterAll(async () => {
    await app.close();
    await idp.close();
    await closeTestDb();
});

let codeSeq = 0;

/** Run the browser's half of the flow; returns the callback response. */
async function signIn(claims: Record<string, unknown>, tamper: { state?: string; verifierMismatch?: boolean } = {}) {
    const start = await app.inject({ method: 'GET', url: '/api/auth/oidc/start' });
    expect(start.statusCode).toBe(302);
    const location = new URL(String(start.headers['location']));
    expect(location.origin + location.pathname).toBe(`${idp.issuer}/authorize`);
    expect(location.searchParams.get('code_challenge_method')).toBe('S256');
    expect(location.searchParams.get('redirect_uri')).toBe('http://localhost:4000/api/auth/oidc/callback');
    expect(location.searchParams.get('scope')).toBe('openid email profile');
    const flowCookie = String(start.headers['set-cookie']).split(';')[0] as string;
    expect(String(start.headers['set-cookie'])).toContain('HttpOnly');

    const code = `code-${++codeSeq}`;
    idp.registerCode(code, {
        challenge: tamper.verifierMismatch ? 'not-the-challenge' : (location.searchParams.get('code_challenge') as string),
        nonce: location.searchParams.get('nonce') as string,
        claims,
    });
    const state = tamper.state ?? (location.searchParams.get('state') as string);
    return app.inject({
        method: 'GET',
        url: `/api/auth/oidc/callback?code=${code}&state=${encodeURIComponent(state)}`,
        headers: { cookie: flowCookie },
    });
}

const base = { sub: 'sub-ada', email: 'ada@example.com', email_verified: true, name: 'Ada Lovelace' };

describe('OIDC login', () => {
    it('JIT-provisions a user, signs them in and audits the login', async () => {
        const res = await signIn({ ...base, groups: ['engineering'] });
        expect(res.statusCode).toBe(302);
        expect(res.headers['location']).toBe('/');
        const cookies = ([] as string[]).concat(res.headers['set-cookie'] as string | string[]);
        const session = cookies.find((c) => c.startsWith('atlas_session='));
        expect(session).toContain('HttpOnly');
        expect(cookies.some((c) => c.startsWith('atlas_oidc=;'))).toBe(true);
        const user = await testDb.selectFrom('users').selectAll().executeTakeFirstOrThrow();
        expect(user).toMatchObject({ email: 'ada@example.com', display_name: 'Ada Lovelace', oidc_subject: 'sub-ada', org_role: 'member', password_hash: null });

        const me = await app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie: (session as string).split(';')[0] as string } });
        expect(me.json()).toMatchObject({ email: 'ada@example.com', has_sso: true });
        const audit = await testDb.selectFrom('audit_log').select(['action', 'detail']).execute();
        expect(audit).toEqual([{ action: 'auth.login', detail: { method: 'oidc' } }]);
    });

    it('maps the admin group to org admin, re-evaluated on every login', async () => {
        await signIn({ ...base, groups: ['atlas-admins'] });
        expect((await testDb.selectFrom('users').select('org_role').executeTakeFirstOrThrow()).org_role).toBe('admin');
        await signIn({ ...base, groups: [] });
        const rows = await testDb.selectFrom('users').select('org_role').execute();
        expect(rows).toEqual([{ org_role: 'member' }]);
    });

    it('refuses an email domain that is not allowed, creating nothing', async () => {
        const res = await signIn({ ...base, email: 'eve@evil.example' });
        expect(res.headers['location']).toBe('/login?error=domain_not_allowed');
        expect(await testDb.selectFrom('users').select('id').execute()).toEqual([]);
    });

    it('never links an unverified email to an existing account (no takeover of the break-glass admin)', async () => {
        const admin = await createUser({
            email: 'ada@example.com',
            display_name: 'Ada',
            org_role: 'admin',
            password_hash: await hashPassword('correct horse battery'),
        });
        const res = await signIn({ ...base, sub: 'attacker', email_verified: false });
        expect(res.headers['location']).toBe('/login?error=oidc_failed');
        const row = await testDb.selectFrom('users').select(['oidc_subject']).where('id', '=', admin.id).executeTakeFirstOrThrow();
        expect(row.oidc_subject).toBeNull();
        expect(await testDb.selectFrom('sessions').select('id_hash').execute()).toEqual([]);
    });

    it('links a verified email to the existing break-glass admin, who stays admin', async () => {
        const admin = await createUser({
            email: 'ada@example.com',
            display_name: 'Ada',
            org_role: 'admin',
            password_hash: await hashPassword('correct horse battery'),
        });
        expect((await signIn({ ...base, groups: [] })).headers['location']).toBe('/');
        const row = await testDb.selectFrom('users').select(['oidc_subject', 'org_role']).where('id', '=', admin.id).executeTakeFirstOrThrow();
        expect(row).toEqual({ oidc_subject: 'sub-ada', org_role: 'admin' });
    });

    it('never JIT-provisions an unverified email, even in an allowed domain', async () => {
        const res = await signIn({ ...base, sub: 'outsider', email: 'someone@example.com', email_verified: false });
        expect(res.headers['location']).toBe('/login?error=oidc_failed');
        expect(await testDb.selectFrom('users').select('id').execute()).toEqual([]);
    });

    it('treats a missing email_verified claim as unverified', async () => {
        const { email_verified: _v, ...noClaim } = base;
        const res = await signIn({ ...noClaim, sub: 'no-claim' });
        expect(res.headers['location']).toBe('/login?error=oidc_failed');
        expect(await testDb.selectFrom('users').select('id').execute()).toEqual([]);
    });

    it('a deactivated user is turned away without touching their row', async () => {
        await createUser({ email: 'ada@example.com', display_name: 'Ada', org_role: 'member' });
        await testDb.updateTable('users').set({ status: 'deactivated' }).execute();
        const res = await signIn(base);
        expect(res.headers['location']).toBe('/login?error=deactivated');
        expect((await testDb.selectFrom('users').select('oidc_subject').executeTakeFirstOrThrow()).oidc_subject).toBeNull();
    });

    it('a deactivated user is turned away', async () => {
        await signIn(base);
        await testDb.updateTable('users').set({ status: 'deactivated' }).execute();
        const res = await signIn(base);
        expect(res.headers['location']).toBe('/login?error=deactivated');
    });

    it('a state mismatch fails the flow', async () => {
        const res = await signIn(base, { state: 'forged-state' });
        expect(res.headers['location']).toBe('/login?error=oidc_failed');
        expect(await testDb.selectFrom('users').select('id').execute()).toEqual([]);
    });

    it('a PKCE verifier the issuer rejects fails the flow', async () => {
        const res = await signIn(base, { verifierMismatch: true });
        expect(res.headers['location']).toBe('/login?error=oidc_failed');
    });

    it('a callback without the flow cookie fails', async () => {
        const res = await app.inject({ method: 'GET', url: '/api/auth/oidc/callback?code=x&state=y' });
        expect(res.headers['location']).toBe('/login?error=oidc_failed');
    });

    it('start without SSO configured goes back to login', async () => {
        await testDb.updateTable('org_settings').set({ oidc_issuer: null }).execute();
        const res = await app.inject({ method: 'GET', url: '/api/auth/oidc/start' });
        expect(res.statusCode).toBe(302);
        expect(res.headers['location']).toBe('/login?error=oidc_failed');
    });
});

describe('OIDC seats (spec §4.2)', () => {
    async function license(seats: number) {
        await installLicense(testLicense({ seats }), { user_id: null, ip: null }, 'upload');
        await loadLicense();
    }

    it('unlicensed: the first person gets in, a second new person is refused with no_seat', async () => {
        expect((await signIn(base)).headers['location']).toBe('/');
        const res = await signIn({ ...base, sub: 'sub-bob', email: 'bob@example.com' });
        expect(res.headers['location']).toBe('/login?error=no_seat');
        expect(await testDb.selectFrom('users').select('email').execute()).toEqual([{ email: 'ada@example.com' }]);
        expect(await testDb.selectFrom('sessions').select('id_hash').execute()).toHaveLength(1);
    });

    it('at the seat limit a new user is refused but existing users keep signing in', async () => {
        await license(2);
        expect((await signIn(base)).headers['location']).toBe('/');
        expect((await signIn({ ...base, sub: 'sub-bob', email: 'bob@example.com' })).headers['location']).toBe('/');
        expect((await signIn({ ...base, sub: 'sub-cy', email: 'cy@example.com' })).headers['location']).toBe('/login?error=no_seat');
        expect((await signIn(base)).headers['location']).toBe('/');
        expect(await testDb.selectFrom('users').select('id').execute()).toHaveLength(2);
    });

    it('deactivating a user frees a seat', async () => {
        await license(1);
        await signIn(base);
        await testDb.updateTable('users').set({ status: 'deactivated' }).execute();
        expect((await signIn({ ...base, sub: 'sub-bob', email: 'bob@example.com' })).headers['location']).toBe('/');
    });
});
