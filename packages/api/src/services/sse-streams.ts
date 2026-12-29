// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import type { SSEEvent } from '@atlas/shared';
import { db } from '../db/kysely-client.js';
import { busBroadcast, busHooks, onBus } from './replica-bus.js';
import { runProject } from './transcript-search.js';
import { workProjectIds } from './authz.js';

// SSE filtering. The open streams and who each may hear live here,
// apart from routes/events.ts (the route and `broadcastSSE`), so the scope
// helpers keep working where a test replaces the route module.
// Streams are per replica: every broadcast and scope refresh is also published
// on the replica bus, and each replica delivers to its own streams.

/**
 * Who an event is for. Required at every `broadcastSSE` call site:
 *   { projectId } — members of the project (and org admins)
 *   { userId }    — that user only
 *   'org'         — every signed-in user (org library changes everyone reads)
 *   'admins'      — org admins only
 *   { work }      — one item's or run's: its owner, the admins of its project
 *                   (and up their reporting line) and org admins (ADR 0058)
 */
export type SseScope =
    | { projectId: string }
    | { userId: string }
    | { work: { ownerUserId: string | null; projectId: string | null } }
    | 'org'
    | 'admins';

export interface IStream {
    userId: string;
    orgAdmin: boolean;
    projects: Set<string>;
    /** Projects whose every item and run this stream hears (`workProjectIds`). */
    workProjects: Set<string>;
    send: (event: SSEEvent) => void;
    close: () => void;
}

export const streams = new Set<IStream>();

function reaches(s: IStream, scope: SseScope): boolean {
    if (scope === 'org') return true;
    if (scope === 'admins') return s.orgAdmin;
    if ('userId' in scope) return s.userId === scope.userId;
    if ('work' in scope) {
        const w = scope.work;
        return s.orgAdmin || (w.ownerUserId !== null && w.ownerUserId === s.userId) || (w.projectId !== null && s.workProjects.has(w.projectId));
    }
    return s.orgAdmin || s.projects.has(scope.projectId);
}

export function sendScoped(event: SSEEvent, scope: SseScope): void {
    for (const s of streams) {
        if (reaches(s, scope)) s.send(event);
    }
}

export async function loadScope(s: IStream): Promise<void> {
    const user = await db.selectFrom('users').select(['org_role', 'status']).where('id', '=', s.userId).executeTakeFirst();
    if (!user || user.status !== 'active') {
        s.close();
        return;
    }
    s.orgAdmin = user.org_role === 'admin';
    const rows = await db.selectFrom('project_access').select('project_id').where('user_id', '=', s.userId).execute();
    s.projects = new Set(rows.map((r) => r.project_id));
    s.workProjects = new Set(s.orgAdmin ? [] : await workProjectIds(s.userId));
}

async function refreshLocal(userId: string): Promise<void> {
    const mine = [...streams].filter((s) => s.userId === userId);
    await Promise.all(mine.map((s) => loadScope(s).catch(() => {})));
}

/** Re-read a user's role and memberships on their open streams, on every replica (membership or role changed). */
export async function refreshStreamScopes(userId: string): Promise<void> {
    await refreshLocal(userId);
    busBroadcast({ t: 'sse.scope', userId });
}

/** Shutdown: browsers reconnect at once, to a replica still serving. */
export function closeAllStreams(): void {
    for (const s of [...streams]) s.close();
}

/**
 * Called once from main.ts before the bus starts. Not at module load: this
 * module and replica-bus.ts sit on an import cycle (via replica.ts).
 */
export function registerSseBus(): void {
    // Bus messages come from our own replicas through our own database.
    onBus('sse', (msg) => sendScoped(msg['event'] as SSEEvent, msg['scope'] as SseScope));
    onBus('sse.scope', (msg) => refreshLocal(String(msg['userId'])));
    // Events and scope refreshes sent while the bus was down are lost: close every
    // stream, so browsers reconnect (scopes re-read) and refetch what they missed.
    busHooks.reconnected.push(closeAllStreams);
}

/** Re-read the scopes of everyone on these teams (a team's people or projects changed). */
export async function refreshTeamStreams(teamIds: readonly (string | null)[]): Promise<void> {
    const ids = teamIds.filter((t): t is string => Boolean(t));
    if (ids.length === 0) return;
    const rows = await db.selectFrom('team_members').select('user_id').distinct().where('team_id', 'in', ids).execute();
    await Promise.all(rows.map((r) => refreshStreamScopes(r.user_id)));
}

/** A project's members, or org-wide for a project-less row (ad-hoc agent runs, org workflows). */
export function projectScope(projectId: string | null | undefined): SseScope {
    return projectId ? { projectId } : 'org';
}

// The lookups below never reject: an event nobody can place goes to admins.

/** For an item-scoped event: its owner (a sub-task's Task owner) and its project's admins. */
export async function itemScope(itemId: string): Promise<SseScope> {
    try {
        const row = await db
            .selectFrom('items as i')
            .leftJoin('items as p', 'p.id', 'i.parent_id')
            .select(['i.project_id', (eb) => eb.fn.coalesce('i.owner_user_id', 'p.owner_user_id').as('owner')])
            .where('i.id', '=', itemId)
            .executeTakeFirst();
        return row ? { work: { ownerUserId: row.owner, projectId: row.project_id } } : 'admins';
    } catch {
        return 'admins';
    }
}

/**
 * A run's events before (and while) its row exists: who triggered it, else its
 * item's owner; with its project's admins (ADR 0058). Compute it once per run
 * and reuse the promise, so the run's events keep their order.
 */
export async function runStartScope(ownerUserId: string | null | undefined, itemId: string | null | undefined, projectId: string | null): Promise<SseScope> {
    if (ownerUserId) return { work: { ownerUserId, projectId } };
    if (itemId) return itemScope(itemId);
    return { work: { ownerUserId: null, projectId } };
}

/** Terminal sessions are personal: their events reach the owner only. */
export async function cliSessionScope(id: string): Promise<SseScope> {
    try {
        const row = await db.selectFrom('cli_sessions').select('user_id').where('id', '=', id).executeTakeFirst();
        return row?.user_id ? { userId: row.user_id } : 'admins';
    } catch {
        return 'admins';
    }
}

/** A run's live output goes where its transcript is readable: who triggered it (else its Task's owner) and the admins of its project (D12). */
export async function runScope(runId: string): Promise<SseScope> {
    try {
        const project = await runProject(runId);
        if (project === undefined) return 'admins';
        const row = await db
            .selectFrom('agent_runs as r')
            .leftJoin('items as i', 'i.id', 'r.item_id')
            .leftJoin('items as p', 'p.id', 'i.parent_id')
            .select((eb) => eb.fn.coalesce('r.triggered_by_user_id', 'i.owner_user_id', 'p.owner_user_id').as('owner'))
            .where('r.id', '=', runId)
            .executeTakeFirst();
        return { work: { ownerUserId: row?.owner ?? null, projectId: project } };
    } catch {
        return 'admins';
    }
}
