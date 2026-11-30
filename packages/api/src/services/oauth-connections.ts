import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { z } from 'zod';
import type { IOAuthApps, IUserConnection, OAuthProvider, UpdateOAuthAppsSchema } from '@atlas/shared';
import { db } from '../db/kysely-client.js';
import { ApiError } from '../utils/errors.js';
import { withAdvisoryLock } from './cluster-lock.js';
import { decrypt, deriveSubkey, encrypt } from './crypto.js';
import { publicOrigin } from './principal.js';

// OAuth connections (ADR 0057): a person's own Atlassian (3LO), GitHub
// (OAuth App), Azure DevOps (Entra ID), Linear and Asana grants. Authorization code + PKCE; as in services/oidc.ts the
// verifier and state ride in a short-lived signed HttpOnly cookie, so the
// server keeps no flow state. Tokens are sealed at rest. Atlassian access
// tokens last an hour and every refresh rotates the refresh token (Entra,
// Linear and Asana rotate too, or keep the old one: both are handled).

export const OAUTH_FLOW_COOKIE = 'atlas_oauth';
const FLOW_TTL_S = 600;
const FLOW_PATH = '/api/me/connections';
// Refresh a little early so a token never expires mid-request.
const REFRESH_SKEW_MS = 60_000;

export const OAUTH_PROVIDERS: readonly OAuthProvider[] = ['atlassian', 'github', 'azure_devops', 'linear', 'asana'];

interface IClient {
    id: string;
    secret: string;
    /** Azure DevOps only: the Entra tenant, null for any work or school account. */
    tenant: string | null;
}

interface IWho {
    account_id: string | null;
    account_name: string | null;
    meta: IMeta;
}

interface ISpec {
    label: string;
    /** `{tenant}` becomes the Azure app's tenant, or `organizations`. */
    authorize: string;
    token: string;
    scope: string;
    extra: Record<string, string>;
    /** Entra, Linear and Asana take only form-encoded token requests; Atlassian and GitHub keep JSON. */
    form: boolean;
    /** Entra wants the scope again on the code exchange and every refresh. */
    scopeOnToken: boolean;
    /** The account the token belongs to, and (Atlassian) the site its Jira calls go to. */
    who: (token: string, site: string | null) => Promise<IWho>;
    /** Best-effort revoke at the provider; absent when it has no API for it. */
    revoke?: (client: IClient, row: { access_token: string; refresh_token: string | null }) => Promise<boolean>;
}

