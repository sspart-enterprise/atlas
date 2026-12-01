import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { closeTestDb, testDb, truncateAll } from '../../tests/_pg-db.js';
import { startMockIssuer, type IMockIssuer } from '../../tests/_mock-oidc.js';
import { testLicense } from '../../tests/_license.js';
import { installLicense, loadLicense } from '../services/license.js';
import { buildApp } from '../server.js';
import { createHmac } from 'node:crypto';
import { deriveSubkey, encrypt } from '../services/crypto.js';
import { hashPassword } from '../services/passwords.js';
import { createUser } from '../services/users.js';
import { appLog } from '../services/app-log.js';

vi.mock('../services/license-key.js', async () => ({
    LICENSE_PUBLIC_KEY_PEM: (await import('../../tests/_license.js')).TEST_LICENSE_PUBLIC_KEY_PEM,
}));

// OIDC authorization code + PKCE against a mock issuer, JIT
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
async function signIn(
    claims: Record<string, unknown>,
    tamper: { state?: string; verifierMismatch?: boolean } = {},
    opts: { userinfo?: Record<string, unknown> | 'error' } = {},
) {
    const start = await app.inject({ method: 'GET', url: '/api/auth/oidc/start' });
    expect(start.statusCode).toBe(302);
    const location = new URL(String(start.headers['location']));
    expect(location.origin + location.pathname).toBe(`${idp.issuer}/authorize`);
    expect(location.searchParams.get('code_challenge_method')).toBe('S256');
    expect(location.searchParams.get('redirect_uri')).toBe('http://localhost:4000/api/auth/oidc/callback');
    expect(location.searchParams.get('scope')).toBe('openid email profile groups');
    const flowCookie = String(start.headers['set-cookie']).split(';')[0] as string;
    expect(String(start.headers['set-cookie'])).toContain('HttpOnly');

    const code = `code-${++codeSeq}`;
    idp.registerCode(code, {
        challenge: tamper.verifierMismatch ? 'not-the-challenge' : (location.searchParams.get('code_challenge') as string),
        nonce: location.searchParams.get('nonce') as string,
        claims,
        ...(opts.userinfo !== undefined ? { userinfo: opts.userinfo } : {}),
    });
    const state = tamper.state ?? (location.searchParams.get('state') as string);
    return app.inject({
        method: 'GET',
        url: `/api/auth/oidc/callback?code=${code}&state=${encodeURIComponent(state)}`,
        headers: { cookie: flowCookie },
    });
}

const base = { sub: 'sub-ada', email: 'ada@example.com', email_verified: true, name: 'Ada Lovelace' };

