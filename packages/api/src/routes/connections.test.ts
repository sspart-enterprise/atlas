import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildTestApp, createTestUser } from '../../tests/_auth.js';
import { closeTestDb, testDb, truncateAll } from '../../tests/_pg-db.js';
import { encrypt } from '../services/crypto.js';
import { hashRunnerToken } from '../services/runners.js';

// The runner-token routes the configure wizard calls (ADR 0057).
let app: FastifyInstance;

beforeAll(async () => {
    app = await buildTestApp({ as: 'anonymous' });
});
beforeEach(async () => {
    await truncateAll();
});
afterAll(async () => {
    await app.close();
    await closeTestDb();
});

async function runner(userId: string | null): Promise<string> {
    const token = `atrn_${Math.random().toString(36).slice(2)}`;
    await testDb.insertInto('runners').values({ id: `r-${token}`, user_id: userId, name: token, token_hash: hashRunnerToken(token) }).execute();
    return token;
}

async function connect(userId: string, provider: 'atlassian' | 'github', name: string) {
    await testDb
        .insertInto('user_connections')
        .values({ user_id: userId, provider, access_token_enc: encrypt(`at-${provider}`), account_name: name, meta: JSON.stringify({}) })
        .execute();
}

const get = (url: string, token: string) => app.inject({ method: 'GET', url, headers: { authorization: `Bearer ${token}` } });

describe('runner connection routes', () => {
    it("lists the owner's connections without tokens, and hands over the GitHub token with its login", async () => {
        const { user } = await createTestUser();
        await connect(user.id, 'atlassian', 'Ada L');
        await connect(user.id, 'github', 'ada');
        const token = await runner(user.id);

        const list = await get('/api/runner/connections', token);
        expect(list.statusCode).toBe(200);
        expect(list.json()).toEqual({ atlassian: { connected: true, account_name: 'Ada L' }, github: { connected: true, account_name: 'ada' } });
        expect(list.body).not.toContain('at-');

        const gh = await get('/api/runner/github-token', token);
        expect(gh.json()).toEqual({ token: 'at-github', login: 'ada' });
    });

    it('a shared runner has no owner: nothing connected, no token', async () => {
        const token = await runner(null);
        expect((await get('/api/runner/connections', token)).json()).toEqual({
            atlassian: { connected: false, account_name: null },
            github: { connected: false, account_name: null },
        });
        expect((await get('/api/runner/github-token', token)).statusCode).toBe(404);
    });

    it('refuses a caller without a runner token', async () => {
        expect((await app.inject({ method: 'GET', url: '/api/runner/connections' })).statusCode).toBe(401);
    });
});
