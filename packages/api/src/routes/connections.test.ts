// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import type { App } from '../http/app.js';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { TEST_ORIGIN, buildTestApp, createTestUser } from '../../tests/_auth.js';
import { closeTestDb, testDb, truncateAll } from '../../tests/_pg-db.js';
import { encrypt } from '../services/crypto.js';
import { hashRunnerToken } from '../services/runners.js';

// The runner-token routes the configure wizard calls (ADR 0057).
let app: App;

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

    it('a signed-in person (not a runner) is refused: the token is only ever handed to a runner', async () => {
        const { user, cookie } = await createTestUser();
        await connect(user.id, 'github', 'ada');
        for (const url of ['/api/runner/connections', '/api/runner/github-token']) {
            expect((await app.inject({ method: 'GET', url, headers: { cookie } })).statusCode).toBe(403);
        }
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

describe('the browser legs of a connection', () => {
    const SET = { github_client_id: 'gh-id', github_secret: 'gh-secret' };
    async function setUp() {
        const { cookie: admin } = await createTestUser({ org_role: 'admin' });
        await app.inject({ method: 'PUT', url: '/api/admin/oauth-apps', headers: { cookie: admin, origin: TEST_ORIGIN }, payload: SET });
        return createTestUser();
    }
    const flowCookie = (setCookie: string | string[] | undefined) => String(setCookie).split(';')[0]!;
    afterEach(() => vi.unstubAllGlobals());

    it('sends the browser back with not_configured when the org has no app', async () => {
        const { cookie } = await createTestUser();
        const res = await app.inject({ method: 'GET', url: '/api/me/connections/github/start', headers: { cookie } });
        expect(res.statusCode).toBe(302);
        expect(res.headers['location']).toMatch(/&error=not_configured$/);
    });

    it('a completed callback connects the account, audits it and clears the flow cookie', async () => {
        const { cookie } = await setUp();
        const start = await app.inject({ method: 'GET', url: '/api/me/connections/github/start', headers: { cookie } });
        const state = new URL(String(start.headers['location'])).searchParams.get('state');
        vi.stubGlobal(
            'fetch',
            vi.fn(async (input: string | URL) =>
                String(input) === 'https://api.github.com/user'
                    ? Response.json({ id: 42, login: 'me-gh' })
                    : Response.json({ access_token: 'gho_x', scope: 'repo' }),
            ),
        );
        const res = await app.inject({
            method: 'GET',
            url: `/api/me/connections/github/callback?code=c0de&state=${state}`,
            headers: { cookie: `${cookie}; ${flowCookie(start.headers['set-cookie'])}` },
        });
        expect(res.headers['location']).toMatch(/&connected=github$/);
        expect(String(res.headers['set-cookie'])).toMatch(/Max-Age=0/i);
        const audit = await testDb.selectFrom('audit_log').select(['action']).where('action', '=', 'connection.add').orderBy('id').execute();
        expect(audit).toHaveLength(1);
        const list = (await app.inject({ method: 'GET', url: '/api/me/connections', headers: { cookie } })).json() as Array<{ provider: string; connected: boolean; account_name: string | null }>;
        expect(list.find((c) => c.provider === 'github')).toMatchObject({ connected: true, account_name: 'me-gh' });

        // Disconnecting forgets it, audits it, and a second disconnect finds nothing.
        vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 204 })));
        const del = () => app.inject({ method: 'DELETE', url: '/api/me/connections/github', headers: { cookie, origin: TEST_ORIGIN } });
        expect((await del()).statusCode).toBe(204);
        expect((await del()).statusCode).toBe(404);
        expect(await testDb.selectFrom('audit_log').select('action').where('action', '=', 'connection.remove').execute()).toHaveLength(1);
    });

    it('a callback with no flow cookie fails back to Settings without calling the provider', async () => {
        const { cookie } = await setUp();
        const fetchSpy = vi.fn();
        vi.stubGlobal('fetch', fetchSpy);
        const res = await app.inject({ method: 'GET', url: '/api/me/connections/github/callback?code=c&state=s', headers: { cookie } });
        expect(res.headers['location']).toMatch(/&error=oauth_failed$/);
        expect(String(res.headers['set-cookie'])).toMatch(/Max-Age=0/i);
        expect(fetchSpy).not.toHaveBeenCalled();
    });

    it('reads the org OAuth apps for an admin', async () => {
        const { cookie: admin } = await createTestUser({ org_role: 'admin' });
        const res = await app.inject({ method: 'GET', url: '/api/admin/oauth-apps', headers: { cookie: admin } });
        expect(res.statusCode).toBe(200);
        expect(res.json()).toMatchObject({ github_client_id: null, github_secret_set: false });
    });
});
