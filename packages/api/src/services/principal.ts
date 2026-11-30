import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { ApiErrorBody } from '@atlas/shared';
import { db } from '../db/kysely-client.js';
import { ApiError } from '../utils/errors.js';
import { SESSION_COOKIE, readCookie, resolveSession } from './sessions.js';
import type { UserRow } from './users.js';
import { isChatToken, isSessionToken, verifyChatToken, verifyRunToken, verifySessionToken } from './run-token.js';
import { isRunnerToken, runnerByToken, type RunnerRow } from './runners.js';
import { isScimToken, scimTokenByToken, type ScimTokenRow } from './scim-tokens.js';

/** What a signed run token asserts (`run` principal); a terminal session's token has `agent_id: ''`. */
export interface IRunClaims {
    run_id: string;
    agent_id: string;
    user_id: string | null;
    project_id: string | null;
    exp: number;
    /** ADR 0050 — set on an Atlas Assistant turn's chat token, so its audit rows say so. */
    via?: 'assistant';
}

// One global onRequest hook resolves exactly one principal per
// request, or answers 401. Reads are no longer open.
// A `scim` principal opens `/api/scim/v2` and nothing else (authz `'scim'` rule).
type Principal =
    | { kind: 'user'; user: UserRow }
    | { kind: 'run'; run: IRunClaims }
    | { kind: 'runner'; runner: RunnerRow }
    | { kind: 'scim'; token: ScimTokenRow };

declare module 'fastify' {
    interface FastifyRequest {
        principal: Principal | null;
    }
}

/** `METHOD /route-pattern` the login flow needs before anyone is signed in. */
export const PUBLIC_ROUTES: ReadonlySet<string> = new Set([
    'GET /api/health',
    'GET /api/ready',
    'GET /api/setup/status',
    'POST /api/setup',
    'GET /api/auth/config',
    'POST /api/auth/login',
    'GET /api/auth/oidc/start',
    'GET /api/auth/oidc/callback',
    'GET /api/auth/saml/start',
    'POST /api/auth/saml/acs',
    'GET /api/auth/saml/metadata',
    // ADR 0055 — Teams; the route checks the Bot Framework token itself.
    'POST /api/teams/messages',
    // `atlas-runner configure`: no account on that machine yet.
    'POST /api/runners/device-code',
    // `curl` then `npm i -g ./atlas-runner.tgz`.
    'GET /runner/atlas-runner.tgz',
    'POST /api/runners/device-code/token',
]);

/**
 * Public writes with no Origin of ours to check: a non-browser client's (no
 * cookie involved), and the SAML ACS, which the IdP's page POSTs from its own
 * origin; the ACS's own checks (signature, request ID bound to the browser by
 * the flow cookie) stand in for the Origin check.
 */
const ORIGINLESS_ROUTES: ReadonlySet<string> = new Set([
    'POST /api/runners/device-code',
    'POST /api/runners/device-code/token',
    'POST /api/auth/saml/acs',
    // Teams' servers post here with their own token, not from a browser.
    'POST /api/teams/messages',
]);

const WRITE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

const UNAUTHORIZED: ApiErrorBody = { error: 'Sign in required', kind: 'unauthorized' };
const CROSS_ORIGIN: ApiErrorBody = { error: 'Cross-origin request rejected', kind: 'forbidden' };
const CHANGE_PASSWORD: ApiErrorBody = { error: 'Choose a new password first', kind: 'forbidden', details: { code: 'password_change_required' } };
/** All a person whose password an admin set may do until they replace it. */
const PASSWORD_CHANGE_ROUTES: ReadonlySet<string> = new Set(['GET /api/auth/me', 'POST /api/auth/password', 'POST /api/auth/logout']);

function decodedPath(url: string): string {
    const path = url.split('?')[0] ?? '';
    try {
        return decodeURIComponent(path);
    } catch {
        // Malformed escapes: treat as API so it gets the 401, not a pass.
        return '/api/';
    }
}

/** Paths the principal and authz hooks guard: the API and the runner download area. */
export function isGatedPath(path: string): boolean {
    return path.startsWith('/api/') || path.startsWith('/runner/');
}

export function publicOrigin(): string {
    return new URL(process.env['ATLAS_PUBLIC_URL'] ?? 'http://localhost:4000').origin;
}

const routeTables = new WeakMap<FastifyInstance, Array<{ method: string; url: string }>>();

/** Every route registered after the hook, for the route-enumeration auth test. */
export function listRoutes(app: FastifyInstance): ReadonlyArray<{ method: string; url: string }> {
    return routeTables.get(app) ?? [];
}

