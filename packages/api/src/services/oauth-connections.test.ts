// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { createHash } from 'node:crypto';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { OAuthProvider } from '@atlas/shared';
import { closeTestDb, testDb, truncateAll } from '../../tests/_pg-db.js';
import { decrypt, encrypt } from './crypto.js';
import {
    OAUTH_FLOW_COOKIE,
    accessToken,
    atlassianJira,
    connectedAccount,
    getOAuthApps,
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
let tokenRequests: Array<{ url: string; type: string | null }>;
let formRevokes: Array<{ url: string; body: Record<string, string> }>;

const TOKEN_URLS = [
    'https://auth.atlassian.com/oauth/token',
    'https://github.com/login/oauth/access_token',
    'https://login.microsoftonline.com/organizations/oauth2/v2.0/token',
    'https://login.microsoftonline.com/contoso.onmicrosoft.com/oauth2/v2.0/token',
    'https://api.linear.app/oauth/token',
    'https://app.asana.com/-/oauth_token',
];
const parseBody = (raw: string): Record<string, string> =>
    raw.startsWith('{') ? (JSON.parse(raw) as Record<string, string>) : Object.fromEntries(new URLSearchParams(raw));

const fakeFetch = vi.fn(async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
    if (TOKEN_URLS.includes(url)) {
        tokenCalls.push(parseBody(String(init?.body)));
        tokenRequests.push({ url, type: new Headers(init?.headers).get('content-type') });
        return json(tokenAnswer);
    }
    if (url === 'https://app.vssps.visualstudio.com/_apis/profile/profiles/me?api-version=7.1') {
        return json({ id: 'guid-1', publicAlias: 'alias-1', displayName: 'Azure Me', emailAddress: 'me@contoso.com' });
    }
    if (url === 'https://api.linear.app/graphql') {
        return json({ data: { viewer: { id: 'lin-1', name: 'Linear Me', email: 'me@lin.test' } } });
    }
    if (url === 'https://app.asana.com/api/1.0/users/me?opt_fields=name,email') {
        return json({ data: { gid: '12345', name: 'Asana Me', email: 'me@asana.test' } });
    }
    if (url === 'https://api.linear.app/oauth/revoke' || url === 'https://app.asana.com/-/oauth_revoke') {
        formRevokes.push({ url, body: parseBody(String(init?.body)) });
        return new Response(null, { status: 200 });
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
async function begin(provider: OAuthProvider, site: string | null = null) {
    const { redirect, cookie } = await startConnection(ME, provider, site);
    const value = cookie.split(';')[0]!.slice(OAUTH_FLOW_COOKIE.length + 1);
    return { url: new URL(redirect), cookie: value, flow: openFlow(value)! };
}

beforeEach(async () => {
    await truncateAll();
    await testDb.insertInto('users').values({ id: ME, email: 'me@test.atlas', display_name: 'Me', org_role: 'member' }).execute();
    await updateOAuthApps({
        atlassian_client_id: 'atl-id',
        atlassian_secret: 'atl-secret',
        github_client_id: 'gh-id',
        github_secret: 'gh-secret',
        azure_devops_client_id: 'az-id',
        azure_devops_secret: 'az-secret',
        linear_client_id: 'lin-id',
        linear_secret: 'lin-secret',
        asana_client_id: 'as-id',
        asana_secret: 'as-secret',
    });
    tokenCalls = [];
    tokenRequests = [];
    formRevokes = [];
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

describe('oauth connections: Azure DevOps, Linear and Asana', () => {
    it('sends each to its own authorize URL with its scopes; Azure defaults to the organizations tenant', async () => {
        const az = await begin('azure_devops');
        expect(az.url.origin + az.url.pathname).toBe('https://login.microsoftonline.com/organizations/oauth2/v2.0/authorize');
        expect(az.url.searchParams.get('scope')).toBe('499b84ac-1321-427f-aa17-267ca6975798/user_impersonation offline_access');
        expect(az.url.searchParams.get('code_challenge_method')).toBe('S256');

        const lin = await begin('linear');
        expect(lin.url.origin + lin.url.pathname).toBe('https://linear.app/oauth/authorize');
        expect(Object.fromEntries(lin.url.searchParams)).toMatchObject({ scope: 'read,write', actor: 'user', client_id: 'lin-id' });

        const as = await begin('asana');
        expect(as.url.origin + as.url.pathname).toBe('https://app.asana.com/-/oauth_authorize');
        expect(as.url.searchParams.get('redirect_uri')).toMatch(/\/api\/me\/connections\/asana\/callback$/);
        // Personal sources comment and complete tasks as the member.
        expect(as.url.searchParams.get('scope')).toBe('users:read workspaces:read projects:read tasks:read tasks:write stories:write');
    });

    it('Azure: a pinned tenant is used for authorize and token; the code exchange is form-encoded with the scope', async () => {
        await updateOAuthApps({ azure_devops_tenant: 'contoso.onmicrosoft.com' });
        const { url, cookie, flow } = await begin('azure_devops');
        expect(url.pathname).toBe('/contoso.onmicrosoft.com/oauth2/v2.0/authorize');
        await finishConnection(ME, 'azure_devops', { code: 'c', state: flow.s }, cookie);
        expect(tokenRequests).toEqual([
            { url: 'https://login.microsoftonline.com/contoso.onmicrosoft.com/oauth2/v2.0/token', type: 'application/x-www-form-urlencoded' },
        ]);
        expect(tokenCalls[0]).toMatchObject({
            grant_type: 'authorization_code',
            client_id: 'az-id',
            client_secret: 'az-secret',
            code_verifier: flow.v,
            scope: '499b84ac-1321-427f-aa17-267ca6975798/user_impersonation offline_access',
        });
        expect(await connectedAccount(ME, 'azure_devops')).toEqual({ account_id: 'alias-1', account_name: 'Azure Me' });
        expect((await getOAuthApps()).azure_devops_tenant).toBe('contoso.onmicrosoft.com');
    });

    it('Linear without a refresh token: stored, and the token is used as is', async () => {
        tokenAnswer = { access_token: 'lin-at', token_type: 'Bearer', scope: 'read write' };
        const { cookie, flow } = await begin('linear');
        await finishConnection(ME, 'linear', { code: 'c', state: flow.s }, cookie);
        expect(tokenRequests[0]).toEqual({ url: 'https://api.linear.app/oauth/token', type: 'application/x-www-form-urlencoded' });
        expect(tokenCalls[0]).not.toHaveProperty('scope');
        const row = await testDb.selectFrom('user_connections').selectAll().where('provider', '=', 'linear').executeTakeFirstOrThrow();
        expect(row.refresh_token_enc).toBeNull();
        expect(row.expires_at).toBeNull();
        expect(await accessToken(ME, 'linear')).toBe('lin-at');
        expect(await connectedAccount(ME, 'linear')).toEqual({ account_id: 'lin-1', account_name: 'Linear Me' });
        expect(tokenCalls).toHaveLength(1);
    });

    it('Asana: stores the gid as the account id and refreshes form-encoded when expiring', async () => {
        tokenAnswer = { access_token: 'as-at', refresh_token: 'as-rt', expires_in: 1 };
        const { cookie, flow } = await begin('asana');
        await finishConnection(ME, 'asana', { code: 'c', state: flow.s }, cookie);
        expect(await connectedAccount(ME, 'asana')).toEqual({ account_id: '12345', account_name: 'Asana Me' });
        tokenAnswer = { access_token: 'as-at-2', expires_in: 3600 };
        expect(await accessToken(ME, 'asana')).toBe('as-at-2');
        expect(tokenCalls[1]).toMatchObject({ grant_type: 'refresh_token', refresh_token: 'as-rt', client_secret: 'as-secret' });
        expect(tokenRequests[1]?.type).toBe('application/x-www-form-urlencoded');
    });

    it('lists all five providers, configured from their own app columns', async () => {
        await updateOAuthApps({ linear_client_id: null });
        const list = await listConnections(ME);
        expect(list.map((c) => [c.provider, c.configured])).toEqual([
            ['atlassian', true],
            ['github', true],
            ['azure_devops', true],
            ['linear', false],
            ['asana', true],
        ]);
        const apps = await getOAuthApps();
        expect(apps).toMatchObject({ linear_client_id: null, linear_secret_set: false, asana_secret_set: true });
        expect(apps.azure_devops_callback_url).toMatch(/\/api\/me\/connections\/azure_devops\/callback$/);
    });

    it('forgetting the Azure app forgets its tenant too', async () => {
        await updateOAuthApps({ azure_devops_tenant: 'contoso.onmicrosoft.com' });
        await updateOAuthApps({ azure_devops_client_id: null });
        expect(await getOAuthApps()).toMatchObject({ azure_devops_client_id: null, azure_devops_secret_set: false, azure_devops_tenant: null });
    });

    it('disconnect revokes at Linear (access token) and Asana (refresh token); Azure only forgets', async () => {
        for (const provider of ['linear', 'asana', 'azure_devops'] as const) {
            await testDb
                .insertInto('user_connections')
                .values({
                    user_id: ME,
                    provider,
                    access_token_enc: encrypt(`at-${provider}`),
                    refresh_token_enc: encrypt(`rt-${provider}`),
                    meta: JSON.stringify({}),
                })
                .execute();
        }
        expect(await disconnectConnection(ME, 'linear')).toEqual({ removed: true, revoked: true });
        expect(await disconnectConnection(ME, 'asana')).toEqual({ removed: true, revoked: true });
        expect(await disconnectConnection(ME, 'azure_devops')).toEqual({ removed: true, revoked: false });
        expect(formRevokes).toEqual([
            { url: 'https://api.linear.app/oauth/revoke', body: { token: 'at-linear' } },
            { url: 'https://app.asana.com/-/oauth_revoke', body: { client_id: 'as-id', client_secret: 'as-secret', token: 'rt-asana' } },
        ]);
        expect(await connectedAccount(ME, 'linear')).toBeNull();
    });
});

describe('oauth connections: thin or failed answers from the provider', () => {
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
    const finish = async (provider: OAuthProvider, site: string | null = null) => {
        const { cookie, flow } = await begin(provider, site);
        await finishConnection(ME, provider, { code: 'c', state: flow.s }, cookie);
        return (await listConnections(ME)).find((c) => c.provider === provider);
    };
    /** Answer `url` with `body` and leave every other call to the shared fake. */
    const shared = fakeFetch.getMockImplementation()!;
    const answer = (url: string, res: () => Response | Promise<Response>) => {
        fakeFetch.mockImplementation(async (input, init) => (String(input) === url ? res() : shared(input, init)));
    };
    afterEach(() => fakeFetch.mockImplementation(shared));

    it.each([
        ['github', 'https://api.github.com/user', { name: 'Only Name' }, { account_id: null, account_name: 'Only Name' }],
        ['github', 'https://api.github.com/user', {}, { account_id: null, account_name: null }],
        ['azure_devops', 'https://app.vssps.visualstudio.com/_apis/profile/profiles/me?api-version=7.1', { id: 'guid', emailAddress: 'a@b.test' }, { account_id: 'guid', account_name: 'a@b.test' }],
        ['azure_devops', 'https://app.vssps.visualstudio.com/_apis/profile/profiles/me?api-version=7.1', {}, { account_id: null, account_name: null }],
        ['linear', 'https://api.linear.app/graphql', { data: { viewer: { id: 'l', email: 'l@x.test' } } }, { account_id: 'l', account_name: 'l@x.test' }],
        ['linear', 'https://api.linear.app/graphql', {}, { account_id: null, account_name: null }],
        ['asana', 'https://app.asana.com/api/1.0/users/me?opt_fields=name,email', { data: { gid: 'g', email: 'g@x.test' } }, { account_id: 'g', account_name: 'g@x.test' }],
        ['asana', 'https://app.asana.com/api/1.0/users/me?opt_fields=name,email', {}, { account_id: null, account_name: null }],
    ] as const)('%s: an account with fewer fields is stored with what it has (%#)', async (provider, url, body, want) => {
        const answerOnce = vi.fn(() => json(body));
        answer(url, answerOnce);
        await finish(provider);
        expect(answerOnce).toHaveBeenCalled();
        expect(await connectedAccount(ME, provider)).toEqual(want);
    });

    it('Atlassian: an account with no id or name is stored as such', async () => {
        answer('https://api.atlassian.com/ex/jira/cloud-1/rest/api/3/myself', () => json({}));
        expect(await finish('atlassian')).toMatchObject({ connected: true, account_id: null, account_name: null });
    });

    it('Atlassian: an account that reaches no Jira site is refused', async () => {
        answer('https://api.atlassian.com/oauth/token/accessible-resources', () => json([]));
        await expect(finish('atlassian')).rejects.toMatchObject({ kind: 'validation_error', message: 'This Atlassian account reaches no Jira site' });
    });

    it('a profile call that fails or cannot connect is an upstream error', async () => {
        answer('https://api.github.com/user', () => json({}, 503));
        await expect(finish('github')).rejects.toMatchObject({ kind: 'upstream_unavailable', message: 'api.github.com answered 503' });
        answer('https://api.github.com/user', () => Promise.reject(new Error('ECONNRESET')));
        await expect(finish('github')).rejects.toMatchObject({ kind: 'upstream_unavailable', message: 'api.github.com is unreachable: Error: ECONNRESET' });
    });

    it('a token endpoint that cannot connect, or answers non-JSON, is said so', async () => {
        answer('https://github.com/login/oauth/access_token', () => Promise.reject(new Error('ETIMEDOUT')));
        await expect(finish('github')).rejects.toMatchObject({ kind: 'upstream_unavailable', message: 'GitHub is unreachable: Error: ETIMEDOUT' });
        answer('https://github.com/login/oauth/access_token', () => new Response('<html>', { status: 500 }));
        await expect(finish('github')).rejects.toMatchObject({ message: 'GitHub refused the grant: 500. Reconnect in Settings → Connections' });
        answer('https://github.com/login/oauth/access_token', () => json({ error: 'access_denied' }));
        await expect(finish('github')).rejects.toMatchObject({ message: 'GitHub refused the grant: access_denied. Reconnect in Settings → Connections' });
    });

    it('a callback with an error or without a code or state is refused before any token call', async () => {
        const { cookie, flow } = await begin('github');
        await expect(finishConnection(ME, 'github', { error: 'access_denied', state: flow.s }, cookie)).rejects.toMatchObject({ message: 'GitHub did not grant access' });
        await expect(finishConnection(ME, 'github', { state: flow.s }, cookie)).rejects.toMatchObject({ message: 'GitHub did not grant access' });
        await expect(finishConnection(ME, 'github', { code: 'c' }, cookie)).rejects.toMatchObject({ message: 'State mismatch; start again' });
        expect(tokenCalls).toEqual([]);
    });

    it('a flow cookie without a signature, or past its time, does not open', async () => {
        const { cookie } = await begin('github');
        expect(openFlow(cookie.split('.')[0]!)).toBeNull();
        vi.useFakeTimers({ now: Date.now() + 60 * 60 * 1000, toFake: ['Date'] });
        try {
            expect(openFlow(cookie)).toBeNull();
        } finally {
            vi.useRealTimers();
        }
    });

    it('a GitHub revoke that cannot connect still forgets the connection here', async () => {
        await finish('github');
        answer('https://api.github.com/applications/gh-id/grant', () => Promise.reject(new Error('down')));
        expect(await disconnectConnection(ME, 'github')).toEqual({ removed: true, revoked: false });
    });

    it('Asana without a refresh token is only forgotten; a revoke that cannot connect is not revoked', async () => {
        tokenAnswer = { access_token: 'at-asana' };
        await finish('asana');
        expect(await disconnectConnection(ME, 'asana')).toEqual({ removed: true, revoked: false });
        tokenAnswer = { access_token: 'at-asana', refresh_token: 'rt-asana' };
        await finish('asana');
        answer('https://app.asana.com/-/oauth_revoke', () => Promise.reject(new Error('down')));
        expect(await disconnectConnection(ME, 'asana')).toEqual({ removed: true, revoked: false });
        expect(formRevokes).toEqual([]);
    });
});
