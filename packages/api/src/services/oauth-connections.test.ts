import { createHash } from 'node:crypto';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { closeTestDb, testDb, truncateAll } from '../../tests/_pg-db.js';
import { decrypt, encrypt } from './crypto.js';
import {
    OAUTH_FLOW_COOKIE,
    accessToken,
    atlassianJira,
    disconnectConnection,
    finishConnection,
    listConnections,
    openFlow,
    startConnection,
    updateOAuthApps,
} from './oauth-connections.js';

const ME = 'u-me';
let tokenCalls: Record<string, string>[];
let tokenAnswer: Record<string, unknown>;
let revokeCalls: Array<{ auth: string | null; body: unknown }>;
let revokeStatus: number;

const fakeFetch = vi.fn(async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
    if (url === 'https://auth.atlassian.com/oauth/token' || url === 'https://github.com/login/oauth/access_token') {
        tokenCalls.push(JSON.parse(String(init?.body)) as Record<string, string>);
        return json(tokenAnswer);
    }
    if (url === 'https://api.atlassian.com/oauth/token/accessible-resources') {
        return json([
            { id: 'cloud-1', url: 'https://one.atlassian.net/', name: 'One', scopes: [] },
            { id: 'cloud-2', url: 'https://two.atlassian.net', name: 'Two', scopes: [] },
        ]);
    }
    const me = /^https:\/\/api\.atlassian\.com\/ex\/jira\/([^/]+)\/rest\/api\/3\/myself$/.exec(url);
    if (me) return json({ accountId: `acc-${me[1]}`, displayName: 'Me Person' });
    if (url === 'https://api.github.com/user') return json({ id: 42, login: 'me-gh' });
    if (url === 'https://api.github.com/applications/gh-id/grant') {
        revokeCalls.push({ auth: new Headers(init?.headers).get('authorization'), body: JSON.parse(String(init?.body)) });
        return new Response(null, { status: revokeStatus });
    }
    return json({ error: `unexpected ${url}` }, 404);
});

/** Run the start leg and hand back what the provider would send the browser back with. */
async function begin(provider: 'atlassian' | 'github', site: string | null = null) {
    const { redirect, cookie } = await startConnection(ME, provider, site);
    const value = cookie.split(';')[0]!.slice(OAUTH_FLOW_COOKIE.length + 1);
    return { url: new URL(redirect), cookie: value, flow: openFlow(value)! };
}

beforeEach(async () => {
    await truncateAll();
    await testDb.insertInto('users').values({ id: ME, email: 'me@test.atlas', display_name: 'Me', org_role: 'member' }).execute();
    await updateOAuthApps({ atlassian_client_id: 'atl-id', atlassian_secret: 'atl-secret', github_client_id: 'gh-id', github_secret: 'gh-secret' });
    tokenCalls = [];
    revokeCalls = [];
    revokeStatus = 204;
    tokenAnswer = { access_token: 'at-1', refresh_token: 'rt-1', expires_in: 3600, scope: 'read:jira-work offline_access' };
    fakeFetch.mockClear();
    vi.stubGlobal('fetch', fakeFetch);
});

afterAll(async () => {
    vi.unstubAllGlobals();
    await closeTestDb();
});

describe('oauth connections: start', () => {
    it('sends the browser to Atlassian with state, an S256 PKCE challenge of the cookie verifier, and the scopes', async () => {
        const { url, flow } = await begin('atlassian');
        expect(url.origin + url.pathname).toBe('https://auth.atlassian.com/authorize');
        const q = Object.fromEntries(url.searchParams);
        expect(q).toMatchObject({
            client_id: 'atl-id',
            audience: 'api.atlassian.com',
            response_type: 'code',
            code_challenge_method: 'S256',
            scope: 'read:jira-work write:jira-work read:jira-user offline_access',
            state: flow.s,
        });
        expect(q['redirect_uri']).toMatch(/\/api\/me\/connections\/atlassian\/callback$/);
        expect(q['code_challenge']).toBe(createHash('sha256').update(flow.v).digest('base64url'));
        expect(flow).toMatchObject({ p: 'atlassian', u: ME });
    });

    it('refuses to start when the org has no app for the provider', async () => {
        await updateOAuthApps({ github_client_id: null });
        await expect(startConnection(ME, 'github')).rejects.toMatchObject({ kind: 'conflict' });
    });

    it('a tampered flow cookie does not open', async () => {
        const { cookie } = await begin('github');
        expect(openFlow(`${cookie}x`)).toBeNull();
        expect(openFlow(`e30.${cookie.split('.')[1]}`)).toBeNull();
    });
});