async function resolve(req: FastifyRequest): Promise<Principal | null> {
    const auth = req.headers['authorization'];
    if (typeof auth === 'string' && auth.startsWith('Bearer ')) {
        const token = auth.slice(7).trim();
        if (isScimToken(token)) {
            const scim = await scimTokenByToken(token);
            return scim ? { kind: 'scim', token: scim } : null;
        }
        if (isRunnerToken(token)) {
            const runner = await runnerByToken(token);
            return runner ? { kind: 'runner', runner } : null;
        }
        const claims = isSessionToken(token)
            ? await verifySessionToken(token)
            : isChatToken(token)
              ? await verifyChatToken(token)
              : await verifyRunToken(token);
        return claims ? { kind: 'run', run: claims } : null;
    }
    const token = readCookie(req.headers['cookie'], SESSION_COOKIE);
    if (!token) return null;
    const user = await resolveSession(token);
    return user ? { kind: 'user', user } : null;
}

export function registerPrincipalHook(app: FastifyInstance): void {
    const table: Array<{ method: string; url: string }> = [];
    routeTables.set(app, table);
    app.addHook('onRoute', (r) => {
        for (const method of Array.isArray(r.method) ? r.method : [r.method]) table.push({ method, url: r.url });
    });
    app.decorateRequest('principal', null);

    app.addHook('onRequest', async (req, reply) => {
        req.principal = null;
        // Decide on what the router matched, never the raw URL: find-my-way
        // decodes the path, so `/%61pi/tasks` reaches the `/api/tasks` handler.
        const route = req.routeOptions.url;
        if (!isGatedPath(route ?? decodedPath(req.url))) return;
        const isPublic = route !== undefined && PUBLIC_ROUTES.has(`${req.method} ${route}`);
        req.principal = await resolve(req);
        if (!req.principal && !isPublic) return reply.status(401).send(UNAUTHORIZED);
        if (req.principal?.kind === 'user' && req.principal.user.must_change_password && !PASSWORD_CHANGE_ROUTES.has(`${req.method} ${route}`)) {
            return reply.status(403).send(CHANGE_PASSWORD);
        }
        // A bearer token is not sent ambiently by a browser, so it needs no
        // CSRF check; cookies and the unauthenticated login/setup writes do.
        const upgrade = String(req.headers['upgrade'] ?? '').toLowerCase() === 'websocket';
        const kind = req.principal?.kind;
        const bearer = kind === 'run' || kind === 'runner' || kind === 'scim';
        const originless = route !== undefined && ORIGINLESS_ROUTES.has(`${req.method} ${route}`);
        if ((WRITE_METHODS.has(req.method) || upgrade) && !bearer && !originless) {
            if (req.headers['origin'] !== publicOrigin()) return reply.status(403).send(CROSS_ORIGIN);
        }
    });
}

export function requireUser(req: FastifyRequest): UserRow {
    if (req.principal?.kind !== 'user') throw new ApiError('forbidden', 'A signed-in user is required', 403);
    return req.principal.user;
}

export function requireOrgAdmin(req: FastifyRequest): UserRow {
    const user = requireUser(req);
    if (user.org_role !== 'admin') throw new ApiError('forbidden', 'Org admins only', 403);
    return user;
}

export function principalAgentId(req: FastifyRequest): string | null {
    // A terminal session's token carries no agent (empty agent_id).
    return req.principal?.kind === 'run' ? req.principal.run.agent_id || null : null;
}

/**
 * The person a write is attributed to and a personal read is for. A run acts
 * for its user; a run nobody started acts for its Task's owner.
 */
export async function actingUserId(req: FastifyRequest): Promise<string> {
    // F26: SCIM acts for no one; never credit its writes to an admin.
    if (req.principal?.kind === 'scim') throw new ApiError('forbidden', 'A SCIM token only opens /api/scim/v2', 403);
    if (req.principal?.kind === 'user') return req.principal.user.id;
    if (req.principal?.kind === 'run' && req.principal.run.user_id) return req.principal.run.user_id;
    if (req.principal?.kind === 'run') {
        const owner = await db
            .selectFrom('agent_runs as r')
            .innerJoin('items as i', 'i.id', 'r.item_id')
            .leftJoin('items as p', 'p.id', 'i.parent_id')
            .select(['i.owner_user_id as own', 'p.owner_user_id as parent_owner'])
            .where('r.id', '=', req.principal.run.run_id)
            .executeTakeFirst();
        const id = owner?.own ?? owner?.parent_owner;
        if (id) return id;
    }
    // A project-less run nobody started: the oldest active org admin.
    const admin = await db
        .selectFrom('users')
        .select('id')
        .where('org_role', '=', 'admin')
        .where('status', '=', 'active')
        .orderBy('created_at')
        .executeTakeFirst();
    if (!admin) throw new ApiError('conflict', 'No active org admin to attribute this to', 409);
    return admin.id;
}
