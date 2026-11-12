import { createHash } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import { sql } from 'kysely';
import { closeTestDb, testDb, truncateAll } from '../../tests/_pg-db.js';
import { createTestUser, runAs, TEST_ORIGIN } from '../../tests/_auth.js';
import { insertAgent } from '../../tests/_items.js';
import { testLicense } from '../../tests/_license.js';
import { ENTRA, OKTA } from '../../tests/_scim-requests.js';
import { installLicense, loadLicense } from '../services/license.js';
import { mintRunToken, mintSessionToken } from '../services/run-token.js';
import { provisionSsoUser } from '../services/sso-provision.js';
import { scimTokenByToken } from '../services/scim-tokens.js';
import { teamsService } from '../services/teams.js';
import { createUser } from '../services/users.js';
import { buildApp } from '../server.js';

vi.mock('../services/license-key.js', async () => ({
    LICENSE_PUBLIC_KEY_PEM: (await import('../../tests/_license.js')).TEST_LICENSE_PUBLIC_KEY_PEM,
}));

// Wave 7 Tasks 7–9 and the final fix wave: SCIM tokens, Users and Groups, as
// Okta and Entra drive them (ADR 0044).

let app: FastifyInstance;
let admin: { id: string; cookie: string };
let secret: string;

async function seats(n: number): Promise<void> {
    await installLicense(testLicense({ seats: n }), { user_id: null, ip: null }, 'upload');
    await loadLicense();
}

const asAdmin = (method: 'GET' | 'POST' | 'DELETE', url: string, payload?: object, cookie = admin.cookie) =>
    app.inject({ method, url, ...(payload ? { payload } : {}), headers: { cookie, origin: TEST_ORIGIN } });

async function newToken(label = 'Okta'): Promise<{ id: string; secret: string }> {
    const res = await asAdmin('POST', '/api/admin/scim-tokens', { label });
    expect(res.statusCode).toBe(201);
    const body = res.json() as { token: { id: string }; secret: string };
    return { id: body.token.id, secret: body.secret };
}

function scim(method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, body?: unknown, token = secret): Promise<LightMyRequestResponse> {
    return app.inject({
        method,
        url: `/api/scim/v2${url}`,
        headers: { authorization: `Bearer ${token}`, ...(body === undefined ? {} : { 'content-type': 'application/scim+json' }) },
        ...(body === undefined ? {} : { payload: JSON.stringify(body) }),
    });
}

const userRow = (email: string) => testDb.selectFrom('users').selectAll().where('email', '=', email).executeTakeFirst();
const audits = (action: string) => testDb.selectFrom('audit_log').select(['user_id', 'target_id', 'detail']).where('action', '=', action).orderBy('created_at').execute();
const activeUsers = async () => Number((await testDb.selectFrom('users').select((eb) => eb.fn.countAll<string>().as('n')).where('status', '=', 'active').executeTakeFirstOrThrow()).n);

beforeAll(async () => {
    app = await buildApp({ logger: false });
    await app.ready();
});
beforeEach(async () => {
    await truncateAll();
    await seats(10);
    const a = await createTestUser({ org_role: 'admin', email: 'root@example.com' });
    // A break-glass admin, so SCIM's deactivations are never "the last admin".
    await testDb.updateTable('users').set({ password_hash: 'x' }).where('id', '=', a.user.id).execute();
    admin = { id: a.user.id, cookie: a.cookie };
    secret = (await newToken()).secret;
});
afterAll(async () => {
    await app.close();
    await closeTestDb();
});