describe('oauth connections: callback', () => {
    it('exchanges the code with the PKCE verifier, seals the tokens and picks the first Atlassian site', async () => {
        const { cookie, flow } = await begin('atlassian');
        await finishConnection(ME, 'atlassian', { code: 'c0de', state: flow.s }, cookie);

        expect(tokenCalls).toEqual([
            expect.objectContaining({ grant_type: 'authorization_code', code: 'c0de', code_verifier: flow.v, client_secret: 'atl-secret' }),
        ]);
        const row = await testDb.selectFrom('user_connections').selectAll().executeTakeFirstOrThrow();
        expect(row.access_token_enc).not.toContain('at-1');
        expect(decrypt(row.access_token_enc)).toBe('at-1');
        expect(decrypt(row.refresh_token_enc!)).toBe('rt-1');
        const [atl, gh] = await listConnections(ME);
        expect(atl).toMatchObject({ connected: true, account_name: 'Me Person', site_url: 'https://one.atlassian.net', configured: true });
        expect(atl?.sites.map((s) => s.id)).toEqual(['cloud-1', 'cloud-2']);
        expect(gh).toMatchObject({ provider: 'github', connected: false, configured: true });
        expect(await atlassianJira(ME)).toEqual({
            api_base: 'https://api.atlassian.com/ex/jira/cloud-1',
            site_url: 'https://one.atlassian.net',
            token: 'at-1',
        });
    });

    it('picks the site named at start', async () => {
        const { cookie, flow } = await begin('atlassian', 'cloud-2');
        await finishConnection(ME, 'atlassian', { code: 'c', state: flow.s }, cookie);
        expect((await listConnections(ME))[0]?.site_url).toBe('https://two.atlassian.net');
    });

    it('refuses a wrong state, another user, another provider, or no cookie, without calling the provider', async () => {
        const { cookie, flow } = await begin('github');
        await expect(finishConnection(ME, 'github', { code: 'c', state: 'nope' }, cookie)).rejects.toThrow(/State mismatch/);
        await expect(finishConnection('someone-else', 'github', { code: 'c', state: flow.s }, cookie)).rejects.toThrow(/expired/);
        await expect(finishConnection(ME, 'atlassian', { code: 'c', state: flow.s }, cookie)).rejects.toThrow(/expired/);
        await expect(finishConnection(ME, 'github', { code: 'c', state: flow.s }, null)).rejects.toThrow(/expired/);
        expect(tokenCalls).toEqual([]);
    });

    it("GitHub's 200-with-error answer is a refused grant, and nothing is stored", async () => {
        tokenAnswer = { error: 'bad_verification_code', error_description: 'The code is incorrect' };
        const { cookie, flow } = await begin('github');
        await expect(finishConnection(ME, 'github', { code: 'c', state: flow.s }, cookie)).rejects.toMatchObject({
            kind: 'credentials_invalid',
        });
        expect(await testDb.selectFrom('user_connections').selectAll().execute()).toEqual([]);
    });
});

