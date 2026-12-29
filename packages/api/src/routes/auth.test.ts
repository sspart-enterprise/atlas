// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { App } from '../http/app.js';
import { sql } from 'kysely';
import { closeTestDb, testDb, truncateAll } from '../../tests/_pg-db.js';
import { TEST_ORIGIN, createTestUser, runAs } from '../../tests/_auth.js';
import { buildApp } from '../server.js';
import { hashPassword } from '../services/passwords.js';
import { loginLocal } from '../services/auth.js';
import { createUser } from '../services/users.js';
import { decrypt } from '../services/crypto.js';
import { insertAgent } from '../../tests/_items.js';
import { makeKeyPair, makeSamlIdp } from '../../tests/_mock-saml.js';
import { samlCertInfo } from '../services/saml-metadata.js';

let app: App;
const PASSWORD = 'correct horse battery';

beforeAll(async () => {
    app = await buildApp({ logger: false });
    await app.ready();
});
beforeEach(async () => {
    await truncateAll();
});
// A test that loads a second copy of the modules (another replica) leaves its pool
// open until here: later lazy imports in this file resolve to that copy.
const replicaDbs: Array<{ destroy(): Promise<void> }> = [];
afterAll(async () => {
    for (const d of replicaDbs) await d.destroy();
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
        // W7 (68d34a74): the config also says whether SAML is on.
        expect(res.json()).toEqual({ org_name: 'Acme', local_login_enabled: true, oidc_enabled: false, saml_enabled: false, execution: 'local' });
        await testDb
            .updateTable('org_settings')
            .set({ oidc_issuer: 'https://idp', oidc_client_id: 'c', oidc_client_secret_enc: 'x' })
            .execute();
        expect((await app.inject({ method: 'GET', url: '/api/auth/config' })).json().oidc_enabled).toBe(true);
        // SAML chosen: OIDC is off however complete it is; SAML needs entity, SSO URL and a cert.
        await testDb.updateTable('org_settings').set({ sso_protocol: 'saml', saml_idp_entity_id: 'https://idp.test/saml', saml_idp_sso_url: 'https://idp.test/sso' }).execute();
        expect((await app.inject({ method: 'GET', url: '/api/auth/config' })).json()).toMatchObject({ oidc_enabled: false, saml_enabled: false });
        await testDb.updateTable('org_settings').set({ saml_idp_certs: ['pem'] }).execute();
        expect((await app.inject({ method: 'GET', url: '/api/auth/config' })).json()).toMatchObject({ oidc_enabled: false, saml_enabled: true });
    });
});