describe('SCIM tokens (Task 7)', () => {
    it('a) an admin creates a token: the secret once, its sha256 stored, never listed, one audit row', async () => {
        await testDb.deleteFrom('scim_tokens').execute();
        const res = await asAdmin('POST', '/api/admin/scim-tokens', { label: ' Okta ' });
        expect(res.statusCode).toBe(201);
        const { token, secret: s } = res.json() as { token: { id: string; label: string; created_by: string; last_used_at: null }; secret: string };
        expect(s).toMatch(/^atsc_[A-Za-z0-9_-]{43}$/);
        expect(token).toMatchObject({ label: 'Okta', created_by: admin.id, last_used_at: null });
        const row = await testDb.selectFrom('scim_tokens').selectAll().executeTakeFirstOrThrow();
        expect(row.token_hash).toBe(createHash('sha256').update(s).digest('hex'));
        const list = await asAdmin('GET', '/api/admin/scim-tokens');
        expect(list.json()).toEqual([expect.objectContaining({ id: token.id, label: 'Okta' })]);
        expect(list.body).not.toContain(s);
        expect(list.body).not.toContain(row.token_hash);
        expect((await audits('scim_token.create')).filter((a) => a.target_id === token.id)).toEqual([{ user_id: admin.id, target_id: token.id, detail: { label: 'Okta' } }]);
        expect((await asAdmin('POST', '/api/admin/scim-tokens', { label: '  ' })).statusCode).toBe(400);
    });

    it('b/c) a token opens ServiceProviderConfig until revoked; two tokens rotate without a gap', async () => {
        const first = await newToken('first');
        const second = await newToken('second');
        for (const t of [first, second]) expect((await scim('GET', '/ServiceProviderConfig', undefined, t.secret)).statusCode).toBe(200);
        expect((await asAdmin('DELETE', `/api/admin/scim-tokens/${first.id}`)).statusCode).toBe(204);
        expect((await scim('GET', '/ServiceProviderConfig', undefined, first.secret)).statusCode).toBe(401);
        expect((await scim('GET', '/ServiceProviderConfig', undefined, second.secret)).statusCode).toBe(200);
        expect(await audits('scim_token.revoke')).toEqual([{ user_id: admin.id, target_id: first.id, detail: { label: 'first' } }]);
        // Revoked tokens leave the list.
        expect((await asAdmin('GET', '/api/admin/scim-tokens')).json().map((t: { label: string }) => t.label)).not.toContain('first');
        // A secret that was never issued, and one of another bearer kind, are 401.
        expect((await scim('GET', '/ServiceProviderConfig', undefined, 'atsc_not-a-real-token')).statusCode).toBe(401);
    });

    it('d) a SCIM token is 403 everywhere but /api/scim/v2 and is not counted as used there', async () => {
        for (const [method, url] of [
            ['GET', '/api/projects'],
            ['GET', '/api/admin/users'],
            ['GET', '/api/auth/me'],
            ['GET', '/api/events'],
            ['GET', '/api/runners/connect'],
            ['POST', '/api/reminders'],
        ] as const) {
            const res = await app.inject({ method, url, headers: { authorization: `Bearer ${secret}` }, ...(method === 'POST' ? { payload: {} } : {}) });
            expect(res.statusCode, url).toBe(403);
            expect(res.json().error, url).toBe('A SCIM token only opens /api/scim/v2');
        }
        // M7: a refused request (or a public route) is not a use.
        await app.inject({ method: 'GET', url: '/api/auth/config', headers: { authorization: `Bearer ${secret}` } });
        expect((await testDb.selectFrom('scim_tokens').select('last_used_at').executeTakeFirstOrThrow()).last_used_at).toBeNull();
    });

    it('e) a session, run token or runner token on /api/scim/v2 is a SCIM-shaped 403', async () => {
        await insertAgent({ id: 'scim-agent' });
        const run = await runAs('scim-agent');
        const runnerToken = 'atrn_x';
        for (const headers of [{ cookie: admin.cookie }, run, { authorization: `Bearer ${runnerToken}` }]) {
            const res = await app.inject({ method: 'GET', url: '/api/scim/v2/Users', headers });
            if (headers === run || 'cookie' in headers) {
                expect(res.statusCode).toBe(403);
                expect(res.json()).toMatchObject({ detail: 'A SCIM token is required', status: '403', schemas: ['urn:ietf:params:scim:api:messages:2.0:Error'] });
            } else expect(res.statusCode).toBe(401);
        }
    });

    it('f) a member and an admin run token cannot create or revoke; an unknown or revoked id is 404', async () => {
        const member = await createTestUser({ org_role: 'member' });
        expect((await asAdmin('POST', '/api/admin/scim-tokens', { label: 'x' }, member.cookie)).statusCode).toBe(403);
        expect((await asAdmin('GET', '/api/admin/scim-tokens', undefined, member.cookie)).statusCode).toBe(403);
        await insertAgent({ id: 'tok-agent' });
        const token = mintRunToken({ run_id: 'r-x', agent_id: 'tok-agent', user_id: admin.id, project_id: null }, 60_000);
        await testDb.insertInto('agent_runs').values({ id: 'r-x', agent_id: 'tok-agent', project_id: null, status: 'in_progress' } as never).execute();
        const t = await newToken('victim');
        expect((await app.inject({ method: 'POST', url: '/api/admin/scim-tokens', payload: { label: 'x' }, headers: { authorization: `Bearer ${token}` } })).statusCode).toBe(403);
        expect((await app.inject({ method: 'DELETE', url: `/api/admin/scim-tokens/${t.id}`, headers: { authorization: `Bearer ${token}` } })).statusCode).toBe(403);
        expect((await asAdmin('DELETE', '/api/admin/scim-tokens/nope')).statusCode).toBe(404);
        expect((await asAdmin('DELETE', `/api/admin/scim-tokens/${t.id}`)).statusCode).toBe(204);
        expect((await asAdmin('DELETE', `/api/admin/scim-tokens/${t.id}`)).statusCode).toBe(404);
    });

    it('g/M7) last_used_at is written on first use, then at most once a minute', async () => {
        const used = async () => (await testDb.selectFrom('scim_tokens').select('last_used_at').executeTakeFirstOrThrow()).last_used_at;
        await scim('GET', '/Users');
        const first = await used();
        expect(first).not.toBeNull();
        await scim('GET', '/Users');
        expect(await used()).toEqual(first);
        await sql`UPDATE scim_tokens SET last_used_at = now() - interval '61 seconds'`.execute(testDb);
        const old = await used();
        await scim('GET', '/Users');
        expect(new Date((await used()) as unknown as string).getTime()).toBeGreaterThan(new Date(old as unknown as string).getTime());
    });

    it('h/i) a write needs no Origin; an unknown path is a SCIM 404; bad JSON a SCIM 400', async () => {
        const unknown = await scim('POST', '/Nope', { a: 1 });
        expect(unknown.statusCode).toBe(404);
        expect(unknown.headers['content-type']).toContain('application/scim+json');
        expect(unknown.json()).toEqual({ schemas: ['urn:ietf:params:scim:api:messages:2.0:Error'], status: '404', detail: 'Not found' });
        const bad = await app.inject({ method: 'POST', url: '/api/scim/v2/Users', headers: { authorization: `Bearer ${secret}`, 'content-type': 'application/scim+json' }, payload: '{not json' });
        expect(bad.statusCode).toBe(400);
        expect(bad.json()).toMatchObject({ schemas: ['urn:ietf:params:scim:api:messages:2.0:Error'], status: '400' });
        // application/json works too.
        const json = await app.inject({ method: 'POST', url: '/api/scim/v2/Users', headers: { authorization: `Bearer ${secret}` }, payload: OKTA.createUser() });
        expect(json.statusCode).toBe(201);
    });

    it('scimTokenByToken looks up only atsc_ secrets', async () => {
        expect(await scimTokenByToken('atr_whatever')).toBeNull();
        expect(await scimTokenByToken(secret)).toMatchObject({ label: 'Okta' });
    });

    it('discovery: ResourceTypes and Schemas list what Atlas stores', async () => {
        const rt = (await scim('GET', '/ResourceTypes')).json();
        expect(rt.Resources.map((r: { id: string }) => r.id)).toEqual(['User', 'Group']);
        expect(rt.Resources[0].meta.location).toBe('http://localhost:4000/api/scim/v2/ResourceTypes/User');
        const schemas = (await scim('GET', '/Schemas')).json();
        expect(schemas.totalResults).toBe(2);
        expect(schemas.Resources[0].attributes.map((a: { name: string }) => a.name)).toEqual(['userName', 'displayName', 'name', 'emails', 'active']);
        const spc = (await scim('GET', '/ServiceProviderConfig')).json();
        expect(spc).toMatchObject({ patch: { supported: true }, filter: { supported: true, maxResults: 200 }, bulk: { supported: false } });
    });
});

