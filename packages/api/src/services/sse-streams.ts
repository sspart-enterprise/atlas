import type { SSEEvent } from '@atlas/shared';
import { db } from '../db/kysely-client.js';
import { runProject } from './transcript-search.js';

// SSE filtering. The open streams and who each may hear live here,
// apart from routes/events.ts (the route and `broadcastSSE`), so the scope
// helpers keep working where a test replaces the route module.

/**
 * Who an event is for. Required at every `broadcastSSE` call site:
 *   { projectId } — members of the project (and org admins)
 *   { userId }    — that user only
 *   'org'         — every signed-in user (org library changes everyone reads)
 *   'admins'      — org admins only
 */
export type SseScope = { projectId: string } | { userId: string } | 'org' | 'admins';

export interface IStream {
    userId: string;
    orgAdmin: boolean;
    projects: Set<string>;
    send: (event: SSEEvent) => void;
    close: () => void;
}

export const streams = new Set<IStream>();

function reaches(s: IStream, scope: SseScope): boolean {
    if (scope === 'org') return true;
    if (scope === 'admins') return s.orgAdmin;
    if ('userId' in scope) return s.userId === scope.userId;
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
}

/** Re-read a user's role and memberships on their open streams (membership or role changed). */
export async function refreshStreamScopes(userId: string): Promise<void> {
    const mine = [...streams].filter((s) => s.userId === userId);
    await Promise.all(mine.map((s) => loadScope(s).catch(() => {})));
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

/** For an item-scoped event: the item's project. */
export async function itemScope(itemId: string): Promise<SseScope> {
    try {
        const row = await db.selectFrom('items').select('project_id').where('id', '=', itemId).executeTakeFirst();
        return row ? { projectId: row.project_id } : 'admins';
    } catch {
        return 'admins';
    }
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

/** A run's live output goes where its transcript is readable: its Task's project, else its own (D12). */
export async function runScope(runId: string): Promise<SseScope> {
    try {
        const project = await runProject(runId);
        return project === undefined ? 'admins' : projectScope(project);
    } catch {
        return 'admins';
    }
}
