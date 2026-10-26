import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { ApiErrorBody } from '@atlas/shared';
import { db } from '../db/kysely-client.js';
import { ApiError } from '../utils/errors.js';
import { SESSION_COOKIE, readCookie, resolveSession } from './sessions.js';
import type { UserRow } from './users.js';

/** What a signed run token asserts (spec §3.3 `run` principal). */
export interface IRunClaims {
    run_id: string;
    agent_id: string;
    user_id: string | null;
    project_id: string | null;
    exp: number;
}

// Spec §3.3: one global onRequest hook resolves exactly one principal per
// request, or answers 401. Reads are no longer open.
export type Principal = { kind: 'user'; user: UserRow } | { kind: 'run'; run: IRunClaims };

declare module 'fastify' {
    interface FastifyRequest {
        principal: Principal | null;
    }
}

/** `METHOD /route-pattern` the login flow needs before anyone is signed in. */
export const PUBLIC_ROUTES: ReadonlySet<string> = new Set([
    'GET /api/health',
    'GET /api/setup/status',
    'POST /api/setup',
    'GET /api/auth/config',
    'POST /api/auth/login',
    'GET /api/auth/oidc/start',
    'GET /api/auth/oidc/callback',
]);

const WRITE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

const UNAUTHORIZED: ApiErrorBody = { error: 'Sign in required', kind: 'unauthorized' };
const CROSS_ORIGIN: ApiErrorBody = { error: 'Cross-origin request rejected', kind: 'forbidden' };

export function publicOrigin(): string {
    return new URL(process.env['ATLAS_PUBLIC_URL'] ?? 'http://localhost:4000').origin;
}

const routeTables = new WeakMap<FastifyInstance, Array<{ method: string; url: string }>>();

/** Every route registered after the hook, for the route-enumeration auth test. */
export function listRoutes(app: FastifyInstance): ReadonlyArray<{ method: string; url: string }> {
    return routeTables.get(app) ?? [];
}

// Set by the run-token module once it exists, so this file has no import
// cycle with it and the hook stays one place.
let bearerResolver: ((token: string) => Promise<IRunClaims | null>) | null = null;
export function setBearerResolver(fn: (token: string) => Promise<IRunClaims | null>): void {
    bearerResolver = fn;
}

async function resolve(req: FastifyRequest): Promise<Principal | null> {
    const auth = req.headers['authorization'];
    if (typeof auth === 'string' && auth.startsWith('Bearer ')) {
        const claims = bearerResolver ? await bearerResolver(auth.slice(7).trim()) : null;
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
        if (!req.url.startsWith('/api/')) return;
        const route = req.routeOptions.url;
        const isPublic = route !== undefined && PUBLIC_ROUTES.has(`${req.method} ${route}`);
        req.principal = await resolve(req);
        if (!req.principal && !isPublic) return reply.status(401).send(UNAUTHORIZED);
        // A bearer token is not sent ambiently by a browser, so it needs no
        // CSRF check; cookies and the unauthenticated login/setup writes do.
        const upgrade = String(req.headers['upgrade'] ?? '').toLowerCase() === 'websocket';
        if ((WRITE_METHODS.has(req.method) || upgrade) && req.principal?.kind !== 'run') {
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
    return req.principal?.kind === 'run' ? req.principal.run.agent_id : null;
}

/**
 * The user a write is attributed to. A run acts for the user who started it;
 * dispatch-tick and scheduled runs have none in P0.
 */
export async function actingUserId(req: FastifyRequest): Promise<string> {
    if (req.principal?.kind === 'user') return req.principal.user.id;
    if (req.principal?.kind === 'run' && req.principal.run.user_id) return req.principal.run.user_id;
    // ponytail: interim recipient until P2 gives Tasks an owner_user_id; the
    // oldest active org admin owns rows a userless run creates.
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
