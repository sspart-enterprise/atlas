// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { itemWorkCols, scopeProjects, workWhere, type IWorkScope } from './authz.js';
import { sql } from 'kysely';
import path from 'node:path';
import { basename } from 'node:path';
import { db } from '../db/kysely-client.js';
import type { IProject, IProjectRepo } from '@atlas/shared';
import { projectReposService } from './project-repos.js';
import { workflowsService } from './workflows.js';
import { randomUUID } from 'crypto';
import { broadcastSSE } from '../routes/events.js';
import { refreshStreamScopes, refreshTeamStreams } from './sse-streams.js';
import { ApiError } from '../utils/errors.js';

/**
 * Reject any workspace / git path that contains a path-traversal component
 * (`..`). Absolute paths and simple relative-or-empty strings are accepted.
 * Used as a guard in `create` and `update` to prevent callers from storing a
 * path that could escape the intended workspace root when later resolved.
 */
export function rejectTraversalPath(p: string | undefined, field = 'git_path'): void {
    if (!p) return;
    const normalized = path.normalize(p);
    // path.normalize('../../etc/passwd') → '../../etc/passwd' on POSIX /
    // '..\\..\etc\\passwd' on Windows — both contain '..'.
    const parts = normalized.split(/[/\\]/);
    if (parts.includes('..')) {
        throw new Error(`${field} must not contain path-traversal components (got "${p}")`);
    }
}

// "Last activity" must move when ANYTHING in the project changes — guardrail
// edits, item edits: a single MAX over project.updated_at,
// guardrail.updated_at and items.updated_at.
const LAST_ACTIVITY_SQL = sql<string>`
    GREATEST(
      p.updated_at,
      COALESCE((SELECT MAX(updated_at) FROM project_guardrails pg WHERE pg.project_id = p.id), p.updated_at),
      COALESCE((SELECT MAX(updated_at) FROM items_live i WHERE i.project_id = p.id), p.updated_at)
    )
`;

const TEAM_NAME_SQL = sql<string | null>`(SELECT t.name FROM teams t WHERE t.id = p.team_id)`;

// 074 dropped the `retired` reason. A prefix is now either live (still
// attached to an existing project) or free for reuse — deletion no longer
// permanently retires the 3-letter key.
export type PrefixCollisionReason = 'in_use';

export class PrefixCollisionError extends Error {
    reason: PrefixCollisionReason;
    conflict: string;
    constructor(reason: PrefixCollisionReason, conflict: string) {
        super(`Issue key prefix already used by "${conflict}"`);
        this.reason = reason;
        this.conflict = conflict;
    }
}

async function checkPrefixAvailable(
    prefix: string,
): Promise<{ available: true } | { available: false; reason: PrefixCollisionReason; conflict: string }> {
    const live = await db
        .selectFrom('projects')
        .select('name')
        .where('issue_key_prefix', '=', prefix)
        .executeTakeFirst();
    if (live) return { available: false, reason: 'in_use', conflict: live.name };
    return { available: true };
}

function projectFromRow(r: Record<string, unknown>): IProject {
    return {
        id: r['id'] as string,
        name: r['name'] as string,
        issue_key_prefix: r['issue_key_prefix'] as string,
        description: r['description'] as string,
        status: r['status'] as string,
        guardrails_md: r['guardrails_md'] as string,
        default_workflow_id: (r['default_workflow_id'] as string | null) ?? null,
        jira_status_map: (r['jira_status_map'] as IProject['jira_status_map']) ?? null,
        created_at: r['created_at'] as string,
        updated_at: r['updated_at'] as string,
        // Every reader selects LAST_ACTIVITY_SQL, a GREATEST over non-null timestamps.
        last_activity_at: r['last_activity_at'] as string,
        team_id: (r['team_id'] as string | null) ?? null,
        team_name: (r['team_name'] as string | null) ?? null,
        branch_prefix: r['branch_prefix'] as string,
        shared_runners: r['shared_runners'] as boolean,
        required_tools: (r['required_tools'] as string[] | null) ?? [],
    };
}

