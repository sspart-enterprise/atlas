import { AsyncLocalStorage } from 'node:async_hooks';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { sql, type RawBuilder, type SelectQueryBuilder } from 'kysely';
import type { ProjectRole } from '@atlas/shared';
import { db } from '../db/kysely-client.js';
import { ApiError } from '../utils/errors.js';
import { PUBLIC_ROUTES, isGatedPath, type IRunClaims } from './principal.js';
import { ROUTE_RULES, type IProjectRule, type RouteRule } from './authz-routes.js';
import { touchScimToken } from './scim-tokens.js';

// One helper decides who may touch what. Org admins hold `admin` on
// every project; everyone else holds what `project_access` says (the higher of a
// direct `project_members` role and the role on the project's team). A run token
// acts as its run's user, confined to the run's project.

const RANK: Record<ProjectRole, number> = { viewer: 0, member: 1, admin: 2 };

export interface ISubject {
    /** The person the request acts for; null for a run nobody started (dispatch, schedule). */
    userId: string | null;
    orgAdmin: boolean;
    run: IRunClaims | null;
}

const subjects = new WeakMap<FastifyRequest, Promise<ISubject>>();

async function loadSubject(req: FastifyRequest): Promise<ISubject> {
    const p = req.principal;
    // A runner token opens the gateway and nothing else.
    if (p?.kind === 'runner') throw new ApiError('forbidden', 'A runner token only opens the runner gateway', 403);
    if (p?.kind === 'scim') throw new ApiError('forbidden', 'A SCIM token only opens /api/scim/v2', 403);
    if (p?.kind === 'user') return { userId: p.user.id, orgAdmin: p.user.org_role === 'admin', run: null };
    if (p?.kind === 'run') {
        if (!p.run.user_id) return { userId: null, orgAdmin: false, run: p.run };
        const user = await db
            .selectFrom('users')
            .select(['org_role', 'status'])
            .where('id', '=', p.run.user_id)
            .executeTakeFirst();
        // A deactivated user's leftover run keeps no rights.
        if (!user || user.status !== 'active') throw new ApiError('forbidden', "The run's user is not active", 403);
        return { userId: p.run.user_id, orgAdmin: user.org_role === 'admin', run: p.run };
    }
    throw new ApiError('unauthorized', 'Sign in required', 401);
}

function subjectOf(req: FastifyRequest): Promise<ISubject> {
    let s = subjects.get(req);
    if (!s) {
        s = loadSubject(req);
        subjects.set(req, s);
    }
    return s;
}

async function projectRole(subject: ISubject, projectId: string): Promise<ProjectRole | null> {
    if (subject.run?.project_id && subject.run.project_id !== projectId) return null;
    if (subject.orgAdmin) return 'admin';
    // A run nobody started: a member of its own project; an org-level one
    // (no project either, e.g. a scout) works across projects as before P2.
    if (!subject.userId) return subject.run && (!subject.run.project_id || subject.run.project_id === projectId) ? 'member' : null;
    const row = await db
        .selectFrom('project_access')
        .select('role')
        .where('project_id', '=', projectId)
        .where('user_id', '=', subject.userId)
        .executeTakeFirst();
    return (row?.role as ProjectRole | undefined) ?? null;
}

/** No role → 404 (a non-member cannot learn the project exists); too low → 403. */
export async function requireProjectRole(req: FastifyRequest, projectId: string, min: ProjectRole): Promise<ProjectRole> {
    const role = await projectRole(await subjectOf(req), projectId);
    if (!role) throw new ApiError('not_found', 'Not found', 404);
    if (RANK[role] < RANK[min]) throw new ApiError('forbidden', `Needs the project ${min} role`, 403);
    return role;
}

async function requireOrgAdminSubject(req: FastifyRequest): Promise<ISubject> {
    const s = await subjectOf(req);
    if (!s.orgAdmin) throw new ApiError('forbidden', 'Org admins only', 403);
    return s;
}

/** Who is looking, for copy that differs per viewer (failure hints). */
export async function viewerOf(req: FastifyRequest): Promise<{ id: string | null; orgAdmin: boolean }> {
    const s = await subjectOf(req);
    return { id: s.userId, orgAdmin: s.orgAdmin };
}

