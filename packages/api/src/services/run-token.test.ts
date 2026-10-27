import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { closeTestDb, testDb, truncateAll } from '../../tests/_pg-db.js';
import { insertProject } from '../../tests/_items.js';
import { buildApp } from '../server.js';
import { mintRunToken, mintSessionToken, verifyRunToken, verifySessionToken } from './run-token.js';
import { createTestUser } from '../../tests/_auth.js';

let app: FastifyInstance;

beforeAll(async () => {
    app = await buildApp({ logger: false });
    await app.ready();
});
beforeEach(async () => {
    await truncateAll();
    await insertProject('p1', 'ATL');
    await testDb
        .insertInto('agents')
        .values({ id: 'agent-a', name: 'A', category: 'software-dev', cli: 'claude', model: 'claude-opus-5-5' } as never)
        .execute();
    await testDb
        .insertInto('agent_runs')
        .values({ id: 'run-1', agent_id: 'agent-a', project_id: 'p1', status: 'in_progress' } as never)
        .execute();
});
afterAll(async () => {
    await app.close();
    await closeTestDb();
});

const claims = { run_id: 'run-1', agent_id: 'agent-a', user_id: null, project_id: 'p1' };

describe('run tokens', () => {
    it('round-trips while the run is live', async () => {
        const t = mintRunToken(claims, 60_000);
        expect(t).toMatch(/^atr_[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
        expect(await verifyRunToken(t)).toMatchObject(claims);
    });

    it('rejects a tampered payload', async () => {
        const t = mintRunToken(claims, 60_000);
        const [head, sig] = t.slice(4).split('.');
        const forged = Buffer.from(JSON.stringify({ ...claims, agent_id: 'agent-evil', exp: Date.now() + 60_000 })).toString('base64url');
        expect(head).toBeTruthy();
        expect(await verifyRunToken(`atr_${forged}.${sig}`)).toBeNull();
        expect(await verifyRunToken('atr_garbage')).toBeNull();
        expect(await verifyRunToken('not-a-token')).toBeNull();
    });

    it('rejects an expired token', async () => {
        expect(await verifyRunToken(mintRunToken(claims, -1))).toBeNull();
    });

    it('stops working once the run ends', async () => {
        const t = mintRunToken(claims, 60_000);
        await testDb.updateTable('agent_runs').set({ status: 'completed' } as never).where('id', '=', 'run-1').execute();
        expect(await verifyRunToken(t)).toBeNull();
    });

    it('is a principal: a live token reads the API, a forged one gets 401', async () => {
        const ok = await app.inject({ method: 'GET', url: '/api/projects', headers: { authorization: `Bearer ${mintRunToken(claims, 60_000)}` } });
        expect(ok.statusCode).not.toBe(401);
        const bad = await app.inject({ method: 'GET', url: '/api/projects', headers: { authorization: 'Bearer atr_x.y' } });
        expect(bad.statusCode).toBe(401);
    });

    it('needs no Origin for writes (a browser never sends it ambiently)', async () => {
        const res = await app.inject({
            method: 'POST',
            url: '/api/scratch-pad',
            headers: { authorization: `Bearer ${mintRunToken(claims, 60_000)}` },
            payload: { title: 't', body_md: 'b' },
        });
        expect([401, 403]).not.toContain(res.statusCode);
    });

    it('cannot start a terminal session (users only), and is refused before any work', async () => {
        const res = await app.inject({
            method: 'POST',
            url: '/api/cli/sessions',
            headers: { authorization: `Bearer ${mintRunToken(claims, 60_000)}` },
            payload: {},
        });
        expect(res.statusCode).toBe(403);
    });
});

describe('terminal session tokens (spec §7.6)', () => {
    async function session(status: 'active' | 'paused'): Promise<string> {
        const { user } = await createTestUser({ org_role: 'member' });
        await testDb
            .insertInto('cli_sessions')
            .values({ id: 'sess-1', user_id: user.id, project_id: null, title: 't', status, cli: 'claude', model: 'm' })
            .execute();
        return user.id;
    }

    it('acts as the session user, with no agent, while the session is active', async () => {
        const userId = await session('active');
        const t = mintSessionToken({ session_id: 'sess-1', user_id: userId, project_id: null });
        expect(t.startsWith('ats_')).toBe(true);
        expect(await verifySessionToken(t)).toMatchObject({ run_id: 'sess-1', agent_id: '', user_id: userId, project_id: null });
        // A run token's verifier does not accept it, and the API takes it as that user.
        expect(await verifyRunToken(t)).toBeNull();
        const me = await app.inject({ method: 'GET', url: '/api/reminders', headers: { authorization: `Bearer ${t}` } });
        expect(me.statusCode).toBe(200);
    });

    it('stops working once the session is not active, or for another user', async () => {
        const userId = await session('paused');
        expect(await verifySessionToken(mintSessionToken({ session_id: 'sess-1', user_id: userId, project_id: null }))).toBeNull();
        await testDb.updateTable('cli_sessions').set({ status: 'active' }).execute();
        expect(await verifySessionToken(mintSessionToken({ session_id: 'sess-1', user_id: 'someone-else', project_id: null }))).toBeNull();
        expect(await verifySessionToken(mintSessionToken({ session_id: 'sess-1', user_id: userId, project_id: null }, -1))).toBeNull();
    });
});