export const projectsService = {
    async list(): Promise<IProject[]> {
        const rows = await db
            .selectFrom('projects as p')
            .select((_eb) => [
                'p.id',
                'p.name',
                'p.issue_key_prefix',
                'p.description',
                'p.status',
                'p.guardrails_md',
                'p.default_workflow_id',
                'p.jira_status_map',
                'p.created_at',
                'p.updated_at',
                LAST_ACTIVITY_SQL.as('last_activity_at'),
                'p.team_id',
                TEAM_NAME_SQL.as('team_name'),
                'p.branch_prefix',
                'p.shared_runners',
                'p.required_tools',
            ])
            .orderBy('p.created_at', 'desc')
            .execute();
        return rows.map((r) => projectFromRow(r as never));
    },

    // Page-scoped variant of list() for the Projects table — the full list()
    // is still used by Onboarding prefetch and internal connect-check, but the
    // visible /projects page should not fetch every row just to render twenty.
    async listPaged(
        opts: {
            page: number;
            limit: number;
        },
        visible: readonly string[] | null = null,
    ): Promise<{ rows: IProject[]; total: number; page: number; limit: number }> {
        const page = Math.max(1, Math.floor(opts.page) || 1);
        const limit = Math.min(100, Math.max(1, Math.floor(opts.limit) || 20));
        const offset = (page - 1) * limit;

        const [rowsRes, totalRes] = await Promise.all([
            db
                .selectFrom('projects as p')
                .select((_eb) => [
                    'p.id',
                    'p.name',
                    'p.issue_key_prefix',
                    'p.description',
                    'p.status',
                    'p.guardrails_md',
                    'p.default_workflow_id',
                'p.jira_status_map',
                    'p.created_at',
                    'p.updated_at',
                    LAST_ACTIVITY_SQL.as('last_activity_at'),
                    'p.team_id',
                    TEAM_NAME_SQL.as('team_name'),
                    'p.branch_prefix',
                    'p.shared_runners',
                    'p.required_tools',
                ])
                .$call((q) => scopeProjects(q, 'p.id', visible))
                .orderBy('p.created_at', 'desc')
                .limit(limit)
                .offset(offset)
                .execute(),
            db
                .selectFrom('projects')
                .select(({ fn }) => [fn.countAll<string>().as('total')])
                .$call((q) => scopeProjects(q, 'projects.id', visible))
                .executeTakeFirst(),
        ]);

        const rows = rowsRes.map((r) => projectFromRow(r as never));
        const total = Number(totalRes!.total);
        return { rows, total, page, limit };
    },

    /**
     * Per-project Task totals for the /projects list, so it needn't download
     * every Task. Same scope as `tasksService.list()`: a Task done more than 7
     * days ago is archived; `sub_task_count` counts each listed Task's live
     * sub-tasks. `assignee_agent_ids` (Tasks only) drive the category filter.
     */
    async taskSummary(work: IWorkScope | null = null): Promise<
        Array<{ project_id: string; task_count: number; sub_task_count: number; assignee_agent_ids: string[] }>
    > {
        const { rows } = await sql<{
            project_id: string;
            task_count: string;
            sub_task_count: string;
            assignee_agent_ids: string[];
        }>`
            SELECT t.project_id,
                   COUNT(*) AS task_count,
                   COALESCE(SUM(sc.n), 0) AS sub_task_count,
                   COALESCE(ARRAY_AGG(DISTINCT t.assignee_agent_id)
                       FILTER (WHERE t.assignee_agent_id IS NOT NULL), '{}') AS assignee_agent_ids
            FROM items_live t
            LEFT JOIN (
                SELECT parent_id, COUNT(*) AS n FROM items_live
                WHERE type = 'sub_task' GROUP BY parent_id
            ) sc ON sc.parent_id = t.id
            WHERE t.type = 'task'
              AND (t.status <> 'done' OR t.updated_at >= NOW() - INTERVAL '7 days')
              AND ${workWhere(work, ...itemWorkCols('t'))}
            GROUP BY t.project_id
        `.execute(db);
        return rows.map((r) => ({
            project_id: r.project_id,
            task_count: Number(r.task_count),
            sub_task_count: Number(r.sub_task_count),
            assignee_agent_ids: r.assignee_agent_ids,
        }));
    },

    async get(id: string): Promise<IProject | undefined> {
        const row = await db
            .selectFrom('projects as p')
            .select((_eb) => [
                'p.id',
                'p.name',
                'p.issue_key_prefix',
                'p.description',
                'p.status',
                'p.guardrails_md',
                'p.default_workflow_id',
                'p.jira_status_map',
                'p.created_at',
                'p.updated_at',
                LAST_ACTIVITY_SQL.as('last_activity_at'),
                'p.team_id',
                TEAM_NAME_SQL.as('team_name'),
                'p.branch_prefix',
                'p.shared_runners',
                'p.required_tools',
            ])
            .where('p.id', '=', id)
            .executeTakeFirst();
        return row ? projectFromRow(row as never) : undefined;
    },

    checkPrefix: checkPrefixAvailable,

    async create(data: {
        name: string;
        issue_key_prefix: string;
        description?: string;
    }, creatorUserId: string | null = null): Promise<IProject> {
        const id = randomUUID();
        await db.transaction().execute(async (trx) => {
            const check = await checkPrefixAvailable(data.issue_key_prefix);
            if (!check.available) {
                throw new PrefixCollisionError(check.reason, check.conflict);
            }
            await trx
                .insertInto('projects')
                .values({
                    id,
                    name: data.name,
                    issue_key_prefix: data.issue_key_prefix,
                    description: data.description ?? '',
                })
                .execute();
            await trx
                .insertInto('project_issue_counters')
                .values({ project_id: id, last_seq: 0 })
                .execute();
            // Whoever creates a project administers it.
            if (creatorUserId) {
                await trx.insertInto('project_members').values({ project_id: id, user_id: creatorUserId, role: 'admin' }).execute();
            }
        });
        if (creatorUserId) await refreshStreamScopes(creatorUserId);
        // The sidenav `projects` badge and the dashboard `projectCount` KPI both
        // just went stale, as does any open /projects list. Nothing pushed on a
        // plain create, so the badge sat one behind until a hard reload.
        broadcastSSE({ type: 'counts_changed' }, { projectId: id });
        return (await this.get(id))!;
    },

    async update(
        id: string,
        data: {
            name?: string | undefined;
            description?: string | undefined;
            status?: string | undefined;
            guardrails_md?: string | undefined;
            default_workflow_id?: string | null | undefined;
            jira_status_map?: IProject['jira_status_map'] | undefined;
            team_id?: string | null | undefined;
            branch_prefix?: string | undefined;
            shared_runners?: boolean | undefined;
            required_tools?: string[] | undefined;
        },
    ): Promise<IProject> {
        const keys = Object.keys(data).filter((k) => data[k as keyof typeof data] !== undefined);
        if (keys.length === 0) return (await this.get(id))!;
        // Same rule the Task rail enforces, so the form never preselects a
        // workflow that would then refuse the Task it just created.
        if (data.default_workflow_id) await workflowsService.assertTakesTasks(data.default_workflow_id, id);
        if (data.team_id && !(await db.selectFrom('teams').select('id').where('id', '=', data.team_id).executeTakeFirst())) {
            throw new ApiError('validation_error', 'No team with that id', 400);
        }
        // Who gains or loses access through a team: the old team's people and the new one's.
        const before =
            data.team_id !== undefined
                ? ((await db.selectFrom('projects').select('team_id').where('id', '=', id).executeTakeFirst())?.team_id ?? null)
                : null;
        const { jira_status_map, ...rest } = data;
        await db
            .updateTable('projects')
            .set({
                ...rest,
                ...(jira_status_map !== undefined
                    ? { jira_status_map: jira_status_map === null ? null : JSON.stringify(jira_status_map) }
                    : {}),
            } as never)
            .where('id', '=', id)
            .execute();
        if (data.team_id !== undefined && data.team_id !== before) {
            await refreshTeamStreams([before, data.team_id]);
        }
        // A rename changes the project label on every page that shows it.
        broadcastSSE({ type: 'counts_changed' }, { projectId: id });
        return (await this.get(id))!;
    },

    async delete(id: string): Promise<void> {
        // CASCADE wipes counters + children (items, schedules, guardrails,
        // env vars, item_links, comments, issue_events, agent_runs). The
        // 074 migration dropped the BEFORE-DELETE trigger that used to
        // permanently retire `issue_key_prefix` — the prefix is free for
        // reuse the moment this DELETE commits.
        // Members' streams keep the id until their scope reloads, so they still hear this.
        await db.deleteFrom('projects').where('id', '=', id).execute();
        // CASCADE took this project's Tasks, sub-tasks and runs with it, so every
        // sidenav badge moves — not just `projects`.
        broadcastSSE({ type: 'counts_changed' }, { projectId: id });
    },

    async count(): Promise<number> {
        const r = await db
            .selectFrom('projects')
            .select(({ fn }) => fn.countAll<string>().as('n'))
            .executeTakeFirst();
        return Number(r!.n);
    },

    async createFromClone(data: {
        name: string;
        issue_key_prefix: string;
        git_url: string;
        git_path: string;
        credential_id: string | null;
        default_branch: string;
        description?: string;
    }): Promise<{ project: IProject; repo: IProjectRepo }> {
        rejectTraversalPath(data.git_path);
        const id = randomUUID();
        let repo: IProjectRepo;
        await db.transaction().execute(async (trx) => {
            const check = await checkPrefixAvailable(data.issue_key_prefix);
            if (!check.available) {
                throw new PrefixCollisionError(check.reason, check.conflict);
            }
            await trx
                .insertInto('projects')
                .values({
                    id,
                    name: data.name,
                    issue_key_prefix: data.issue_key_prefix,
                    description: data.description ?? '',
                })
                .execute();
            await trx
                .insertInto('project_issue_counters')
                .values({ project_id: id, last_seq: 0 })
                .execute();
            repo = await projectReposService.insert(
                {
                    project_id: id,
                    name: projectReposService.slug(basename(data.git_path) || data.name),
                    git_url: data.git_url,
                    git_path: data.git_path,
                    credential_id: data.credential_id,
                    default_branch: data.default_branch,
                },
                trx
            );
        });
        // Same as create — the folder-attach route and the clone runner both
        // land here. The runner also emits `clone_completed`; the route emitted
        // nothing at all.
        broadcastSSE({ type: 'counts_changed' }, { projectId: id });
        // eslint-disable-next-line @typescript-eslint/no-non-null-assertion -- the transaction above always assigns it or throws
        return { project: (await this.get(id))!, repo: repo! };
    },
};