/** Project ids the request may read; null = every project (an org admin outside a run). */
export async function visibleProjectIds(req: FastifyRequest): Promise<string[] | null> {
    const s = await subjectOf(req);
    if (s.run?.project_id) return (await projectRole(s, s.run.project_id)) ? [s.run.project_id] : [];
    if (s.orgAdmin || (s.run && !s.userId)) return null;
    if (!s.userId) return [];
    const rows = await db.selectFrom('project_access').select('project_id').where('user_id', '=', s.userId).execute();
    return rows.map((r) => r.project_id);
}

/**
 * Whose spend the request may read (owner ruling 2026-10-29): your own, plus
 * every project owned (project `admin`) by you or anyone below you in the
 * reporting line (`users.manager_id`), all the way down. null = everything.
 */
export interface ISpendScope {
    userId: string | null;
    projectIds: string[];
}

export async function spendScope(req: FastifyRequest): Promise<ISpendScope | null> {
    const s = await subjectOf(req);
    if (s.orgAdmin || (s.run && !s.userId)) return null;
    if (!s.userId) return { userId: null, projectIds: [] };
    // UNION (not UNION ALL) stops at a row already seen, so a cycle cannot loop.
    const { rows } = await sql<{ project_id: string }>`
        WITH RECURSIVE team(id) AS (
            SELECT ${s.userId}::text
            UNION
            SELECT u.id FROM users u JOIN team t ON u.manager_id = t.id
        )
        SELECT DISTINCT pm.project_id FROM project_access pm JOIN team t ON t.id = pm.user_id WHERE pm.role = 'admin'
    `.execute(db);
    return { userId: s.userId, projectIds: rows.map((r) => r.project_id) };
}

/** A WHERE predicate for `spendScope`: the row's acting user is the caller, or its project is one they oversee. */
export function spendWhere(scope: ISpendScope | null, userExpr: string, projectExpr: string): RawBuilder<boolean> {
    if (scope === null) return sql<boolean>`true`;
    const mine = scope.userId === null ? sql<boolean>`false` : sql<boolean>`${sql.raw(userExpr)} = ${scope.userId}`;
    const owned = scope.projectIds.length === 0 ? sql<boolean>`false` : sql<boolean>`${sql.raw(projectExpr)} in (${sql.join(scope.projectIds)})`;
    return sql<boolean>`(${mine} or ${owned})`;
}

/** Who an agent run is charged to / which project, for `spendWhere`. `a` is the agent_runs alias. */
export const runSpendCols = (a: string): [string, string] => [
    `coalesce(${a}.triggered_by_user_id, (select it.owner_user_id from items it where it.id = ${a}.item_id))`,
    `coalesce((select it.project_id from items it where it.id = ${a}.item_id), ${a}.project_id)`,
];

// Any select builder: the filter takes a raw column ref, so the table and
// row types of the query it narrows do not matter to it.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnySelect = SelectQueryBuilder<any, any, any>;

/** Narrow a query to `ids` (from `visibleProjectIds`); null leaves it alone. */
export function scopeProjects<QB extends AnySelect>(
    qb: QB,
    column: string,
    ids: readonly string[] | null,
): QB {
    if (ids === null) return qb;
    if (ids.length === 0) return qb.where(sql<boolean>`false`) as QB;
    return qb.where(sql.ref(column), 'in', ids) as QB;
}

/** Same as `scopeProjects` for a column that may be null: a null row is org-level and stays visible. */
export function scopeProjectsOrNull<QB extends AnySelect>(
    qb: QB,
    column: string,
    ids: readonly string[] | null,
): QB {
    if (ids === null) return qb;
    if (ids.length === 0) return qb.where(sql.ref(column), 'is', null) as QB;
    return qb.where((eb) => eb.or([eb(sql.ref(column), 'is', null), eb(sql.ref(column), 'in', ids)])) as QB;
}

// ── Request context: who to attribute a write to ─────────────────────────────

interface IRequestContext {
    userId: string | null;
    /** Set once the response is out: work that outlives the request is the system's. */
    done: boolean;
}

const context = new AsyncLocalStorage<IRequestContext>();

/** The person the current request acts for, while it is being handled; null in background work. */
export function currentUserId(): string | null {
    const c = context.getStore();
    return c && !c.done ? c.userId : null;
}