describe('POST /api/auth/login (break-glass local)', () => {
    it('signs in with a HttpOnly; SameSite=Lax session (no Secure on the http loopback test URL) and audits it', async () => {
        const u = await breakGlass();
        const res = await login('ADMIN@example.com', PASSWORD);
        expect(res.statusCode).toBe(200);
        expect(res.json()).toMatchObject({ id: u.id, email: 'admin@example.com', org_role: 'admin' });
        const cookie = String(res.headers['set-cookie']);
        expect(cookie).toContain('HttpOnly');
        expect(cookie).not.toContain('Secure'); // ATLAS_PUBLIC_URL is http://localhost:4000 in tests
        expect(cookie).toContain('SameSite=Lax');
        const row = await testDb.selectFrom('users').select('last_login_at').executeTakeFirstOrThrow();
        expect(row.last_login_at).not.toBeNull();
        const audit = await testDb.selectFrom('audit_log').select(['action', 'user_id', 'detail']).orderBy('id').execute();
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
        const audit = await testDb.selectFrom('audit_log').select(['action', 'user_id', 'detail']).orderBy('id').execute();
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

describe('PUT /api/admin/sso: changing the OIDC issuer', () => {
    it("scopes bare legacy subjects to the old issuer, so the new IdP's same `sub` cannot match them", async () => {
        const { cookie } = await createTestUser({ org_role: 'admin' });
        const put = (issuer: string) =>
            app.inject({ method: 'PUT', url: '/api/admin/sso', payload: { issuer, client_id: 'atlas', client_secret: 's', allowed_domains: ['example.com'], admin_group: 'g' }, headers: { cookie, origin: TEST_ORIGIN } });
        expect((await put('https://old-idp.test')).statusCode).toBe(200);
        const legacy = await createTestUser();
        const scoped = await createTestUser();
        await testDb.updateTable('users').set({ oidc_subject: 'ada-sub' }).where('id', '=', legacy.user.id).execute();
        await testDb.updateTable('users').set({ oidc_subject: 'https://old-idp.test|bob-sub' }).where('id', '=', scoped.user.id).execute();
        expect((await put('https://old-idp.test')).statusCode).toBe(200);
        const subjectOf = async (id: string) => (await testDb.selectFrom('users').select('oidc_subject').where('id', '=', id).executeTakeFirstOrThrow()).oidc_subject;
        expect(await subjectOf(legacy.user.id)).toBe('ada-sub');
        expect((await put('https://new-idp.test')).statusCode).toBe(200);
        expect(await subjectOf(legacy.user.id)).toBe('https://old-idp.test|ada-sub');
        expect(await subjectOf(scoped.user.id)).toBe('https://old-idp.test|bob-sub');
    });
});

describe('break-glass login abuse controls', () => {
    it('audits a failed login with the email, never the password', async () => {
        await breakGlass();
        await login('admin@example.com', 'wrong password!!');
        const rows = await testDb.selectFrom('audit_log').select(['action', 'user_id', 'detail']).orderBy('id').execute();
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

    it('locks an address that sprays many emails; another address with the right password still signs in', async () => {
        await breakGlass();
        const attempt = (email: string, password: string, ip: string) => loginLocal(email, password, { ip, user_agent: null });
        for (let i = 0; i < 50; i++) {
            await expect(attempt(`user${i}@example.com`, 'wrong password!!', '203.0.113.7')).rejects.toMatchObject({ kind: 'unauthorized' });
        }
        await expect(attempt('admin@example.com', PASSWORD, '203.0.113.7')).rejects.toMatchObject({ kind: 'rate_limited' });
        // Failures for one email from many addresses lock nobody out of their account.
        for (let i = 0; i < 30; i++) await expect(attempt('admin@example.com', 'wrong password!!', `198.51.100.${i}`)).rejects.toMatchObject({ kind: 'unauthorized' });
        await expect(attempt('admin@example.com', PASSWORD, '192.0.2.1')).resolves.toMatchObject({ user: { email: 'admin@example.com' } });
    });

    it('keeps the lockout in the database, so another replica or a restart still refuses', async () => {
        await breakGlass();
        for (let i = 0; i < 10; i++) await login('admin@example.com', `wrong password ${i}!`);
        vi.resetModules();
        const fresh = await import('../services/auth.js');
        const freshDb = await import('../db/kysely-client.js');
        replicaDbs.push(freshDb.db);
        await expect(fresh.loginLocal('admin@example.com', PASSWORD, { ip: '127.0.0.1', user_agent: null })).rejects.toMatchObject({ kind: 'rate_limited' });
    });

    it('prunes failures older than the window on the next failure, and clears its own on success', async () => {
        await breakGlass();
        await testDb.insertInto('login_failures').values({ key: 'old|x@example.com', failed_at: sql`now() - interval '16 minutes'` as never }).execute();
        await login('admin@example.com', 'wrong password!!');
        expect(await testDb.selectFrom('login_failures').select('key').orderBy('key').execute()).toEqual([
            { key: '127.0.0.1|*' },
            { key: '127.0.0.1|admin@example.com' },
        ]);
        expect((await login('admin@example.com', PASSWORD)).statusCode).toBe(200);
        expect(await testDb.selectFrom('login_failures').select('key').execute()).toEqual([{ key: '127.0.0.1|*' }]);
    });
});

describe('PUT /api/admin/sso with SAML (Wave 7 Task 6)', () => {
    const idp = makeSamlIdp();
    const samlBody = { protocol: 'saml', allowed_domains: ['Example.com'], admin_group: 'atlas-admins' };
    const oidcBody = { issuer: 'https://login.example.com', client_id: 'atlas', allowed_domains: ['example.com'], admin_group: 'atlas-admins' };
    let put: (payload: object) => ReturnType<App['inject']>;
    beforeEach(async () => {
        const { cookie } = await createTestUser({ org_role: 'admin' });
        put = (payload) => app.inject({ method: 'PUT', url: '/api/admin/sso', payload, headers: { cookie, origin: TEST_ORIGIN } });
    });
    const audits = () => testDb.selectFrom('audit_log').select('detail').where('action', '=', 'sso.update').orderBy('created_at').execute();
    const config = async () => (await app.inject({ method: 'GET', url: '/api/auth/config' })).json();

    it('a) saving SAML from metadata switches the protocol and audits it without the XML', async () => {
        const res = await put({ ...samlBody, idp_metadata_xml: idp.oktaMetadata(), idp_initiated: true, email_attribute: 'mail', name_attribute: 'cn', groups_attribute: 'memberOf' });
        expect(res.statusCode).toBe(200);
        expect(res.json()).toMatchObject({
            sso_protocol: 'saml',
            saml_idp_entity_id: 'https://idp.test/saml',
            saml_idp_sso_url: 'https://idp.test/sso/redirect',
            saml_idp_certs: [samlCertInfo(idp.certPem)],
            saml_acs_url: 'http://localhost:4000/api/auth/saml/acs',
            saml_idp_initiated: true,
            saml_email_attribute: 'mail',
            oidc_allowed_domains: ['example.com'],
        });
        const [a] = await audits();
        expect(a?.detail).toMatchObject({ protocol: 'saml', idp_entity_id: 'https://idp.test/saml', metadata_changed: true, cert_sha256: [samlCertInfo(idp.certPem).sha256], idp_initiated: true, email_attribute: 'mail', name_attribute: 'cn', groups_attribute: 'memberOf' });
        expect(JSON.stringify(a)).not.toContain('EntityDescriptor');
        expect(await config()).toMatchObject({ saml_enabled: true, oidc_enabled: false });
    });

    it('b) the first SAML save without metadata is 409; a later one keeps the stored IdP', async () => {
        const first = await put(samlBody);
        expect(first.statusCode).toBe(409);
        expect(first.json().error).toBe("Paste your identity provider's metadata XML");
        expect((await put({ ...samlBody, idp_metadata_xml: idp.oktaMetadata() })).statusCode).toBe(200);
        const again = await put({ ...samlBody, admin_group: 'admins-2', email_attribute: null });
        expect(again.statusCode).toBe(200);
        expect(again.json()).toMatchObject({ saml_idp_entity_id: 'https://idp.test/saml', oidc_admin_group: 'admins-2', saml_email_attribute: null });
        expect((await audits())[1]?.detail).toMatchObject({ metadata_changed: false, idp_entity_id: 'https://idp.test/saml', email_attribute: null });
        // A stored cert that no longer reads is left out of the audit, not a 500.
        await testDb.updateTable('org_settings').set({ saml_idp_certs: ['not a pem'] }).execute();
        expect((await put(samlBody)).statusCode).toBe(200);
        expect((await audits())[2]?.detail).toMatchObject({ cert_sha256: [] });
    });

    it('c) bad metadata is 400 with the parser sentence', async () => {
        const res = await put({ ...samlBody, idp_metadata_xml: 'not xml' });
        expect(res.statusCode).toBe(400);
        expect(res.json().error).toBe('The metadata is not valid XML.');
        expect((await put({ ...samlBody, idp_metadata_xml: '<!DOCTYPE x><x/>' })).json().error).toBe('The metadata must not contain a DOCTYPE.');
    });

    it('d) switching back to OIDC keeps the SAML fields and turns SAML off', async () => {
        await put({ ...samlBody, idp_metadata_xml: idp.oktaMetadata() });
        const res = await put({ ...oidcBody, client_secret: 's' });
        expect(res.statusCode).toBe(200);
        expect(res.json()).toMatchObject({ sso_protocol: 'oidc', saml_idp_entity_id: 'https://idp.test/saml' });
        expect(await config()).toMatchObject({ saml_enabled: false, oidc_enabled: true });
        // An old client with no protocol, and protocol 'oidc', both mean OIDC.
        expect((await put({ ...oidcBody, protocol: 'oidc' })).json().sso_protocol).toBe('oidc');
    });

    it('e) local login cannot be turned off before an IdP is stored; with one it can', async () => {
        expect((await put({ ...samlBody, local_login_enabled: false })).statusCode).toBe(409);
        expect((await testDb.selectFrom('org_settings').select('local_login_enabled').executeTakeFirstOrThrow()).local_login_enabled).toBe(true);
        const ok = await put({ ...samlBody, idp_metadata_xml: idp.oktaMetadata(), local_login_enabled: false });
        expect(ok.statusCode).toBe(200);
        expect(ok.json().local_login_enabled).toBe(false);
    });

    it('f) a run token cannot change SAML settings', async () => {
        await insertAgent({ id: 'sso-agent' });
        const res = await app.inject({ method: 'PUT', url: '/api/admin/sso', payload: { ...samlBody, idp_metadata_xml: idp.oktaMetadata() }, headers: { cookie: '', ...(await runAs('sso-agent')) } });
        expect(res.statusCode).toBe(403);
        expect((await testDb.selectFrom('org_settings').select('sso_protocol').executeTakeFirstOrThrow()).sso_protocol).toBe('oidc');
    });

    it('F14: with local login already off, each switch needs the other protocol ready', async () => {
        // SAML stored, local login off: going to OIDC with no client secret saved is a lockout.
        await put({ ...samlBody, idp_metadata_xml: idp.oktaMetadata(), local_login_enabled: false });
        const toOidc = await put(oidcBody);
        expect(toOidc.statusCode).toBe(409);
        expect(toOidc.json().error).toBe('Configure single sign-on (including the client secret) before disabling local login');
        expect(await config()).toMatchObject({ saml_enabled: true, local_login_enabled: false });
        // Saving SAML again works.
        expect((await put(samlBody)).statusCode).toBe(200);
        // OIDC to SAML with no IdP stored, local login off: 409.
        await truncateAll();
        const { cookie } = await createTestUser({ org_role: 'admin' });
        put = (payload) => app.inject({ method: 'PUT', url: '/api/admin/sso', payload, headers: { cookie, origin: TEST_ORIGIN } });
        expect((await put({ ...oidcBody, client_secret: 's', local_login_enabled: false })).statusCode).toBe(200);
        expect((await put(samlBody)).statusCode).toBe(409);
        expect(await config()).toMatchObject({ oidc_enabled: true, saml_enabled: false });
    });

    it('rejects shapes the schema refuses (strict SAML body, empty domains, empty attribute)', async () => {
        for (const bad of [
            { ...samlBody, allowed_domains: [] },
            { ...samlBody, issuer: 'x' },
            { ...samlBody, email_attribute: '' },
            { ...samlBody, idp_metadata_xml: 'x'.repeat(200_001) },
        ])
            expect((await put(bad)).statusCode).toBe(400);
        // Two certs from Entra metadata are both kept.
        const res = await put({ ...samlBody, idp_metadata_xml: idp.entraMetadata(makeKeyPair('second.idp.test').certPem) });
        expect(res.json().saml_idp_certs).toHaveLength(2);
    });
});