const SPEC: Record<OAuthProvider, ISpec> = {
    atlassian: {
        label: 'Atlassian',
        authorize: 'https://auth.atlassian.com/authorize',
        token: 'https://auth.atlassian.com/oauth/token',
        scope: 'read:jira-work write:jira-work read:jira-user offline_access',
        extra: { audience: 'api.atlassian.com', prompt: 'consent' },
        form: false,
        scopeOnToken: false,
        who: atlassianWho,
    },
    github: {
        label: 'GitHub',
        authorize: 'https://github.com/login/oauth/authorize',
        token: 'https://github.com/login/oauth/access_token',
        scope: 'repo read:user',
        extra: {},
        form: false,
        scopeOnToken: false,
        who: async (token) => {
            const me = await getJson<{ id?: number; login?: string; name?: string | null }>('https://api.github.com/user', token);
            return { account_id: me.id != null ? String(me.id) : null, account_name: me.login ?? me.name ?? null, meta: {} };
        },
        revoke: (client, row) => revokeGithubGrant(client, row.access_token),
    },
    azure_devops: {
        label: 'Azure DevOps',
        authorize: 'https://login.microsoftonline.com/{tenant}/oauth2/v2.0/authorize',
        token: 'https://login.microsoftonline.com/{tenant}/oauth2/v2.0/token',
        // The Azure DevOps resource; offline_access is what brings a refresh token.
        scope: '499b84ac-1321-427f-aa17-267ca6975798/user_impersonation offline_access',
        extra: {},
        form: true,
        scopeOnToken: true,
        who: async (token) => {
            const me = await getJson<{ id?: string; publicAlias?: string; displayName?: string; emailAddress?: string }>(
                'https://app.vssps.visualstudio.com/_apis/profile/profiles/me?api-version=7.1',
                token,
            );
            return { account_id: me.publicAlias ?? me.id ?? null, account_name: me.displayName ?? me.emailAddress ?? null, meta: {} };
        },
        // ponytail: no revoke; Entra grants are removed at myapps.microsoft.com.
    },
    linear: {
        label: 'Linear',
        authorize: 'https://linear.app/oauth/authorize',
        token: 'https://api.linear.app/oauth/token',
        scope: 'read,write',
        extra: { actor: 'user' },
        form: true,
        scopeOnToken: false,
        who: async (token) => {
            const res = await upstream('https://api.linear.app/graphql', {
                method: 'POST',
                headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json' },
                body: JSON.stringify({ query: '{ viewer { id name email } }' }),
            });
            const me = ((await res.json()) as { data?: { viewer?: { id?: string; name?: string; email?: string } } }).data?.viewer;
            return { account_id: me?.id ?? null, account_name: me?.name ?? me?.email ?? null, meta: {} };
        },
        revoke: async (_client, row) =>
            formOk('https://api.linear.app/oauth/revoke', { token: row.access_token }, { Authorization: `Bearer ${row.access_token}` }),
    },
    asana: {
        label: 'Asana',
        authorize: 'https://app.asana.com/-/oauth_authorize',
        token: 'https://app.asana.com/-/oauth_token',
        // Granular scopes: `default` only works for apps registered with Full permissions. The writes are a
        // personal source's milestone comments (stories:write) and completing the task at done (tasks:write).
        scope: 'users:read workspaces:read projects:read tasks:read tasks:write stories:write',
        extra: {},
        form: true,
        scopeOnToken: false,
        who: async (token) => {
            const me = await getJson<{ data?: { gid?: string; name?: string; email?: string } }>(
                'https://app.asana.com/api/1.0/users/me?opt_fields=name,email',
                token,
            );
            return { account_id: me.data?.gid ?? null, account_name: me.data?.name ?? me.data?.email ?? null, meta: {} };
        },
        // Asana revokes by refresh token only.
        revoke: async (client, row) =>
            row.refresh_token
                ? formOk('https://app.asana.com/-/oauth_revoke', { client_id: client.id, client_secret: client.secret, token: row.refresh_token })
                : false,
    },
};

const endpoint = (url: string, client: IClient) => url.replace('{tenant}', encodeURIComponent(client.tenant ?? 'organizations'));

export const ATLASSIAN_API = 'https://api.atlassian.com';

interface IFlow {
    /** PKCE verifier. */
    v: string;
    /** state. */
    s: string;
    p: OAuthProvider;
    /** The user who started it: a callback for anyone else is refused. */
    u: string;
    /** Atlassian: the cloud id to pick when the grant reaches several sites. */
    site: string | null;
    exp: number;
}

interface ITokens {
    access_token: string;
    refresh_token?: string;
    expires_in?: number;
    scope?: string;
}

interface IAtlassianSite {
    id: string;
    url: string;
    name: string;
}

interface IMeta {
    cloud_id?: string;
    site_url?: string;
    sites?: IAtlassianSite[];
}

export function isOAuthProvider(p: string): p is OAuthProvider {
    return (OAUTH_PROVIDERS as readonly string[]).includes(p);
}

export function callbackUrl(provider: OAuthProvider): string {
    return `${publicOrigin()}${FLOW_PATH}/${provider}/callback`;
}

const b64url = (b: Buffer) => b.toString('base64url');
const sign = (payload: string) => createHmac('sha256', deriveSubkey('oauth-connect-flow')).update(payload).digest('base64url');

function signFlow(flow: IFlow): string {
    const payload = b64url(Buffer.from(JSON.stringify(flow)));
    return `${payload}.${sign(payload)}`;
}