// ── The route table, applied to every request ────────────────────────────────

async function applyProjectRule(req: FastifyRequest, rule: IProjectRule): Promise<void> {
    const projectId = await rule.project(req);
    // The target does not exist: the handler answers its own 404.
    if (projectId === undefined) return;
    const write = req.method !== 'GET' && req.method !== 'HEAD';
    if (projectId === null) {
        // An org-level row (a project-less workflow or run): the org reads it, admins change it.
        if (write && rule.orphan !== 'any') await requireOrgAdminSubject(req);
        return;
    }
    const role = await requireProjectRole(req, projectId, rule.min);
    if (rule.check) await rule.check(req, role, await subjectOf(req));
}

async function applyRule(req: FastifyRequest, rule: RouteRule): Promise<void> {
    if ((rule === 'scim') !== (req.principal?.kind === 'scim')) {
        throw new ApiError('forbidden', rule === 'scim' ? 'A SCIM token is required' : 'A SCIM token only opens /api/scim/v2', 403);
    }
    if ((rule === 'runner') !== (req.principal?.kind === 'runner')) {
        throw new ApiError('forbidden', rule === 'runner' ? 'A runner token is required' : 'A runner token only opens the runner gateway', 403);
    }
    // M4: a run token of a deactivated person is refused on every rule, not only those that load the subject.
    if (req.principal?.kind === 'run') await subjectOf(req);
    // M7: "Last used" means a request the token was allowed to make.
    if (req.principal?.kind === 'scim') await touchScimToken(req.principal.token);
    if (typeof rule === 'string') {
        if (rule === 'org_admin') await requireOrgAdminSubject(req);
        else if (rule === 'user' && req.principal?.kind !== 'user') {
            throw new ApiError('forbidden', 'A signed-in user is required', 403);
        }
        return;
    }
    if ('custom' in rule) return rule.custom(req, await subjectOf(req));
    return applyProjectRule(req, rule);
}

export function ruleFor(method: string, url: string): RouteRule | undefined {
    if (PUBLIC_ROUTES.has(`${method} ${url}`)) return 'public';
    return ROUTE_RULES[`${method} ${url}`];
}

export function registerAuthz(app: FastifyInstance): void {
    app.addHook('onRequest', (req, _reply, done) => {
        context.run({ userId: null, done: false }, done);
    });
    app.addHook('preHandler', async (req) => {
        const route = req.routeOptions.url;
        if (!route || !isGatedPath(route) || !req.principal) return;
        const store = context.getStore();
        if (store) {
            const p = req.principal;
            store.userId = p.kind === 'user' ? p.user.id : p.kind === 'runner' ? p.runner.user_id : p.kind === 'run' ? p.run.user_id : null;
        }
        const rule = ruleFor(req.method === 'HEAD' ? 'GET' : req.method, route);
        // Fail closed: a route nobody classified is nobody's.
        if (!rule) throw new ApiError('forbidden', 'This route has no access rule', 403);
        if (rule !== 'public') await applyRule(req, rule);
    });
    app.addHook('onResponse', async () => {
        const store = context.getStore();
        if (store) store.done = true;
    });
}

/** Drop rows outside `ids` (from `visibleProjectIds`). A row with no project is org-level: kept only with `orphans`. */
export function keepVisible<T>(
    rows: T[],
    ids: readonly string[] | null,
    projectOf: (row: T) => string | null | undefined,
    orphans = false,
): T[] {
    if (ids === null) return rows;
    const set = new Set(ids);
    return rows.filter((r) => {
        const p = projectOf(r);
        return p ? set.has(p) : orphans;
    });
}

/**
 * A WHERE predicate keeping rows whose project (`expr`, a trusted SQL
 * expression such as `coalesce(i.project_id, r.project_id)`) is visible;
 * `orphans` keeps rows whose project is null. null ids = no filter.
 */
export function visibleWhere(expr: string, ids: readonly string[] | null, orphans = false): RawBuilder<boolean> {
    const col = sql.raw(expr);
    if (ids === null) return sql<boolean>`true`;
    const inList = ids.length === 0 ? sql<boolean>`false` : sql<boolean>`${col} in (${sql.join(ids)})`;
    return orphans ? sql<boolean>`(${col} is null or ${inList})` : sql<boolean>`(${inList})`;
}
