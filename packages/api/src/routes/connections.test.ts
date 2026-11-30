import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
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

describe('GET /api/me/connections/github/repos', () => {
    afterEach(() => vi.unstubAllGlobals());

    it("lists the repos the caller's own GitHub grant sees, filtered by q, with that grant's token", async () => {
        const { user, cookie } = await createTestUser();
        await connect(user.id, 'github', 'ada');
        const seen: Array<string | null> = [];
        vi.stubGlobal('fetch', async (input: string | URL, init?: RequestInit) => {
            seen.push(new Headers(init?.headers).get('authorization'));
            expect(String(input)).toContain('/user/repos');
            return Response.json([
                { owner: { login: 'ada' }, name: 'engine', full_name: 'ada/engine', clone_url: 'https://github.com/ada/engine.git', default_branch: 'main', private: true },
                { owner: { login: 'ada' }, name: 'notes', full_name: 'ada/notes', clone_url: 'https://github.com/ada/notes.git', default_branch: 'main', private: false },
            ]);
        });
        const res = await app.inject({ method: 'GET', url: '/api/me/connections/github/repos?q=eng', headers: { cookie } });
        expect(res.statusCode).toBe(200);
        expect(res.json()).toEqual({
            supported: true,
            repos: [{ owner: 'ada', name: 'engine', full_name: 'ada/engine', clone_url: 'https://github.com/ada/engine.git', default_branch: 'main', private: true }],
        });
        expect(seen[0]).toContain('at-github');
    });

    it('asks to connect GitHub first when there is no connection', async () => {
        const { cookie } = await createTestUser();
        expect((await app.inject({ method: 'GET', url: '/api/me/connections/github/repos', headers: { cookie } })).statusCode).toBe(404);
    });
});