export function openFlow(value: string | null): IFlow | null {
    if (!value) return null;
    const [payload, mac] = value.split('.');
    if (!payload || !mac) return null;
    const expected = Buffer.from(sign(payload));
    if (expected.length !== Buffer.byteLength(mac) || !timingSafeEqual(expected, Buffer.from(mac))) return null;
    try {
        const flow = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as IFlow;
        return flow.exp > Date.now() ? flow : null;
    } catch {
        return null;
    }
}

export function flowCookie(value: string): string {
    return `${OAUTH_FLOW_COOKIE}=${value}; Path=${FLOW_PATH}; HttpOnly; Secure; SameSite=Lax; Max-Age=${FLOW_TTL_S}`;
}

export function clearFlowCookie(): string {
    return `${OAUTH_FLOW_COOKIE}=; Path=${FLOW_PATH}; HttpOnly; Secure; SameSite=Lax; Max-Age=0`;
}

// ── The org's OAuth apps ────────────────────────────────────────────────────

async function appsRow() {
    return db.selectFrom('org_settings').selectAll().where('id', '=', 1).executeTakeFirstOrThrow();
}

type AppsRow = Awaited<ReturnType<typeof appsRow>>;

const appOf = (r: AppsRow, p: OAuthProvider) => ({
    id: r[`oauth_${p}_client_id` as const],
    secret: r[`oauth_${p}_secret_enc` as const],
});

async function clientOf(provider: OAuthProvider): Promise<IClient | null> {
    const r = await appsRow();
    const { id, secret } = appOf(r, provider);
    return id && secret ? { id, secret: decrypt(secret), tenant: provider === 'azure_devops' ? r.oauth_azure_devops_tenant : null } : null;
}

async function requireClient(provider: OAuthProvider) {
    const c = await clientOf(provider);
    if (!c) throw new ApiError('conflict', `An org admin has not set up the ${label(provider)} OAuth app (Admin → OAuth apps)`, 409);
    return c;
}

const label = (p: OAuthProvider) => SPEC[p].label;

export async function getOAuthApps(): Promise<IOAuthApps> {
    const r = await appsRow();
    const out: Record<string, string | boolean | null> = { azure_devops_tenant: r.oauth_azure_devops_tenant };
    for (const p of OAUTH_PROVIDERS) {
        const app = appOf(r, p);
        out[`${p}_client_id`] = app.id;
        out[`${p}_secret_set`] = !!app.secret;
        out[`${p}_callback_url`] = callbackUrl(p);
    }
    return out as unknown as IOAuthApps;
}

export async function updateOAuthApps(patch: z.infer<typeof UpdateOAuthAppsSchema>): Promise<IOAuthApps> {
    const set: Record<string, string | null> = {};
    for (const p of OAUTH_PROVIDERS) {
        const id = patch[`${p}_client_id`];
        const secret = patch[`${p}_secret`];
        if (id !== undefined) set[`oauth_${p}_client_id`] = id;
        // Forgetting the app forgets its secret: it belonged to that client id.
        if (id === null) set[`oauth_${p}_secret_enc`] = null;
        else if (secret !== undefined) set[`oauth_${p}_secret_enc`] = encrypt(secret);
    }
    if (patch.azure_devops_client_id === null) set['oauth_azure_devops_tenant'] = null;
    else if (patch.azure_devops_tenant !== undefined) set['oauth_azure_devops_tenant'] = patch.azure_devops_tenant;
    if (Object.keys(set).length > 0) await db.updateTable('org_settings').set(set).where('id', '=', 1).execute();
    return getOAuthApps();
}

// ── The flow ────────────────────────────────────────────────────────────────

