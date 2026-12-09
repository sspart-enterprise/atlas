import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { closeTestDb, testDb, truncateAll } from '../../tests/_pg-db.js';
import { insertAgent, insertProject } from '../../tests/_items.js';
import { adminRunAs, runnerBearer, scimBearer } from '../../tests/_bearers.js';
import { TEST_USER_ID, addMember, buildTestApp, createTestUser, ensureTestSession } from '../../tests/_auth.js';
import { testLicense } from '../../tests/_license.js';
import { installLicense, loadLicense } from '../services/license.js';

vi.mock('../services/license-key.js', async () => ({
    LICENSE_PUBLIC_KEY_PEM: (await import('../../tests/_license.js')).TEST_LICENSE_PUBLIC_KEY_PEM,
}));

// Admin → Users & seats, Admin → Audit log, Project → Members;
// seats; audit of user and membership changes.

let app: FastifyInstance;

beforeAll(async () => {
    app = await buildTestApp({ logger: false });
    await app.ready();
});
beforeEach(async () => {
    await truncateAll();
    await loadLicense();
});
afterAll(async () => {
    await app.close();
    await closeTestDb();
});

async function licensed(seats: number) {
    await ensureTestSession('admin');
    await installLicense(testLicense({ seats }), { user_id: TEST_USER_ID.admin, ip: null }, 'upload');
    await loadLicense();
}

const audits = (action: string) => testDb.selectFrom('audit_log').selectAll().where('action', '=', action).execute();

