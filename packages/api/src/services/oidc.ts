import { createHmac, timingSafeEqual } from 'node:crypto';
import { sql } from 'kysely';
import * as client from 'openid-client';
import { db } from '../db/kysely-client.js';
import { appLog } from './app-log.js';
import { writeAudit } from './audit.js';
import { decrypt, deriveSubkey } from './crypto.js';
import { seatAvailable } from './license.js';
import { publicOrigin } from './principal.js';
import { createSession } from './sessions.js';
import { refreshStreamScopes } from './sse-streams.js';
import { teamsService } from './teams.js';
import { createUser, findUserByEmail, type UserRow } from './users.js';

// OIDC authorization code + PKCE via openid-client. The PKCE
// verifier, state and nonce ride in a short-lived signed HttpOnly cookie, so
// the server keeps no flow state and a restart mid-login only means retrying.

export const OIDC_FLOW_COOKIE = 'atlas_oidc';
const FLOW_TTL_S = 600;

/** A failure the login page has copy for (`/login?error=<code>`). */
export class OidcLoginError extends Error {
    constructor(public readonly code: 'domain_not_allowed' | 'deactivated' | 'no_seat' | 'oidc_failed', reason: string) {
        super(reason);
    }
}

interface IFlow {
    v: string;
    s: string;
    n: string;
    exp: number;
}

function callbackUrl(): string {
    return `${publicOrigin()}/api/auth/oidc/callback`;
}

function isLoopback(url: string): boolean {
    const host = new URL(url).hostname;
    return host === 'localhost' || host === '127.0.0.1' || host === '[::1]';
}

let cached: { key: string; config: client.Configuration } | null = null;

async function orgOidc() {
    return db
        .selectFrom('org_settings')
        .select([
            'oidc_issuer',
            'oidc_client_id',
            'oidc_client_secret_enc',
            'oidc_allowed_domains',
            'oidc_admin_group',
            'oidc_groups_scope',
            'oidc_groups_claim',
        ])
        .where('id', '=', 1)
        .executeTakeFirstOrThrow();
}

async function getOidcConfig(): Promise<client.Configuration> {
    const o = await orgOidc();
    if (!o.oidc_issuer || !o.oidc_client_id || !o.oidc_client_secret_enc) {
        throw new OidcLoginError('oidc_failed', 'single sign-on is not configured');
    }
    const key = `${o.oidc_issuer}|${o.oidc_client_id}|${o.oidc_client_secret_enc}`;
    if (cached?.key === key) return cached.config;
    // Plain http is allowed only for a loopback issuer (a local Keycloak, the
    // test issuer); anything reachable over a network must be https.
    const config = await client.discovery(
        new URL(o.oidc_issuer),
        o.oidc_client_id,
        decrypt(o.oidc_client_secret_enc),
        undefined,
        isLoopback(o.oidc_issuer) ? { execute: [client.allowInsecureRequests] } : undefined,
    );
    cached = { key, config };
    return config;
}

function signFlow(flow: IFlow): string {
    const payload = Buffer.from(JSON.stringify(flow)).toString('base64url');
    const mac = createHmac('sha256', deriveSubkey('oidc-flow')).update(payload).digest('base64url');
    return `${payload}.${mac}`;
}

function openFlow(value: string | null): IFlow | null {
    if (!value) return null;
    const [payload, mac] = value.split('.');
    if (!payload || !mac) return null;
    const expected = Buffer.from(createHmac('sha256', deriveSubkey('oidc-flow')).update(payload).digest('base64url'));
    if (expected.length !== Buffer.byteLength(mac) || !timingSafeEqual(expected, Buffer.from(mac))) return null;
    try {
        const flow = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as IFlow;
        return flow.exp > Date.now() ? flow : null;
    } catch {
        return null;
    }
}

function flowCookie(value: string): string {
    return `${OIDC_FLOW_COOKIE}=${value}; Path=/api/auth/oidc; HttpOnly; Secure; SameSite=Lax; Max-Age=${FLOW_TTL_S}`;
}

