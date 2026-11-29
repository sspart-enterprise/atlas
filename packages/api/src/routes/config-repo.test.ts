import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { TEST_ORIGIN, buildTestApp, createTestUser } from '../../tests/_auth.js';
import { closeTestDb, testDb, truncateAll } from '../../tests/_pg-db.js';

let app: FastifyInstance;

beforeEach(async () => {
    if (app) await app.close();
    await truncateAll();
    app = await buildTestApp({ logger: false });
    await app.ready();
});

afterAll(async () => {
    if (app) await app.close();
    await closeTestDb();
});

const settings = { repo_url: 'https://github.com/acme/atlas-config.git', credential_id: 'cred-1', branch: 'main', interval_minutes: 60 };

describe('Admin → Config repo routes', () => {
    it('are org-admin only: a member gets 403 on every one and changes nothing', async () => {
        const { cookie } = await createTestUser({ org_role: 'member' });
        const headers = { cookie, origin: TEST_ORIGIN };
        for (const [method, url, payload] of [
            ['GET', '/api/admin/config-repo'],
            ['PUT', '/api/admin/config-repo', settings],
            ['POST', '/api/admin/config-repo/backup', {}],
            ['POST', '/api/admin/config-repo/restore', { confirm: 'RESTORE' }],
        ] as const) {
            const res = await app.inject({ method, url, headers, ...(payload ? { payload } : {}) });
            expect(res.statusCode, `${method} ${url}`).toBe(403);
        }
        expect((await testDb.selectFrom('org_settings').select('config_repo_url').executeTakeFirstOrThrow()).config_repo_url).toBeNull();
    });

    it('an admin saves the settings and a restore needs the confirm body', async () => {
        const { cookie } = await createTestUser({ org_role: 'admin' });
        const headers = { cookie, origin: TEST_ORIGIN };
        const put = await app.inject({ method: 'PUT', url: '/api/admin/config-repo', headers, payload: settings });
        expect(put.statusCode).toBe(200);
        expect(put.json()).toMatchObject({ repo_url: settings.repo_url, branch: 'main', interval_minutes: 60, last_sync_at: null });
        const restore = await app.inject({ method: 'POST', url: '/api/admin/config-repo/restore', headers, payload: {} });
        expect(restore.statusCode).toBe(400);
    });
});