describe('Admin → Users', () => {
    it('creates a local user when a seat is free, and audits it without the password', async () => {
        await licensed(5);
        const res = await app.inject({
            method: 'POST',
            url: '/api/admin/users',
            payload: { email: 'New@X.io', display_name: 'New Person', org_role: 'member', password: 'a-long-password-1' },
        });
        expect(res.statusCode).toBe(201);
        expect(res.json()).toMatchObject({ email: 'new@x.io', has_password: true, org_role: 'member', status: 'active' });
        const [row] = await audits('user.create');
        expect(row).toMatchObject({ user_id: TEST_USER_ID.admin, target_type: 'user', target_id: res.json().id });
        expect(JSON.stringify(row)).not.toContain('a-long-password-1');
    });

    it('refuses a second user with the same email, whatever its case, and 404s an unknown user', async () => {
        await licensed(5);
        const payload = { email: 'twin@x.io', display_name: 'Twin', org_role: 'member', password: 'a-long-password-1' };
        expect((await app.inject({ method: 'POST', url: '/api/admin/users', payload })).statusCode).toBe(201);
        const again = await app.inject({ method: 'POST', url: '/api/admin/users', payload: { ...payload, email: 'Twin@X.io' } });
        expect(again.statusCode).toBe(409);
        expect(again.json().error).toBe('A user with that email already exists');
        const missing = await app.inject({ method: 'PATCH', url: '/api/admin/users/no-such-user', payload: { org_role: 'member' } });
        expect(missing.statusCode).toBe(404);
    });

    it('refuses a new user when every seat is taken (unlicensed = one seat)', async () => {
        await ensureTestSession('admin');
        const res = await app.inject({ method: 'POST', url: '/api/admin/users', payload: { email: 'n@x.io', display_name: 'N' } });
        expect(res.statusCode).toBe(409);
        expect(res.json().error).toMatch(/No seat available/);
    });

    it('deactivates a user: sessions end, the seat frees, reactivation needs a seat again', async () => {
        await licensed(2);
        const bob = await createTestUser();
        const res = await app.inject({ method: 'PATCH', url: `/api/admin/users/${bob.user.id}`, payload: { status: 'deactivated' } });
        expect(res.statusCode).toBe(200);
        expect(await testDb.selectFrom('sessions').select('id_hash').where('user_id', '=', bob.user.id).execute()).toEqual([]);
        const me = await app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie: bob.cookie } });
        expect(me.statusCode).toBe(401);
        await createTestUser();
        const back = await app.inject({ method: 'PATCH', url: `/api/admin/users/${bob.user.id}`, payload: { status: 'active' } });
        expect(back.statusCode).toBe(409);
        const [row] = await audits('user.update');
        expect(row?.detail).toMatchObject({ status: { from: 'active', to: 'deactivated' } });
    });

    it("sets a local account's password: the old one stops working, their sessions end, it is audited without the value", async () => {
        await licensed(5);
        const made = await app.inject({
            method: 'POST',
            url: '/api/admin/users',
            payload: { email: 'tony@x.io', display_name: 'Tony', password: 'the-old-password-1' },
        });
        const id = made.json().id as string;
        const login = (password: string) =>
            app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: 'tony@x.io', password } });
        expect((await login('the-old-password-1')).statusCode).toBe(200);
        expect(await testDb.selectFrom('sessions').select('id_hash').where('user_id', '=', id).execute()).not.toEqual([]);

        expect((await app.inject({ method: 'PATCH', url: `/api/admin/users/${id}`, payload: { password: 'short' } })).statusCode).toBe(400);
        const res = await app.inject({ method: 'PATCH', url: `/api/admin/users/${id}`, payload: { password: 'the-new-password-2' } });
        expect(res.statusCode).toBe(200);
        expect(await testDb.selectFrom('sessions').select('id_hash').where('user_id', '=', id).execute()).toEqual([]);
        expect((await login('the-old-password-1')).statusCode).toBe(401);
        expect((await login('the-new-password-2')).statusCode).toBe(200);
        const [row] = await audits('user.update');
        expect(row?.detail).toEqual({ password: 'reset' });
        expect(JSON.stringify(await audits('user.update'))).not.toContain('the-new-password-2');
    });

    it('a password an admin set must be changed first: the API refuses everything else until then', async () => {
        await licensed(5);
        const made = await app.inject({
            method: 'POST',
            url: '/api/admin/users',
            payload: { email: 'tony@x.io', display_name: 'Tony', password: 'admin-typed-pass-1' },
        });
        expect(made.json().must_change_password).toBe(true);
        const login = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: 'tony@x.io', password: 'admin-typed-pass-1' } });
        const cookie = String(login.headers['set-cookie']).split(';')[0] ?? '';
        const origin = { cookie, origin: 'http://localhost:4000' };
        expect((await app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie } })).json().must_change_password).toBe(true);
        const blocked = await app.inject({ method: 'GET', url: '/api/projects', headers: { cookie } });
        expect(blocked.statusCode).toBe(403);
        expect(blocked.json().details).toEqual({ code: 'password_change_required' });

        const wrong = await app.inject({
            method: 'POST',
            url: '/api/auth/password',
            headers: origin,
            payload: { current_password: 'not-it-at-all', new_password: 'my-own-pass-123' },
        });
        expect(wrong.statusCode).toBe(400);
        const same = await app.inject({
            method: 'POST',
            url: '/api/auth/password',
            headers: origin,
            payload: { current_password: 'admin-typed-pass-1', new_password: 'admin-typed-pass-1' },
        });
        expect(same.statusCode).toBe(400);
        const ok = await app.inject({
            method: 'POST',
            url: '/api/auth/password',
            headers: origin,
            payload: { current_password: 'admin-typed-pass-1', new_password: 'my-own-pass-123' },
        });
        expect(ok.statusCode).toBe(204);
        // The old session ended; the fresh cookie works and opens everything.
        expect((await app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie } })).statusCode).toBe(401);
        const fresh = String(ok.headers['set-cookie']).split(';')[0] ?? '';
        const me = await app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie: fresh } });
        expect(me.json().must_change_password).toBe(false);
        expect((await app.inject({ method: 'GET', url: '/api/projects', headers: { cookie: fresh } })).statusCode).toBe(200);
        expect(await audits('auth.password_change')).toHaveLength(1);

        // An admin's reset of someone else sets the flag again.
        await app.inject({ method: 'PATCH', url: `/api/admin/users/${made.json().id}`, payload: { password: 'reset-by-admin-1' } });
        expect((await testDb.selectFrom('users').select('must_change_password').where('email', '=', 'tony@x.io').executeTakeFirstOrThrow()).must_change_password).toBe(true);
    });

    it("refuses a password on an SSO account, and from an admin's run token", async () => {
        await licensed(5);
        const sso = await createTestUser();
        const res = await app.inject({ method: 'PATCH', url: `/api/admin/users/${sso.user.id}`, payload: { password: 'a-long-password-1' } });
        expect(res.statusCode).toBe(409);
        expect(res.json().error).toMatch(/signs in with SSO/);

        await insertAgent({ id: 'agent-x' });
        const run = await app.inject({
            method: 'PATCH',
            url: `/api/admin/users/${TEST_USER_ID.admin}`,
            payload: { password: 'a-long-password-1' },
            headers: await adminRunAs('agent-x'),
        });
        expect(run.statusCode).toBe(403);
        expect(run.json().error).toBe('A run token cannot do org-admin work; sign in as an org admin');
    });

    it('ten wrong current passwords lock the change out, even with the right one, like a sign-in', async () => {
        await licensed(5);
        await app.inject({ method: 'POST', url: '/api/admin/users', payload: { email: 'tony@x.io', display_name: 'Tony', password: 'admin-typed-pass-1' } });
        const login = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: 'tony@x.io', password: 'admin-typed-pass-1' } });
        const cookie = String(login.headers['set-cookie']).split(';')[0] ?? '';
        const change = (current: string) =>
            app.inject({ method: 'POST', url: '/api/auth/password', headers: { cookie }, payload: { current_password: current, new_password: 'my-own-pass-123' } });
        for (let i = 0; i < 10; i++) expect((await change(`wrong-guess-${i}-x`)).statusCode).toBe(400);
        const locked = await change('admin-typed-pass-1');
        expect(locked.statusCode).toBe(429);
        expect(locked.json().error).toBe('Too many failed attempts. Try again in 15 minutes.');
        expect((await testDb.selectFrom('users').select('must_change_password').where('email', '=', 'tony@x.io').executeTakeFirstOrThrow()).must_change_password).toBe(true);
    });

    it('an SSO account has no password of its own to change', async () => {
        await licensed(5);
        const sso = await createTestUser();
        const res = await app.inject({
            method: 'POST',
            url: '/api/auth/password',
            headers: { cookie: sso.cookie },
            payload: { current_password: 'whatever-it-was-1', new_password: 'a-long-password-1' },
        });
        expect(res.statusCode).toBe(409);
        expect(res.json().error).toBe('You sign in with SSO; there is no password to change');
        expect((await testDb.selectFrom('users').select('password_hash').where('id', '=', sso.user.id).executeTakeFirstOrThrow()).password_hash).toBeNull();
        expect(await audits('auth.password_change')).toEqual([]);
    });

    it("an admin's run token cannot add a person", async () => {
        await licensed(5);
        await insertAgent({ id: 'agent-x' });
        const res = await app.inject({ method: 'POST', url: '/api/admin/users', payload: { email: 'run@x.io', display_name: 'R' }, headers: await adminRunAs('agent-x') });
        expect(res.statusCode).toBe(403);
        expect(await testDb.selectFrom('users').select('id').where('email', '=', 'run@x.io').executeTakeFirst()).toBeUndefined();
    });

    it('never demotes or deactivates the last active admin, nor lets an admin deactivate themselves', async () => {
        await ensureTestSession('admin');
        const demote = await app.inject({ method: 'PATCH', url: `/api/admin/users/${TEST_USER_ID.admin}`, payload: { org_role: 'member' } });
        expect(demote.statusCode).toBe(409);
        const other = await createTestUser({ org_role: 'admin' });
        const self = await app.inject({ method: 'PATCH', url: `/api/admin/users/${TEST_USER_ID.admin}`, payload: { status: 'deactivated' } });
        expect(self.statusCode).toBe(409);
        const ok = await app.inject({ method: 'PATCH', url: `/api/admin/users/${other.user.id}`, payload: { org_role: 'member' } });
        expect(ok.statusCode).toBe(200);
    });

    it('sets and clears who someone reports to, refusing self and loops, and audits it', async () => {
        await ensureTestSession('admin');
        const boss = await createTestUser({ org_role: 'member' });
        const lead = await createTestUser({ org_role: 'member' });
        const dev = await createTestUser({ org_role: 'member' });
        const patch = (id: string, manager_id: string | null) => app.inject({ method: 'PATCH', url: `/api/admin/users/${id}`, payload: { manager_id } });

        expect((await patch(lead.user.id, boss.user.id)).json()).toMatchObject({ manager_id: boss.user.id });
        expect((await patch(dev.user.id, lead.user.id)).statusCode).toBe(200);
        expect((await patch(boss.user.id, boss.user.id)).statusCode).toBe(400);
        const loop = await patch(boss.user.id, dev.user.id);
        expect(loop.statusCode).toBe(400);
        expect(loop.json().error).toMatch(/reporting loop/);
        expect((await patch(dev.user.id, 'nobody')).statusCode).toBe(400);
        expect((await patch(dev.user.id, null)).json()).toMatchObject({ manager_id: null });
        expect((await audits('user.update')).map((a) => a.detail)).toContainEqual(expect.objectContaining({ manager_id: { from: null, to: boss.user.id } }));
    });

    it('is org-admin only', async () => {
        const res = await app.inject({ method: 'GET', url: '/api/admin/users', headers: { cookie: await ensureTestSession('member') } });
        expect(res.statusCode).toBe(403);
        const people = await app.inject({ method: 'GET', url: '/api/users', headers: { cookie: await ensureTestSession('member') } });
        expect(people.statusCode).toBe(200);
    });

    it('lists the audit log newest first, filtered by action', async () => {
        await ensureTestSession('admin');
        await testDb
            .insertInto('audit_log')
            .values([
                { user_id: TEST_USER_ID.admin, action: 'auth.login', detail: '{}', created_at: '2026-01-01T00:00:00Z' },
                { user_id: TEST_USER_ID.admin, action: 'member.add', detail: '{"role":"viewer"}', created_at: '2026-01-02T00:00:00Z' },
                { user_id: null, action: 'auth.login', detail: '{}', created_at: '2026-01-03T00:00:00Z' },
            ] as never)
            .execute();
        const all = (await app.inject({ method: 'GET', url: '/api/admin/audit?limit=2' })).json();
        expect(all.entries.map((e: { action: string }) => e.action)).toEqual(['auth.login', 'member.add']);
        expect(all.next_before).toBe(all.entries[1].id);
        const next = (await app.inject({ method: 'GET', url: `/api/admin/audit?limit=2&before=${encodeURIComponent(all.next_before)}` })).json();
        expect(next.entries).toHaveLength(1);
        const filtered = (await app.inject({ method: 'GET', url: '/api/admin/audit?action=member.add' })).json();
        expect(filtered.entries).toHaveLength(1);
        expect(filtered.entries[0].detail).toEqual({ role: 'viewer' });
    });

    it('filters by target type and by a date window', async () => {
        await ensureTestSession('admin');
        await testDb
            .insertInto('audit_log')
            .values([
                { user_id: null, action: 'repo.add', target_type: 'project_repo', target_id: 'r1', detail: '{}', created_at: '2026-01-01T00:00:00Z' },
                { user_id: null, action: 'runner.revoke', target_type: 'runner', target_id: 'x1', detail: '{}', created_at: '2026-01-05T00:00:00Z' },
                { user_id: null, action: 'runner.revoke', target_type: 'runner', target_id: 'x2', detail: '{}', created_at: '2026-02-01T00:00:00Z' },
            ] as never)
            .execute();
        const ids = async (query: string) =>
            ((await app.inject({ method: 'GET', url: `/api/admin/audit?${query}` })).json().entries as Array<{ target_id: string }>).map((e) => e.target_id);
        expect((await ids('target_type=runner')).sort()).toEqual(['x1', 'x2']);
        expect(await ids('target_type=runner&from=2026-01-02T00:00:00Z&to=2026-01-10T00:00:00Z')).toEqual(['x1']);
    });

    it('pages through rows that share a timestamp without dropping or repeating any', async () => {
        await ensureTestSession('admin');
        // One transaction shares now(): same created_at, microseconds included.
        const at = '2026-01-01T00:00:00.123456Z';
        await testDb
            .insertInto('audit_log')
            .values(['auth.login', 'member.add', 'auth.logout', 'repo.add'].map((action) => ({ user_id: null, action, detail: '{}', created_at: at })) as never)
            .execute();
        const seen: string[] = [];
        let before: string | null = null;
        do {
            const page = (await app.inject({ method: 'GET', url: `/api/admin/audit?limit=1${before ? `&before=${before}` : ''}` })).json();
            seen.push(...page.entries.map((e: { id: string }) => e.id));
            before = page.next_before;
        } while (before);
        expect(seen).toHaveLength(4);
        expect(new Set(seen).size).toBe(4);
    });

    it('GET /api/admin/audit?format=csv downloads the log', async () => {
        await ensureTestSession('admin');
        const res = await app.inject({ method: 'GET', url: '/api/admin/audit?format=csv' });
        expect(res.statusCode).toBe(200);
        expect(res.headers['content-type']).toBe('text/csv; charset=utf-8');
        expect(res.headers['content-disposition']).toMatch(/^attachment; filename="atlas-audit-\d{4}-\d{2}-\d{2}\.csv"$/);
        expect(res.body.split('\r\n')[0]).toBe('created_at,user_id,user_email,action,target_type,target_id,detail,ip');
    });

    it('filters the log and its CSV by action and by user', async () => {
        await ensureTestSession('admin');
        const other = await createTestUser({ display_name: 'Other' });
        await testDb
            .insertInto('audit_log')
            .values([
                { user_id: TEST_USER_ID.admin, action: 'auth.login', detail: '{}', created_at: '2026-01-01T00:00:00Z' },
                { user_id: other.user.id, action: 'auth.login', detail: '{}', created_at: '2026-01-02T00:00:00Z' },
                { user_id: other.user.id, action: 'member.add', detail: '{}', created_at: '2026-01-03T00:00:00Z' },
            ] as never)
            .execute();
        const json = (await app.inject({ method: 'GET', url: `/api/admin/audit?user_id=${other.user.id}` })).json();
        expect(json.entries.map((e: { action: string }) => e.action)).toEqual(['member.add', 'auth.login']);
        const csv = await app.inject({ method: 'GET', url: `/api/admin/audit?format=csv&action=auth.login&user_id=${other.user.id}` });
        const rows = csv.body.split('\r\n').filter(Boolean).slice(1);
        expect(rows).toHaveLength(1);
        expect(rows[0]).toContain(`,${other.user.id},${other.user.email},auth.login,`);
    });

    it('a member gets 403 for format=csv', async () => {
        const res = await app.inject({ method: 'GET', url: '/api/admin/audit?format=csv', headers: { cookie: await ensureTestSession('member') } });
        expect(res.statusCode).toBe(403);
    });

    it('format=xml is a 400', async () => {
        const res = await app.inject({ method: 'GET', url: '/api/admin/audit?format=xml', headers: { cookie: await ensureTestSession('admin') } });
        expect(res.statusCode).toBe(400);
    });

    describe('W8 T2 export', () => {
        const day = () => new Date().toISOString().slice(0, 10);

        it('format=json downloads NDJSON with the filters; the export is audited, a page read is not', async () => {
            await ensureTestSession('admin');
            await testDb
                .insertInto('audit_log')
                .values([
                    { user_id: TEST_USER_ID.admin, action: 'auth.login', detail: '{}', created_at: '2026-01-01T00:00:00Z' },
                    { user_id: TEST_USER_ID.admin, action: 'member.add', detail: '{}', created_at: '2026-01-02T00:00:00Z' },
                ] as never)
                .execute();
            expect((await app.inject({ method: 'GET', url: '/api/admin/audit?action=auth.login' })).statusCode).toBe(200);
            expect(await audits('audit.export')).toEqual([]);

            const res = await app.inject({ method: 'GET', url: '/api/admin/audit?format=json&action=auth.login&from=2026-01-01T00:00:00Z' });
            expect(res.statusCode).toBe(200);
            expect(res.headers['content-type']).toBe('application/x-ndjson; charset=utf-8');
            expect(res.headers['content-disposition']).toBe(`attachment; filename="atlas-audit-${day()}.ndjson"`);
            const lines = res.body.split('\n').filter(Boolean).map((l) => JSON.parse(l) as { action: string; user_email: string | null });
            // The export's own audit.export row does not match the auth.login filter.
            expect(lines.map((l) => l.action)).toEqual(['auth.login']);
            expect(typeof lines[0]?.user_email).toBe('string');

            const csv = await app.inject({ method: 'GET', url: '/api/admin/audit?format=csv&action=auth.login&from=2026-01-01T00:00:00Z' });
            expect(csv.statusCode).toBe(200);
            // The query has no order and the two rows can share a timestamp: compare as a set.
            const rows = await audits('audit.export');
            expect(rows.map((r) => [r.user_id, r.target_type, r.detail])).toHaveLength(2);
            expect(rows.map((r) => [r.user_id, r.target_type, r.detail])).toEqual(
                expect.arrayContaining([
                    [TEST_USER_ID.admin, 'audit_log', { format: 'json', action: 'auth.login', from: '2026-01-01T00:00:00Z' }],
                    [TEST_USER_ID.admin, 'audit_log', { format: 'csv', action: 'auth.login', from: '2026-01-01T00:00:00Z' }],
                ]),
            );
        });

        it('to before from, or a date without an offset, is 400', async () => {
            await ensureTestSession('admin');
            const bad = ['from=2026-01-02T00:00:00Z&to=2026-01-01T00:00:00Z', 'from=2026-01-01', 'from=2026-01-01T00:00:00'];
            for (const q of bad) expect((await app.inject({ method: 'GET', url: `/api/admin/audit?format=csv&${q}` })).statusCode, q).toBe(400);
            expect(await audits('audit.export')).toEqual([]);
        });

        it("F7: an admin's run token can neither export (no audit row) nor read a page", async () => {
            await insertAgent({ id: 'agent-x' });
            const headers = await adminRunAs('agent-x');
            for (const format of ['csv', 'json']) {
                const res = await app.inject({ method: 'GET', url: `/api/admin/audit?format=${format}`, headers });
                expect(res.statusCode).toBe(403);
                expect(res.json().error).toBe('A run token cannot do org-admin work; sign in as an org admin');
            }
            expect(await audits('audit.export')).toEqual([]);
            expect((await app.inject({ method: 'GET', url: '/api/admin/audit', headers })).statusCode).toBe(403);
        });

        it('SCIM and runner tokens are refused', async () => {
            for (const headers of [await scimBearer(), await runnerBearer()]) {
                expect((await app.inject({ method: 'GET', url: '/api/admin/audit?format=csv', headers })).statusCode).toBe(403);
                expect((await app.inject({ method: 'GET', url: '/api/admin/audit', headers })).statusCode).toBe(403);
            }
        });
    });

    it('refuses a cursor that is not a row id', async () => {
        const res = await app.inject({ method: 'GET', url: '/api/admin/audit?before=2026-01-01T00:00:00Z', headers: { cookie: await ensureTestSession('admin') } });
        expect(res.statusCode).toBe(400);
    });
});

