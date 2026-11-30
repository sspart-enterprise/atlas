import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { TEST_ORIGIN, buildTestApp, createTestUser } from '../../tests/_auth.js';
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

describe('OAuth apps and start for the added providers', () => {
    it('an org admin saves Azure (with tenant), Linear and Asana apps; a member then starts Linear', async () => {
        const { cookie: admin } = await createTestUser({ org_role: 'admin' });
        const put = (payload: Record<string, unknown>) =>
            app.inject({ method: 'PUT', url: '/api/admin/oauth-apps', headers: { cookie: admin, origin: TEST_ORIGIN }, payload });
        expect((await put({ azure_devops_tenant: 'bad/tenant' })).statusCode).toBe(400);
        const res = await put({
            azure_devops_client_id: 'az-id',
            azure_devops_secret: 'az-secret',
            azure_devops_tenant: 'contoso.onmicrosoft.com',
            linear_client_id: 'lin-id',
            linear_secret: 'lin-secret',
            asana_client_id: 'as-id',
            asana_secret: 'as-secret',
        });
        expect(res.statusCode).toBe(200);
        expect(res.json()).toMatchObject({
            azure_devops_client_id: 'az-id',
            azure_devops_secret_set: true,
            azure_devops_tenant: 'contoso.onmicrosoft.com',
            linear_secret_set: true,
            asana_client_id: 'as-id',
        });
        expect(JSON.stringify(res.json())).not.toContain('secret"');

        const { cookie } = await createTestUser();
        const list = (await app.inject({ method: 'GET', url: '/api/me/connections', headers: { cookie } })).json() as Array<{
            provider: string;
            configured: boolean;
        }>;
        expect(list.filter((c) => c.configured).map((c) => c.provider)).toEqual(['azure_devops', 'linear', 'asana']);
        const start = await app.inject({ method: 'GET', url: '/api/me/connections/linear/start', headers: { cookie } });
        expect(start.statusCode).toBe(302);
        expect(start.headers['location']).toMatch(/^https:\/\/linear\.app\/oauth\/authorize\?/);
        expect((await app.inject({ method: 'GET', url: '/api/me/connections/jira/start', headers: { cookie } })).statusCode).toBe(404);
    });
});
