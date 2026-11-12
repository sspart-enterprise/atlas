import { scopeProjects, scopeProjectsOrNull } from './authz.js';
// What each workflow is working on and has lined up (ADR 0015). Read-only;
// dispatch itself lives in `workflow-engine.ts` (`tickWorkflowDispatch`).

import type { ITask, IWorkflow, IWorkflowQueue, IWorkflowRunSummary } from '@atlas/shared';
import { db } from '../db/kysely-client.js';
import { budgetBlock, budgetSubjectFor } from './budgets.js';
import { dispatchOrder } from './dispatch-order.js';
import { rowToTask } from './items.js';
import { executionMode, RUNNER_WAIT, runnerFit } from './runner-exec.js';
import { dispatchBlockers } from './workflow-engine.js';
import { asRunSummary, workflowsService } from './workflows.js';

const LIVE = ['running', 'waiting_for_owner'] as const;
const LOGIN_WAITS = new Set<string>([RUNNER_WAIT.gh, RUNNER_WAIT.glab]);
/** A wait that depends on the Task's repos or project, not only on its owner: filed under the Task. */
const perTask = (reason: string) => LOGIN_WAITS.has(reason) || reason.startsWith(RUNNER_WAIT.tool(''));

/**
 * Why queued Tasks cannot start on any runner open to them (`runnerFit`, the
 * check dispatch itself makes), judged per owner, project and repos since a
 * project may allow shared runners and each repo's host needs its own CLI login.
 * Owned Tasks report by owner (the Queue names them); a Task with no owner,
 * which only a shared runner can take, a missing CLI login, which depends
 * on the Task's repos, and a missing tool, which depends on its project, by Task id.
 */
async function runnerWaitReasons(
    entries: Array<{ workflow: IWorkflow; queued: ITask[] }>,
): Promise<{ byOwner: Record<string, string>; byTask: Record<string, string> }> {
    const byOwner: Record<string, string> = {};
    const byTask: Record<string, string> = {};
    if (executionMode() !== 'runner') return { byOwner, byTask };
    const fits = new Map<string, Promise<{ runner_id: string } | { reason: string }>>();
    for (const { workflow, queued } of entries) {
        for (const task of queued) {
            const owner = task.owner_user_id ?? null;
            if (owner && byOwner[owner]) continue;
            const key = `${owner}:${task.project_id}:${workflow.id}:${task.repo_ids.join(',')}`;
            if (!fits.has(key)) fits.set(key, runnerFit(owner, workflow, task.project_id, task.repo_ids));
            const fit = await fits.get(key);
            if (fit && 'reason' in fit) {
                if (owner && !perTask(fit.reason)) byOwner[owner] = fit.reason;
                else byTask[task.id] = fit.reason;
            }
        }
    }
    return { byOwner, byTask };
}

/**
 * Why dispatch skips each queued Task right now, first that applies (decision 9):
 * over budget, an unmet dependency, its repo is busy. A Task with none is only
 * waiting its turn and has no entry.
 */
async function taskWaitReasons(
    entries: Array<{ workflow: IWorkflow; queued: ITask[] }>,
): Promise<Record<string, string>> {
    const reasons: Record<string, string> = {};
    const withTasks = entries.filter((e) => e.queued.length > 0);
    if (withTasks.length === 0) return reasons;
    // `IWorkflow` does not carry run_as_user_id, which budgetSubjectFor needs.
    const runAs = new Map(
        (await db.selectFrom('workflows').select(['id', 'run_as_user_id', 'project_id']).where('id', 'in', withTasks.map((e) => e.workflow.id)).execute())
            .map((w) => [w.id, w]),
    );
    const budgets = new Map<string, Promise<string | null>>();
    for (const { workflow, queued } of withTasks) {
        for (const task of queued) {
            // runAs holds every id in withTasks: they come from the same workflows list.
            const wf = runAs.get(workflow.id) as { run_as_user_id: string | null; project_id: string | null };
            const who = budgetSubjectFor({ owner_user_id: task.owner_user_id ?? null, project_id: task.project_id }, wf);
            const key = `${who.userId}:${who.projectId}`;
            if (!budgets.has(key)) budgets.set(key, budgetBlock(who));
            const block = await budgets.get(key);
            if (block) reasons[task.id] = block;
        }
    }
    const ids = withTasks.flatMap((e) => e.queued.map((t) => t.id)).filter((id) => !reasons[id]);
    for (const { id, deps, full } of await dispatchBlockers(ids)) {
        if (deps.length > 0) {
            reasons[id] = deps.length === 1
                ? `Waiting for ${deps[0]} to be done`
                : `Waiting for ${deps[0]} and ${deps.length - 1} more to be done`;
        } else if (full) {
            reasons[id] = full.limit === 1
                ? `Waiting for ${full.holder_id} to finish in the same repo`
                : `Waiting for ${full.repo_name}: ${full.limit} Tasks are already running there.`;
        }
    }
    return reasons;
}

/** The dashboard's slice of the queue: live runs in full, waiting Tasks only counted. */
export interface IDashboardPipelines {
    runs: Array<IWorkflowRunSummary & { workflow_name: string }>;
    queued: Array<{ workflow_id: string; workflow_name: string; count: number }>;
    unassigned: number;
}

// Tasks waiting for dispatch: `ready` (and `draft`, only to feed `unassigned`)
// with no live run. Listed in the same order dispatch picks them (`dispatchOrder`),
// with the Tasks dispatch skips for now among them (`taskWaitReasons` says why).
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
            waitingTasks(projectId, visible).selectAll('i').$call(dispatchOrder).execute(),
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
        const [runnerReasons, taskReasons] = await Promise.all([runnerWaitReasons(entries), taskWaitReasons(entries)]);
        return {
            // A project-run (`none`) workflow never has Tasks queued; it shows
            // only while one of its runs is live, so the page lists everything
            // Atlas is doing right now.
            workflows: entries.filter(
                (e) => e.workflow.input_kind === 'item' || e.running.length + e.waiting.length > 0
            ),
            unassigned: tasks.filter((t) => t.workflow_id === null),
            owners_without_runner: Object.keys(runnerReasons.byOwner),
            runner_wait_reasons: runnerReasons.byOwner,
            // A more specific reason (budget, dependency, busy repo) wins.
            task_wait_reasons: { ...runnerReasons.byTask, ...taskReasons },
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