export function clearFlowCookie(): string {
    return `${OIDC_FLOW_COOKIE}=; Path=/api/auth/oidc; HttpOnly; Secure; SameSite=Lax; Max-Age=0`;
}

/** Where to send the browser, and the flow cookie to set on the way. */
export async function startOidcLogin(): Promise<{ redirect: string; cookie: string }> {
    const config = await getOidcConfig();
    const { oidc_groups_scope } = await orgOidc();
    const scope = [...new Set(['openid', 'email', 'profile', ...oidc_groups_scope.split(' ').filter(Boolean)])].join(' ');
    const flow: IFlow = {
        v: client.randomPKCECodeVerifier(),
        s: client.randomState(),
        n: client.randomNonce(),
        exp: Date.now() + FLOW_TTL_S * 1000,
    };
    const url = client.buildAuthorizationUrl(config, {
        redirect_uri: callbackUrl(),
        scope,
        code_challenge: await client.calculatePKCECodeChallenge(flow.v),
        code_challenge_method: 'S256',
        state: flow.s,
        nonce: flow.n,
    });
    return { redirect: url.href, cookie: flowCookie(signFlow(flow)) };
}

/**
 * Whether anything at sign-in reads a person's groups (the admin group, or a
 * team mapped to an IdP group). Only then is the userinfo fallback worth a
 * call that can fail the login.
 */
async function groupsUsed(adminGroup: string | null): Promise<boolean> {
    if (adminGroup) return true;
    return !!(await db.selectFrom('teams').select('id').where('idp_group', 'is not', null).limit(1).executeTakeFirst());
}

/**
 * The person's groups: the ID token's list under `claimName`, else (when
 * groups are used and the IdP has a userinfo endpoint) userinfo's list.
 * `null` means unknown, which is not the same as an empty list; so is a list
 * with anything but strings in it (an IdP sending group objects), which must
 * never be read as "in no group". A failing userinfo call, or one for another
 * subject, rejects.
 */
async function groupsOf(
    config: client.Configuration,
    tokens: { access_token: string },
    claims: client.IDToken,
    claimName: string,
    useUserinfo: boolean,
): Promise<string[] | null> {
    const list = (v: unknown) => (Array.isArray(v) && v.every((g) => typeof g === 'string') ? (v as string[]) : null);
    const fromToken = list(claims[claimName]);
    if (fromToken || !useUserinfo || !config.serverMetadata().userinfo_endpoint) return fromToken;
    return list((await client.fetchUserInfo(config, tokens.access_token, claims.sub))[claimName]);
}

/**
 * JIT provisioning: only for an IdP-verified email in an allowed
 * domain (an unverified one could claim the domain, or take over the
 * break-glass admin by linking); match by subject, else by email, else create. The admin group
 * and the IdP-mapped teams are re-evaluated on every login, except
 * break-glass accounts are left alone and unknown groups (`null`) change
 * neither the role nor any team.
 */
