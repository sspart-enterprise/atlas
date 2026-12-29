// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { itemWorkCols, scopeProjects, workWhere, type IWorkScope } from './authz.js';
import { sql } from 'kysely';
import { db } from '../db/kysely-client.js';
import { rowToSubTask, rowToTask } from './items.js';
import { DONE_LIST_CAP } from './tasks.js';
import type {
    IIssueTreeNode,
    IIssueTreeResponse,
    IProject,
    ISubTask,
    ITask,
} from '@atlas/shared';

interface BuildOpts {
    projectId?: string | undefined;
    /** From `visibleProjectIds`; null = every project. */
    visible?: readonly string[] | null;
    /** Done Tasks listed at most (most recently done first); see `DONE_LIST_CAP`. */
    doneCap?: number;
    /** From `workScope`; null = everyone's. Sub-tasks follow their Task. */
    work?: IWorkScope | null;
}

function projectFromRow(r: Record<string, unknown>): IProject {
    return {
        id: r['id'] as string,
        name: r['name'] as string,
        issue_key_prefix: r['issue_key_prefix'] as string,
        description: r['description'] as string,
        status: r['status'] as string,
        guardrails_md: r['guardrails_md'] as string,
        default_workflow_id: r['default_workflow_id'] as string | null,
        jira_status_map: (r['jira_status_map'] as IProject['jira_status_map']) ?? null,
        created_at: r['created_at'] as string,
        updated_at: r['updated_at'] as string,
        last_activity_at: r['updated_at'] as string,
        team_id: (r['team_id'] as string | null) ?? null,
        team_name: (r['team_name'] as string | null) ?? null,
        branch_prefix: r['branch_prefix'] as string,
        shared_runners: r['shared_runners'] as boolean,
        required_tools: (r['required_tools'] as string[] | null) ?? [],
    };
}

export async function buildIssueTree(opts: BuildOpts = {}): Promise<IIssueTreeResponse> {
    const { projectId, visible = null, doneCap = DONE_LIST_CAP, work = null } = opts;

    // 1. Pull every item for the scope in one query: open Tasks plus the most
    // recent `doneCap` done in the last 7 days (the same cap as `GET /api/tasks`,
    // so Project Detail does not grow with throughput), and those Tasks'
    // sub-tasks that are open or done in the last 7 days. The archive is never
    // listed here; `/api/search` reaches it.
    const ids = () => {
        const q = db.selectFrom('items_live').select('id');
        return scopeProjects(projectId ? q.where('project_id', '=', projectId) : q, 'project_id', visible).where(
            workWhere(work, ...itemWorkCols('items_live')),
        );
    };
    const recentWindow = sql<boolean>`updated_at >= NOW() - INTERVAL '7 days'`;
    const recentDone = ids()
        .where('type', '=', 'task')
        .where('status', '=', 'done')
        .where(recentWindow)
        .orderBy('updated_at', 'desc')
        .limit(doneCap);
    const keptTasks = ids()
        .where('type', '=', 'task')
        .where((eb) => eb.or([eb('status', '<>', 'done'), eb('id', 'in', recentDone)]));
    const allItems = await db
        .selectFrom('items_live')
        .selectAll()
        .where((eb) => eb.or([eb('status', '<>', 'done'), recentWindow]))
        .where((eb) => eb.or([eb('id', 'in', keptTasks), eb('parent_id', 'in', keptTasks)]))
        .orderBy('updated_at', 'desc')
        .execute();

    const tasks: ITask[] = [];
    const subTasks: ISubTask[] = [];
    for (const r of allItems) {
        if (r.type === 'task') tasks.push(rowToTask(r as never));
        else subTasks.push(rowToSubTask(r as never));
    }

    // 2. Projects — just the one when scoped, else the (small) table in full.
    let projectsQ = db
        .selectFrom('projects')
        .selectAll('projects')
        .select(sql<string | null>`(SELECT t.name FROM teams t WHERE t.id = projects.team_id)`.as('team_name'));
    if (projectId) projectsQ = projectsQ.where('id', '=', projectId);
    projectsQ = scopeProjects(projectsQ, 'id', visible);
    const projectRows = await projectsQ.execute();
    const projects = projectRows.map((r) => projectFromRow(r as never));
    const projectById = new Map(projects.map((p) => [p.id, p]));
    const taskById = new Map(tasks.map((t) => [t.id, t]));

    // ── Assemble ───────────────────────────────────────────────────────────
    const childrenByTask = new Map<string, IIssueTreeNode[]>();
    for (const st of subTasks) {
        const task = taskById.get(st.task_id);
        // A sub-task whose Task fell out of scope (archived) drops with it.
        if (!task) continue;
        const project = projectById.get(task.project_id);
        // FK guarantees the project resolves.
        /* v8 ignore next */
        if (!project) continue;
        const arr = childrenByTask.get(task.id) ?? [];
        arr.push({
            id: st.id,
            kind: 'sub_task',
            short_id: st.id,
            title: st.title,
            status: st.status,
            assignee_agent_id: st.assignee_agent_id,
            reporter_agent_id: st.reporter_agent_id,
            created_at: st.created_at,
            updated_at: st.updated_at,
            project_id: project.id,
            project_name: project.name,
            task_id: task.id,
            task_title: task.title,
            children: [],
        });
        childrenByTask.set(task.id, arr);
    }

    const topLevel: IIssueTreeNode[] = [];
    for (const t of tasks) {
        const project = projectById.get(t.project_id);
        // FK guarantees the project resolves.
        /* v8 ignore next */
        if (!project) continue;
        topLevel.push({
            id: t.id,
            kind: 'task',
            short_id: t.id,
            title: t.title,
            status: t.status,
            assignee_agent_id: t.assignee_agent_id,
            reporter_agent_id: t.reporter_agent_id,
            created_at: t.created_at,
            updated_at: t.updated_at,
            project_id: project.id,
            project_name: project.name,
            task_id: null,
            task_title: null,
            children: childrenByTask.get(t.id) ?? [],
        });
    }
    topLevel.sort((a, b) => (b.updated_at > a.updated_at ? 1 : -1));

    return { projects, tree: topLevel, tasks };
}