describe('oauth connections: access tokens', () => {
    async function stored(expiresAt: Date | null, refresh: string | null = 'rt-old') {
        await testDb
            .insertInto('user_connections')
            .values({
                user_id: ME,
                provider: 'atlassian',
                access_token_enc: encrypt('at-old'),
                refresh_token_enc: refresh ? encrypt(refresh) : null,
                expires_at: expiresAt?.toISOString() ?? null,
                meta: JSON.stringify({ cloud_id: 'cloud-1', site_url: 'https://one.atlassian.net' }),
            })
            .execute();
    }
    const row = () => testDb.selectFrom('user_connections').selectAll().executeTakeFirstOrThrow();

    it('a fresh token is returned as is', async () => {
        await stored(new Date(Date.now() + 3_600_000));
        expect(await accessToken(ME, 'atlassian')).toBe('at-old');
        expect(tokenCalls).toEqual([]);
    });

    it('an expiring token is refreshed and the rotated refresh token replaces the old one', async () => {
        await stored(new Date(Date.now() + 10_000));
        tokenAnswer = { access_token: 'at-new', refresh_token: 'rt-new', expires_in: 3600 };

        expect(await accessToken(ME, 'atlassian')).toBe('at-new');
        expect(tokenCalls).toEqual([expect.objectContaining({ grant_type: 'refresh_token', refresh_token: 'rt-old' })]);
        const r = await row();
        expect(decrypt(r.access_token_enc)).toBe('at-new');
        expect(decrypt(r.refresh_token_enc!)).toBe('rt-new');
        expect(new Date(r.expires_at!).getTime()).toBeGreaterThan(Date.now() + 3_000_000);

        // Now fresh: the next call uses it without another refresh.
        expect(await accessToken(ME, 'atlassian')).toBe('at-new');
        expect(tokenCalls).toHaveLength(1);
    });

    it('two refreshes at once spend the refresh token once', async () => {
        await stored(new Date(Date.now() - 1_000));
        tokenAnswer = { access_token: 'at-new', refresh_token: 'rt-new', expires_in: 3600 };
        expect(await Promise.all([accessToken(ME, 'atlassian'), accessToken(ME, 'atlassian')])).toEqual(['at-new', 'at-new']);
        expect(tokenCalls).toHaveLength(1);
    });

    it('keeps the old refresh token when the answer carries none', async () => {
        await stored(new Date(Date.now() - 1_000));
        tokenAnswer = { access_token: 'at-new', expires_in: 3600 };
        await accessToken(ME, 'atlassian');
        expect(decrypt((await row()).refresh_token_enc!)).toBe('rt-old');
    });

    it('a rejected refresh asks the user to reconnect', async () => {
        await stored(new Date(Date.now() - 1_000));
        tokenAnswer = { error: 'invalid_grant' };
        await expect(accessToken(ME, 'atlassian')).rejects.toThrow(/Reconnect in Settings → Connections/);
    });

    it('no connection is null', async () => {
        expect(await accessToken(ME, 'github')).toBeNull();
        expect(await atlassianJira(ME)).toBeNull();
    });
});

describe('oauth connections: disconnect', () => {
    async function connect(provider: 'atlassian' | 'github') {
        await testDb
            .insertInto('user_connections')
            .values({ user_id: ME, provider, access_token_enc: encrypt(`at-${provider}`), meta: JSON.stringify({}) })
            .execute();
    }
    const left = () => testDb.selectFrom('user_connections').select('provider').execute();

    it('GitHub: revokes the grant there with the app credentials, then forgets it here', async () => {
        await connect('github');
        expect(await disconnectConnection(ME, 'github')).toEqual({ removed: true, revoked: true });
        expect(revokeCalls).toEqual([
            { auth: `Basic ${Buffer.from('gh-id:gh-secret').toString('base64')}`, body: { access_token: 'at-github' } },
        ]);
        expect(await left()).toEqual([]);
    });

    it('GitHub refusing the revoke still forgets the connection here', async () => {
        await connect('github');
        revokeStatus = 500;
        expect(await disconnectConnection(ME, 'github')).toEqual({ removed: true, revoked: false });
        expect(await left()).toEqual([]);
    });

    it('Atlassian has no revoke API: only the local row goes', async () => {
        await connect('atlassian');
        expect(await disconnectConnection(ME, 'atlassian')).toEqual({ removed: true, revoked: false });
        expect(revokeCalls).toEqual([]);
    });

    it('nothing connected is not removed', async () => {
        expect(await disconnectConnection(ME, 'github')).toEqual({ removed: false, revoked: false });
    });
});
