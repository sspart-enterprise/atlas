import { scopeProjects, scopeProjectsOrNull } from './authz.js';
// What each workflow is working on and has lined up (ADR 0015). Read-only;
// dispatch itself lives in `workflow-engine.ts` (`tickWorkflowDispatch`).

import type { IWorkflow, IWorkflowQueue, IWorkflowRunSummary } from '@atlas/shared';
import { db } from '../db/kysely-client.js';
import { rowToTask } from './items.js';
import { executionMode } from './runner-exec.js';
import { onlineRunnerIds } from './runner-rpc.js';
import { asRunSummary, workflowsService } from './workflows.js';

const LIVE = ['running', 'waiting_for_owner'] as const;

/** Spec §7.5: owners of queued Tasks with no runner online — the Queue says their Tasks wait. */
async function ownersWithoutRunner(queued: Array<{ owner_user_id?: string | null }>): Promise<string[]> {
    if (executionMode() !== 'runner') return [];
    const owners = [...new Set(queued.map((t) => t.owner_user_id).filter((id): id is string => Boolean(id)))];
    if (owners.length === 0) return [];
    const online = new Set(onlineRunnerIds());
    const rows = await db.selectFrom('runners').select(['id', 'user_id']).where('user_id', 'in', owners).where('revoked_at', 'is', null).execute();
    const covered = new Set(rows.filter((r) => online.has(r.id)).map((r) => r.user_id));
    return owners.filter((id) => !covered.has(id));
}

/** The dashboard's slice of the queue: live runs in full, waiting Tasks only counted. */
export interface IDashboardPipelines {
    runs: Array<IWorkflowRunSummary & { workflow_name: string }>;
    queued: Array<{ workflow_id: string; workflow_name: string; count: number }>;
    unassigned: number;
}

// Tasks waiting for dispatch: `ready` (and `draft`, only to feed `unassigned`)
// with no live run, in dispatch order (`oldestReadyItem`).
function waitingTasks(projectId?: string, visible: readonly string[] | null = null) {
    let q = db
        .selectFrom('items_live as i')
        .where('i.type', '=', 'task')
        // `draft` is here only to feed `unassigned` below. A Jira source
        // with no workflow deliberately leaves its Task a draft (ADR 0016),
        // and a draft with no workflow used to appear nowhere at all — the
        // notification was the single trace of it. Dispatch still only ever
        // takes `ready`, so listing it changes nothing about what runs.
        .where('i.status', 'in', ['draft', 'ready'])
        .where(({ not, exists, selectFrom }) =>
            not(
                exists(
                    selectFrom('workflow_runs as wr')
                        .select('wr.id')
                        .whereRef('wr.item_id', '=', 'i.id')
                        .where('wr.status', 'in', LIVE)
                )
            )
        );
    if (projectId) q = q.where('i.project_id', '=', projectId);
    q = scopeProjects(q, 'i.project_id', visible);
    return q;
}

function liveRuns(workflowIds: string[], visible: readonly string[] | null = null) {
    return workflowIds.length === 0
        ? Promise.resolve([])
        : db
              .selectFrom('workflow_runs as wr')
              .leftJoin('items as i', 'i.id', 'wr.item_id')
              .selectAll('wr')
              .select('i.title as item_title')
              .where('wr.workflow_id', 'in', workflowIds)
              .where('wr.parent_workflow_run_id', 'is', null)
              .where('wr.status', 'in', LIVE)
              .$call((q) => scopeProjectsOrNull(q, 'wr.project_id', visible))
              .orderBy('wr.started_at', 'asc')
              .execute()
              .then((rows) => rows.map((r) => asRunSummary(r as never)));
}

export const workflowQueueService = {
    async get(projectId?: string, visible: readonly string[] | null = null): Promise<IWorkflowQueue> {
        // Sub-task workflows only run inside a Task's run, so they never queue.
        const workflows = (await workflowsService.list(projectId, visible)).filter(
            (w) => w.input_kind !== 'sub_task'
        );
        const ids = workflows.map((w) => w.id);

        const [runs, taskRows] = await Promise.all([
            liveRuns(ids, visible),
            waitingTasks(projectId, visible).selectAll('i').orderBy('i.updated_at', 'asc').execute(),
        ]);
        const tasks = taskRows.map((r) => rowToTask(r as never));

        const entries = workflows.map((workflow) => ({
            workflow,
            running: runs.filter((r) => r.workflow_id === workflow.id && r.status === 'running'),
            waiting: runs.filter(
                (r) => r.workflow_id === workflow.id && r.status === 'waiting_for_owner'
            ),
            queued: tasks.filter((t) => t.workflow_id === workflow.id && t.status === 'ready'),
        }));
        return {
            // A project-run (`none`) workflow never has Tasks queued; it shows
            // only while one of its runs is live, so the page lists everything
            // Atlas is doing right now.
            workflows: entries.filter(
                (e) => e.workflow.input_kind === 'item' || e.running.length + e.waiting.length > 0
            ),
            unassigned: tasks.filter((t) => t.workflow_id === null),
            owners_without_runner: await ownersWithoutRunner(tasks.filter((t) => t.status === 'ready' && t.workflow_id !== null)),
        };
    },

    /**
     * What the dashboard's Running now panel shows, without shipping every
     * waiting Task: on a large backlog `get()` is hundreds of KB of Tasks the
     * panel only counts.
     */
    async dashboardSummary(visible: readonly string[] | null = null): Promise<IDashboardPipelines> {
        const workflows = (await workflowsService.list(undefined, visible)).filter(
            (w) => w.input_kind !== 'sub_task'
        );
        const byId = new Map(workflows.map((w) => [w.id, w]));
        const [runs, counts] = await Promise.all([
            liveRuns(workflows.map((w) => w.id), visible),
            waitingTasks(undefined, visible)
                .select(['i.workflow_id', 'i.status'])
                .select(({ fn }) => fn.countAll<string>().as('n'))
                .groupBy(['i.workflow_id', 'i.status'])
                .execute(),
        ]);
        return {
            // liveRuns and the counts below only ever carry ids from `workflows`.
            runs: runs.map((r) => ({ ...r, workflow_name: (byId.get(r.workflow_id) as IWorkflow).name })),
            queued: counts
                .filter(
                    (c) => c.status === 'ready' && c.workflow_id !== null && byId.has(c.workflow_id)
                )
                .map((c) => ({
                    workflow_id: c.workflow_id as string,
                    workflow_name: (byId.get(c.workflow_id as string) as IWorkflow).name,
                    count: Number(c.n),
                })),
            unassigned: counts
                .filter((c) => c.workflow_id === null)
                .reduce((n, c) => n + Number(c.n), 0),
        };
    },
};
