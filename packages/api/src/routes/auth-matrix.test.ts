import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { closeTestDb, testDb, truncateAll } from '../../tests/_pg-db.js';
import { insertProject } from '../../tests/_items.js';
import { TEST_ORIGIN, createTestUser, ensureTestSession } from '../../tests/_auth.js';
import { buildApp } from '../server.js';
import { PUBLIC_ROUTES, listRoutes } from '../services/principal.js';

// Spec §3.3 / §12: no session -> 401 on every route but the few the login
// flow needs. The list is the live route table, so a route added later
// cannot skip the gate by being forgotten here.

let app: FastifyInstance;

beforeAll(async () => {
    app = await buildApp({ logger: false });
    await app.ready();
});
beforeEach(async () => {
    await truncateAll();
});
afterAll(async () => {
    await app.close();
    await closeTestDb();
});

function concrete(url: string): string {
    return url.replace(/:[A-Za-z_]+/g, 'x').replace(/\*$/, 'x');
}

describe('auth matrix', () => {
    it('lists a realistic route table', () => {
        const api = listRoutes(app).filter((r) => r.url.startsWith('/api/'));
        expect(api.length).toBeGreaterThan(150);
    });

    it('answers 401 on every non-public /api route without a session', async () => {
        const leaks: string[] = [];
        for (const r of listRoutes(app)) {
            if (!r.url.startsWith('/api/') || r.method === 'HEAD' || r.method === 'OPTIONS') continue;
            if (PUBLIC_ROUTES.has(`${r.method} ${r.url}`)) continue;
            const res = await app.inject({
                method: r.method as 'GET',
                url: concrete(r.url),
                headers: { origin: TEST_ORIGIN },
            });
            if (res.statusCode !== 401) leaks.push(`${r.method} ${r.url} -> ${res.statusCode}`);
        }
        expect(leaks).toEqual([]);
    });

    it.each(['/%61pi/projects', '/%61%70%69/projects', '/api%2Fprojects', '/%61pi/credentials/x/token'])(
        '401s a percent-encoded /api path the router decodes (%s)',
        async (url) => {
            const res = await app.inject({ method: 'GET', url });
            expect(res.statusCode).not.toBe(200);
            expect([401, 404]).toContain(res.statusCode);
        },
    );

    it('rejects an encoded-path write without a session or Origin', async () => {
        const res = await app.inject({ method: 'POST', url: '/%61pi/projects', payload: { name: 'P', issue_key_prefix: 'PRJ' } });
        expect(res.statusCode).toBe(401);
    });

    it('401s an unknown /api path too (no route oracle)', async () => {
        const res = await app.inject({ method: 'GET', url: '/api/definitely-not-a-route' });
        expect(res.statusCode).toBe(401);
        expect(res.json()).toEqual({ error: 'Sign in required', kind: 'unauthorized' });
    });

    it('401s a forged or expired session cookie', async () => {
        const res = await app.inject({
            method: 'GET',
            url: '/api/projects',
            headers: { cookie: 'atlas_session=forged' },
        });
        expect(res.statusCode).toBe(401);
    });

    it('lets a signed-in GET through', async () => {
        const cookie = await ensureTestSession('member');
        const res = await app.inject({ method: 'GET', url: '/api/cli-models', headers: { cookie } });
        expect(res.statusCode).toBe(200);
    });

    it('requires a session for SSE', async () => {
        const res = await app.inject({ method: 'GET', url: '/api/events' });
        expect(res.statusCode).toBe(401);
    });

    describe('Origin check on writes (CSRF)', () => {
        const body = { name: 'P', issue_key_prefix: 'PRJ' };

        it('403s a cookie write with no Origin', async () => {
            const cookie = await ensureTestSession('admin');
            const res = await app.inject({ method: 'POST', url: '/api/projects', headers: { cookie }, payload: body });
            expect(res.statusCode).toBe(403);
            expect(res.json()).toEqual({ error: 'Cross-origin request rejected', kind: 'forbidden' });
        });

        it('403s a cookie write from a foreign Origin', async () => {
            const cookie = await ensureTestSession('admin');
            const res = await app.inject({
                method: 'POST',
                url: '/api/projects',
                headers: { cookie, origin: 'https://evil.example' },
                payload: body,
            });
            expect(res.statusCode).toBe(403);
        });

        it('passes a cookie write from ATLAS_PUBLIC_URL', async () => {
            const cookie = await ensureTestSession('admin');
            const res = await app.inject({
                method: 'POST',
                url: '/api/projects',
                headers: { cookie, origin: TEST_ORIGIN },
                payload: body,
            });
            expect([401, 403]).not.toContain(res.statusCode);
        });
    });

    describe('terminal WebSocket', () => {
        async function sessionOwnedBy(userId: string): Promise<string> {
            await insertProject('p1', 'ATL');
            await testDb
                .insertInto('cli_sessions')
                .values({ id: 'cs-1', project_id: 'p1', title: 't', status: 'paused', model: 'm', cli: 'claude', user_id: userId })
                .execute();
            return 'cs-1';
        }

        it('rejects the upgrade without a session', async () => {
            await expect(app.injectWS('/api/cli/sessions/cs-1/stream', { headers: { origin: TEST_ORIGIN } })).rejects.toThrow(/401/);
        });

        it('rejects the upgrade from a foreign Origin even with a session', async () => {
            const cookie = await ensureTestSession('member');
            await expect(
                app.injectWS('/api/cli/sessions/cs-1/stream', { headers: { cookie, origin: 'https://evil.example' } }),
            ).rejects.toThrow(/403/);
        });

        it("refuses another user's session with 403 before the upgrade", async () => {
            const owner = await createTestUser();
            const id = await sessionOwnedBy(owner.user.id);
            const cookie = await ensureTestSession('member');
            await expect(
                app.injectWS(`/api/cli/sessions/${id}/stream`, { headers: { cookie, origin: TEST_ORIGIN } }),
            ).rejects.toThrow(/403/);
        });

        it('lets the owner upgrade (the session is not live, so the host then closes it)', async () => {
            const owner = await createTestUser();
            const id = await sessionOwnedBy(owner.user.id);
            const ws = await app.injectWS(`/api/cli/sessions/${id}/stream`, {
                headers: { cookie: owner.cookie, origin: TEST_ORIGIN },
            });
            await new Promise<void>((resolve) => ws.on('close', () => resolve()));
        });
    });
});