/** Where to send the browser, and the flow cookie to set on the way. */
export async function startConnection(
    userId: string,
    provider: OAuthProvider,
    site: string | null = null,
): Promise<{ redirect: string; cookie: string }> {
    const client = await requireClient(provider);
    const spec = SPEC[provider];
    const flow: IFlow = {
        v: b64url(randomBytes(32)),
        s: b64url(randomBytes(16)),
        p: provider,
        u: userId,
        site,
        exp: Date.now() + FLOW_TTL_S * 1000,
    };
    const url = new URL(endpoint(spec.authorize, client));
    const q = {
        ...spec.extra,
        client_id: client.id,
        redirect_uri: callbackUrl(provider),
        scope: spec.scope,
        response_type: 'code',
        state: flow.s,
        code_challenge: b64url(createHash('sha256').update(flow.v).digest()),
        code_challenge_method: 'S256',
    };
    for (const [k, v] of Object.entries(q)) url.searchParams.set(k, v);
    return { redirect: url.href, cookie: flowCookie(signFlow(flow)) };
}

async function upstream(url: string, init: RequestInit): Promise<Response> {
    let res: Response;
    try {
        res = await fetch(url, { ...init, signal: AbortSignal.timeout(15_000) });
    } catch (err) {
        throw new ApiError('upstream_unavailable', `${new URL(url).host} is unreachable: ${String(err)}`, 502);
    }
    if (!res.ok) throw new ApiError('upstream_unavailable', `${new URL(url).host} answered ${res.status}`, 502);
    return res;
}

async function postToken(provider: OAuthProvider, client: IClient, body: Record<string, string>): Promise<ITokens> {
    const spec = SPEC[provider];
    const fields = { client_id: client.id, client_secret: client.secret, ...body, ...(spec.scopeOnToken ? { scope: spec.scope } : {}) };
    let res: Response;
    try {
        res = await fetch(endpoint(spec.token, client), {
            method: 'POST',
            headers: {
                'Content-Type': spec.form ? 'application/x-www-form-urlencoded' : 'application/json',
                Accept: 'application/json',
            },
            body: spec.form ? new URLSearchParams(fields).toString() : JSON.stringify(fields),
            signal: AbortSignal.timeout(15_000),
        });
    } catch (err) {
        throw new ApiError('upstream_unavailable', `${label(provider)} is unreachable: ${String(err)}`, 502);
    }
    // GitHub answers a bad code with 200 and an `error` field.
    const json = (await res.json().catch(() => ({}))) as Partial<ITokens> & { error?: string; error_description?: string };
    if (!res.ok || json.error || !json.access_token) {
        throw new ApiError(
            'credentials_invalid',
            `${label(provider)} refused the grant: ${json.error_description ?? json.error ?? res.status}. Reconnect in Settings → Connections`,
            400,
        );
    }
    return json as ITokens;
}

async function getJson<T>(url: string, token: string): Promise<T> {
    const res = await upstream(url, { headers: { Authorization: `Bearer ${token}`, Accept: 'application/json', 'User-Agent': 'atlas' } });
    return (await res.json()) as T;
}

