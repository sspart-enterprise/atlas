import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { closeTestDb, testDb, truncateAll } from '../../tests/_pg-db.js';
import { TEST_ORIGIN } from '../../tests/_auth.js';
import { buildApp } from '../server.js';
import { ensureSetupToken } from '../services/setup.js';
import { decrypt } from '../services/crypto.js';
import { testLicense } from '../../tests/_license.js';
import { getLicenseStatus, loadLicense } from '../services/license.js';
import { runSeed } from '../db/seed.js';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

vi.mock('../services/license-key.js', async () => ({
    LICENSE_PUBLIC_KEY_PEM: (await import('../../tests/_license.js')).TEST_LICENSE_PUBLIC_KEY_PEM,
}));

// On first boot with no users the server mints a one-time setup
// token; /setup consumes it exactly once to create the break-glass admin.

let app: FastifyInstance;
const silent = { warn: () => {} };

beforeAll(async () => {
    app = await buildApp({ logger: false });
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

function body(token: string, extra: Record<string, unknown> = {}) {
    return {
        setup_token: token,
        admin: { email: 'Admin@Example.com', display_name: 'Ada Admin', password: 'correct horse battery' },
        org_name: 'Acme',
        scheduling_timezone: 'Europe/London',
        ...extra,
    };
}

const post = (payload: unknown, origin: string | null = TEST_ORIGIN) =>
    app.inject({ method: 'POST', url: '/api/setup', payload: payload as object, headers: origin ? { origin } : {} });

describe('first-boot setup', () => {
    it('reports needs_setup while there are no users, without a session', async () => {
        const res = await app.inject({ method: 'GET', url: '/api/setup/status' });
        expect(res.statusCode).toBe(200);
        expect(res.json()).toEqual({ needs_setup: true });
    });

    it('mints and logs a token only when there are no users', async () => {
        const logged: string[] = [];
        const token = await ensureSetupToken({ warn: (m: string) => logged.push(m) });
        expect(token).toMatch(/^[A-Za-z0-9_-]{32}$/);
        expect(logged.join('\n')).toContain(token as string);
        await testDb.insertInto('users').values({ id: 'u', email: 'u@x.co', display_name: 'U', org_role: 'admin' }).execute();
        expect(await ensureSetupToken(silent)).toBeNull();
    });

    it('g) the setup token is the same on every call (every replica, every restart) and completes setup', async () => {
        const t1 = (await ensureSetupToken(silent)) as string;
        const t2 = (await ensureSetupToken(silent)) as string;
        expect(t1).toBe(t2);
        expect((await post(body(t1))).statusCode).toBe(201);
    });

    it('a token from a different install is refused', async () => {
        const token = (await ensureSetupToken(silent)) as string;
        await testDb.updateTable('org_settings').set({ install_id: 'another-install' }).where('id', '=', 1).execute();
        expect((await post(body(token))).statusCode).toBe(401);
    });

    it('rejects a wrong token with 401 and creates nothing', async () => {
        await ensureSetupToken(silent);
        const res = await post(body('wrong-token'));
        expect(res.statusCode).toBe(401);
        expect(await testDb.selectFrom('users').select('id').execute()).toEqual([]);
    });

    it('creates the break-glass admin, configures the org, signs them in and audits it', async () => {
        const token = (await ensureSetupToken(silent)) as string;
        const res = await post(
            body(token, {
                oidc: {
                    issuer: 'https://login.example.com',
                    client_id: 'atlas',
                    client_secret: 'oidc-secret',
                    allowed_domains: ['example.com'],
                    admin_group: 'atlas-admins',
                },
            }),
        );
        expect(res.statusCode).toBe(201);
        expect(res.json()).toMatchObject({ email: 'admin@example.com', display_name: 'Ada Admin', org_role: 'admin', has_password: true });
        expect(res.body).not.toContain('correct horse');
        const cookie = String(res.headers['set-cookie']);
        expect(cookie).toMatch(/^atlas_session=[^;]+; Path=\/; HttpOnly; SameSite=Lax/);

        const me = await app.inject({ method: 'GET', url: '/api/projects', headers: { cookie: cookie.split(';')[0] as string } });
        expect(me.statusCode).toBe(200);

        const org = await testDb.selectFrom('org_settings').selectAll().executeTakeFirstOrThrow();
        expect(org).toMatchObject({
            org_name: 'Acme',
            scheduling_timezone: 'Europe/London',
            oidc_issuer: 'https://login.example.com',
            oidc_client_id: 'atlas',
            oidc_allowed_domains: ['example.com'],
            oidc_admin_group: 'atlas-admins',
        });
        expect(decrypt(org.oidc_client_secret_enc as string)).toBe('oidc-secret');
        const user = await testDb.selectFrom('users').select(['password_hash']).executeTakeFirstOrThrow();
        expect(user.password_hash).toMatch(/^scrypt\$/);

        const audit = await testDb.selectFrom('audit_log').select(['action', 'detail']).execute();
        expect(audit).toHaveLength(1);
        expect(audit[0]?.action).toBe('setup.complete');
        expect(JSON.stringify(audit[0]?.detail)).not.toContain('oidc-secret');

        expect((await app.inject({ method: 'GET', url: '/api/setup/status' })).json()).toEqual({ needs_setup: false });
    });

    it('keeps the groups scope and claim the admin gives for their identity provider', async () => {
        const token = (await ensureSetupToken(silent)) as string;
        const oidc = { issuer: 'https://login.example.com', client_id: 'atlas', client_secret: 'oidc-secret', allowed_domains: ['example.com'], admin_group: 'atlas-admins' };
        const res = await post(body(token, { oidc: { ...oidc, groups_scope: 'groups', groups_claim: 'roles' } }));
        expect(res.statusCode).toBe(201);
        expect(await testDb.selectFrom('org_settings').select(['oidc_groups_scope', 'oidc_groups_claim']).executeTakeFirstOrThrow()).toEqual({
            oidc_groups_scope: 'groups',
            oidc_groups_claim: 'roles',
        });
    });

    it('is single use: a replay is 409', async () => {
        const token = (await ensureSetupToken(silent)) as string;
        expect((await post(body(token))).statusCode).toBe(201);
        const again = await post(body(token, { admin: { email: 'b@example.com', display_name: 'B', password: 'another long pass' } }));
        expect(again.statusCode).toBe(409);
        expect(await testDb.selectFrom('users').select('id').execute()).toHaveLength(1);
    });

    it('two concurrent setups with the right token: exactly one wins', async () => {
        const token = (await ensureSetupToken(silent)) as string;
        const [a, b] = await Promise.all([
            post(body(token)),
            post(body(token, { admin: { email: 'b@example.com', display_name: 'B', password: 'another long pass' } })),
        ]);
        expect([a.statusCode, b.statusCode].sort()).toEqual([201, 409]);
        expect(await testDb.selectFrom('users').select('id').execute()).toHaveLength(1);
    });

    it('validates the body (short password)', async () => {
        const token = (await ensureSetupToken(silent)) as string;
        const res = await post(body(token, { admin: { email: 'a@example.com', display_name: 'A', password: 'short' } }));
        expect(res.statusCode).toBe(400);
    });

    it('needs a same-origin request (CSRF)', async () => {
        const token = (await ensureSetupToken(silent)) as string;
        expect((await post(body(token), null)).statusCode).toBe(403);
        expect((await post(body(token), 'https://evil.example')).statusCode).toBe(403);
    });
});

describe('setup licence step (step 3)', () => {
    it('stores a valid licence, loads it and audits it without the token', async () => {
        const token = await ensureSetupToken(silent);
        const license = testLicense({ seats: 25 });
        const res = await post(body(token as string, { license }));
        expect(res.statusCode).toBe(201);
        const org = await testDb.selectFrom('org_settings').select('license').executeTakeFirstOrThrow();
        expect(org.license).toBe(license);
        expect((await getLicenseStatus(true)).detail).toMatchObject({ state: 'valid', seats: 25, seats_used: 1 });
        const audit = await testDb.selectFrom('audit_log').select(['action', 'detail']).orderBy('created_at').execute();
        expect(audit.map((a) => a.action).sort()).toEqual(['license.update', 'setup.complete']);
        expect(JSON.stringify(audit)).not.toContain(license.split('.')[1]);
    });

    it('rejects an invalid licence with 400 and creates nothing', async () => {
        const token = await ensureSetupToken(silent);
        const res = await post(body(token as string, { license: 'forged.licence' }));
        expect(res.statusCode).toBe(400);
        expect(res.json().error).toMatch(/License is not valid/);
        expect(await testDb.selectFrom('users').select('id').execute()).toEqual([]);
    });

    it('is optional: setup without a licence leaves the install unlicensed', async () => {
        const token = await ensureSetupToken(silent);
        expect((await post(body(token as string))).statusCode).toBe(201);
        expect((await getLicenseStatus(true)).detail).toMatchObject({ state: 'unlicensed', seats: 1, seats_used: 1 });
    });
});

describe('trial setup link', () => {
    const saved = { trial: process.env['ATLAS_TRIAL'], url: process.env['ATLAS_PUBLIC_URL'] };
    afterEach(() => {
        for (const [k, v] of [['ATLAS_TRIAL', saved.trial], ['ATLAS_PUBLIC_URL', saved.url]] as const) {
            if (v === undefined) delete process.env[k];
            else process.env[k] = v;
        }
    });

    it('trial mode logs a ready setup link, token in the fragment, after the normal line', async () => {
        process.env['ATLAS_TRIAL'] = 'true';
        process.env['ATLAS_PUBLIC_URL'] = 'http://localhost:9090/';
        const lines: string[] = [];
        const token = await ensureSetupToken({ warn: (m: string) => lines.push(m) });
        expect(lines[0]).toBe(`[setup] No users yet. Open /setup and enter this one-time setup token: ${token}`);
        expect(lines[1]).toBe(
            `[trial] Open http://localhost:9090/setup#token=${token} to create your account. Agent output in this stack is simulated.`,
        );
    });

    it('outside trial mode there is exactly one line', async () => {
        delete process.env['ATLAS_TRIAL'];
        const lines: string[] = [];
        await ensureSetupToken({ warn: (m: string) => lines.push(m) });
        expect(lines).toHaveLength(1);
    });
});

describe('trial demo seed', () => {
    const saved = { trial: process.env['ATLAS_TRIAL'], ws: process.env['ATLAS_WORKSPACE_PATH'] };
    let scratch: string;
    beforeEach(async () => {
        scratch = mkdtempSync(join(tmpdir(), 'atlas-setup-trial-'));
        process.env['ATLAS_WORKSPACE_PATH'] = join(scratch, 'ws');
        await runSeed();
    });
    afterEach(async () => {
        // The seed queues a real simulated run; let it finish before the next TRUNCATE.
        await vi.waitFor(async () => {
            const live = await testDb.selectFrom('workflow_runs').select('id').where('status', 'in', ['running', 'waiting_for_owner']).execute();
            expect(live).toEqual([]);
        }, { timeout: 60_000, interval: 500 });
        for (const [k, v] of [['ATLAS_TRIAL', saved.trial], ['ATLAS_WORKSPACE_PATH', saved.ws]] as const) {
            if (v === undefined) delete process.env[k];
            else process.env[k] = v;
        }
        rmSync(scratch, { recursive: true, force: true });
    }, 90_000);

    it('trial mode: setup seeds the demo; outside trial mode it does not', async () => {
        delete process.env['ATLAS_TRIAL'];
        expect((await post(body((await ensureSetupToken(silent)) as string))).statusCode).toBe(201);
        expect(await testDb.selectFrom('projects').select('id').execute()).toEqual([]);

        await truncateAll();
        await runSeed();
        process.env['ATLAS_TRIAL'] = 'true';
        expect((await post(body((await ensureSetupToken(silent)) as string))).statusCode).toBe(201);
        expect(await testDb.selectFrom('projects').select('name').execute()).toEqual([{ name: 'Trial project' }]);
    });

    it('trial mode: a failing seed still completes setup', async () => {
        process.env['ATLAS_TRIAL'] = 'true';
        writeFileSync(join(scratch, 'file'), '');
        process.env['ATLAS_WORKSPACE_PATH'] = join(scratch, 'file', 'ws');
        const res = await post(body((await ensureSetupToken(silent)) as string));
        expect(res.statusCode).toBe(201);
        expect(await testDb.selectFrom('users').select('email').execute()).toEqual([{ email: 'admin@example.com' }]);
        expect(await testDb.selectFrom('projects').select('id').execute()).toEqual([]);
    });
});