describe('SCIM Users (Task 8)', () => {
    it('a) Okta first contact: empty search, create, find case-insensitively, one audit as SCIM', async () => {
        const empty = await scim('GET', `/Users?${OKTA.findUser()}`);
        expect(empty.json()).toMatchObject({ totalResults: 0, Resources: [], startIndex: 1, itemsPerPage: 0 });
        const created = await scim('POST', '/Users', OKTA.createUser());
        expect(created.statusCode).toBe(201);
        const body = created.json();
        expect(body).toMatchObject({ userName: 'ada@example.com', active: true, displayName: 'Ada Lovelace', emails: [{ value: 'ada@example.com', primary: true }] });
        expect(created.headers['location']).toBe(`http://localhost:4000/api/scim/v2/Users/${body.id}`);
        const found = await scim('GET', `/Users?${OKTA.findUser('ADA@Example.com')}`);
        expect(found.json().Resources.map((r: { id: string }) => r.id)).toEqual([body.id]);
        expect((await scim('GET', `/Users/${body.id}`)).json().id).toBe(body.id);
        const [a] = await audits('user.create');
        expect(a).toMatchObject({ user_id: null, target_id: body.id, detail: { email: 'ada@example.com', via: 'scim' } });
        expect(a?.detail).toHaveProperty('scim_token_id');
    });

    it('b) an SSO-first person is found by email and linked by PUT, not duplicated', async () => {
        const { user } = await provisionSsoUser({ protocol: 'saml', subject: 's ada', email: 'ada@example.com', name: 'Ada', groups: null }, { adminGroup: null, allowedDomains: ['example.com'] });
        const found = (await scim('GET', `/Users?${OKTA.findUser()}`)).json();
        expect(found.Resources.map((r: { id: string }) => r.id)).toEqual([user.id]);
        const put = await scim('PUT', `/Users/${user.id}`, OKTA.replaceUser());
        expect(put.statusCode).toBe(200);
        expect((await userRow('ada@example.com'))?.scim_user_name).toBe('ada@example.com');
        expect(await testDb.selectFrom('users').select('id').where('email', '=', 'ada@example.com').execute()).toHaveLength(1);
        expect((await audits('user.update')).at(-1)?.detail).toMatchObject({ changed: ['display_name', 'scim_user_name'] });
    });

    it('c) Entra: create with the enterprise extension, PATCH, PUT; only kept attributes stored', async () => {
        const created = await scim('POST', '/Users', ENTRA.createUser());
        expect(created.statusCode).toBe(201);
        const id = created.json().id as string;
        expect(created.json()).toMatchObject({ userName: 'ada@contoso.onmicrosoft.com', externalId: 'ada', emails: [{ value: 'ada@example.com' }] });
        expect((await scim('GET', `/Users?${ENTRA.findUser()}`)).json().totalResults).toBe(1);
        expect((await scim('GET', `/Users?filter=${encodeURIComponent('externalId eq "ada"')}`)).json().totalResults).toBe(1);
        expect((await scim('GET', `/Users?filter=${encodeURIComponent('emails[type eq "work"].value eq "ADA@example.com"')}`)).json().totalResults).toBe(1);
        const patched = await scim('PATCH', `/Users/${id}`, ENTRA.updateUser());
        expect(patched.statusCode).toBe(200);
        expect(patched.json()).toMatchObject({ displayName: 'Ada King', emails: [{ value: 'ada.king@example.com' }] });
        const put = await scim('PUT', `/Users/${id}`, ENTRA.replaceUser('ada@contoso.onmicrosoft.com', 'ada.king@example.com'));
        expect(put.statusCode).toBe(200);
        expect(put.json().displayName).toBe('Ada L.');
        const row = await testDb.selectFrom('users').selectAll().where('id', '=', id).executeTakeFirstOrThrow();
        expect(row).toMatchObject({ email: 'ada.king@example.com', display_name: 'Ada L.', scim_user_name: 'ada@contoso.onmicrosoft.com', scim_external_id: 'ada', org_role: 'member' });
        // A filter Atlas does not support is a SCIM 400.
        expect((await scim('GET', `/Users?filter=${encodeURIComponent('title eq "x"')}`)).json()).toMatchObject({ status: '400', scimType: 'invalidFilter' });
    });

    it('d) Entra deactivate ends access at once: session, runner, run and terminal tokens; seat freed; audited as SCIM', async () => {
        const id = (await scim('POST', '/Users', ENTRA.createUser())).json().id as string;
        const { createSession } = await import('../services/sessions.js');
        const { token } = await createSession(id, { ip: null, user_agent: null });
        const cookie = `atlas_session=${token}`;
        expect((await app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie } })).statusCode).toBe(200);
        await testDb.insertInto('runners').values({ id: 'r-ada', user_id: id, name: 'laptop', token_hash: 'h-ada' }).execute();
        await insertAgent({ id: 'ada-agent' });
        await testDb.insertInto('agent_runs').values({ id: 'run-ada', agent_id: 'ada-agent', project_id: null, status: 'in_progress' } as never).execute();
        const runToken = mintRunToken({ run_id: 'run-ada', agent_id: 'ada-agent', user_id: id, project_id: null }, 60_000);
        await testDb
            .insertInto('cli_sessions')
            .values({ id: 'cs-ada', project_id: null, runner_id: null, user_id: id, title: '', status: 'active', cli: 'claude', model: 'm', worktree_path: null, worktree_branch: null, claude_session_id: null, initial_prompt: null } as never)
            .execute();
        const termToken = mintSessionToken({ session_id: 'cs-ada', user_id: id, project_id: null });
        const before = await activeUsers();

        const res = await scim('PATCH', `/Users/${id}`, ENTRA.deactivate());
        expect(res.statusCode).toBe(200);
        expect(res.json().active).toBe(false);
        expect((await app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie } })).statusCode).toBe(401);
        expect((await testDb.selectFrom('runners').select('revoked_at').where('id', '=', 'r-ada').executeTakeFirstOrThrow()).revoked_at).not.toBeNull();
        const asRun = await app.inject({ method: 'GET', url: '/api/settings', headers: { authorization: `Bearer ${runToken}` } });
        expect(asRun.statusCode).toBe(403);
        expect(asRun.json().error).toBe("The run's user is not active");
        // F15: the terminal was paused, so its token no longer resolves at all.
        expect((await testDb.selectFrom('cli_sessions').select('status').where('id', '=', 'cs-ada').executeTakeFirstOrThrow()).status).toBe('paused');
        expect((await app.inject({ method: 'GET', url: '/api/settings', headers: { authorization: `Bearer ${termToken}` } })).statusCode).toBe(401);
        expect(await activeUsers()).toBe(before - 1);
        const updates = await audits('user.update');
        expect(updates).toEqual([{ user_id: null, target_id: id, detail: expect.objectContaining({ status: { from: 'active', to: 'deactivated' }, via: 'scim' }) }]);
        expect(await audits('runner.revoke')).toHaveLength(1);
    });

    it('e/M3) Okta deactivate and DELETE do the same, keep the row and Tasks, and a repeat re-runs the side effects without a new audit row', async () => {
        const id = (await scim('POST', '/Users', OKTA.createUser())).json().id as string;
        expect((await scim('PATCH', `/Users/${id}`, OKTA.deactivate())).json().active).toBe(false);
        expect(await audits('user.update')).toHaveLength(1);
        // A runner registered after (a retry finds it and revokes it).
        await testDb.insertInto('runners').values({ id: 'r-late', user_id: id, name: 'x', token_hash: 'h-late' }).execute();
        expect((await scim('DELETE', `/Users/${id}`)).statusCode).toBe(204);
        expect((await testDb.selectFrom('runners').select('revoked_at').where('id', '=', 'r-late').executeTakeFirstOrThrow()).revoked_at).not.toBeNull();
        expect((await scim('PATCH', `/Users/${id}`, OKTA.deactivate())).statusCode).toBe(200);
        expect(await audits('user.update')).toHaveLength(1);
        expect((await testDb.selectFrom('users').select('status').where('id', '=', id).executeTakeFirstOrThrow()).status).toBe('deactivated');
        expect((await scim('GET', `/Users/${id}`)).json().active).toBe(false);
    });

    it('f) a deactivated person is refused by SAML; reactivation without a seat is 409 (no scimType)', async () => {
        const id = (await scim('POST', '/Users', OKTA.createUser())).json().id as string;
        await scim('DELETE', `/Users/${id}`);
        await expect(provisionSsoUser({ protocol: 'saml', subject: 's ada', email: 'ada@example.com', name: null, groups: null }, { adminGroup: null, allowedDomains: ['example.com'] })).rejects.toMatchObject({
            code: 'deactivated',
        });
        await seats(1);
        const res = await scim('PATCH', `/Users/${id}`, OKTA.reactivate());
        expect(res.statusCode).toBe(409);
        expect(res.json()).not.toHaveProperty('scimType');
        await seats(10);
        expect((await scim('PATCH', `/Users/${id}`, OKTA.reactivate())).json().active).toBe(true);
    });

    it('g) a break-glass admin is invisible to SCIM, and its email cannot be taken', async () => {
        expect((await scim('GET', `/Users?${OKTA.findUser('root@example.com')}`)).json().totalResults).toBe(0);
        expect((await scim('GET', '/Users')).json().totalResults).toBe(0);
        for (const [method, body] of [['GET'], ['PATCH', OKTA.deactivate()], ['PUT', OKTA.replaceUser('root@example.com')], ['DELETE']] as const) {
            const res = await scim(method, `/Users/${admin.id}`, body);
            expect(res.statusCode, method).toBe(404);
            expect(res.json()).toMatchObject({ status: '404', detail: 'User not found' });
        }
        const taken = await scim('POST', '/Users', OKTA.createUser('root@example.com'));
        expect(taken.statusCode).toBe(409);
        expect(taken.json()).toMatchObject({ scimType: 'uniqueness' });
    });

    it('h) the last active org admin cannot be deactivated by SCIM', async () => {
        const { user } = await provisionSsoUser({ protocol: 'saml', subject: 's boss', email: 'boss@example.com', name: null, groups: ['atlas-admins'] }, { adminGroup: 'atlas-admins', allowedDomains: ['example.com'] });
        await testDb.updateTable('users').set({ status: 'deactivated' }).where('id', '=', admin.id).execute();
        const res = await scim('PATCH', `/Users/${user.id}`, OKTA.deactivate());
        expect(res.statusCode).toBe(409);
        expect(res.json().detail).toBe('This is the last active org admin');
    });

    it('i) paging: startIndex and count; count capped at 200; startIndex 0 is 1; junk numbers fall back', async () => {
        for (const n of ['a', 'b', 'c']) await scim('POST', '/Users', OKTA.createUser(`${n}@example.com`));
        const page = (await scim('GET', '/Users?startIndex=2&count=1')).json();
        expect(page).toMatchObject({ totalResults: 3, startIndex: 2, itemsPerPage: 1 });
        expect(page.Resources[0].userName).toBe('b@example.com');
        expect((await scim('GET', '/Users?count=500')).json().itemsPerPage).toBe(3);
        expect((await scim('GET', '/Users?startIndex=0&count=x')).json()).toMatchObject({ startIndex: 1, itemsPerPage: 3 });
        expect((await scim('GET', '/Users?startIndex=1e30')).json()).toMatchObject({ itemsPerPage: 0, totalResults: 3 });
        expect((await scim('GET', '/Users?count=-5')).json().itemsPerPage).toBe(0);
    });

    it('j) a userName with no @ and no emails is 400 invalidValue; an unknown id is a SCIM 404', async () => {
        const res = await scim('POST', '/Users', { userName: 'ada' });
        expect(res.statusCode).toBe(400);
        expect(res.json()).toMatchObject({ scimType: 'invalidValue', detail: 'userName or emails must hold an email address' });
        expect((await scim('POST', '/Users', { displayName: 'no userName' })).json()).toMatchObject({ status: '400', scimType: 'invalidValue' });
        expect((await scim('GET', '/Users/nope')).json()).toMatchObject({ status: '404' });
    });

    it('k) a SCIM-created person signing in by SAML is linked by email: same id, no second seat', async () => {
        const id = (await scim('POST', '/Users', OKTA.createUser())).json().id as string;
        const before = await activeUsers();
        const { user } = await provisionSsoUser({ protocol: 'saml', subject: 's ada', email: 'ada@example.com', name: null, groups: null }, { adminGroup: null, allowedDomains: ['example.com'] });
        expect(user.id).toBe(id);
        expect(user.saml_subject).toBe('s ada');
        expect(await activeUsers()).toBe(before);
    });

    it('F10) an email or userName moved onto another person is 409 uniqueness; two concurrent creates make one 201, one 409', async () => {
        const a = (await scim('POST', '/Users', OKTA.createUser('a@example.com'))).json().id as string;
        await scim('POST', '/Users', OKTA.createUser('b@example.com'));
        const put = await scim('PUT', `/Users/${a}`, OKTA.replaceUser('b@example.com'));
        expect(put.statusCode).toBe(409);
        expect(put.json()).toMatchObject({ scimType: 'uniqueness' });
        const patch = await scim('PATCH', `/Users/${a}`, { Operations: [{ op: 'replace', path: 'userName', value: 'B@example.com' }] });
        expect(patch.json()).toMatchObject({ status: '409', scimType: 'uniqueness' });
        const patchEmail = await scim('PATCH', `/Users/${a}`, { Operations: [{ op: 'replace', path: 'emails[type eq "work"].value', value: 'b@example.com' }] });
        expect(patchEmail.json()).toMatchObject({ status: '409', scimType: 'uniqueness' });
        // With a status change in the same request, the profile write is refused too (one UPDATE).
        const both = await scim('PATCH', `/Users/${a}`, { Operations: [{ op: 'replace', value: { active: false, 'emails[type eq "work"].value': 'b@example.com' } }] });
        expect(both.json()).toMatchObject({ status: '409', scimType: 'uniqueness' });
        expect((await testDb.selectFrom('users').select('status').where('id', '=', a).executeTakeFirstOrThrow()).status).toBe('active');
        const racing = await Promise.all([scim('POST', '/Users', OKTA.createUser('c@example.com')), scim('POST', '/Users', OKTA.createUser('c@example.com'))]);
        expect(racing.map((r) => r.statusCode).sort()).toEqual([201, 409]);
    });

    it('an unchanged PUT writes no audit row; a profile change writes { changed }; POST active:false creates then frees the seat', async () => {
        const id = (await scim('POST', '/Users', OKTA.createUser())).json().id as string;
        expect((await scim('PUT', `/Users/${id}`, OKTA.replaceUser())).statusCode).toBe(200);
        expect(await audits('user.update')).toEqual([]);
        await scim('PATCH', `/Users/${id}`, OKTA.updateUser('Augusta'));
        expect((await audits('user.update')).map((a) => a.detail)).toEqual([expect.objectContaining({ changed: ['display_name'] })]);
        expect((await userRow('ada@example.com'))?.display_name).toBe('Augusta');
        const before = await activeUsers();
        const off = await scim('POST', '/Users', { ...OKTA.createUser('bo@example.com'), active: false });
        expect(off.statusCode).toBe(201);
        expect(off.json().active).toBe(false);
        expect(await activeUsers()).toBe(before);
        // A full PUT with active false deactivates; with a profile change both land and both are audited.
        const put = await scim('PUT', `/Users/${id}`, OKTA.replaceUser('ada@example.com', 'Ada', 'King', false));
        expect(put.json()).toMatchObject({ active: false, displayName: 'Ada King' });
        expect((await audits('user.update')).at(-1)?.detail).toMatchObject({ changed: ['display_name'] });
        // A seat-less create is a 409.
        await seats(2);
        expect((await scim('POST', '/Users', OKTA.createUser('cy@example.com'))).statusCode).toBe(201);
        const full = await scim('POST', '/Users', OKTA.createUser('dee@example.com'));
        expect(full.statusCode).toBe(409);
        expect(full.json().detail).toBe('No seat available: deactivate someone or add seats to the licence');
    });

    it('PATCH removing externalId clears it; a userName change to a free name is stored', async () => {
        const id = (await scim('POST', '/Users', ENTRA.createUser())).json().id as string;
        await scim('PATCH', `/Users/${id}`, { Operations: [{ op: 'remove', path: 'externalId' }, { op: 'replace', path: 'userName', value: 'ada2@contoso.onmicrosoft.com' }] });
        expect(await userRow('ada@example.com')).toMatchObject({ scim_external_id: null, scim_user_name: 'ada2@contoso.onmicrosoft.com' });
    });

    it('M5) a POST matching an SSO-created person by primary email adopts them', async () => {
        const { user } = await provisionSsoUser({ protocol: 'saml', subject: 's ada', email: 'ada@example.com', name: 'Ada', groups: null }, { adminGroup: null, allowedDomains: ['example.com'] });
        const before = await activeUsers();
        const res = await scim('POST', '/Users', ENTRA.createUser());
        expect(res.statusCode).toBe(201);
        expect(res.json().id).toBe(user.id);
        expect(await userRow('ada@example.com')).toMatchObject({ scim_user_name: 'ada@contoso.onmicrosoft.com', scim_external_id: 'ada', display_name: 'Ada Lovelace' });
        expect((await audits('user.update')).map((a) => a.detail)).toEqual([expect.objectContaining({ linked: 'scim', via: 'scim' })]);
        expect(await activeUsers()).toBe(before);
        expect((await scim('GET', `/Users?${ENTRA.findUser()}`)).json().Resources.map((r: { id: string }) => r.id)).toEqual([user.id]);
    });

    it('M5) adoption with active:false deactivates; an adopted deactivated person with active:true and no seat is 409', async () => {
        const { user } = await provisionSsoUser({ protocol: 'saml', subject: 's ada', email: 'ada@example.com', name: 'Ada', groups: null }, { adminGroup: null, allowedDomains: ['example.com'] });
        const off = await scim('POST', '/Users', { ...ENTRA.createUser(), active: false });
        expect(off.json()).toMatchObject({ id: user.id, active: false });
        await testDb.updateTable('users').set({ scim_user_name: null }).where('id', '=', user.id).execute();
        await seats(1);
        const on = await scim('POST', '/Users', ENTRA.createUser());
        expect(on.statusCode).toBe(409);
    });

    it('M5) still 409 uniqueness: a password account, an already-linked user, a userName equal to another unlinked email', async () => {
        await createUser({ email: 'pw@example.com', display_name: 'Pw', org_role: 'member', password_hash: 'x' });
        expect((await scim('POST', '/Users', ENTRA.createUser('pw@contoso', 'pw@example.com'))).json()).toMatchObject({ status: '409', scimType: 'uniqueness' });
        await scim('POST', '/Users', OKTA.createUser('linked@example.com'));
        expect((await scim('POST', '/Users', ENTRA.createUser('other@contoso', 'linked@example.com'))).json()).toMatchObject({ status: '409', scimType: 'uniqueness' });
        await provisionSsoUser({ protocol: 'saml', subject: 's free', email: 'free@example.com', name: null, groups: null }, { adminGroup: null, allowedDomains: ['example.com'] });
        const clash = await scim('POST', '/Users', ENTRA.createUser('free@example.com', 'new@example.com'));
        expect(clash.json()).toMatchObject({ status: '409', scimType: 'uniqueness', detail: 'A user with that userName already exists' });
        // Adoption with a userName equal to yet another unlinked person's email.
        await provisionSsoUser({ protocol: 'saml', subject: 's ada', email: 'ada@example.com', name: null, groups: null }, { adminGroup: null, allowedDomains: ['example.com'] });
        expect((await scim('POST', '/Users', ENTRA.createUser('free@example.com', 'ada@example.com'))).json()).toMatchObject({ status: '409' });
    });
});

