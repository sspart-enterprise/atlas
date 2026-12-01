import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { closeTestDb, testDb, truncateAll } from '../../tests/_pg-db.js';
import { insertProject } from '../../tests/_items.js';
import { buildTestApp, ensureTestSession } from '../../tests/_auth.js';
import { daysFrom, testLicense } from '../../tests/_license.js';
import { loadLicense } from '../services/license.js';

vi.mock('../services/license-key.js', async () => ({
    LICENSE_PUBLIC_KEY_PEM: (await import('../../tests/_license.js')).TEST_LICENSE_PUBLIC_KEY_PEM,
}));

// Licence status per role, admin-only upload with an
// audit row that never holds the token, the offline usage report, and the
// read-only guard on every route that starts new work.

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

const now = new Date();
const expiringIn = (days: number) =>
    testLicense({ issued_at: daysFrom(now, -300).toISOString(), expires_at: daysFrom(now, days).toISOString() });

async function upload(license: string, as: 'admin' | 'member' = 'admin') {
    return app.inject({
        method: 'PUT',
        url: '/api/admin/license',
        payload: { license },
        headers: { cookie: await ensureTestSession(as) },
    });
}

async function status(as: 'admin' | 'member') {
    const res = await app.inject({ method: 'GET', url: '/api/license', headers: { cookie: await ensureTestSession(as) } });
    expect(res.statusCode).toBe(200);
    return res.json();
}

describe('licence routes', () => {
    it('an admin uploads a licence; the audit row names it but never holds the token', async () => {
        const license = testLicense({ seats: 12, license_id: 'lic-42' });
        const res = await upload(license);
        expect(res.statusCode).toBe(200);
        expect(res.json().detail).toMatchObject({ state: 'valid', license_id: 'lic-42', seats: 12 });
        const audit = await testDb.selectFrom('audit_log').selectAll().where('action', '=', 'license.update').execute();
        expect(audit).toHaveLength(1);
        expect(audit[0]).toMatchObject({ user_id: 'test-user-admin', target_type: 'license', target_id: 'lic-42' });
        const raw = JSON.stringify(audit);
        for (const part of license.split('.')) expect(raw).not.toContain(part);
    });

    it('a member cannot upload (403) and nothing changes', async () => {
        const res = await upload(testLicense(), 'member');
        expect(res.statusCode).toBe(403);
        expect((await testDb.selectFrom('org_settings').select('license').executeTakeFirstOrThrow()).license).toBeNull();
    });

    it('an invalid licence is a 400 with the reason', async () => {
        const res = await upload('forged.token');
        expect(res.statusCode).toBe(400);
        expect(res.json().error).toMatch(/License is not valid: signature/);
    });

    it('members see only banner fields; admins see the detail', async () => {
        expect(await status('member')).toEqual({ banner: null, read_only: false, expires_at: null, grace_ends_at: null, detail: null });
        const admin = await status('admin');
        expect(admin.detail).toMatchObject({ state: 'unlicensed', seats: 1 });
        expect(admin.detail.install_id).toMatch(/^[0-9a-f-]{36}$/);
    });

    it('expiring: the banner is for admins only', async () => {
        await upload(expiringIn(10));
        expect((await status('member')).banner).toBeNull();
        expect((await status('admin')).banner).toBe('expiring');
    });

    it('grace and read-only: everyone gets the banner and its dates', async () => {
        await upload(expiringIn(-3));
        const member = await status('member');
        expect(member).toMatchObject({ banner: 'grace', read_only: false, detail: null });
        expect(Date.parse(member.grace_ends_at) - Date.parse(member.expires_at)).toBe(14 * 86_400_000);
        await upload(expiringIn(-30));
        expect(await status('member')).toMatchObject({ banner: 'read_only', read_only: true });
    });

    it('the usage report is an admin-only download with the check-in fields', async () => {
        await upload(testLicense({ license_id: 'lic-7' }));
        const res = await app.inject({ method: 'GET', url: '/api/admin/license/usage-report' });
        expect(res.statusCode).toBe(200);
        expect(res.headers['content-disposition']).toMatch(/^attachment; filename="atlas-usage-\d{4}-\d{2}-\d{2}\.json"$/);
        expect(res.json()).toMatchObject({ license_id: 'lic-7', active_users: expect.any(Number), runners_online_peak: 0 });
        const member = await app.inject({
            method: 'GET',
            url: '/api/admin/license/usage-report',
            headers: { cookie: await ensureTestSession('member') },
        });
        expect(member.statusCode).toBe(403);
    });
});

describe('read-only guard on routes that start work', () => {
    beforeEach(async () => {
        await upload(expiringIn(-30));
        // A terminal names its project in the body: a real one, so the read-only guard is what answers.
        await insertProject('p-x', 'PXX');
    });

    it.each([
        ['manual workflow start', '/api/workflows/wf-x/runs', {}],
        ['ad-hoc run', '/api/run', { agent_id: 'agent-x' }],
        ['terminal session', '/api/cli/sessions', { project_id: 'p-x', cli: 'claude' }],
        ['standalone terminal', '/api/cli/sessions/standalone', { folder_path: '/tmp', cli: 'claude' }],
        ['terminal resume', '/api/cli/sessions/s-x/resume', {}],
    ])('%s → 403 read-only', async (_name, url, payload) => {
        const res = await app.inject({ method: 'POST', url, payload });
        expect(res.statusCode).toBe(403);
        expect(res.json().error).toMatch(/read-only/);
    });

    it('reads still work and an admin can still upload a renewal', async () => {
        expect((await app.inject({ method: 'GET', url: '/api/projects' })).statusCode).toBe(200);
        expect((await upload(testLicense())).statusCode).toBe(200);
        expect((await status('member')).read_only).toBe(false);
    });
});