describe('Project → Members', () => {
    it('a project admin adds, re-roles and removes members; each change is audited', async () => {
        await insertProject('p1', 'PRO');
        const owner = await createTestUser();
        const bob = await createTestUser();
        await addMember('p1', owner.user.id, 'admin');
        const as = { cookie: owner.cookie };
        const add = await app.inject({ method: 'POST', url: '/api/projects/p1/members', headers: as, payload: { user_id: bob.user.id, role: 'viewer' } });
        expect(add.statusCode).toBe(201);
        expect(add.json()).toMatchObject({ user_id: bob.user.id, role: 'viewer' });
        const dup = await app.inject({ method: 'POST', url: '/api/projects/p1/members', headers: as, payload: { user_id: bob.user.id, role: 'member' } });
        expect(dup.statusCode).toBe(409);
        const up = await app.inject({ method: 'PATCH', url: `/api/projects/p1/members/${bob.user.id}`, headers: as, payload: { role: 'member' } });
        expect(up.json().role).toBe('member');
        const list = await app.inject({ method: 'GET', url: '/api/projects/p1/members', headers: { cookie: bob.cookie } });
        expect(list.json().map((m: { user_id: string }) => m.user_id).sort()).toEqual([owner.user.id, bob.user.id].sort());
        const del = await app.inject({ method: 'DELETE', url: `/api/projects/p1/members/${bob.user.id}`, headers: as });
        expect(del.statusCode).toBe(204);
        expect((await app.inject({ method: 'GET', url: '/api/projects/p1', headers: { cookie: bob.cookie } })).statusCode).toBe(404);
        expect((await audits('member.add')).length).toBe(1);
        expect((await audits('member.update'))[0]?.detail).toMatchObject({ from: 'viewer', to: 'member' });
        expect((await audits('member.remove')).length).toBe(1);
    });

    it('makes the creator of a project its admin', async () => {
        const maker = await createTestUser();
        const res = await app.inject({
            method: 'POST',
            url: '/api/projects',
            headers: { cookie: maker.cookie },
            payload: { name: 'Mine', issue_key_prefix: 'MIN' },
        });
        expect(res.statusCode).toBe(201);
        const members = await app.inject({ method: 'GET', url: `/api/projects/${res.json().id}/members`, headers: { cookie: maker.cookie } });
        expect(members.json()).toMatchObject([{ user_id: maker.user.id, role: 'admin' }]);
    });
});