async function formOk(url: string, fields: Record<string, string>, headers: Record<string, string> = {}): Promise<boolean> {
    try {
        const res = await fetch(url, {
            method: 'POST',
            headers: { ...headers, 'Content-Type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams(fields).toString(),
            signal: AbortSignal.timeout(10_000),
        });
        return res.ok;
    } catch {
        return false;
    }
}

async function atlassianWho(token: string, site: string | null): Promise<IWho> {
    const sites = (await getJson<{ id: string; url: string; name: string; scopes?: string[] }[]>(
        `${ATLASSIAN_API}/oauth/token/accessible-resources`,
        token,
    )).map(({ id, url, name }) => ({ id, url: url.replace(/\/+$/, ''), name }));
    // ponytail: first site unless the user picked one; a per-project site choice if several sites matter.
    const chosen = sites.find((s) => s.id === site) ?? sites[0];
    if (!chosen) throw new ApiError('validation_error', 'This Atlassian account reaches no Jira site', 400);
    const me = await getJson<{ accountId?: string; displayName?: string }>(
        `${ATLASSIAN_API}/ex/jira/${chosen.id}/rest/api/3/myself`,
        token,
    );
    return {
        account_id: me.accountId ?? null,
        account_name: me.displayName ?? null,
        meta: { cloud_id: chosen.id, site_url: chosen.url, sites },
    };
}

const expiresAt = (t: ITokens) => (t.expires_in ? new Date(Date.now() + t.expires_in * 1000).toISOString() : null);

/**
 * The provider sent the browser back with `code` + `state`. The flow cookie
 * must be ours, unexpired, for this provider and this signed-in user, with a
 * matching state; then the code is exchanged (with the PKCE verifier) and
 * the grant stored sealed.
 */
export async function finishConnection(
    userId: string,
    provider: OAuthProvider,
    query: { code?: string | undefined; state?: string | undefined; error?: string | undefined },
    flowValue: string | null,
): Promise<void> {
    const flow = openFlow(flowValue);
    if (!flow || flow.p !== provider || flow.u !== userId) {
        throw new ApiError('validation_error', 'Missing or expired connection flow; start again', 400);
    }
    const state = Buffer.from(query.state ?? '');
    const expected = Buffer.from(flow.s);
    if (state.length !== expected.length || !timingSafeEqual(state, expected)) {
        throw new ApiError('validation_error', 'State mismatch; start again', 400);
    }
    if (query.error || !query.code) throw new ApiError('validation_error', `${label(provider)} did not grant access`, 400);
    const client = await requireClient(provider);
    const tokens = await postToken(provider, client, {
        grant_type: 'authorization_code',
        code: query.code,
        redirect_uri: callbackUrl(provider),
        code_verifier: flow.v,
    });
    const who = await SPEC[provider].who(tokens.access_token, flow.site);
    const row = {
        access_token_enc: encrypt(tokens.access_token),
        refresh_token_enc: tokens.refresh_token ? encrypt(tokens.refresh_token) : null,
        expires_at: expiresAt(tokens),
        account_id: who.account_id,
        account_name: who.account_name,
        scopes: tokens.scope ?? SPEC[provider].scope,
        meta: JSON.stringify(who.meta),
    };
    await db
        .insertInto('user_connections')
        .values({ user_id: userId, provider, ...row })
        .onConflict((oc) => oc.columns(['user_id', 'provider']).doUpdateSet({ ...row, created_at: new Date().toISOString() }))
        .execute();
}

// ── Using a connection ──────────────────────────────────────────────────────

async function connectionRow(userId: string, provider: OAuthProvider) {
    return db
        .selectFrom('user_connections')
        .selectAll()
        .where('user_id', '=', userId)
        .where('provider', '=', provider)
        .executeTakeFirst();
}

/**
 * A live access token, or null when the user has no such connection; for any
 * provider (`accessToken(userId, 'linear')`). An expiring token is refreshed under a cluster lock: the refresh
 * rotates the refresh token, so two replicas refreshing at once would leave
 * one holding a dead token.
 */
export async function accessToken(userId: string, provider: OAuthProvider): Promise<string | null> {
    const fresh = (r: { expires_at: string | Date | null }) =>
        r.expires_at === null || new Date(r.expires_at).getTime() - REFRESH_SKEW_MS > Date.now();
    const first = await connectionRow(userId, provider);
    if (!first) return null;
    if (fresh(first) || !first.refresh_token_enc) return decrypt(first.access_token_enc);
    return withAdvisoryLock(`atlas:oauth:${userId}:${provider}`, async () => {
        // Another holder may have refreshed while this one waited.
        const row = await connectionRow(userId, provider);
        if (!row) return null;
        if (fresh(row) || !row.refresh_token_enc) return decrypt(row.access_token_enc);
        const client = await requireClient(provider);
        const tokens = await postToken(provider, client, {
            grant_type: 'refresh_token',
            refresh_token: decrypt(row.refresh_token_enc),
        });
        await db
            .updateTable('user_connections')
            .set({
                access_token_enc: encrypt(tokens.access_token),
                // Rotation: the old refresh token is now dead; keep it only if none came back.
                refresh_token_enc: tokens.refresh_token ? encrypt(tokens.refresh_token) : row.refresh_token_enc,
                expires_at: expiresAt(tokens),
            })
            .where('user_id', '=', userId)
            .where('provider', '=', provider)
            .execute();
        return tokens.access_token;
    });
}

/** The Jira base URLs and token of a user's Atlassian connection, or null when there is none. */
export async function atlassianJira(userId: string): Promise<{ api_base: string; site_url: string; token: string } | null> {
    const row = await connectionRow(userId, 'atlassian');
    const meta = (row?.meta ?? {}) as IMeta;
    if (!row || !meta.cloud_id || !meta.site_url) return null;
    const token = await accessToken(userId, 'atlassian');
    return token ? { api_base: `${ATLASSIAN_API}/ex/jira/${meta.cloud_id}`, site_url: meta.site_url, token } : null;
}

/**
 * The connected account's id at the provider (Atlassian accountId, GitHub id,
 * Azure DevOps publicAlias, Linear user id, Asana gid) and display name, or
 * null when not connected. Filters like "assigned to me" key on account_id.
 */
export async function connectedAccount(
    userId: string,
    provider: OAuthProvider,
): Promise<{ account_id: string | null; account_name: string | null } | null> {
    const row = await connectionRow(userId, provider);
    return row ? { account_id: row.account_id, account_name: row.account_name } : null;
}

export async function hasConnection(userId: string, provider: OAuthProvider): Promise<boolean> {
    return !!(await connectionRow(userId, provider));
}

export async function listConnections(userId: string): Promise<IUserConnection[]> {
    const [rows, apps] = await Promise.all([
        db.selectFrom('user_connections').selectAll().where('user_id', '=', userId).execute(),
        appsRow(),
    ]);
    return OAUTH_PROVIDERS.map((provider) => {
        const r = rows.find((x) => x.provider === provider);
        const meta = (r?.meta ?? {}) as IMeta;
        return {
            provider,
            configured: (({ id, secret }) => !!(id && secret))(appOf(apps, provider)),
            connected: !!r,
            account_id: r?.account_id ?? null,
            account_name: r?.account_name ?? null,
            scopes: r?.scopes ?? null,
            site_url: meta.site_url ?? null,
            sites: meta.sites ?? [],
            connected_at: r ? new Date(r.created_at).toISOString() : null,
        };
    });
}

/**
 * Forget a connection, and where the provider has an API for it (GitHub,
 * Linear, Asana) revoke the grant there too. Atlassian and Entra ID have none
 * for these apps; the user removes it in their account's connected apps.
 * Revoking is best effort: the local row goes either way.
 */
export async function disconnectConnection(userId: string, provider: OAuthProvider): Promise<{ removed: boolean; revoked: boolean }> {
    const row = await connectionRow(userId, provider);
    if (!row) return { removed: false, revoked: false };
    const revoke = SPEC[provider].revoke;
    const client = revoke ? await clientOf(provider) : null;
    const revoked =
        revoke && client
            ? await revoke(client, {
                  access_token: decrypt(row.access_token_enc),
                  refresh_token: row.refresh_token_enc ? decrypt(row.refresh_token_enc) : null,
              })
            : false;
    await db.deleteFrom('user_connections').where('user_id', '=', userId).where('provider', '=', provider).execute();
    return { removed: true, revoked };
}

async function revokeGithubGrant(client: IClient, token: string): Promise<boolean> {
    try {
        const res = await fetch(`https://api.github.com/applications/${encodeURIComponent(client.id)}/grant`, {
            method: 'DELETE',
            headers: {
                Authorization: `Basic ${Buffer.from(`${client.id}:${client.secret}`).toString('base64')}`,
                Accept: 'application/vnd.github+json',
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({ access_token: token }),
            signal: AbortSignal.timeout(10_000),
        });
        // 404: the grant is already gone, which is what we wanted.
        return res.status === 204 || res.status === 404;
    } catch {
        return false;
    }
}