describe('SCIM Groups (Task 9)', () => {
    async function person(email: string): Promise<string> {
        return (await scim('POST', '/Users', OKTA.createUser(email))).json().id as string;
    }
    const membersOf = async (teamId: string) =>
        (await testDb.selectFrom('team_members').innerJoin('users', 'users.id', 'team_members.user_id').select(['users.email', 'team_members.role']).where('team_id', '=', teamId).orderBy('users.email').execute());

    it('a) Okta push: create by name, add and remove members, roles never change, audited as SCIM', async () => {
        const [a, b] = [await person('a@example.com'), await person('b@example.com')];
        const created = await scim('POST', '/Groups', OKTA.createGroup('Platform', [a]));
        expect(created.statusCode).toBe(201);
        const g = created.json();
        expect(g).toMatchObject({ displayName: 'Platform', members: [{ value: a, display: 'a@example.com' }] });
        expect(g).not.toHaveProperty('externalId');
        expect(created.headers['location']).toBe(`http://localhost:4000/api/scim/v2/Groups/${g.id}`);
        expect((await testDb.selectFrom('teams').select('idp_group').where('id', '=', g.id).executeTakeFirstOrThrow()).idp_group).toBe('Platform');
        await testDb.updateTable('team_members').set({ role: 'admin' }).where('user_id', '=', a).execute();
        expect((await scim('PATCH', `/Groups/${g.id}`, OKTA.addMembers([a, b]))).statusCode).toBe(200);
        expect(await membersOf(g.id)).toEqual([{ email: 'a@example.com', role: 'admin' }, { email: 'b@example.com', role: 'member' }]);
        await scim('PATCH', `/Groups/${g.id}`, OKTA.removeMember(a));
        expect(await membersOf(g.id)).toEqual([{ email: 'b@example.com', role: 'member' }]);
        const adds = await audits('team.member.add');
        expect(adds.every((x) => x.user_id === null && (x.detail as { via?: string }).via === 'scim')).toBe(true);
        expect(adds).toHaveLength(2);
        expect(await audits('team.member.remove')).toHaveLength(1);
    });

    it('b/d) Entra: externalId is the idp_group (SAML group claims hit the same team), and a rename keeps it; Okta rename moves a name key', async () => {
        const a = await person('a@example.com');
        const e = (await scim('POST', '/Groups', ENTRA.createGroup('Platform Eng', 'oid-1', [a]))).json();
        expect(e.externalId).toBe('oid-1');
        const team = await testDb.selectFrom('teams').selectAll().where('id', '=', e.id).executeTakeFirstOrThrow();
        expect(team).toMatchObject({ name: 'Platform Eng', idp_group: 'oid-1' });
        await scim('PATCH', `/Groups/${e.id}`, ENTRA.renameGroup('Platform'));
        expect(await testDb.selectFrom('teams').select(['name', 'idp_group']).where('id', '=', e.id).executeTakeFirstOrThrow()).toEqual({ name: 'Platform', idp_group: 'oid-1' });
        const o = (await scim('POST', '/Groups', OKTA.createGroup('Ops'))).json();
        await scim('PATCH', `/Groups/${o.id}`, OKTA.renameGroup('Operations'));
        expect(await testDb.selectFrom('teams').select(['name', 'idp_group']).where('id', '=', o.id).executeTakeFirstOrThrow()).toEqual({ name: 'Operations', idp_group: 'Operations' });
        expect((await audits('team.update')).at(-1)?.detail).toMatchObject({ from: 'Ops', to: 'Operations', idp_group: { from: 'Ops', to: 'Operations' } });
        // Pushing the same Entra group again links it (no second team) and only adds.
        const b = await person('b@example.com');
        const again = await scim('POST', '/Groups', ENTRA.createGroup('Platform', 'oid-1', [b]));
        expect(again.json().id).toBe(e.id);
        expect((await membersOf(e.id)).map((m) => m.email)).toEqual(['a@example.com', 'b@example.com']);
    });

    it('c/F12) a name matching an unmapped or another mapped team is 409 uniqueness, never captured', async () => {
        await testDb.insertInto('teams').values({ id: 't-hand', name: 'Design', idp_group: null }).execute();
        const res = await scim('POST', '/Groups', OKTA.createGroup('design'));
        expect(res.statusCode).toBe(409);
        expect(res.json()).toMatchObject({ scimType: 'uniqueness' });
        await testDb.insertInto('teams').values({ id: 't-mapped', name: 'Mapped', idp_group: 'grp-x' }).execute();
        expect((await scim('POST', '/Groups', ENTRA.createGroup('Mapped', 'oid-other'))).json()).toMatchObject({ status: '409', scimType: 'uniqueness' });
        expect(await testDb.selectFrom('teams').select(['id', 'idp_group']).orderBy('id').execute()).toEqual([
            { id: 't-hand', idp_group: null },
            { id: 't-mapped', idp_group: 'grp-x' },
        ]);
    });

    it('e) DELETE unmaps the team and keeps it, its projects and its people', async () => {
        const a = await person('a@example.com');
        const g = (await scim('POST', '/Groups', OKTA.createGroup('Platform', [a]))).json();
        expect((await scim('DELETE', `/Groups/${g.id}`)).statusCode).toBe(204);
        expect(await testDb.selectFrom('teams').select(['name', 'idp_group']).where('id', '=', g.id).executeTakeFirstOrThrow()).toEqual({ name: 'Platform', idp_group: null });
        expect(await membersOf(g.id)).toHaveLength(1);
        expect((await scim('GET', `/Groups/${g.id}`)).statusCode).toBe(404);
        expect((await scim('DELETE', `/Groups/${g.id}`)).statusCode).toBe(404);
    });

    it('f) filters by displayName and externalId; excludedAttributes=members; an unmapped team is invisible; other filters 400', async () => {
        expect((await scim('GET', '/Groups')).json()).toMatchObject({ totalResults: 0, Resources: [] });
        const a = await person('a@example.com');
        const g = (await scim('POST', '/Groups', ENTRA.createGroup('Platform', 'oid-1', [a]))).json();
        await testDb.insertInto('teams').values({ id: 't-hand', name: 'Hand', idp_group: null }).execute();
        const byName = (await scim('GET', `/Groups?filter=${encodeURIComponent('displayName eq "platform"')}`)).json();
        expect(byName).toMatchObject({ totalResults: 1, Resources: [{ id: g.id, members: [{ value: a }] }] });
        expect((await scim('GET', `/Groups?filter=${encodeURIComponent('externalId eq "oid-1"')}&excludedAttributes=members`)).json().Resources[0]).not.toHaveProperty('members');
        expect((await scim('GET', `/Groups/${g.id}?excludedAttributes=displayName,members`)).json()).not.toHaveProperty('members');
        expect((await scim('GET', '/Groups?startIndex=0&count=500')).json()).toMatchObject({ totalResults: 1, startIndex: 1 });
        expect((await scim('GET', '/Groups/t-hand')).statusCode).toBe(404);
        expect((await scim('GET', `/Groups?filter=${encodeURIComponent('displayName sw "P"')}`)).json()).toMatchObject({ status: '400', scimType: 'invalidFilter' });
    });

    it('g) PUT with members replaces exactly; unknown and break-glass ids are skipped (ruling), the rest still syncs', async () => {
        const [a, b, c] = [await person('a@example.com'), await person('b@example.com'), await person('c@example.com')];
        const g = (await scim('POST', '/Groups', OKTA.createGroup('Platform', [a, b]))).json();
        const put = await scim('PUT', `/Groups/${g.id}`, { displayName: 'Platform', members: [{ value: c }, { value: 'unknown-id' }, { value: admin.id }] });
        expect(put.statusCode).toBe(200);
        expect((await membersOf(g.id)).map((m) => m.email)).toEqual(['c@example.com']);
        expect((await scim('PUT', '/Groups/nope', { displayName: 'x' })).statusCode).toBe(404);
    });

    it('h) a SAML sign-in with groups [] after SCIM added the person removes them', async () => {
        const a = await person('a@example.com');
        const g = (await scim('POST', '/Groups', OKTA.createGroup('Platform', [a]))).json();
        await provisionSsoUser({ protocol: 'saml', subject: 's a', email: 'a@example.com', name: null, groups: [] }, { adminGroup: null, allowedDomains: ['example.com'] });
        expect(await membersOf(g.id)).toEqual([]);
    });

    it('F11) a break-glass member of a mapped team is never listed, removed or added', async () => {
        const a = await person('a@example.com');
        const g = (await scim('POST', '/Groups', OKTA.createGroup('Platform', [a]))).json();
        await testDb.insertInto('team_members').values({ team_id: g.id, user_id: admin.id, role: 'admin' }).execute();
        expect((await scim('GET', `/Groups/${g.id}`)).json().members.map((m: { value: string }) => m.value)).toEqual([a]);
        await scim('PUT', `/Groups/${g.id}`, { displayName: 'Platform', members: [] });
        await scim('PATCH', `/Groups/${g.id}`, OKTA.removeMember(admin.id));
        await scim('PATCH', `/Groups/${g.id}`, { Operations: [{ op: 'remove', path: 'members' }] });
        expect(await membersOf(g.id)).toEqual([{ email: 'root@example.com', role: 'admin' }]);
        const g2 = (await scim('POST', '/Groups', OKTA.createGroup('Other', [admin.id]))).json();
        expect(await membersOf(g2.id)).toEqual([]);
    });

    it('F23) remove-all then add in one request; an Okta filtered remove; an unknown remove id is a no-op', async () => {
        const [a, b, c] = [await person('a@example.com'), await person('b@example.com'), await person('c@example.com')];
        const g = (await scim('POST', '/Groups', OKTA.createGroup('Platform', [a, b]))).json();
        await scim('PATCH', `/Groups/${g.id}`, { Operations: [{ op: 'remove', path: 'members' }, { op: 'add', path: 'members', value: [{ value: c }] }] });
        expect((await membersOf(g.id)).map((m) => m.email)).toEqual(['c@example.com']);
        await scim('PATCH', `/Groups/${g.id}`, OKTA.removeMember('nobody'));
        await scim('PATCH', `/Groups/${g.id}`, ENTRA.removeMember(c));
        expect(await membersOf(g.id)).toEqual([]);
        const filteredAdd = await scim('PATCH', `/Groups/${g.id}`, { Operations: [{ op: 'add', path: 'members[value eq "x"]', value: [] }] });
        expect(filteredAdd.json()).toMatchObject({ status: '400', scimType: 'invalidPath' });
    });

    it('M6/R3) a rename to a case variant of another team is 409 and writes nothing; to a case variant of its own name succeeds; externalId moves alone', async () => {
        await testDb.insertInto('teams').values({ id: 't-eng', name: 'Eng', idp_group: null }).execute();
        const g = (await scim('POST', '/Groups', ENTRA.createGroup('Platform', 'oid-1'))).json();
        const res = await scim('PATCH', `/Groups/${g.id}`, ENTRA.renameGroup('eng'));
        expect(res.json()).toMatchObject({ status: '409', scimType: 'uniqueness' });
        expect((await scim('PUT', `/Groups/${g.id}`, { displayName: 'ENG' })).statusCode).toBe(409);
        expect((await testDb.selectFrom('teams').select('name').where('id', '=', g.id).executeTakeFirstOrThrow()).name).toBe('Platform');
        expect((await scim('PATCH', `/Groups/${g.id}`, ENTRA.renameGroup('PLATFORM'))).json().displayName).toBe('PLATFORM');
        // Another group already holding the externalId.
        const h = (await scim('POST', '/Groups', ENTRA.createGroup('Other', 'oid-2'))).json();
        const moved = await scim('PATCH', `/Groups/${h.id}`, { Operations: [{ op: 'replace', path: 'externalId', value: 'oid-1' }] });
        expect(moved.json()).toMatchObject({ status: '409', scimType: 'uniqueness', detail: 'Another team is already mapped to that group' });
        expect((await scim('PATCH', `/Groups/${h.id}`, { Operations: [{ op: 'replace', path: 'externalId', value: 'oid-3' }] })).json().externalId).toBe('oid-3');
    });

    it('teams addIdpMembers / removeIdpMembers outside a SCIM transaction: roles kept, skipped ids, audits; an unknown team is 404', async () => {
        const [a, b] = [await person('a@example.com'), await person('b@example.com')];
        await testDb.insertInto('teams').values({ id: 't-x', name: 'X', idp_group: 'x' }).execute();
        await testDb.insertInto('team_members').values({ team_id: 't-x', user_id: a, role: 'admin' }).execute();
        const req = { principal: null, ip: null, log: { error: vi.fn() } } as never;
        await teamsService.addIdpMembers(req, 't-x', [a, b, b, 'ghost', admin.id]);
        expect(await membersOf('t-x')).toEqual([{ email: 'a@example.com', role: 'admin' }, { email: 'b@example.com', role: 'member' }]);
        await teamsService.addIdpMembers(req, 't-x', []);
        await teamsService.removeIdpMembers(req, 't-x', [b, admin.id]);
        await teamsService.removeIdpMembers(req, 't-x', []);
        expect(await membersOf('t-x')).toEqual([{ email: 'a@example.com', role: 'admin' }]);
        expect((await audits('team.member.remove')).map((x) => x.detail)).toEqual([expect.objectContaining({ user_id: b, role: 'member', group: 'x' })]);
        await expect(teamsService.addIdpMembers(req, 'nope', [a])).rejects.toMatchObject({ status: 404 });
        await expect(teamsService.removeIdpMembers(req, 'nope', [a])).rejects.toMatchObject({ status: 404 });
    });
});