const userByEmail = (email: string) => testDb.selectFrom('users').selectAll().where('email', '=', email).executeTakeFirstOrThrow();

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
        expect(user).toMatchObject({ email: 'ada@example.com', display_name: 'Ada Lovelace', oidc_subject: `${idp.issuer}|sub-ada`, org_role: 'member', password_hash: null });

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

    it('never links even a verified email to the break-glass admin', async () => {
        const admin = await createUser({
            email: 'ada@example.com',
            display_name: 'Ada',
            org_role: 'admin',
            password_hash: await hashPassword('correct horse battery'),
        });
        expect((await signIn({ ...base, groups: [] })).headers['location']).toBe('/login?error=oidc_failed');
        const row = await testDb.selectFrom('users').select(['oidc_subject', 'org_role']).where('id', '=', admin.id).executeTakeFirstOrThrow();
        expect(row).toEqual({ oidc_subject: null, org_role: 'admin' });
    });

    it('signs in a user stored with a bare sub by an older Atlas, moving it to the issuer-scoped form', async () => {
        const ada = await createUser({ email: 'ada@example.com', display_name: 'Ada', org_role: 'member', oidc_subject: 'sub-ada' });
        expect((await signIn(base)).headers['location']).toBe('/');
        const row = await testDb.selectFrom('users').select(['id', 'oidc_subject']).executeTakeFirstOrThrow();
        expect(row).toEqual({ id: ada.id, oidc_subject: `${idp.issuer}|sub-ada` });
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

describe('OIDC seats', () => {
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

describe('OIDC edges', () => {
    const callbackWith = (cookieValue: string) =>
        app.inject({ method: 'GET', url: '/api/auth/oidc/callback?code=x&state=y', headers: { cookie: `atlas_oidc=${cookieValue}` } });
    const signed = (payload: string) => `${payload}.${createHmac('sha256', deriveSubkey('oidc-flow')).update(payload).digest('base64url')}`;

    it('a flow cookie that is malformed, forged, expired or unreadable fails the flow', async () => {
        const flow = (exp: number) => Buffer.from(JSON.stringify({ v: 'v', s: 's', n: 'n', exp })).toString('base64url');
        for (const value of ['no-dot', `${flow(Date.now() + 60_000)}.forged`, signed(flow(Date.now() - 1)), signed(Buffer.from('{not json').toString('base64url'))]) {
            expect((await callbackWith(value)).headers['location']).toBe('/login?error=oidc_failed');
        }
    });

    it('an ID token without an email is refused as an unknown domain', async () => {
        const res = await signIn({ sub: 'sub-x', email_verified: true });
        expect(res.headers['location']).toBe('/login?error=domain_not_allowed');
    });

    it('names a person after their email when the IdP sends no name, and ignores a non-list groups claim', async () => {
        expect((await signIn({ ...base, name: '  ', groups: 'atlas-admins' })).headers['location']).toBe('/');
        expect(await testDb.selectFrom('users').select(['display_name', 'org_role']).executeTakeFirstOrThrow()).toEqual({ display_name: 'ada@example.com', org_role: 'member' });
    });

    it('with no admin group configured, the role set in Admin → Users stands', async () => {
        await testDb.updateTable('org_settings').set({ oidc_admin_group: null }).execute();
        await signIn(base);
        await testDb.updateTable('users').set({ org_role: 'admin' }).execute();
        await signIn({ ...base, groups: [] });
        expect((await testDb.selectFrom('users').select('org_role').executeTakeFirstOrThrow()).org_role).toBe('admin');
    });

    it('refuses an email already linked to another identity', async () => {
        await createUser({ email: 'ada@example.com', display_name: 'Ada', org_role: 'member', oidc_subject: 'sub-other' });
        const res = await signIn(base);
        expect(res.headers['location']).toBe('/login?error=oidc_failed');
    });

    it('accepts an IPv6 loopback issuer over plain http', async () => {
        await testDb.updateTable('org_settings').set({ oidc_issuer: idp.issuer.replace('127.0.0.1', '[::1]').replace('localhost', '[::1]') }).execute();
        const res = await app.inject({ method: 'GET', url: '/api/auth/oidc/start' });
        // Discovery against [::1] either works or fails; it must not be refused as insecure http.
        expect(res.statusCode).toBe(302);
    });
});

describe('OIDC groups', () => {
    const scopeOf = async () => {
        const start = await app.inject({ method: 'GET', url: '/api/auth/oidc/start' });
        return new URL(String(start.headers['location'])).searchParams.get('scope');
    };

    it('a) requests the extra scope, and none when it is blank', async () => {
        expect(await scopeOf()).toBe('openid email profile groups');
        await testDb.updateTable('org_settings').set({ oidc_groups_scope: '' }).execute();
        expect(await scopeOf()).toBe('openid email profile');
        await testDb.updateTable('org_settings').set({ oidc_groups_scope: 'groups offline_access' }).execute();
        expect(await scopeOf()).toBe('openid email profile groups offline_access');
        await testDb.updateTable('org_settings').set({ oidc_groups_scope: 'profile groups' }).execute();
        expect(await scopeOf()).toBe('openid email profile groups');
    });

    it('b) reads groups from the configured claim', async () => {
        await testDb.updateTable('org_settings').set({ oidc_groups_claim: 'roles' }).execute();
        await signIn({ ...base, roles: ['atlas-admins'] });
        expect((await userByEmail('ada@example.com')).org_role).toBe('admin');
        await signIn({ ...base, roles: [], groups: ['atlas-admins'] });
        expect((await userByEmail('ada@example.com')).org_role).toBe('member');
    });

    it('c) falls back to userinfo when the ID token has no groups claim', async () => {
        await signIn(base, {}, { userinfo: { sub: 'sub-ada', groups: ['atlas-admins'] } });
        expect((await userByEmail('ada@example.com')).org_role).toBe('admin');
    });

    it('d) does not call userinfo when the ID token carries the claim, even empty', async () => {
        const before = idp.userinfoCalls;
        await signIn({ ...base, groups: [] });
        expect(idp.userinfoCalls).toBe(before);
    });

    it('d2) with no admin group configured, userinfo is never called and its failure does not matter', async () => {
        await testDb.updateTable('org_settings').set({ oidc_admin_group: null }).execute();
        const before = idp.userinfoCalls;
        const res = await signIn(base, {}, { userinfo: 'error' });
        expect(res.headers['location']).toBe('/');
        expect(idp.userinfoCalls).toBe(before);
    });

    it('e) a failing userinfo call fails the login and changes nothing', async () => {
        await signIn({ ...base, groups: ['atlas-admins'] });
        const sessions = (await testDb.selectFrom('sessions').select('id_hash').execute()).length;
        const res = await signIn(base, {}, { userinfo: 'error' });
        expect(res.headers['location']).toBe('/login?error=oidc_failed');
        expect((await userByEmail('ada@example.com')).org_role).toBe('admin');
        expect(await testDb.selectFrom('sessions').select('id_hash').execute()).toHaveLength(sessions);
    });

    it('f) userinfo for another subject fails the login', async () => {
        const res = await signIn(base, {}, { userinfo: { sub: 'someone-else', groups: ['atlas-admins'] } });
        expect(res.headers['location']).toBe('/login?error=oidc_failed');
        expect(await testDb.selectFrom('users').select('id').execute()).toEqual([]);
    });

    it('g) groups unknown (no claim anywhere, as with an Entra overage token) leaves the role as it is and warns', async () => {
        await signIn({ ...base, groups: ['atlas-admins'] });
        const warn = vi.spyOn(appLog(), 'warn');
        try {
            const res = await signIn({ ...base, _claim_names: { groups: 'src1' } }, {}, { userinfo: { sub: 'sub-ada' } });
            expect(res.headers['location']).toBe('/');
            expect((await userByEmail('ada@example.com')).org_role).toBe('admin');
            expect(warn).toHaveBeenCalledWith(expect.stringContaining('groups'));
        } finally {
            warn.mockRestore();
        }
    });

    it('h) a groups list with a non-string entry counts as unknown, never as "[object Object]"', async () => {
        await signIn({ ...base, groups: ['atlas-admins'] });
        const res = await signIn({ ...base, groups: [{ id: 'atlas-admins' }] }, {}, { userinfo: { sub: 'sub-ada' } });
        expect(res.headers['location']).toBe('/');
        expect((await userByEmail('ada@example.com')).org_role).toBe('admin');
    });
});

describe('OIDC group → team', () => {
    let eng: { id: string };
    let ops: { id: string };
    let manual: { id: string };
    const team = (name: string, idp_group: string | null) =>
        testDb.insertInto('teams').values({ id: `t-${name}`, name, idp_group }).returning('id').executeTakeFirstOrThrow();
    const teamsOf = async (email: string) => {
        const rows = await testDb
            .selectFrom('team_members as tm')
            .innerJoin('teams as t', 't.id', 'tm.team_id')
            .innerJoin('users as u', 'u.id', 'tm.user_id')
            .select(['t.name', 'tm.role'])
            .where('u.email', '=', email)
            .execute();
        return Object.fromEntries(rows.map((r) => [r.name, r.role]));
    };
    const auditRows = (action: string) =>
        testDb.selectFrom('audit_log').select(['user_id', 'target_type', 'target_id', 'detail']).where('action', '=', action).orderBy('target_id').execute();
    const setRole = (teamId: string, userId: string, role: 'admin' | 'member' | 'viewer') =>
        testDb.updateTable('team_members').set({ role }).where('team_id', '=', teamId).where('user_id', '=', userId).execute();
    const addMember = (teamId: string, userId: string, role: 'admin' | 'member' | 'viewer') =>
        testDb.insertInto('team_members').values({ team_id: teamId, user_id: userId, role }).execute();
    const deactivate = (userId: string) => testDb.updateTable('users').set({ status: 'deactivated' }).where('id', '=', userId).execute();

    beforeEach(async () => {
        eng = await team('eng', 'engineering');
        ops = await team('ops', 'operations');
        manual = await team('manual', null);
    });

    it('a) adds the person to each mapped team as member, audited as System', async () => {
        await signIn({ ...base, groups: ['engineering', 'operations'] });
        const ada = await userByEmail('ada@example.com');
        expect(await teamsOf('ada@example.com')).toEqual({ eng: 'member', ops: 'member' });
        expect(await auditRows('team.member.add')).toEqual([
            expect.objectContaining({
                user_id: null,
                target_type: 'team',
                target_id: eng.id,
                detail: { user_id: ada.id, role: 'member', via: 'sso', group: 'engineering' },
            }),
            expect.objectContaining({
                user_id: null,
                target_id: ops.id,
                detail: { user_id: ada.id, role: 'member', via: 'sso', group: 'operations' },
            }),
        ]);
    });

    it('b) removes them from a mapped team when they leave the group, and keeps a role an admin raised', async () => {
        await signIn({ ...base, groups: ['engineering', 'operations'] });
        const ada = await userByEmail('ada@example.com');
        await setRole(eng.id, ada.id, 'admin');
        await setRole(ops.id, ada.id, 'viewer');
        await signIn({ ...base, groups: ['engineering'] });
        expect(await teamsOf('ada@example.com')).toEqual({ eng: 'admin' });
        expect(await auditRows('team.member.remove')).toEqual([
            expect.objectContaining({ user_id: null, target_id: ops.id, detail: { user_id: ada.id, role: 'viewer', via: 'sso', group: 'operations' } }),
        ]);
    });

    it('c) never touches a team with no IdP group', async () => {
        const ada = await createUser({ email: 'ada@example.com', display_name: 'Ada', org_role: 'member' });
        await addMember(manual.id, ada.id, 'viewer');
        await signIn({ ...base, groups: [] });
        expect(await teamsOf('ada@example.com')).toEqual({ manual: 'viewer' });
    });

    it('c2) removes someone added by hand to a mapped team who is not in the group', async () => {
        const ada = await createUser({ email: 'ada@example.com', display_name: 'Ada', org_role: 'member' });
        await addMember(eng.id, ada.id, 'member');
        await signIn({ ...base, groups: ['operations'] });
        expect(await teamsOf('ada@example.com')).toEqual({ ops: 'member' });
    });

    it('d) groups unknown (no claim in the ID token or userinfo) changes no team', async () => {
        await signIn({ ...base, groups: ['engineering'] });
        await signIn(base);
        expect(await teamsOf('ada@example.com')).toEqual({ eng: 'member' });
    });

    it('d2) with no admin group, a mapped team still makes the login read userinfo', async () => {
        await testDb.updateTable('org_settings').set({ oidc_admin_group: null }).execute();
        const before = idp.userinfoCalls;
        await signIn(base, {}, { userinfo: { sub: 'sub-ada', groups: ['operations'] } });
        expect(idp.userinfoCalls).toBe(before + 1);
        expect(await teamsOf('ada@example.com')).toEqual({ ops: 'member' });
    });

    it('e) skips a break-glass account', async () => {
        await createUser({ email: 'admin@example.com', display_name: 'Admin', org_role: 'admin', password_hash: await hashPassword('correct horse battery') });
        await signIn({ sub: 'sub-admin', email: 'admin@example.com', email_verified: true, groups: ['engineering'] });
        expect(await teamsOf('admin@example.com')).toEqual({});
    });

    it('f) a refused login changes no team', async () => {
        await signIn({ ...base, groups: ['engineering'] });
        await deactivate((await userByEmail('ada@example.com')).id);
        await signIn({ ...base, groups: [] });
        expect(await teamsOf('ada@example.com')).toEqual({ eng: 'member' });
    });

    it('g) a second identical sign-in writes no audit row', async () => {
        await signIn({ ...base, groups: ['engineering'] });
        await signIn({ ...base, groups: ['engineering'] });
        expect(await auditRows('team.member.add')).toHaveLength(1);
        expect(await auditRows('team.member.remove')).toHaveLength(0);
    });
});
