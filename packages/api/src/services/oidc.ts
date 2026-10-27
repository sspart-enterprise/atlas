import { createHmac, timingSafeEqual } from 'node:crypto';
import { sql } from 'kysely';
import * as client from 'openid-client';
import { db } from '../db/kysely-client.js';
import { writeAudit } from './audit.js';
import { decrypt, deriveSubkey } from './crypto.js';
import { seatAvailable } from './license.js';
import { publicOrigin } from './principal.js';
import { createSession } from './sessions.js';
import { createUser, findUserByEmail, type UserRow } from './users.js';

// Spec §3.2: OIDC authorization code + PKCE via openid-client. The PKCE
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
        .select(['oidc_issuer', 'oidc_client_id', 'oidc_client_secret_enc', 'oidc_allowed_domains', 'oidc_admin_group'])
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
    const flow: IFlow = {
        v: client.randomPKCECodeVerifier(),
        s: client.randomState(),
        n: client.randomNonce(),
        exp: Date.now() + FLOW_TTL_S * 1000,
    };
    const url = client.buildAuthorizationUrl(config, {
        redirect_uri: callbackUrl(),
        scope: 'openid email profile',
        code_challenge: await client.calculatePKCECodeChallenge(flow.v),
        code_challenge_method: 'S256',
        state: flow.s,
        nonce: flow.n,
    });
    return { redirect: url.href, cookie: flowCookie(signFlow(flow)) };
}

/**
 * JIT provisioning (spec §3.2): only for an IdP-verified email in an allowed
 * domain (an unverified one could claim the domain, or take over the
 * break-glass admin by linking); match by subject, else by email, else create. The admin group
 * is re-evaluated on every login, except break-glass accounts stay admin.
 */
async function provision(claims: client.IDToken, adminGroup: string | null, allowed: string[]): Promise<UserRow> {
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
    const groups = Array.isArray(claims['groups']) ? (claims['groups'] as unknown[]).map(String) : [];
    const isAdmin = !!adminGroup && groups.includes(adminGroup);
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
            // Spec §4.2: a new person needs a free seat. The row lock on the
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
    const role = adminGroup && !user.password_hash ? (isAdmin ? 'admin' : 'member') : user.org_role;
    return db
        .updateTable('users')
        .set({ org_role: role, last_login_at: new Date().toISOString() })
        .where('id', '=', user.id)
        .returningAll()
        .executeTakeFirstOrThrow();
}

export async function finishOidcLogin(
    currentUrl: URL,
    flowValue: string | null,
    meta: { ip: string | null; user_agent: string | null },
): Promise<{ user: UserRow; session: { token: string; expires_at: Date } }> {
    const flow = openFlow(flowValue);
    if (!flow) throw new OidcLoginError('oidc_failed', 'missing or expired login flow');
    const config = await getOidcConfig();
    let claims: client.IDToken | undefined;
    try {
        const tokens = await client.authorizationCodeGrant(config, currentUrl, {
            pkceCodeVerifier: flow.v,
            expectedState: flow.s,
            expectedNonce: flow.n,
            idTokenExpected: true,
        });
        claims = tokens.claims();
    } catch (err) {
        throw new OidcLoginError('oidc_failed', err instanceof Error ? err.message : String(err));
    }
    if (!claims) throw new OidcLoginError('oidc_failed', 'no ID token');
    const o = await orgOidc();
    const user = await provision(claims, o.oidc_admin_group, o.oidc_allowed_domains);
    await writeAudit({ user_id: user.id, action: 'auth.login', detail: { method: 'oidc' }, ip: meta.ip });
    return { user, session: await createSession(user.id, meta) };
}

/** Forget the discovered config (call after the SSO settings change). */
export function resetOidcCache(): void {
    cached = null;
}