async function provision(
    claims: client.IDToken,
    groups: string[] | null,
    adminGroup: string | null,
    allowed: string[],
): Promise<{ user: UserRow; teamsChanged: boolean }> {
    const email = typeof claims['email'] === 'string' ? claims['email'].trim().toLowerCase() : '';
    const domain = email.split('@')[1] ?? '';
    if (!email || !allowed.map((d) => d.toLowerCase()).includes(domain)) {
        throw new OidcLoginError('domain_not_allowed', `email domain not allowed: ${domain || '(none)'}`);
    }
    // The allowed-domain rule is only as good as the email: an IdP that lets
    // users set their own (Keycloak profiles, social connections, multi-tenant
    // Entra) would otherwise let an outsider claim an allowed domain.
    if (claims['email_verified'] !== true) {
        throw new OidcLoginError('oidc_failed', 'the identity provider did not verify this email');
    }
    const isAdmin = !!adminGroup && (groups ?? []).includes(adminGroup);
    const name = typeof claims['name'] === 'string' && claims['name'].trim() ? claims['name'].trim() : email;

    let user = await db.selectFrom('users').selectAll().where('oidc_subject', '=', claims.sub).executeTakeFirst();
    if (!user) {
        const byEmail = await findUserByEmail(email);
        if (byEmail) {
            if (byEmail.status !== 'active') throw new OidcLoginError('deactivated', 'user is deactivated');
            if (byEmail.oidc_subject) throw new OidcLoginError('oidc_failed', 'account is linked to another identity');
            user = await db
                .updateTable('users')
                .set({ oidc_subject: claims.sub })
                .where('id', '=', byEmail.id)
                .returningAll()
                .executeTakeFirstOrThrow();
        } else {
            // A new person needs a free seat. The row lock on the
            // org singleton serialises concurrent first logins, so two cannot
            // both take the last seat.
            user = await db.transaction().execute(async (trx) => {
                await sql`SELECT id FROM org_settings WHERE id = 1 FOR UPDATE`.execute(trx);
                if (!(await seatAvailable(trx))) throw new OidcLoginError('no_seat', 'no seat available');
                return createUser({ email, display_name: name, org_role: isAdmin ? 'admin' : 'member', oidc_subject: claims.sub }, trx);
            });
        }
    }
    if (user.status !== 'active') throw new OidcLoginError('deactivated', 'user is deactivated');
    // With no admin group configured, Admin → Users decides the role; a
    // break-glass (password) account keeps whatever role it was given there.
    // Unknown groups (e.g. an Entra overage token) never demote anyone.
    const role = adminGroup && !user.password_hash && groups !== null ? (isAdmin ? 'admin' : 'member') : user.org_role;
    const { id, password_hash } = user;
    return db.transaction().execute(async (trx) => {
        const updated = await trx
            .updateTable('users')
            .set({ org_role: role, last_login_at: new Date().toISOString() })
            .where('id', '=', id)
            .returningAll()
            .executeTakeFirstOrThrow();
        const teamsChanged = groups !== null && !password_hash ? await teamsService.syncIdpTeams(id, groups, trx) : false;
        return { user: updated, teamsChanged };
    });
}

export async function finishOidcLogin(
    currentUrl: URL,
    flowValue: string | null,
    meta: { ip: string | null; user_agent: string | null },
): Promise<{ user: UserRow; session: { token: string; expires_at: Date } }> {
    const flow = openFlow(flowValue);
    if (!flow) throw new OidcLoginError('oidc_failed', 'missing or expired login flow');
    const config = await getOidcConfig();
    const o = await orgOidc();
    const useUserinfo = await groupsUsed(o.oidc_admin_group);
    let claims: client.IDToken | undefined;
    let groups: string[] | null = null;
    try {
        const tokens = await client.authorizationCodeGrant(config, currentUrl, {
            pkceCodeVerifier: flow.v,
            expectedState: flow.s,
            expectedNonce: flow.n,
            idTokenExpected: true,
        });
        claims = tokens.claims();
        if (claims) groups = await groupsOf(config, tokens, claims, o.oidc_groups_claim, useUserinfo);
    } catch (err) {
        throw new OidcLoginError('oidc_failed', err instanceof Error ? err.message : String(err));
    }
    if (!claims) throw new OidcLoginError('oidc_failed', 'no ID token');
    const { user, teamsChanged } = await provision(claims, groups, o.oidc_admin_group, o.oidc_allowed_domains);
    if (teamsChanged) await refreshStreamScopes(user.id);
    if (groups === null && useUserinfo) {
        appLog().warn(
            `[oidc] groups unknown for user ${user.id}: no "${o.oidc_groups_claim}" list in the ID token or userinfo; role and team memberships left as they are`,
        );
    }
    await writeAudit({ user_id: user.id, action: 'auth.login', detail: { method: 'oidc' }, ip: meta.ip });
    return { user, session: await createSession(user.id, meta) };
}

/** Forget the discovered config (call after the SSO settings change). */
export function resetOidcCache(): void {
    cached = null;
}
