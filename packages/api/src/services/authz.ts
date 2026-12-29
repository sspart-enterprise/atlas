// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { AsyncLocalStorage } from 'node:async_hooks';
import type { RequestHandler } from 'express';
import type { App, Req } from '../http/app.js';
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

const subjects = new WeakMap<Req, Promise<ISubject>>();

async function loadSubject(req: Req): Promise<ISubject> {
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

function subjectOf(req: Req): Promise<ISubject> {
    let s = subjects.get(req);
    if (!s) {
        s = loadSubject(req);
        subjects.set(req, s);
    }
    return s;
}

async function projectRole(subject: ISubject, projectId: string): Promise<ProjectRole | null> {
    if (subject.run?.project_id && subject.run.project_id !== projectId) return null;
    // An Assistant turn is the admin asking in chat (ADR 0050); an agent's run
    // on an admin's Task must not delete projects or change members.
    if (subject.orgAdmin && (!subject.run || subject.run.via === 'assistant')) return 'admin';
    // A run nobody started: a member of its own project; an org-level one
    // (no project either, e.g. a scout) works across projects as before P2.
    const runMember = subject.run && (!subject.run.project_id || subject.run.project_id === projectId) ? 'member' : null;
    if (!subject.userId) return runMember;
    const row = await db
        .selectFrom('project_access')
        .select('role')
        .where('project_id', '=', projectId)
        .where('user_id', '=', subject.userId)
        .executeTakeFirst();
    // An org admin's agent run holds what its user holds by membership, at least member where it runs.
    return (row?.role as ProjectRole | undefined) ?? (subject.orgAdmin ? runMember : null);
}

/** No role → 404 (a non-member cannot learn the project exists); too low → 403. */
export async function requireProjectRole(req: Req, projectId: string, min: ProjectRole): Promise<ProjectRole> {
    const role = await projectRole(await subjectOf(req), projectId);
    if (!role) throw new ApiError('not_found', 'Not found', 404);
    if (RANK[role] < RANK[min]) throw new ApiError('forbidden', `Needs the project ${min} role`, 403);
    return role;
}

async function requireOrgAdminSubject(req: Req): Promise<ISubject> {
    const s = await subjectOf(req);
    if (!s.orgAdmin) throw new ApiError('forbidden', 'Org admins only', 403);
    return s;
}

/** Who is looking, for copy that differs per viewer (failure hints) and handler gates; a run is never an org admin here. */
export async function viewerOf(req: Req): Promise<{ id: string | null; orgAdmin: boolean }> {
    const s = await subjectOf(req);
    return { id: s.userId, orgAdmin: s.orgAdmin && !s.run };
}

/** Project ids the request may read; null = every project (an org admin outside a run). */
export async function visibleProjectIds(req: Req): Promise<string[] | null> {
    const s = await subjectOf(req);
    if (s.run?.project_id) return (await projectRole(s, s.run.project_id)) ? [s.run.project_id] : [];
    if (s.orgAdmin || (s.run && !s.userId)) return null;
    if (!s.userId) return [];
    const rows = await db.selectFrom('project_access').select('project_id').where('user_id', '=', s.userId).execute();
    return rows.map((r) => r.project_id);
}

/**
 * Whose work and spend the request may read (owner ruling 2026-10-29, extended
 * to items and runs by ADR 0058): your own, plus every project owned (project
 * `admin`) by you or anyone below you in the reporting line (`users.manager_id`),
 * all the way down. null = everything (an org admin, or a run nobody started).
 * A run token reads as its run's user.
 */
export interface IWorkScope {
    userId: string | null;
    projectIds: string[];
}
export type ISpendScope = IWorkScope;

/** Projects `userId` or anyone below them in the reporting line holds `admin` on. */
export async function workProjectIds(userId: string): Promise<string[]> {
    // UNION (not UNION ALL) stops at a row already seen, so a cycle cannot loop.
    const { rows } = await sql<{ project_id: string }>`
        WITH RECURSIVE team(id) AS (
            SELECT ${userId}::text
            UNION
            SELECT u.id FROM users u JOIN team t ON u.manager_id = t.id
        )
        SELECT DISTINCT pm.project_id FROM project_access pm JOIN team t ON t.id = pm.user_id WHERE pm.role = 'admin'
    `.execute(db);
    return rows.map((r) => r.project_id);
}

const scopes = new WeakMap<Req, Promise<IWorkScope | null>>();

async function loadWorkScope(req: Req): Promise<IWorkScope | null> {
    const s = await subjectOf(req);
    if (s.orgAdmin || (s.run && !s.userId)) return null;
    if (!s.userId) return { userId: null, projectIds: [] };
    return { userId: s.userId, projectIds: await workProjectIds(s.userId) };
}

export function workScope(req: Req): Promise<IWorkScope | null> {
    let w = scopes.get(req);
    if (!w) {
        w = loadWorkScope(req);
        scopes.set(req, w);
    }
    return w;
}
export const spendScope = workScope;

/**
 * A row's owner or project for `workWhere`: a plain column, or a predicate
 * builder for a derived one. A derived owner/project is written as
 * `col = $u OR (col IS NULL AND fk IN (SELECT id … WHERE owner = $u))`, never
 * `coalesce(col, (SELECT …)) = $u`: the IN list is one hashed subplan built
 * once from an index, where the coalesce ran a lookup per row, blinded the
 * planner (costs in the millions, so JIT) and could use no index.
 */
export type WorkOwner = string | ((userId: string) => RawBuilder<boolean>);
export type WorkProject = string | ((projectIds: readonly string[]) => RawBuilder<boolean>);

/** A WHERE predicate for `workScope`: the row's owner is the caller, or its project is one they oversee. */
export function workWhere(scope: IWorkScope | null, owner: WorkOwner, project: WorkProject): RawBuilder<boolean> {
    if (scope === null) return sql<boolean>`true`;
    const mine =
        scope.userId === null ? sql<boolean>`false` : typeof owner === 'string' ? sql<boolean>`${sql.raw(owner)} = ${scope.userId}` : owner(scope.userId);
    const ids = scope.projectIds;
    const owned = ids.length === 0 ? sql<boolean>`false` : typeof project === 'string' ? sql<boolean>`${sql.raw(project)} in (${sql.join(ids)})` : project(ids);
    return sql<boolean>`(${mine} or ${owned})`;
}
export const spendWhere = workWhere;

const ownedItemIds = (userId: string) => sql`select oi.id from items oi where oi.owner_user_id = ${userId}`;

/**
 * Who an agent run is charged to (who triggered it, else its item's owner, a
 * sub-task with no owner following its Task) and
 * which project (its item's, else its own), for `workWhere`. `a` is the
 * agent_runs alias. The item FK (ON DELETE SET NULL) means a non-null item_id
 * always has its row.
 */
export const runSpendCols = (a: string): [WorkOwner, WorkProject] => [
    (u) => sql<boolean>`(${sql.raw(`${a}.triggered_by_user_id`)} = ${u} or (${sql.raw(`${a}.triggered_by_user_id`)} is null and (${sql.raw(`${a}.item_id`)} in (${ownedItemIds(u)}) or ${sql.raw(`${a}.item_id`)} in (select si.id from items si where si.owner_user_id is null and si.parent_id in (${ownedItemIds(u)})))))`,
    (ids) =>
        sql<boolean>`(${sql.raw(`${a}.item_id`)} in (select pi.id from items pi where pi.project_id in (${sql.join(ids)})) or (${sql.raw(`${a}.item_id`)} is null and ${sql.raw(`${a}.project_id`)} in (${sql.join(ids)})))`,
];

/** An item's owner and project, for `workWhere`: a sub-task with no owner of its own follows its Task. `a` is the items alias. */
export const itemWorkCols = (a: string): [WorkOwner, WorkProject] => [
    (u) => sql<boolean>`(${sql.raw(`${a}.owner_user_id`)} = ${u} or (${sql.raw(`${a}.owner_user_id`)} is null and ${sql.raw(`${a}.parent_id`)} in (${ownedItemIds(u)})))`,
    `${a}.project_id`,
];

/** A workflow run's owner (its item's, else who started it) and project (its own, else its workflow's), for `workWhere`. `a` is the workflow_runs alias. */
export const workflowRunWorkCols = (a: string): [WorkOwner, WorkProject] => [
    (u) =>
        sql<boolean>`(${sql.raw(`${a}.item_id`)} in (${ownedItemIds(u)}) or (${sql.raw(`${a}.started_by_user_id`)} = ${u} and not exists (select 1 from items wi where wi.id = ${sql.raw(`${a}.item_id`)} and wi.owner_user_id is not null)))`,
    (ids) =>
        sql<boolean>`(${sql.raw(`${a}.project_id`)} in (${sql.join(ids)}) or (${sql.raw(`${a}.project_id`)} is null and ${sql.raw(`${a}.workflow_id`)} in (select pw.id from workflows pw where pw.project_id in (${sql.join(ids)}))))`,
];

export interface IWorkTarget {
    ownerUserId: string | null;
    projectId: string | null;
}

export function inWorkScope(scope: IWorkScope | null, t: IWorkTarget): boolean {
    if (scope === null) return true;
    if (scope.userId !== null && t.ownerUserId === scope.userId) return true;
    return t.projectId !== null && scope.projectIds.includes(t.projectId);
}

/** Someone else's item or run is 404 to a member outside its work scope: they cannot learn it exists. */
export async function assertInWorkScope(req: Req, t: IWorkTarget): Promise<void> {
    if (!inWorkScope(await workScope(req), t)) throw new ApiError('not_found', 'Not found', 404);
}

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

async function applyProjectRule(req: Req, rule: IProjectRule): Promise<void> {
    const projectId = await rule.project(req);
    // The target does not exist: the handler answers its own 404.
    if (projectId === undefined) return;
    const write = req.method !== 'GET' && req.method !== 'HEAD';
    if (projectId === null) {
        // An org-level row (a project-less workflow or run): the org reads it, admins change it.
        if (write && rule.orphan !== 'any') await requireOrgAdminSubject(req);
        if (rule.scope) await scopeTarget(req, rule.scope);
        return;
    }
    const role = await requireProjectRole(req, projectId, rule.min);
    // A project admin (and so an org admin) sees the whole project.
    if (rule.scope && role !== 'admin') await scopeTarget(req, rule.scope);
    if (rule.check) await rule.check(req, role, await subjectOf(req));
}

async function scopeTarget(req: Req, target: NonNullable<IProjectRule['scope']>): Promise<void> {
    const t = await target(req);
    if (t) await assertInWorkScope(req, t);
}

async function applyRule(req: Req, rule: RouteRule): Promise<void> {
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
        if (rule === 'org_admin') {
            // A run acts with its user's org role: an agent on an admin's Task would otherwise administer the org.
            if (req.principal?.kind === 'run') throw new ApiError('forbidden', 'A run token cannot do org-admin work; sign in as an org admin', 403);
            await requireOrgAdminSubject(req);
        } else if (rule === 'user' && req.principal?.kind !== 'user') {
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

export function registerAuthz(app: App): void {
    app.preHandler(async (req) => {
        const route = (req.route as { path: string } | undefined)?.path;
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
}

/** The acting person of one request (`currentUserId`), until its response is sent. */
export const requestContext: RequestHandler = (_req, res, next) => {
    const store = { userId: null, done: false };
    res.once('finish', () => (store.done = true));
    context.run(store, next);
};

/** Boot check: a gated route nobody classified stops the server (at request time it is a 403). */
export function assertRoutesClassified(app: App): void {
    const missing = app.routes.filter((r) => isGatedPath(r.url) && !ruleFor(r.method, r.url));
    if (missing.length) throw new Error(`No access rule in services/authz-routes.ts for ${missing.map((r) => `${r.method} ${r.url}`).join(', ')}`);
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
