// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
// Workflow engine (ADR 0014, ADR 0015).
//
// A workflow run owns one worktree + branch for its whole life. Each agent
// node is an ordinary `agent_runs` row spawned through `spawnAgentRun`; the
// runner reports every terminal step back through `onStepFinished`, and the
// engine picks the next node from the run's frozen `graph_snapshot`. Nothing
// here waits on the scheduler tick: the next node spawns as soon as the
// previous one finishes. Push, PR and worktree cleanup happen once, at End.
//
// A Task run's Sub-tasks step works the Task's sub-tasks one at a time: each
// gets a child run (`parent_workflow_run_id`) of the step's sub-workflow that
// shares the parent's worktree and branch and never delivers. A child that
// parks parks its parent; a child that finishes hands back to the parent.
//
// A project run's For-each step starts one child run (`repo_id`) of its loop
// workflow per repo, up to `max_parallel` at once. Each child has its own
// branch, worktree and PR; one that finishes, skips or parks reports back
// through `onForeachChildDone`, which starts the next repo or, once none is
// pending or running, routes the parent (design 2026-12-08, calls 1-11).
//
// Git helpers (`ensureWorktree`, `pushWorktree`, `openPullRequest`,
// `cleanupWorktreeAfterPush`) each take `withProjectGitLock` internally and
// the lock is not re-entrant — never wrap them in another lock here.

import { randomUUID } from 'node:crypto';
import { existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { Cron } from 'croner';
import {
    validateWorkflowGraph,
    evaluateCondition,
    parseConditionExpression,
    buildHttpRequest,
    secretRefs,
    foreachChildState,
    type ActionResult,
    type IFailureHint,
    type IForeachProgress,
    type IProjectRepo,
    type IRunOutcome,
    type IWorkflowGraph,
    type IWorkflowNode,
    type IssueType,
    type WorkflowParkKind,
    type WorkflowRunStatus,
} from '@atlas/shared';
import { sql, type Kysely, type RawBuilder } from 'kysely';
import { withCredit } from './credit.js';
import { db } from '../db/kysely-client.js';
import type { DB } from '../db/types.js';
import { broadcastSSE } from '../routes/events.js';
import { dispatchOrder } from './dispatch-order.js';
import { failureHint, hintForOthers } from './failure-hints.js';
import { loadHintContext } from './failure-hint-context.js';
import { itemScope, projectScope } from './sse-streams.js';
import { eventsLog } from './events-log.js';
import { notificationsService, plainNotice } from './notifications.js';
import { sendExternalForEach } from './external-notifications.js';
import { appLog } from './app-log.js';
import { externalLinks } from './external-links.js';
import { opensOnServer, prProviderFor, providerFor, type PullRequests } from './git-providers/index.js';
import { commentsService } from './comments.js';
import { assertDepsAllDoneForDispatch } from './dependency-guard.js';
import { decideRunRouting } from './agent-runner-outcome-routing.js';
import { runNamedCommand } from './verification-gate.js';
import { resolveSecrets, runExtractAction, runHttpAction } from './workflow-actions.js';
import { labelPrefix, loadRunVars, mergeRunVars, varsEnv } from './workflow-vars.js';
import { recordGateResult } from './run-gate-results.js';
import { runReceiptLines } from './run-receipt.js';
import { checkLogPath, writeScriptStepLog } from './script-step-log.js';
import { serverWorkspacePath } from '../config.js';
import { recordRunEvent } from './workflow-run-events.js';
import {
    WORKTREE_BRANCH_RE,
    ensureWorktree,
    pushWorktree,
    cleanupWorktreeAfterPush,
    syncWorktreeWithBase,
    unfinishedMergeIn,
} from './worktree-orchestrator.js';
import { buildGitAuth, cleanupGitConfig } from './git-credentials.js';
import { CredentialMismatchError } from './git-providers/provider-id.js';
import { gitInvokeEnv } from './git-env.js';
import { runRepos } from './run-repos.js';
import { branchUrl } from './project-repos.js';
import { fileList, syncWithBase, unfinishedMerge, type GitRun, type SyncBaseResult } from './sync-base.js';
import { redactSecretValues } from './project-setup-runner.js';
import { stageArgs } from './atlas-artifacts.js';
import { spawnAgentRun, cancelRun } from './agent-runner.js';
import { isRetryableStepError } from './step-error-retry.js';
import { assertWithinBudget, budgetBlock, budgetSubjectFor, OverBudgetError } from './budgets.js';
import { executionMode, isRunnerGone, pickRunner, RUNNER_WAIT, runnerCommand, runnerFit, runnerGitOp, runnerPrepare, runnerStepExec, secretValues } from './runner-exec.js';
import { cancelWorkflowRunJobs, isRunnerOnline, workflowHooks } from './runner-rpc.js';
import { withAdvisoryLock } from './cluster-lock.js';
import { blockedSummary, countOf, FOREACH_DEFAULT_PARALLEL, foreachVerdict, latestChildPerRepo, planForeach } from './workflow-foreach.js';
import { RUNNER_LOST_MARKER } from './agent-runner-remote.js';

const exec = promisify(execFile);

// A `running` workflow run with no live step for this long is presumed
// orphaned (API restart, a terminal path that never reported back). Longer
// than the worst End push + PR so delivery isn't mistaken for a hang.
export const WORKFLOW_RECONCILE_AFTER_MS = 10 * 60 * 1000;

// How long a crashed step waits before its one automatic retry. Long enough
// for a dropped connection or a restarting API to come back; far inside the
// reconcile window above, so the waiting run is never mistaken for an orphan.
export const STEP_RETRY_BACKOFF_MS = 30 * 1000;

export type WorkflowStartErrorCode = 'not_found' | 'invalid' | 'conflict';

export class WorkflowStartError extends Error {
    constructor(
        public readonly code: WorkflowStartErrorCode,
        message: string,
        /** A `conflict` only the Owner can clear (a missing CLI or login, no runner with a label), not a busy slot. */
        public readonly setup: boolean = false,
        /** The bare wait reason (`RUNNER_WAIT`), for messages that group repos by it. */
        public readonly reason?: string,
    ) {
        super(message);
        this.name = 'WorkflowStartError';
    }
}

interface RunRow {
    id: string;
    started_by_user_id: string | null;
    workflow_id: string;
    item_id: string | null;
    project_id: string | null;
    status: WorkflowRunStatus;
    graph_snapshot: IWorkflowGraph;
    parent_workflow_run_id: string | null;
    parent_node_id: string | null;
    current_node_id: string | null;
    parked_node_id: string | null;
    loop_count: number;
    gate_rounds: number;
    branch: string | null;
    worktree_path: string | null;
    setup_done: boolean;
    started_at: string;
    /** The runner this run is pinned to; null = in-process. */
    runner_id: string | null;
    /** A For-each child: the one repo it works on (it has no item); NULL once the repo is deleted. */
    repo_id: string | null;
    /** A For-each repo child (migration 064). The kind test: `repo_id` goes NULL when its repo is deleted. */
    foreach_child: boolean;
}

async function loadRun(runId: string): Promise<RunRow | undefined> {
    const row = await db.selectFrom('workflow_runs').selectAll().where('id', '=', runId).executeTakeFirst();
    return row as unknown as RunRow | undefined;
}

async function loadWorkflow(workflowId: string) {
    return db.selectFrom('workflows').selectAll().where('id', '=', workflowId).executeTakeFirst();
}

/** A live run's workflow cannot be deleted (`workflowsService.remove`); 3 is the column default. */
async function loopBudget(run: Pick<RunRow, 'workflow_id'>): Promise<number> {
    return (await loadWorkflow(run.workflow_id))?.max_loops ?? 3;
}

async function loadItem(itemId: string) {
    return db
        .selectFrom('items')
        .select(['id', 'type', 'title', 'status', 'project_id', 'worktree_branch', 'owner_user_id', 'repo_ids'])
        .where('id', '=', itemId)
        .executeTakeFirst();
}

function nodeById(graph: IWorkflowGraph, nodeId: string | null): IWorkflowNode | undefined {
    return graph.nodes.find((n) => n.id === nodeId);
}

function nextNodeId(graph: IWorkflowGraph, nodeId: string | undefined, kind: 'pass' | 'fail'): string | null {
    return graph.edges.find((e) => e.source === nodeId && e.kind === kind)?.target ?? null;
}

// Every run's snapshot passed `validateWorkflowGraph` before it was frozen:
// one Start, every step but End has exactly one pass connection, every
// connection points at a node, every agent step names an agent and every
// Sub-tasks step a sub-workflow. The helpers below lean on that instead of
// carrying guards that can never fire.

/** The node a connection or a run's own pointer names. */
function snapshotNode(graph: IWorkflowGraph, nodeId: string): IWorkflowNode {
    return nodeById(graph, nodeId) as IWorkflowNode;
}

/** Where a step's pass connection leads. */
function passTarget(graph: IWorkflowGraph, nodeId: string): string {
    return nextNodeId(graph, nodeId, 'pass') as string;
}

/** The step after Start. */
function firstStep(graph: IWorkflowGraph): string {
    return nextNodeId(graph, graph.nodes.find((n) => n.type === 'start')?.id, 'pass') as string;
}

function broadcastRun(
    run: Pick<RunRow, 'id' | 'workflow_id' | 'item_id' | 'parent_workflow_run_id' | 'project_id'>,
    status: WorkflowRunStatus,
    nodeId: string | null,
): void {
    broadcastSSE({
        type: 'workflow_run_updated',
        workflowId: run.workflow_id,
        workflowRunId: run.id,
        workflowRunStatus: status,
        nodeId,
        ...(run.item_id ? { issueId: run.item_id } : {}),
        ...(run.parent_workflow_run_id ? { parentWorkflowRunId: run.parent_workflow_run_id } : {}),
    }, run.item_id ? itemScope(run.item_id) : projectScope(run.project_id));
}

async function setItemStatus(
    itemId: string,
    to: string,
    detail: string,
    opts: { clearAssignee?: boolean } = {},
): Promise<void> {
    const item = await loadItem(itemId);
    if (!item) return;
    const assignee = opts.clearAssignee === true ? { assignee_agent_id: null } : {};
    await db.updateTable('items').set({ status: to, ...assignee }).where('id', '=', itemId).execute();
    if (item.status !== to) {
        await eventsLog.record({
            item_id: itemId,
            item_type: item.type as IssueType,
            event_type: 'status_changed',
            actor_agent_id: null,
            field: 'status',
            from_value: item.status,
            to_value: to,
            detail,
        });
    }
    broadcastSSE({ type: 'counts_changed', issueType: item.type as IssueType, issueId: itemId }, itemScope(itemId));
}

type OwnerEventKey =
    | 'item.status_changed:waiting_for_info'
    | 'item.status_changed:in_review'
    | 'workflow.finished'
    | 'workflow.failed';

async function notifyOwner(
    run: RunRow,
    message: string,
    kind: 'needs_you' | 'update',
    eventKey: OwnerEventKey,
): Promise<void> {
    try {
        const item = run.item_id ? await loadItem(run.item_id) : undefined;
        const notification = await notificationsService.create({
            event_key: eventKey,
            event_type: 'workflow_run',
            message: plainNotice(message),
            issue_type: (item?.type as IssueType | undefined) ?? null,
            issue_id: run.item_id,
            agent_id: null,
            kind,
            // The run page says why it stopped and links the item to reply on.
            link_url: `/workflows/${run.workflow_id}/runs/${run.id}`,
        });
        await sendExternalForEach(notification, eventKey);
    } catch (err) {
        // Best-effort (a notification must never wedge a run), but not silent.
        appLog().warn({ err, runId: run.id }, '[workflow] owner notification failed');
    }
}

// ─── Start ──────────────────────────────────────────────────────────────────

/** The Task run (and its Sub-tasks step) a sub-task's run is started from. */
interface ParentStep {
    run: RunRow;
    nodeId: string;
}

/**
 * The Sub-tasks step reached first from Start along pass connections. Each
 * step has exactly one pass connection and they form no loop (validated), so
 * the walk is a chain that ends at End.
 */
function firstSubtasksStep(graph: IWorkflowGraph): string | null {
    for (let id: string | null = firstStep(graph); id !== null; id = nextNodeId(graph, id, 'pass')) {
        if (nodeById(graph, id)?.type === 'subtasks') return id;
    }
    return null;
}

/** A For-each step's child: the parent run, its For-each step, and the repo the child works on. */
interface ForeachChild {
    parentRunId: string;
    nodeId: string;
    repoId: string;
    /**
     * One pass's setup refusals by runner-fit key (`foreachFitKey`): the repos
     * after the first one refused for a key get the same verdict without
     * running the runner-fit queries again (up to 500 repos a pass).
     */
    setupVerdicts?: Map<string, WorkflowStartError>;
}

type StartOpts = {
    fromSubtasks?: boolean;
    repoIds?: string[];
    startedByUserId?: string | null;
    runnerId?: string | null;
    /** Start a For-each child: the workflow must be a repo workflow (`input_kind: 'repo'`). */
    foreach?: ForeachChild;
    /**
     * Begin the run (worktree, first steps) after returning, not inside the
     * call: a request that starts a run answers once the row exists, so a long
     * leading Script step never holds it open. Progress reaches the page over SSE.
     */
    background?: boolean;
};

/** A run row written but not begun: `begin` prepares its worktree and goes to its first step. */
interface CreatedRun {
    run: RunRow;
    firstNodeId: string;
    begin(): Promise<void>;
}

export async function startWorkflowRun(
    workflowId: string,
    itemId: string | null,
    parent?: ParentStep,
    opts: StartOpts = {},
): Promise<string> {
    const created = await createWorkflowRun(workflowId, itemId, parent, opts);
    await created.begin();
    return created.run.id;
}

/**
 * The repo's live runs against its `max_concurrent_tasks` (call 7): top-level
 * Task runs as `fullRepos` counts them, plus For-each children on the repo.
 * Null when there is a free slot.
 */
async function repoFullForChild(repoId: string, on: Kysely<DB> = db): Promise<{ repo_name: string; limit: number } | null> {
    const { rows } = await sql<{ repo_name: string; limit: number; held: number }>`select r.name as repo_name,
            r.max_concurrent_tasks as "limit",
            (select count(*) from workflow_runs busy
                join items bi on bi.id = busy.item_id
                where busy.status in ('running', 'waiting_for_owner')
                  and busy.parent_workflow_run_id is null
                  and bi.is_test = false
                  and ${effectiveRepos('bi')} ? r.id)::int
            + (select count(*) from workflow_runs c
                where c.repo_id = r.id and c.status in ('running', 'waiting_for_owner'))::int as held
        from project_repos r where r.id = ${repoId}`.execute(on);
    const row = rows[0];
    return row && row.held >= row.limit ? { repo_name: row.repo_name, limit: row.limit } : null;
}

function taskRepoFullError(full: { repo_name: string; limit: number; holder_title: string }): WorkflowStartError {
    return new WorkflowStartError('conflict', full.limit === 1
        ? `${full.holder_title} is running in the same repo. Wait for it to finish, or stop it.`
        : `${full.repo_name} already has ${full.limit} Tasks running. Wait for one to finish, or stop one.`);
}

/** The repos a Task's run takes a slot in (`effectiveRepos`), sorted: the order their slot locks are taken in. */
async function taskSlotRepos(itemId: string): Promise<string[]> {
    const { rows } = await sql<{ rid: string }>`select jsonb_array_elements_text(${effectiveRepos('i')}) as rid from items i where i.id = ${itemId}`.execute(db);
    return [...new Set(rows.map((r) => r.rid))].sort();
}

/** Holds a repo's slot lock until the transaction ends: the same key For-each children and Tasks take. */
async function lockRepoSlot(trx: Kysely<DB>, repoId: string): Promise<void> {
    await sql`select pg_advisory_xact_lock(hashtext(${`repo-slot:${repoId}`}))`.execute(trx);
}

function repoFullError(full: { repo_name: string; limit: number }): WorkflowStartError {
    return new WorkflowStartError('conflict', `${full.repo_name} already has ${countOf(full.limit, 'run')} going. This repo's run starts when one finishes.`);
}

async function createWorkflowRun(
    workflowId: string,
    itemId: string | null,
    parent: ParentStep | undefined,
    opts: StartOpts,
): Promise<CreatedRun> {
    const workflow = await loadWorkflow(workflowId);
    if (!workflow) throw new WorkflowStartError('not_found', 'Workflow not found');
    const graph = workflow.graph;
    const [graphError] = validateWorkflowGraph(graph);
    if (graphError) throw new WorkflowStartError('invalid', `Workflow graph is invalid: ${graphError.message}`);
    // Continuing a Task after review skips planning: its open sub-tasks run
    // on the branch the first run left, and End updates the same PR.
    const firstNodeId = opts.fromSubtasks ? firstSubtasksStep(graph) : firstStep(graph);
    if (!firstNodeId) throw new WorkflowStartError('invalid', 'This workflow has no Sub-tasks step to continue from');

    if ((workflow.input_kind === 'sub_task') !== Boolean(parent)) {
        throw new WorkflowStartError('invalid', 'A sub-task workflow runs only from a Task workflow’s Sub-tasks step');
    }
    const foreach = opts.foreach;
    if ((workflow.input_kind === 'repo') !== Boolean(foreach)) {
        throw new WorkflowStartError('invalid', foreach ? 'A For-each step loops over a repo workflow only' : 'A repo workflow runs only from a For-each step');
    }
    let item: Awaited<ReturnType<typeof loadItem>>;
    let loop: { parent: RunRow; repo: { id: string; name: string; git_url: string; credential_id: string | null } } | null = null;
    if (foreach) {
        if (itemId) throw new WorkflowStartError('invalid', 'A repo workflow runs on a repo, not on an item');
        const parentRun = await loadRun(foreach.parentRunId);
        if (!parentRun) throw new WorkflowStartError('not_found', 'Parent run not found');
        const step = nodeById(parentRun.graph_snapshot, foreach.nodeId);
        if (step?.type !== 'foreach' || step.sub_workflow_id !== workflowId) {
            throw new WorkflowStartError('invalid', 'The parent run has no For-each step looping over this workflow');
        }
        if (workflow.project_id && workflow.project_id !== parentRun.project_id) {
            throw new WorkflowStartError('invalid', 'The loop workflow belongs to a different project than its parent');
        }
        const repo = await db
            .selectFrom('project_repos')
            .select(['id', 'name', 'git_url', 'credential_id'])
            .where('id', '=', foreach.repoId)
            .where('project_id', '=', parentRun.project_id)
            .executeTakeFirst();
        if (!repo) throw new WorkflowStartError('not_found', 'Repo not found in this project');
        // Call 7: a repo child waits for a free slot like a Task does.
        const full = await repoFullForChild(repo.id);
        if (full) throw repoFullError(full);
        loop = { parent: parentRun, repo };
    } else if (workflow.input_kind !== 'none') {
        if (!itemId) throw new WorkflowStartError('invalid', 'This workflow runs on a Task — pick one to start it');
        item = await loadItem(itemId);
        if (!item) throw new WorkflowStartError('not_found', 'Item not found');
        const wantType = workflow.input_kind === 'item' ? 'task' : 'sub_task';
        if (item.type !== wantType) {
            throw new WorkflowStartError('invalid', wantType === 'task' ? 'Only Tasks run through this workflow' : 'Only sub-tasks run through a sub-task workflow');
        }
        if (workflow.project_id && item.project_id !== workflow.project_id) {
            throw new WorkflowStartError('invalid', "Item belongs to a different project than the workflow");
        }
        if (item.status === 'done') throw new WorkflowStartError('invalid', 'Item is already done');
        // Sub-tasks run in the order the Task's Sub-tasks step picks them.
        if (!parent) {
            const firstAgent = nodeById(graph, firstNodeId)?.agent_id ?? workflowId;
            await assertDepsAllDoneForDispatch(item.id, firstAgent);
            const full = await repoAtLimitFor(item.id);
            if (full) throw taskRepoFullError(full);
        }
    } else if (itemId) {
        throw new WorkflowStartError('invalid', 'This workflow runs on the project, not on an item');
    }
    const projectId = item?.project_id ?? loop?.parent.project_id ?? workflow.project_id;
    // Over budget stops new runs only: a sub-task run is a step of a run
    // already in flight, which is left to finish (and is charged to its parent's starter).
    // A For-each child is charged to its parent's starter, in its parent's project.
    if (!parent) await assertWithinBudget(budgetSubjectFor(item, { run_as_user_id: workflow.run_as_user_id, project_id: projectId }, opts.startedByUserId ?? null));

    // A Task runs on its owner's runner, else on a shared runner its project
    // allows; a manual project-level run only on its starter's own runner (a
    // scheduled one arrives with its runner already picked). A For-each child
    // picks its own, by its project's and its repo's rules (call 7).
    let runnerId: string | null = parent ? parent.run.runner_id : (opts.runnerId ?? null);
    if (!parent && !runnerId && executionMode() === 'runner') {
        const userId = item?.owner_user_id ?? opts.startedByUserId ?? workflow.run_as_user_id ?? null;
        const verdicts = foreach?.setupVerdicts;
        const fitKey = loop && verdicts ? foreachFitKey(userId, workflowId, loop.repo) : null;
        const known = fitKey === null ? undefined : verdicts?.get(fitKey);
        if (known) throw known;
        const fit = await runnerFit(userId, workflow, item ? item.project_id : (loop?.parent.project_id ?? null), item?.repo_ids ?? (loop ? [loop.repo.id] : null), projectId);
        if ('runner_id' in fit) runnerId = fit.runner_id;
        else if (fit.reason !== RUNNER_WAIT.none) {
            const refusal = new WorkflowStartError('conflict', `No runner can take this now: ${fit.reason}.`, fit.reason !== RUNNER_WAIT.busy, fit.reason);
            if (refusal.setup && fitKey !== null) verdicts?.set(fitKey, refusal);
            throw refusal;
        } else {
            const who = userId ? (await db.selectFrom('users').select('display_name').where('id', '=', userId).executeTakeFirst())?.display_name : null;
            throw new WorkflowStartError(
                'conflict',
                who ? `No runner online for ${who}. Start \`atlas-runner run\` on their machine.` : 'No runner online. Start `atlas-runner run` on your machine.',
            );
        }
    }

    const runId = randomUUID();
    const itemBranch = item?.worktree_branch && WORKTREE_BRANCH_RE.test(item.worktree_branch) ? item.worktree_branch : null;
    // A sub-task's run works in its Task's worktree, whatever the
    // sub-workflow's own worktree setting says.
    let branch = parent ? parent.run.branch : null;
    if (!parent && workflow.use_worktree) {
        const prefix = projectId
            ? (await db.selectFrom('projects').select('branch_prefix').where('id', '=', projectId).executeTakeFirst())?.branch_prefix
            : undefined;
        // Call 8: a For-each child's branch is named by its own run.
        branch = itemBranch ?? `${prefix ?? 'atlas'}/wf/${loop ? runId : (item?.id ?? runId.slice(0, 8))}`;
    }
    const repoIds = loop ? [loop.repo.id] : opts.repoIds;

    // The row, written. A For-each child re-checks its repo's slot and inserts
    // under a lock on the repo (`repo-slot:<id>`), so two For-each parents
    // finishing at once cannot both take its last slot. Transaction-scoped on
    // the main pool, not a `withAdvisoryLock` session: the caller already holds
    // `foreach:<parent>` from the 8-session lock pool, and a second session per
    // holder could exhaust it. Order is always foreach first, repo inside.
    // Read before the transaction: a query on another connection while the
    // repo lock is held could wait on a pool its waiters fill.
    const childVars: string | null = loop
        ? JSON.stringify({ ...(await loadRunVars(loop.parent.id)), repo_id: loop.repo.id, repo_name: loop.repo.name, repo_url: loop.repo.git_url })
        : null;
    const insertRun = async (on: Kysely<DB>): Promise<void> => {
        await on
            .insertInto('workflow_runs')
            .values({
                id: runId,
                workflow_id: workflowId,
                item_id: item?.id ?? null,
                project_id: projectId,
                graph_snapshot: JSON.stringify(graph),
                branch,
                runner_id: runnerId,
                // A sub-workflow acts for whoever started its parent run.
                // A dispatch-started run acts for the Task's owner (
                // default 3); a scheduled project-level one arrives naming
                // whoever enabled it. Never `run_as_user_id` here: a run token
                // with no user starting it by hand would then act for them.
                started_by_user_id: parent
                    ? parent.run.started_by_user_id
                    : (opts.startedByUserId ?? item?.owner_user_id ?? null),
                ...(repoIds ? { repo_ids: JSON.stringify(repoIds) } : {}),
                ...(parent
                    ? {
                          parent_workflow_run_id: parent.run.id,
                          parent_node_id: parent.nodeId,
                          worktree_path: parent.run.worktree_path,
                          setup_done: parent.run.setup_done,
                      }
                    : {}),
                // Call 9: the child starts from its parent's vars, plus its repo.
                ...(loop && foreach
                    ? {
                          parent_workflow_run_id: loop.parent.id,
                          parent_node_id: foreach.nodeId,
                          repo_id: loop.repo.id,
                          foreach_child: true,
                          vars: childVars as string,
                      }
                    : {}),
            })
            .execute();
    };
    // A Task's run does the same for each of its repos (sorted, so two Tasks
    // never wait on each other's locks), so a Task and a For-each child cannot
    // both take a repo's last slot. Nothing here takes a foreach or dispatch
    // lock while it holds a repo's.
    const slotRepos = item && !parent ? await taskSlotRepos(item.id) : [];
    try {
        if (loop) {
            const repoId = loop.repo.id;
            await db.transaction().execute(async (trx) => {
                await lockRepoSlot(trx, repoId);
                const full = await repoFullForChild(repoId, trx);
                if (full) throw repoFullError(full);
                await insertRun(trx);
            });
        } else if (item && !parent) {
            const itemId = item.id;
            await db.transaction().execute(async (trx) => {
                for (const repoId of slotRepos) await lockRepoSlot(trx, repoId);
                const full = await repoAtLimitFor(itemId, trx);
                if (full) throw taskRepoFullError(full);
                await insertRun(trx);
            });
        } else {
            await insertRun(db);
        }
    } catch (err) {
        if ((err as { code?: string }).code === '23505') {
            // Only an item's run has a live-run index to collide with.
            throw new WorkflowStartError('conflict', `Item ${String(itemId)} already has a live workflow run`);
        }
        throw err;
    }
    const run = (await loadRun(runId)) as RunRow;
    await db.updateTable('workflows').set({ last_run_at: new Date().toISOString() }).where('id', '=', workflowId).execute();
    broadcastRun(run, 'running', null);

    if (item) {
        await setItemStatus(item.id, 'in_progress', `workflow_run_started: ${workflow.name}`);
        if (!parent && branch && branch !== item.worktree_branch) {
            await db.updateTable('items').set({ worktree_branch: branch }).where('id', '=', item.id).execute();
        }
    }

    const begin = async (): Promise<void> => {
        if (workflow.use_worktree && !parent) {
            // A For-each child publishes its branch only at End, so a repo it
            // skips leaves nothing on the remote.
            const failure = await prepareWorktree(run, loop ? false : pushesRunBranch(workflow));
            if (failure) {
                await parkFailed(run, firstNodeId, `Could not prepare the worktree: ${failure.message}`, failureKind(failure));
                return;
            }
        }
        await goTo(run, firstNodeId);
    };
    return {
        run,
        firstNodeId,
        begin: async () => {
            if (!parent && (run.runner_id || opts.background)) {
                // A remote checkout, or a request's leading Script steps, cannot
                // be awaited inside the request that started the run; progress
                // reaches the page over SSE.
                trackBegin(
                    begin().catch((err: unknown) =>
                        parkFailed(run, firstNodeId, `Could not start the run: ${errorText(err)}`, failureKind(err)).catch(() => undefined),
                    ),
                );
                return;
            }
            await begin();
        },
    };
}

/** A failure caused by the run's runner going away parks as `runner_offline`. */
function failureKind(err: unknown, otherwise: WorkflowParkKind = 'setup_failed'): WorkflowParkKind {
    return isRunnerGone(err) ? 'runner_offline' : otherwise;
}

/**
 * What decides a For-each child's runner fit within one pass. The pass's
 * starter, loop workflow (its labels and CLIs) and project (its required
 * tools) are the same for every repo; a repo differs only in the PR CLI login
 * its host needs, if any (`prLogins` in runner-exec).
 */
function foreachFitKey(userId: string | null, workflowId: string, repo: { git_url: string; credential_id: string | null }): string {
    const pr = providerFor(repo.git_url).pr;
    const login = pr?.cli && !opensOnServer(pr, repo) ? pr.cli : '';
    return JSON.stringify([userId, workflowId, login]);
}

/** The text of a thrown value: a rejection need not be an Error (it can even be undefined). */
function errorText(err: unknown): string {
    return err instanceof Error ? err.message : String(err);
}

/** A workflow that pushes to the default branch never publishes its run branch. */
function pushesRunBranch(workflow: { push_code: boolean; push_to_default: boolean }): boolean {
    return workflow.push_code && !workflow.push_to_default;
}

/**
 * Provisions the run's worktree, or — when it already exists — brings the
 * branch onto the latest default branch (ensureWorktree pulls ff-only and
 * rebases its commits onto fresh origin/<default>). Returns why it failed, or
 * null. ensureWorktree discards uncommitted files, so leftovers are committed
 * first.
 */
async function prepareWorktree(run: RunRow, pushUpstream: boolean): Promise<Error | null> {
    if (!run.branch || !run.project_id) return null;
    const branch = run.branch;
    if (run.runner_id) {
        try {
            const prepared = await runnerPrepare(run, pushUpstream, run.worktree_path ? `chore(atlas): uncommitted changes from workflow run ${run.id.slice(0, 8)}` : null);
            run.worktree_path = prepared.cwd;
            await db.updateTable('workflow_runs').set({ worktree_path: prepared.cwd, updated_at: new Date().toISOString() }).where('id', '=', run.id).execute();
            return null;
        } catch (err) {
            return err as Error;
        }
    }
    try {
        // ADR 0017 — one checkout per repo of the Task; several sit side by
        // side in one workspace, which becomes the run's worktree_path (cwd).
        const { repos, workspace } = await runRepos(run);
        for (const { repo, path } of repos) {
            if (!repo.git_path) {
                throw new Error(workspace ? `Repo ${repo.name} has no cloned repository on disk` : 'Project has no cloned repository on disk');
            }
            // ensureWorktree resets what is left uncommitted, so going on past
            // a failed commit would throw the earlier steps' work away. A repo not
            // prepared yet has no checkout to commit in.
            const committed = run.worktree_path && existsSync(path) ? await commitPending(path, repo.credential_id, run.id, repo.git_url) : null;
            if (committed?.startsWith(COMMIT_FAILED)) throw new Error(`${repo.name}: ${committed}`);
            // item: null — the path lives on workflow_runs only. Writing it to
            // items.worktree_path would let the boot orphan reaper push and
            // delete the shared worktree between steps.
            const wt = await ensureWorktree({
                item: null,
                branch,
                repo: {
                    id: repo.id,
                    git_path: repo.git_path,
                    credential_id: repo.credential_id,
                    default_branch: repo.default_branch,
                    git_url: repo.git_url,
                },
                pushUpstream,
                ...(workspace ? { path } : {}),
            });
            run.worktree_path = workspace ?? wt.path;
            // Written per repo: preparing several can outlast the reconciler's
            // idle window, and updated_at is what it watches.
            await db
                .updateTable('workflow_runs')
                .set({ worktree_path: run.worktree_path, updated_at: new Date().toISOString() })
                .where('id', '=', run.id)
                .execute();
        }
        return null;
    } catch (err) {
        return err as Error;
    }
}

// ─── Moving through the graph ───────────────────────────────────────────────

export const RUNNER_REMOVED_REASON = "This run's runner was removed — stop and restart the run";

/**
 * In runner mode every run is pinned at start, so a null `runner_id` means its
 * runner row was deleted (ON DELETE SET NULL). Its worktree lived on that
 * machine: park instead of running git or agent steps on the server.
 */
async function parkIfRunnerRemoved(run: RunRow, nodeId: string | null): Promise<boolean> {
    if (executionMode() !== 'runner' || run.runner_id) return false;
    await parkFailed(run, nodeId, RUNNER_REMOVED_REASON, 'dispatch_failed');
    return true;
}

async function goTo(run: RunRow, nodeId: string, why?: string): Promise<void> {
    if (await parkIfRunnerRemoved(run, nodeId)) return;
    const node = snapshotNode(run.graph_snapshot, nodeId);
    if (node.type === 'owner') {
        await park(run, node.id, why ? `Sent back to you: ${why}` : 'The workflow reached an Owner step — review and reply to continue', 'review_requested');
        return;
    }
    if (node.type === 'end') {
        await finishRun(run, node);
        return;
    }
    if (node.type === 'subtasks') {
        await runNextSubtask(run, node);
        return;
    }
    if (node.type === 'script') {
        await runScriptNode(run, node);
        return;
    }
    if (node.type === 'condition') {
        await runConditionNode(run, node);
        return;
    }
    if (node.type === 'http' || node.type === 'extract') {
        await runActionNode(run, node);
        return;
    }
    if (node.type === 'foreach') {
        // Entering the step again (a fail loop through an Owner step, say)
        // means "retry the failed repos" (call 3): otherwise the step would
        // re-settle at once on the old children. A pass of the same visit
        // (resume, tick) already sits on it and keeps its children.
        if (run.current_node_id !== node.id) await supersedeFailedRepos(run.id, node);
        await db
            .updateTable('workflow_runs')
            .set({ current_node_id: node.id, updated_at: new Date().toISOString() })
            .where('id', '=', run.id)
            .execute();
        run.current_node_id = node.id;
        broadcastRun(run, 'running', node.id);
        await runForeachNode(run, node);
        return;
    }
    await spawnNode(run, node);
}

// ─── For-each ───────────────────────────────────────────────────────────────

/** What one locked For-each pass decided: children to begin, and the parent's next move. */
interface ForeachStep {
    started: CreatedRun[];
    route: (() => Promise<void>) | null;
}

/** The repos a For-each step loops over: the ones it names that still exist, else every repo of the project. */
async function foreachTargets(run: RunRow, node: IWorkflowNode): Promise<Array<{ repo_id: string; repo_name: string }>> {
    if (!run.project_id) return [];
    const repos = await db
        .selectFrom('project_repos')
        .select(['id', 'name'])
        .where('project_id', '=', run.project_id)
        .orderBy('position')
        .orderBy('created_at')
        .execute();
    const byId = new Map(repos.map((r) => [r.id, r]));
    const picked = node.repo_ids?.length ? node.repo_ids.flatMap((id) => byId.get(id) ?? []) : repos;
    return picked.map((r) => ({ repo_id: r.id, repo_name: r.name }));
}

/**
 * One pass over a For-each step: start pending repos into the free slots, or,
 * when none is pending or running, route the parent once (calls 1, 2, 6).
 *
 * The plan and the child rows it writes happen under the parent's advisory
 * lock, so two children finishing at once start one replacement each and
 * route the parent once. Beginning the children (worktree, first steps) and
 * routing happen after it is released: a child that ends at once reports back
 * through this same lock, and a lock waiter must never hold a connection the
 * holder needs. The lock sessions come from their own pool (`withAdvisoryLock`),
 * not the main one, which a transaction-scoped lock would tie up per waiter.
 */
async function runForeachNode(run: RunRow, node: IWorkflowNode): Promise<void> {
    const step = await withAdvisoryLock(`foreach:${run.id}`, () => foreachPass(run.id, node));
    for (const child of step.started) beginInBackground(child);
    await step.route?.();
}

/**
 * Runs begun in the background and not yet settled: a runner-pinned run's
 * begin (its checkout cannot be awaited inside the request), and every
 * For-each child's. A child's begin (worktree, first steps) never runs inside
 * the request or dispatch tick that started it: in local mode it would run one
 * child after another there, and a child that ends at once would cascade into
 * the next pass in the same call. Each begin is this replica's own work, so a
 * replica-local set is all there is.
 */
const pendingBegins = new Set<Promise<void>>();

function trackBegin(begin: Promise<void>): void {
    const tracked: Promise<void> = begin.finally(() => pendingBegins.delete(tracked));
    pendingBegins.add(tracked);
}

function beginInBackground(child: CreatedRun): void {
    trackBegin(
        child.begin().catch((err: unknown) =>
            parkFailed(child.run, child.firstNodeId, `Could not start the run: ${errorText(err)}`, failureKind(err)).catch((parkErr: unknown) => {
                appLog().warn({ err: parkErr, runId: child.run.id }, '[workflow] For-each child could not be parked after a failed start');
            }),
        ),
    );
}

/** Resolves once every run begun in the background so far, and every run those begins started in turn, has settled (tests, shutdown). */
export async function beginsSettled(): Promise<void> {
    while (pendingBegins.size > 0) await Promise.allSettled([...pendingBegins]);
}

async function foreachPass(runId: string, node: IWorkflowNode): Promise<ForeachStep> {
    const none: ForeachStep = { started: [], route: null };
    const parent = await loadRun(runId);
    if (!parent || parent.status !== 'running' || parent.current_node_id !== node.id) return none;
    // A parent waiting on its children has no live step: this keeps the reconciler off it.
    await db.updateTable('workflow_runs').set({ updated_at: new Date().toISOString() }).where('id', '=', runId).execute();
    const { targets, plan } = await loadForeachPlan(parent, node);
    if (plan.progress.total === 0) {
        await parkFailed(parent, node.id, 'No repos to run on', 'foreach_failed');
        return none;
    }
    if (plan.done) return { started: [], route: await settleForeach(parent, node, plan.progress) };

    const started: CreatedRun[] = [];
    let waiting = 0;
    let waitReason: string | null = null;
    let overBudget = 0;
    // Repos only the Owner can unblock (a missing login or tool), by reason. Such
    // a repo uses no slot: the pass goes on down the pending list, so one blocked
    // repo never holds up the ones after it. Bounded by the pending list itself.
    const blockedBy = new Map<string, number>();
    const setupVerdicts = new Map<string, WorkflowStartError>();
    let free = plan.free;
    for (const repoId of plan.pending) {
        if (free <= 0) break;
        try {
            started.push(
                await createWorkflowRun(node.sub_workflow_id as string, null, undefined, {
                    foreach: { parentRunId: runId, nodeId: node.id, repoId, setupVerdicts },
                    startedByUserId: parent.started_by_user_id,
                }),
            );
            free--;
        } catch (err) {
            // No free runner or repo slot: the repo stays pending and the next
            // finish or dispatch tick tries again (call 6).
            if (err instanceof WorkflowStartError && err.code === 'conflict') {
                waitReason = err.message;
                if (err.setup) {
                    const reason = err.reason ?? err.message;
                    blockedBy.set(reason, (blockedBy.get(reason) ?? 0) + 1);
                } else {
                    waiting++;
                    free--;
                }
                continue;
            }
            if (err instanceof OverBudgetError) {
                overBudget++;
                free--;
                continue;
            }
            const name = targets.find((t) => t.repo_id === repoId)?.repo_name ?? repoId;
            await parkFailed(parent, node.id, `Could not start the run for ${name}: ${errorText(err)}`, 'foreach_failed');
            return { started, route: null };
        }
    }
    // A pass with no free slot tried nothing: the last pass's reason still holds.
    if (plan.free > 0) await setForeachWaiting(runId, node.id, waitReason);
    // Nothing runs, and every pending repo was tried and waits on something only
    // the Owner can fix (a missing CLI or login, no runner with the label): no
    // finish will come to retry, so it parks. A resume after the fix retries.
    if (blockedBy.size > 0 && waiting === 0 && overBudget === 0 && started.length === 0 && plan.progress.running === 0) {
        await parkFailed(parent, node.id, blockedSummary(blockedBy), 'foreach_failed');
        return none;
    }
    // Only the budget holds the batch up and nothing is left to finish: no
    // child finish will come to retry, so it parks. A resume, once the budget
    // is raised, starts the repos it left.
    if (overBudget > 0 && waiting === 0 && started.length === 0 && plan.progress.running === 0) {
        await parkFailed(parent, node.id, `Budget reached: ${countOf(plan.progress.pending, 'repo')} not started`, 'foreach_failed');
    }
    return { started, route: null };
}

/** A For-each step's targets and its plan, counting the children of repos deleted since they started (`orphans`). */
async function loadForeachPlan(run: RunRow, node: IWorkflowNode) {
    const targets = await foreachTargets(run, node);
    const rows = await foreachChildRows(run.id, node.id);
    const orphans = rows.filter((r) => r.repo_id === null);
    return { targets, plan: planForeach(node.id, targets, latestChildPerRepo(rows), node.max_parallel ?? FOREACH_DEFAULT_PARALLEL, orphans) };
}

/** Record (or, with null, drop) why a For-each step's last pass left a repo pending. */
async function setForeachWaiting(runId: string, nodeId: string, reason: string | null): Promise<void> {
    await db
        .updateTable('workflow_runs')
        .set({
            foreach_waiting: reason
                ? sql`jsonb_set(foreach_waiting, array[${nodeId}]::text[], to_jsonb(${reason}::text))`
                : sql`foreach_waiting - ${nodeId}::text`,
        })
        .where('id', '=', runId)
        .execute();
}

/**
 * A For-each step's child rows, oldest first, minus those a retry superseded:
 * the rows its plan, its progress and its retry read.
 */
async function foreachChildRows(parentId: string, nodeId: string) {
    return db
        .selectFrom('workflow_runs')
        .select(['id', 'repo_id', 'status', 'result', 'started_at'])
        .where('parent_workflow_run_id', '=', parentId)
        .where('parent_node_id', '=', nodeId)
        .where('superseded_at', 'is', null)
        .orderBy('started_at')
        .orderBy('id')
        .execute();
}

/** Each For-each step's progress for the run page, in graph order. */
export async function foreachProgress(
    run: Pick<RunRow, 'id' | 'project_id' | 'graph_snapshot'> & { foreach_waiting?: Record<string, string> | null },
): Promise<IForeachProgress[]> {
    const out: IForeachProgress[] = [];
    for (const node of run.graph_snapshot.nodes) {
        if (node.type !== 'foreach') continue;
        const { progress } = (await loadForeachPlan(run as RunRow, node)).plan;
        const waiting = run.foreach_waiting?.[node.id];
        out.push(waiting && progress.pending > 0 ? { ...progress, waiting_reason: waiting } : progress);
    }
    return out;
}

/**
 * Retry (call 3): every repo whose latest child needs the Owner or was
 * cancelled is made pending again. Under the parent's lock, so no pass routes
 * on a half-done retry: a child still waiting is cancelled (it holds its repo's
 * slot), and that repo's children are marked superseded. The rows stay for
 * history. A child begun after the parent parked is the repo's latest: running
 * or done, it is left alone. The caller then gives the step a pass.
 */
async function supersedeFailedRepos(parentId: string, node: IWorkflowNode): Promise<void> {
    const cancelled = await withAdvisoryLock(`foreach:${parentId}`, async () => {
        const rows = await foreachChildRows(parentId, node.id);
        const latest = [...latestChildPerRepo(rows).values()];
        const retry = latest.filter((r) => {
            const state = foreachChildState(r);
            return state === 'needs_attention' || state === 'cancelled';
        });
        const stopped = await markCancelled(
            retry.filter((r) => r.status === 'waiting_for_owner').map((r) => r.id),
            ['waiting_for_owner'],
        );
        // Only the repos whose child is now surely over: one already cancelled
        // or errored, or one this cancel changed. A waiting child the Owner
        // resumed meanwhile (outside this lock) was not cancelled; superseding
        // it would hide a running child and start a second one for its repo.
        const repos = [
            ...retry.filter((r) => r.status !== 'waiting_for_owner').map((r) => r.repo_id as string),
            ...stopped.flatMap((r) => (r.repo_id ? [r.repo_id] : [])),
        ];
        // A child whose repo was deleted cannot be retried: once over (or
        // cancelled here), it is dropped from the counts instead.
        const orphans = rows.filter((r) => r.repo_id === null);
        const stoppedOrphans = await markCancelled(orphans.filter((r) => r.status === 'waiting_for_owner').map((r) => r.id), ['waiting_for_owner']);
        stopped.push(...stoppedOrphans);
        const dropped = [
            ...orphans.filter((r) => ['error', 'cancelled'].includes(r.status)).map((r) => r.id),
            ...stoppedOrphans.map((r) => r.id),
        ];
        if (dropped.length > 0) {
            await db.updateTable('workflow_runs').set({ superseded_at: new Date().toISOString() }).where('id', 'in', dropped).execute();
        }
        if (repos.length > 0) {
            await db
                .updateTable('workflow_runs')
                .set({ superseded_at: new Date().toISOString() })
                .where('parent_workflow_run_id', '=', parentId)
                .where('parent_node_id', '=', node.id)
                .where('repo_id', 'in', repos)
                .where('superseded_at', 'is', null)
                .execute();
        }
        return stopped;
    });
    await stopCancelledRuns(cancelled);
}

/**
 * "Retry failed" (call 4): the run must be at a For-each step. A parked run is
 * resumed, which retries (`continueResumedRun`); a running one retries in
 * place. Returns how many children started now; the rest start as slots free.
 */
export async function retryForeachFailed(runId: string): Promise<number> {
    const run = await loadRun(runId);
    const node = run ? nodeById(run.graph_snapshot, run.current_node_id) : undefined;
    if (!run || node?.type !== 'foreach' || (run.status !== 'running' && run.status !== 'waiting_for_owner')) {
        throw new WorkflowStartError('conflict', 'Only a run at its For-each step can retry its repos');
    }
    const before = await childCount(runId);
    if (run.status === 'waiting_for_owner') {
        await resumeWorkflowRun(runId);
    } else {
        await supersedeFailedRepos(runId, node);
        await runForeachNode(run, node);
    }
    return (await childCount(runId)) - before;
}

/**
 * "Cancel all waiting" (call 4): every For-each child of the run waiting for
 * the Owner is cancelled; each counts as cancelled in its step. Returns how many.
 */
export async function cancelForeachWaiting(runId: string): Promise<number> {
    const waiting = await db
        .selectFrom('workflow_runs')
        .select('id')
        .where('parent_workflow_run_id', '=', runId)
        .where('foreach_child', '=', true)
        .where('status', '=', 'waiting_for_owner')
        .execute();
    const stopped = await markCancelled(waiting.map((w) => w.id), ['waiting_for_owner']);
    await stopCancelledRuns(stopped);
    // One pass per step is enough: it sees every cancelled child.
    const seen = new Set<string>();
    for (const child of stopped) {
        if (seen.has(child.parent_node_id ?? '')) continue;
        seen.add(child.parent_node_id ?? '');
        await onForeachChildDone(child.id);
    }
    return stopped.length;
}

/**
 * Every repo is settled: record the counts on the parent (call 9) and decide
 * its route. A park happens here, under the lock; a route is claimed here (the
 * parent leaves the step, so a concurrent pass finds nothing to do) and
 * returned to run after the lock is released.
 */
async function settleForeach(parent: RunRow, node: IWorkflowNode, p: IForeachProgress): Promise<(() => Promise<void>) | null> {
    const failed = p.needs_attention + p.cancelled;
    const key = `foreach.${labelPrefix(node.id)}`;
    await mergeRunVars(parent.id, { [`${key}.completed`]: String(p.completed), [`${key}.skipped`]: String(p.skipped), [`${key}.failed`]: String(failed) });
    const verdict = foreachVerdict(p);
    const failTarget = nextNodeId(parent.graph_snapshot, node.id, 'fail');
    const summary = `${failed} of ${countOf(p.total, 'repo')} ${failed === 1 ? 'needs' : 'need'} you`;
    if (verdict === 'fail' && !failTarget) {
        // Call 11: the one notification for the whole batch.
        await parkFailed(parent, node.id, summary, 'foreach_failed');
        return null;
    }
    await db.updateTable('workflow_runs').set({ current_node_id: null, updated_at: new Date().toISOString() }).where('id', '=', parent.id).execute();
    parent.current_node_id = null;
    if (verdict === 'pass') return () => goTo(parent, passTarget(parent.graph_snapshot, node.id));
    return () => followFail(parent, node, summary);
}

/**
 * A For-each child finished, was skipped or parked: give its parent another
 * pass. A parent that has left the step (routed, parked or stopped) ignores it.
 * Never throws into the child's own path; the dispatch tick retries.
 */
export async function onForeachChildDone(childRunId: string): Promise<void> {
    try {
        const child = await db
            .selectFrom('workflow_runs')
            .select(['parent_workflow_run_id', 'parent_node_id', 'foreach_child'])
            .where('id', '=', childRunId)
            .executeTakeFirst();
        if (!child?.foreach_child || !child.parent_workflow_run_id) return;
        const parent = await loadRun(child.parent_workflow_run_id);
        const node = parent ? nodeById(parent.graph_snapshot, child.parent_node_id) : undefined;
        if (!parent || node?.type !== 'foreach') return;
        await runForeachNode(parent, node);
    } catch (err) {
        appLog().warn({ err, runId: childRunId }, '[workflow] For-each parent pass failed');
    }
}

/**
 * The dispatch tick's retry (call 6): every running parent sitting on a
 * For-each step gets a pass, so a repo left pending for want of a runner or a
 * repo slot starts once one frees. Returns the children it started.
 */
async function tickForeachParents(): Promise<number> {
    let started = 0;
    for (const row of await foreachParents()) {
        try {
            const before = await childCount(row.id);
            const parent = await loadRun(row.id);
            const node = parent ? nodeById(parent.graph_snapshot, row.node_id) : undefined;
            if (!parent || !node) continue;
            await runForeachNode(parent, node);
            started += (await childCount(row.id)) - before;
        } catch (err) {
            appLog().warn({ err, runId: row.id }, '[workflow-dispatch] For-each pass failed');
        }
    }
    return started;
}

/** A run is on a For-each step: its current node is one. SQL over the run under `alias`. */
function atForeachStep(alias: string): RawBuilder<boolean> {
    return sql<boolean>`exists (select 1 from jsonb_array_elements(${sql.ref(`${alias}.graph_snapshot`)}->'nodes') n
        where n->>'id' = ${sql.ref(`${alias}.current_node_id`)} and n->>'type' = 'foreach')`;
}

/** The running parents sitting on a For-each step. */
async function foreachParents(): Promise<Array<{ id: string; node_id: string }>> {
    const { rows } = await sql<{ id: string; node_id: string }>`select wr.id, wr.current_node_id as node_id from workflow_runs wr
        where wr.status = 'running' and ${atForeachStep('wr')}`.execute(db);
    return rows;
}

/**
 * The reconciler's safety net against a missed child callback: a parent whose
 * repos are all settled gets its pass, which routes it. One with a repo still
 * pending or running is left to the children and the tick: never started from
 * here, where the tick's budget gate does not apply.
 */
async function reconcileForeachParents(): Promise<void> {
    for (const row of await foreachParents()) {
        try {
            const parent = await loadRun(row.id);
            const node = parent ? nodeById(parent.graph_snapshot, row.node_id) : undefined;
            if (!parent || node?.type !== 'foreach') continue;
            if ((await loadForeachPlan(parent, node)).plan.done) await runForeachNode(parent, node);
        } catch (err) {
            appLog().warn({ err, runId: row.id }, '[workflow-reconcile] For-each pass failed');
        }
    }
}

async function childCount(parentId: string): Promise<number> {
    const row = await db
        .selectFrom('workflow_runs')
        .select((eb) => eb.fn.countAll().as('n'))
        .where('parent_workflow_run_id', '=', parentId)
        .executeTakeFirstOrThrow();
    return Number(row.n);
}

/**
 * Routes a step's "no": its fail connection, one loop later. With no fail
 * connection the run parks `gate_failed`; past `max_loops` it parks `loop_limit`.
 * `beforeRoute` runs once the loop is counted and the run is going on (a Script
 * step posts its output to the item there).
 */
async function followFail(run: RunRow, node: IWorkflowNode, why: string, routeWhy = why, beforeRoute?: () => Promise<void>): Promise<void> {
    const failTarget = nextNodeId(run.graph_snapshot, node.id, 'fail');
    if (!failTarget) {
        // A gate with nobody to route a failure to is still a real
        // verdict; it parks with the Owner rather than passing.
        await parkFailed(run, node.id, why, 'gate_failed');
        return;
    }
    const maxLoops = await loopBudget(run);
    const loops = run.loop_count + 1;
    if (loops > maxLoops) {
        await park(run, node.id, `Loop limit reached (${maxLoops}): ${why}`, 'loop_limit');
        return;
    }
    await db.updateTable('workflow_runs').set({ loop_count: loops }).where('id', '=', run.id).execute();
    run.loop_count = loops;
    await beforeRoute?.();
    await goTo(run, failTarget, routeWhy);
}

/**
 * A Condition step: test one run variable and take the pass connection when it
 * holds, the fail connection (its "false" branch, loop-budgeted) when it does not.
 * A variable nothing has set parks rather than guessing.
 */
async function runConditionNode(run: RunRow, node: IWorkflowNode): Promise<void> {
    await db
        .updateTable('workflow_runs')
        .set({ current_node_id: node.id, updated_at: new Date().toISOString() })
        .where('id', '=', run.id)
        .execute();
    const expression = node.expression ?? '';
    const parsed = parseConditionExpression(expression);
    if ('error' in parsed) {
        await park(run, node.id, `The Condition step "${node.label ?? node.id}" has an invalid expression: ${parsed.error}`, 'wiring_gap');
        return;
    }
    const vars = await loadRunVars(run.id);
    const { result, missing } = evaluateCondition(parsed, vars);
    if (missing) {
        await park(run, node.id, `The Condition step "${node.label ?? node.id}" reads \`${parsed.var}\`, which no earlier step has set.`, 'missing_var');
        return;
    }
    const value = Object.prototype.hasOwnProperty.call(vars, parsed.var) ? JSON.stringify(vars[parsed.var]) : '(unset)';
    await recordRunEvent(run.id, 'condition', `${expression} | ${parsed.var} = ${value} | ${result ? 'true' : 'false'}`);
    if (result) {
        await goTo(run, passTarget(run.graph_snapshot, node.id));
        return;
    }
    await followFail(run, node, `The condition \`${expression}\` is false (${parsed.var} = ${value})`);
}

/**
 * An HTTP or Extract step: no agent, no cost. HTTP sends one request; Extract
 * reads one value out of a file in every repo of the Task. Either writes run
 * variables (`<label>.<k>` and `<k>`) and routes pass / fail like a Script step.
 * A request that could not be made or a file that could not be read parks
 * `check_unavailable` rather than failing (ADR 0020).
 *
 * Secrets (`{{secret:NAME}}`) are resolved here and used only for the request;
 * every secret the run can see is masked out of the vars and the recorded row.
 */
async function runActionNode(run: RunRow, node: IWorkflowNode): Promise<void> {
    await db
        .updateTable('workflow_runs')
        .set({ current_node_id: node.id, updated_at: new Date().toISOString() })
        .where('id', '=', run.id)
        .execute();
    const label = node.label?.trim() || node.id;
    const kindName = node.type === 'http' ? 'HTTP' : 'Extract';
    const spec = node.type === 'http' ? node.http : node.extract;
    if (!spec) {
        await park(run, node.id, `The ${kindName} step "${label}" has no settings. Fill them in the workflow builder, then resume the run.`, 'wiring_gap');
        return;
    }
    let mask: string[];
    try {
        mask = await secretValues(run.project_id);
    } catch {
        await park(run, node.id, `The ${kindName} step "${label}" could not run: the secret set could not be loaded to mask its output. Resume the run to retry.`, 'check_unavailable');
        return;
    }
    const settle = async (result: ActionResult, command: string, repo: { id: string; name: string } | null, tag: string, prefixes: string[]): Promise<boolean> => {
        // Stopped (or moved on) while the request / read ran: its answer routes nothing.
        if (!(await stillOnStep(run.id, node.id))) return false;
        const hide = (text: string): string => redactSecretValues(text, mask);
        const shownCommand = hide(command);
        if (result.kind === 'unavailable') {
            const reason = hide(result.reason);
            await recordGateResult({ workflow_run_id: run.id, node_id: node.id, repo_id: repo?.id ?? null, script_id: node.id, command: shownCommand, verdict: 'unavailable', output_tail: reason });
            await park(run, node.id, `${tag}${shownCommand} could not run (${reason}), so nothing was checked. This is not a failure: resume the run to retry.`, 'check_unavailable');
            return false;
        }
        const vars: Record<string, string> = {};
        for (const [k, v] of Object.entries(result.vars)) vars[k] = hide(v);
        await mergeRunVars(run.id, vars, { prefix: labelPrefix(label), alsoUnprefixed: true });
        for (const prefix of prefixes) await mergeRunVars(run.id, vars, { prefix });
        const summary = hide(result.summary);
        await recordGateResult({ workflow_run_id: run.id, node_id: node.id, repo_id: repo?.id ?? null, script_id: node.id, command: shownCommand, verdict: result.kind, output_tail: summary });
        if (result.kind === 'fail') {
            await followFail(run, node, `${tag}${summary}`, `${shownCommand} did not pass`);
            return false;
        }
        return true;
    };
    // A runner-pinned run's network and files are the runner's (`step.exec`). A job that failed parks like a Script step's.
    const execute = async (local: () => Promise<ActionResult>, onRunner: () => Promise<ActionResult>, tag: string, command: string): Promise<ActionResult | null> => {
        if (!run.runner_id) return local();
        try {
            return await onRunner();
        } catch (err) {
            if (await stillOnStep(run.id, node.id)) {
                await parkFailed(run, node.id, `${tag}${redactSecretValues(command, mask)} could not run: ${redactSecretValues(errorText(err), mask)}`, failureKind(err, 'check_unavailable'));
            }
            return null;
        }
    };

    if (node.type === 'http') {
        const http = node.http as NonNullable<IWorkflowNode['http']>;
        const command = `${http.method} ${http.url}`;
        const vars = await loadRunVars(run.id);
        // A secret is never sent in the URL (`buildHttpRequest` refuses one there), so only the body and headers name any.
        const names = [...new Set([http.body ?? '', ...Object.values(http.headers ?? {})].flatMap(secretRefs))];
        let secrets: Record<string, string> = {};
        if (names.length > 0 && run.project_id) {
            try {
                secrets = await resolveSecrets(run.project_id, names);
            } catch {
                await park(run, node.id, `The HTTP step "${label}" could not run: its secrets could not be loaded. Resume the run to retry.`, 'check_unavailable');
                return;
            }
        }
        const unset = buildHttpRequest(http, vars, secrets).missing.filter((m) => !m.startsWith('secret:'));
        if (unset.length > 0) {
            await park(run, node.id, `The HTTP step "${label}" reads ${unset.map((m) => `\`${m}\``).join(', ')}, which no earlier step has set.`, 'missing_var');
            return;
        }
        // The secrets just resolved are masked even when the project-wide set could not name them.
        mask = [...mask, ...Object.values(secrets)];
        const result = await execute(
            () => runHttpAction(http, vars, secrets),
            () => runnerStepExec(run, '', { kind: 'http', spec: http, vars, secrets }),
            '',
            command,
        );
        if (result && (await settle(result, command, null, '', []))) {
            await goTo(run, passTarget(run.graph_snapshot, node.id));
        }
        return;
    }

    const extract = node.extract as NonNullable<IWorkflowNode['extract']>;
    const { repos, workspace } = await runRepos(run);
    if (repos.length === 0) {
        await park(run, node.id, `The Extract step "${label}" had no repo to read from`, 'check_unavailable');
        return;
    }
    const command = `extract ${extract.var} from ${extract.file}`;
    for (const { repo, path } of repos) {
        const tag = workspace ? `${repo.name}: ` : '';
        const result = await execute(() => runExtractAction(extract, path), () => runnerStepExec(run, repo.id, { kind: 'extract', spec: extract }), tag, command);
        if (!result || !(await settle(result, command, repo, tag, repos.length > 1 ? [labelPrefix(repo.name)] : []))) return;
    }
    await goTo(run, passTarget(run.graph_snapshot, node.id));
}

/**
 * A Script step (ADR 0028): run the command the Owner typed on the step, in
 * every repo the Task touches, and route on its exit code. No AI is dispatched,
 * so the step costs nothing to run and its answer is the command's own.
 *
 * A step with no command runs each repo's declared `test_command` in that repo
 * (ADR 0028 amendment). When no repo declares one it parks rather than passing:
 * a green check that never ran would be worse than a red one.
 */
async function runScriptNode(run: RunRow, node: IWorkflowNode): Promise<void> {
    // The run's snapshot is frozen, but the park says to type the command in
    // the builder and resume, so an empty step reads the saved workflow's.
    const command = node.command?.trim() || (await liveScriptCommand(run.workflow_id, node.id));
    await executeScriptCheck(run, node, command || null);
}

/** The step's command in every repo, or (no command) each repo's own test command; repos without one are skipped. */
export function scriptPlan<R extends { repo: Pick<IProjectRepo, 'test_command'> }>(
    repos: R[],
    stepCommand: string | null,
): Array<R & { command: string }> {
    return repos.flatMap((r) => {
        const command = stepCommand ?? r.repo.test_command?.trim();
        return command ? [{ ...r, command }] : [];
    });
}

async function liveScriptCommand(workflowId: string, nodeId: string): Promise<string> {
    const graph = (await loadWorkflow(workflowId))?.graph as IWorkflowGraph | undefined;
    return (graph ? nodeById(graph, nodeId)?.command?.trim() : undefined) ?? '';
}

/** Agent steps get this check in `onStepFinished`; a Script step awaits its command inline. */
async function stillOnStep(runId: string, nodeId: string): Promise<boolean> {
    const row = await db.selectFrom('workflow_runs').select(['status', 'current_node_id']).where('id', '=', runId).executeTakeFirst();
    return row?.status === 'running' && row.current_node_id === nodeId;
}

/**
 * Run a Script step's command in every repo the Task touches (ADR 0017) and
 * route on the first repo that fails, so the fixer gets one problem rather than a
 * pile.
 *
 * Each repo's full output is written under `.atlas/checks/` (see
 * `script-step-log.ts`), so the fixer reads the log rather than a pasted tail.
 *
 * `unavailable` parks rather than fails, exactly as ADR 0020 requires: a check
 * that could not run is absence of evidence, and treating it as red would
 * convert an unenforced gate into one that blocks every delivery.
 */
async function executeScriptCheck(run: RunRow, node: IWorkflowNode, stepCommand: string | null): Promise<void> {
    await db
        .updateTable('workflow_runs')
        .set({ current_node_id: node.id, updated_at: new Date().toISOString() })
        .where('id', '=', run.id)
        .execute();

    const item = run.item_id ? await loadItem(run.item_id) : undefined;
    const { repos, workspace } = await runRepos(run);
    const plan = scriptPlan(repos, stepCommand);
    if (plan.length === 0) {
        if (stepCommand === null) {
            await park(
                run,
                node.id,
                `The Script step "${node.label ?? node.id}" has no command and no repo of this run declares a test command. ` +
                    `Type one in the workflow builder, or set a repo's Test command on the project's Setup tab, then resume the run.`,
                'wiring_gap',
            );
        } else {
            await park(run, node.id, `The check \`${stepCommand}\` had no repo to run in`, 'check_unavailable');
        }
        return;
    }

    const stepLabel = node.label?.trim() || node.id;
    for (const { repo, path, command } of plan) {
        const tag = workspace ? `${repo.name}: ` : '';
        let result: Awaited<ReturnType<typeof runNamedCommand>>;
        let logPath: string | null = null;
        if (run.runner_id) {
            // `command.run`: the runner runs it in its checkout and keeps the log there.
            try {
                const r = await runnerCommand(
                    run,
                    repo,
                    command,
                    { step_id: node.id, step_label: stepLabel, ...(workspace ? { repo_name: repo.name } : {}) },
                    varsEnv(await loadRunVars(run.id)),
                );
                if (r.kind === 'unavailable') result = { kind: 'unavailable', reason: r.reason };
                else {
                    logPath = r.log_path;
                    const outs = r.outputs ? { outputs: r.outputs } : {};
                    result =
                        r.kind === 'fail' || r.kind === 'needs_review'
                            ? { kind: r.kind, output: r.output, log: '', ...(r.exit_code !== undefined ? { exitCode: r.exit_code } : {}), ...outs }
                            : r.kind === 'skipped'
                              ? { kind: 'skipped', output: r.output, log: '', ...outs }
                              : { kind: 'pass', ...(r.output ? { output: r.output } : {}), ...outs };
                }
            } catch (err) {
                if (!(await stillOnStep(run.id, node.id))) return;
                await parkFailed(run, node.id, `${tag}The check \`${command}\` could not run: ${(err as Error).message}`, failureKind(err, 'check_unavailable'));
                return;
            }
        } else {
            result = await runNamedCommand({ repoPath: path, projectId: repo.project_id, command, extraEnv: varsEnv(await loadRunVars(run.id)) });
        }
        // Stopped (or moved on) while the command ran: its answer routes nothing.
        if (!(await stillOnStep(run.id, node.id))) return;

        // `KEY=value` lines the command wrote to $ATLAS_OUTPUT: `<label>.<k>` and `<k>`,
        // plus `<repo>.<k>` when the step ran in several repos. Only a step still current writes them.
        if ('outputs' in result && result.outputs) {
            const stepOutputs = result.outputs;
            const label = node.label?.trim();
            if (label) await mergeRunVars(run.id, stepOutputs, { prefix: labelPrefix(label), alsoUnprefixed: true });
            else await mergeRunVars(run.id, stepOutputs);
            if (plan.length > 1) await mergeRunVars(run.id, stepOutputs, { prefix: labelPrefix(repo.name) });
        }

        // One repo's log goes in the Task's workspace when there is one, so the
        // fixer finds every repo's output under the same folder.
        // The worktree is removed after delivery, so the copy the run page links to
        // lives in the workspace folder, keyed by run. The worktree copy is what the
        // fixer reads while the run is still going.
        if (result.kind !== 'unavailable' && !run.runner_id) {
            const entry = {
                stepId: node.id,
                stepLabel,
                repoName: workspace ? repo.name : undefined,
                command,
                verdict: result.kind,
                exitCode: result.kind === 'fail' || result.kind === 'needs_review' ? result.exitCode : undefined,
                log: result.log ?? '',
            };
            await writeScriptStepLog(workspace ?? path, entry).catch(() => null);
            // One folder per attempt, so a red run's log survives the green one that
            // follows it. The path is absolute: the run page opens it directly.
            const attempt = join(serverWorkspacePath(), 'check-logs', run.id, `${Date.now()}-${node.id}`);
            const rel = await writeScriptStepLog(attempt, entry).catch(() => null);
            logPath = rel ? join(attempt, rel) : null;
        }

        await recordGateResult({
            workflow_run_id: run.id,
            node_id: node.id,
            repo_id: repo.id,
            script_id: node.id,
            command,
            verdict: result.kind,
            log_path: logPath,
            ...(result.kind === 'fail' || result.kind === 'needs_review'
                ? { exit_code: result.exitCode ?? null, output_tail: result.output }
                : {}),
            ...(result.kind === 'pass' && result.output ? { output_tail: result.output } : {}),
            // A skip takes the pass edge but is recorded as itself: it means
            // "could not check", not "checked and fine" (migration 013).
            ...(result.kind === 'skipped' ? { output_tail: result.output } : {}),
            ...(result.kind === 'unavailable' ? { output_tail: result.reason } : {}),
        });

        if (result.kind === 'unavailable') {
            await park(
                run,
                node.id,
                `${tag}The check \`${command}\` could not run (${result.reason}), so nothing was checked. ` +
                    `This is not a failure — resume the run to retry.`,
                'check_unavailable',
            );
            return;
        }
        if (result.kind === 'fail' || result.kind === 'needs_review') {
            const where = logPath ? `\n\nFull output: ${logPath}` : '';
            const detail = `${tag}${result.output}${where}`;
            await followFail(run, node, detail, `${command} did not pass`, async () => {
                // The fixer is pointed at the log and the index under `.atlas/checks/`.
                // The tail is in the comment so the Owner sees the failure on the item.
                if (run.item_id) {
                    try {
                        await commentsService.create({
                            author: 'agent',
                            agent_id: null,
                            issue_type: item?.type as IssueType,
                            issue_id: run.item_id,
                            body: `\`${command}\` did not pass.\n\n\`\`\`\n${result.output}\n\`\`\`\n\nFull output: \`${logPath ?? checkLogPath({ stepId: node.id, stepLabel })}\``,
                        });
                    } catch {
                        /* the park reason and the step row already carry the signal */
                    }
                }
            });
            return;
        }
    }

    await goTo(run, passTarget(run.graph_snapshot, node.id));
}

/**
 * The Task's open sub-tasks this step claims, in run order: the Owner's
 * hand-set order first (`sort_order`), then oldest first. A step with a label
 * takes the sub-tasks carrying it; a step without one takes those no other
 * Sub-tasks step in the graph claims. Open = not yet in review or done.
 */
function openSubtasksQuery(taskId: string, graph: IWorkflowGraph, node: IWorkflowNode) {
    const claimed = graph.nodes.flatMap((n) => (n.type === 'subtasks' && n.label && n.id !== node.id ? [n.label] : []));
    let q = db
        .selectFrom('items')
        .select(['id', 'title'])
        .where('parent_id', '=', taskId)
        .where('type', '=', 'sub_task')
        .where('status', 'not in', ['in_review', 'done'])
        // Postgres sorts NULL last ascending: unordered sub-tasks follow.
        .orderBy('sort_order', 'asc')
        .orderBy('created_at', 'asc')
        .orderBy('id', 'asc');
    if (node.label) {
        q = q.where('labels', '@>', JSON.stringify([node.label]) as never);
    } else if (claimed.length > 0) {
        q = q.where((eb) => eb.not(eb.or(claimed.map((l) => eb('labels', '@>', JSON.stringify([l]) as never)))));
    }
    return q;
}

/** Moves a run onto `nodeId`. False when it was stopped meanwhile (say, while its checkout was prepared): it stays stopped. */
async function enterNode(runId: string, nodeId: string): Promise<boolean> {
    const live = await db
        .updateTable('workflow_runs')
        .set({ current_node_id: nodeId, status: 'running', parked_node_id: null, park_reason: null, park_hint: null })
        .where('id', '=', runId)
        .where('status', '!=', 'cancelled')
        .executeTakeFirst();
    return Number(live.numUpdatedRows) > 0;
}

async function runNextSubtask(run: RunRow, node: IWorkflowNode): Promise<void> {
    if (!(await enterNode(run.id, node.id))) return;
    run.current_node_id = node.id;
    run.status = 'running';
    broadcastRun(run, 'running', node.id);
    // Only a Task workflow can have a Sub-tasks step, so the run has its Task.
    const next = await openSubtasksQuery(run.item_id as string, run.graph_snapshot, node).executeTakeFirst();
    if (!next) {
        await goTo(run, passTarget(run.graph_snapshot, node.id));
        return;
    }
    try {
        await startWorkflowRun(node.sub_workflow_id as string, next.id, { run, nodeId: node.id });
    } catch (err) {
        await parkFailed(run, node.id, `Could not start sub-task ${next.id}: ${(err as Error).message}`, 'dispatch_failed');
    }
}

async function spawnNode(run: RunRow, node: IWorkflowNode, retryOf?: string): Promise<void> {
    const agentId = node.agent_id as string;
    const agent = await db.selectFrom('agents').select(['id', 'name', 'status']).where('id', '=', agentId).executeTakeFirst();
    if (!agent || agent.status !== 'active') {
        await parkFailed(run, node.id, `Agent ${agentId} is missing or inactive`, 'missing_agent');
        return;
    }
    if (!(await enterNode(run.id, node.id))) return;
    run.current_node_id = node.id;
    const item = run.item_id ? await loadItem(run.item_id) : undefined;
    if (item) {
        await db.updateTable('items').set({ assignee_agent_id: agent.id }).where('id', '=', item.id).execute();
    }
    broadcastRun(run, 'running', node.id);
    try {
        await spawnAgentRun({
            agentId: agent.id,
            issueType: (item?.type as IssueType | undefined) ?? null,
            issueId: item?.id ?? null,
            projectId: item ? null : run.project_id,
            workflowRun: {
                id: run.id,
                nodeId: node.id,
                worktreePath: run.worktree_path,
                branch: run.branch,
                skipSetup: run.setup_done,
                ...(retryOf ? { retryOf } : {}),
            },
            runnerId: run.runner_id,
        });
    } catch (err) {
        await parkFailed(run, node.id, `Could not start ${agent.name}: ${(err as Error).message}`, failureKind(err, 'dispatch_failed'));
    }
}

/**
 * Called by the runner at every terminal exit of an agent run (completed,
 * error, setup_failed, cancelled — including sweeps that never reach
 * completeRun). Runs outside a workflow return immediately.
 */
export async function onStepFinished(agentRunId: string): Promise<void> {
    const step = await db
        .selectFrom('agent_runs')
        .select([
            'workflow_run_id',
            'node_id',
            'agent_id',
            'status',
            'outcome_kind',
            'outcome_summary',
            'outcome_reason',
            'outcome_checklist',
            'outcome_outputs',
            'parent_run_id',
        ])
        .where('id', '=', agentRunId)
        .executeTakeFirst();
    if (!step?.workflow_run_id || !step.node_id) return;
    const run = await loadRun(step.workflow_run_id);
    // A stale report (the run already moved on, was stopped or parked) must
    // not advance anything.
    if (!run || run.status !== 'running' || run.current_node_id !== step.node_id) return;
    // Nor may a step a later one superseded on the same node (its retry, or a
    // later visit): e.g. a replica that froze, was reaped, and woke up.
    // Compared in SQL: a timestamptz read into JS loses its microseconds.
    const superseded = await db
        .selectFrom('agent_runs as later')
        .select('later.id')
        .innerJoin('agent_runs as this', (j) => j.on('this.id', '=', agentRunId))
        .whereRef('later.workflow_run_id', '=', 'this.workflow_run_id')
        .whereRef('later.node_id', '=', 'this.node_id')
        .whereRef('later.created_at', '>', 'this.created_at')
        .executeTakeFirst();
    if (superseded) return;

    if (step.status === 'cancelled') {
        await cancelWorkflowRun(run.id);
        return;
    }
    if (step.status === 'setup_failed') {
        await parkFailed(run, step.node_id, 'Project setup script failed', 'setup_failed');
        return;
    }
    if (step.status === 'error') {
        // The runner, reaper and watchdog each leave a tagged line in
        // output_text; the Owner needs it to decide whether to just reply.
        const row = await db.selectFrom('agent_runs').select('output_text').where('id', '=', agentRunId).executeTakeFirst();
        const lines = row?.output_text?.split('\n').reverse() ?? [];
        const line = lines.find((l) => l.startsWith('[ERROR]') || l.startsWith('[watchdog]'));
        // "CLI exited with code 1" alone does not say what to fix; the CLI's own
        // last stderr line usually does ("Invalid API key · Please run /login").
        const stderr = lines.find((l) => l.startsWith('[stderr]') && l.length > 9)?.slice(9).trim();
        const detail = line && `${line.replace(/^\[ERROR\]\s*/, '')}${stderr ? `. ${stderr}` : ''}`.slice(0, 300);
        if (row?.output_text?.includes(RUNNER_LOST_MARKER)) {
            // The job was lost with its runner; moving the run elsewhere is out of v1 (the worktree is there).
            await parkFailed(run, step.node_id, 'The runner went offline during this step. The run continues when the runner is back.', 'runner_offline');
            return;
        }
        // One automatic retry per visit to the node. The retry carries the
        // crashed step in `parent_run_id`, so a step that has one IS the
        // retry: it parks. A later visit (a fail loop, the Owner's reply)
        // spawns a fresh step with no parent, and gets its own retry.
        const retried = step.parent_run_id !== null;
        if (!retried && isRetryableStepError(row?.output_text)) {
            await scheduleStepRetry(run, step.node_id, agentRunId);
            return;
        }
        const what = retried ? 'The agent step errored again after an automatic retry' : 'The agent step errored';
        await parkFailed(run, step.node_id, detail ? `${what}: ${detail}` : what, 'step_error', row?.output_text ?? undefined);
        return;
    }
    if (step.status !== 'completed') return;

    if (!run.setup_done) {
        await db.updateTable('workflow_runs').set({ setup_done: true }).where('id', '=', run.id).execute();
        run.setup_done = true;
    }

    const outcome: IRunOutcome | null = step.outcome_kind
        ? {
              kind: step.outcome_kind,
              ...(step.outcome_summary ? { summary: step.outcome_summary } : {}),
              ...(step.outcome_reason ? { reason: step.outcome_reason } : {}),
              ...(step.outcome_checklist ? { checklist: step.outcome_checklist } : {}),
          }
        : null;

    // The agent's `outputs:` become run variables before routing, so the next step sees them.
    if (step.outcome_outputs && typeof step.outcome_outputs === 'object') {
        await mergeRunVars(run.id, step.outcome_outputs as Record<string, string>);
    }

    const checklistRows = await db
        .selectFrom('agent_checklists')
        .select(['id', 'label'])
        .where('agent_id', '=', step.agent_id)
        .where('required', '=', true)
        .execute();
    // agent_checklists.id is bigint → pg returns a string.
    const requiredChecklist = checklistRows.map((r) => ({ id: Number(r.id), label: r.label as string }));
    const decision = decideRunRouting({ outcome, requiredChecklist });

    if (decision.kind === 'park_waiting_for_info') {
        await park(
            run,
            step.node_id,
            outcome?.reason ?? decision.detail ?? 'The agent needs input',
            outcome ? 'question' : 'no_outcome',
            Boolean(outcome?.reason),
        );
        return;
    }
    if (decision.kind === 'apply_on_pass') {
        await goTo(run, passTarget(run.graph_snapshot, step.node_id));
        return;
    }
    const failTarget = nextNodeId(run.graph_snapshot, step.node_id, 'fail');
    if (!failTarget) {
        // A rejection's completion comment already carries its reason (the
        // detail is "rejected: <reason>", so it never equals the reason itself).
        // A checklist failure's detail is new information: post it.
        const reasonPosted = outcome?.kind === 'rejected' && Boolean(outcome.reason?.trim());
        // A `done` routed to fail is a required checklist the agent left unticked.
        await park(
            run,
            step.node_id,
            decision.detail ?? 'The agent rejected the work',
            outcome?.kind === 'done' ? 'checklist_failed' : 'rejected',
            reasonPosted,
        );
        return;
    }
    const maxLoops = await loopBudget(run);
    const loops = run.loop_count + 1;
    if (loops > maxLoops) {
        await park(run, step.node_id, `Loop limit reached (${maxLoops}): ${decision.detail ?? 'rejected'}`, 'loop_limit');
        return;
    }
    await db.updateTable('workflow_runs').set({ loop_count: loops }).where('id', '=', run.id).execute();
    run.loop_count = loops;
    await goTo(run, failTarget, decision.detail ?? 'the step failed');
}

/**
 * A crashed step gets one more try before the Owner hears about it. Nothing
 * is posted to the item: the only traces are a line on the crashed step's own
 * log and the retry itself — another `agent_runs` row on the same node, which
 * the run page already lists as the next step.
 *
 * The retry time is kept on the crashed step (`retry_at`): the timer here is
 * the fast path, and the minute tick (`reconcileWorkflowRuns`) starts a due
 * retry the timer never fired, after a restart. `retryStep` claims it, so it
 * starts once.
 */
async function scheduleStepRetry(run: RunRow, nodeId: string, crashedStepId: string): Promise<void> {
    const at = new Date(Date.now() + STEP_RETRY_BACKOFF_MS).toISOString();
    await db
        .updateTable('agent_runs')
        .set({
            output_text: sql`coalesce(output_text, '') || ${`\n[atlas] Retrying this step automatically at ${at}.`}` as never,
            retry_at: at,
        })
        .where('id', '=', crashedStepId)
        .execute();
    // Reconcile parks a running run with no live step once `updated_at` is
    // ten minutes old — and a long step leaves it that old. Stamp it so the
    // backoff window starts fresh.
    await db.updateTable('workflow_runs').set({ updated_at: new Date().toISOString() }).where('id', '=', run.id).execute();
    setTimeout(() => {
        void retryStep(run.id, nodeId, crashedStepId).catch((err: unknown) => {
            console.warn(`[workflow-retry] ${run.id}: ${(err as Error).message}`);
        });
    }, STEP_RETRY_BACKOFF_MS).unref();
}

/** Exported for tests: what the backoff timer and the tick run. */
export async function retryStep(runId: string, nodeId: string, crashedStepId: string): Promise<void> {
    // The timer and the tick (on any replica) can both get here: one claims it.
    const claim = await db
        .updateTable('agent_runs')
        .set({ retry_at: null })
        .where('id', '=', crashedStepId)
        .where('retry_at', 'is not', null)
        .executeTakeFirst();
    if (Number(claim.numUpdatedRows) === 0) return;
    // The Owner may have stopped the run meanwhile, or a stale report moved
    // it on; either way this retry is no longer wanted.
    const run = await loadRun(runId);
    if (!run || run.status !== 'running' || run.current_node_id !== nodeId) return;
    const live = await db
        .selectFrom('agent_runs')
        .select('id')
        .where('workflow_run_id', '=', runId)
        .where('status', 'in', ['queued', 'in_progress'])
        .executeTakeFirst();
    if (live) return;
    if (await parkIfRunnerRemoved(run, nodeId)) return;
    await spawnNode(run, snapshotNode(run.graph_snapshot, nodeId), crashedStepId);
}

// ─── Park / resume ──────────────────────────────────────────────────────────

/** A park caused by something breaking (not a question or a review): it goes
 *  outward as `workflow.failed`, with its own toggle. */
function parkFailed(run: RunRow, nodeId: string | null, reason: string, kind: WorkflowParkKind, evidence?: string, repoId?: string | null): Promise<void> {
    return park(run, nodeId, reason, kind, false, true, evidence, repoId);
}

/**
 * The fix for a failed park (ADR 0049), worked out with the Task owner's org role: the reason
 * first, then the step's output. Never blocks the park.
 */
async function parkHint(run: RunRow, reason: string, evidence: string | undefined, repoId: string | null): Promise<{ hint: IFailureHint; ownerName: string | null } | null> {
    try {
        const item = run.item_id ? await db.selectFrom('items').select('owner_user_id').where('id', '=', run.item_id).executeTakeFirst() : undefined;
        const owner = item?.owner_user_id ?? run.started_by_user_id;
        const user = owner ? await db.selectFrom('users').select(['org_role', 'display_name']).where('id', '=', owner).executeTakeFirst() : undefined;
        // A multi-repo delivery failure names its repo: its host and credential, not the first repo's.
        const ctx = await loadHintContext({ viewerOrgAdmin: user?.org_role === 'admin', ownerUserId: owner, runId: run.id, repoId });
        const hint = failureHint(reason, ctx) ?? (evidence ? failureHint(evidence, ctx) : null);
        return hint && { hint, ownerName: owner ? (user?.display_name ?? 'The owner') : null };
    } catch {
        return null;
    }
}

/**
 * The park comment's fix lines. Every project viewer reads the comment, so `/admin` links stay out
 * (F17) and so do the owner's runner name, link and command (F16, review M3): the owner reads those
 * on the run page.
 */
function hintMarkdown(full: IFailureHint, ownerName: string | null): string {
    const h = hintForOthers(full, ownerName);
    let md = `\n\n**Fix:** ${h.fix}`;
    if (h.command) md += `\n\n\`\`\`\n${h.command}\n\`\`\``;
    if (h.link && !h.link.href.startsWith('/admin')) md += `\n\n[${h.link.label}](${h.link.href})`;
    return md;
}

async function park(
    run: RunRow,
    nodeId: string | null,
    reason: string,
    kind: WorkflowParkKind,
    stepPostedReason = false,
    failed = false,
    evidence?: string,
    repoId: string | null = null,
): Promise<void> {
    // Questions, reviews and loop limits carry no hint.
    const parked = failed ? await parkHint(run, reason, evidence, repoId) : null;
    const hint = parked?.hint ?? null;
    // A run stopped meanwhile (say, during delivery's push) stays stopped, and its Task keeps the status the stop gave it.
    const live = await db
        .updateTable('workflow_runs')
        .set({
            status: 'waiting_for_owner',
            parked_node_id: nodeId,
            current_node_id: nodeId,
            park_reason: reason.slice(0, 1000),
            park_hint: hint ? JSON.stringify(hint) : null,
        })
        .where('id', '=', run.id)
        .where('status', '!=', 'cancelled')
        .executeTakeFirst();
    if (Number(live.numUpdatedRows) === 0) return;
    run.status = 'waiting_for_owner';
    await recordRunEvent(run.id, 'parked', reason, kind);
    broadcastRun(run, 'waiting_for_owner', nodeId);
    const workflow = await loadWorkflow(run.workflow_id);
    const name = workflow?.name ?? 'Workflow';
    // `… : <reason>. Fix: <fix>`; a reason that already ends in a period keeps one.
    const fixSuffix = hint ? `${reason.endsWith('.') ? '' : '.'} Fix: ${hint.fix}` : '';
    if (run.item_id) {
        await setItemStatus(run.item_id, 'waiting_for_info', `workflow_parked: ${reason}`.slice(0, 280), { clearAssignee: true });
        // A step that asked or rejected already posted this exact reason in its
        // completion comment; a second comment would only repeat it.
        if (!stepPostedReason) {
            const item = await loadItem(run.item_id);
            try {
                // No agent_id: the workflow speaks here, not the last agent
                // (the comment thread labels it "Workflow").
                await commentsService.create({
                    author: 'agent',
                    agent_id: null,
                    issue_type: item?.type as IssueType,
                    issue_id: run.item_id,
                    body: `**${name}** is waiting for you: ${reason}${parked ? hintMarkdown(parked.hint, parked.ownerName) : ''}\n\nReply here to continue the workflow.`,
                });
            } catch {
                /* the item status + notification already carry the signal */
            }
        }
        await notifyOwner(
            run,
            `${name} needs you on ${run.item_id}: ${reason}${fixSuffix}`,
            'needs_you',
            failed ? 'workflow.failed' : 'item.status_changed:waiting_for_info',
        );
    } else if (!run.foreach_child) {
        await notifyOwner(run, `${name} needs you: ${reason}${fixSuffix}`, 'needs_you', failed ? 'workflow.failed' : 'item.status_changed:waiting_for_info');
    }
    // A For-each child that parks frees its slot and never parks its parent;
    // the parent notifies once for the batch (calls 1, 11).
    if (run.foreach_child) {
        await onForeachChildDone(run.id);
        return;
    }
    if (run.parent_workflow_run_id) await waitOnChild(run, run.parent_workflow_run_id, reason);
}

/**
 * A parked sub-task holds its Task run at the Sub-tasks step. The sub-task
 * already carries the comment and the notification, so the Task only changes
 * status — replying on either one resumes both.
 */
async function waitOnChild(child: RunRow, parentId: string, reason: string): Promise<void> {
    const parent = await loadRun(parentId);
    if (!parent || parent.status !== 'running') return;
    // A sub-task's run always has its sub-task, and its parent its Task.
    const why = `Sub-task ${String(child.item_id)} is waiting for you: ${reason}`.slice(0, 1000);
    await db
        .updateTable('workflow_runs')
        .set({ status: 'waiting_for_owner', parked_node_id: child.parent_node_id, current_node_id: child.parent_node_id, park_reason: why })
        .where('id', '=', parent.id)
        .execute();
    await recordRunEvent(parent.id, 'parked', why, 'subtask_waiting');
    broadcastRun(parent, 'waiting_for_owner', child.parent_node_id);
    await setItemStatus(parent.item_id as string, 'waiting_for_info', `workflow_parked: ${why}`.slice(0, 280), { clearAssignee: true });
}

/** Owner-initiated resume (project-level runs have no item to reply on). */
export async function resumeWorkflowRun(runId: string): Promise<void> {
    await assertRunnerOnline(runId);
    const updated = await db
        .updateTable('workflow_runs')
        .set({ status: 'running', park_reason: null, park_hint: null })
        .where('id', '=', runId)
        .where('status', '=', 'waiting_for_owner')
        .executeTakeFirst();
    if (Number(updated.numUpdatedRows) === 0) {
        // Already running: a comment on the item may have resumed it a moment
        // ago. Asking again is harmless, so it is not an error (ADR 0029).
        const current = await db.selectFrom('workflow_runs').select('status').where('id', '=', runId).executeTakeFirst();
        if (current?.status === 'running') return;
        throw new WorkflowStartError('conflict', 'Only a run that is waiting for you can be resumed');
    }
    await recordRunEvent(runId, 'resumed');
    const run = (await loadRun(runId)) as RunRow;
    if (run.item_id) await setItemStatus(run.item_id, 'in_progress', 'workflow_resumed');
    await continueResumedRun(runId);
}

/**
 * Owner ruling 2026-10-29: a run parked because its runner went away continues
 * by itself once that runner says hello again. Only runs whose latest park was
 * `runner_offline` — one waiting on a question or a review stays put.
 */
export async function resumeRunnerParkedRuns(runnerId: string): Promise<void> {
    const { rows } = await sql<{ id: string; item_id: string | null; runner_name: string }>`
        SELECT w.id, w.item_id, r.name AS runner_name
        FROM workflow_runs w JOIN runners r ON r.id = w.runner_id
        WHERE w.runner_id = ${runnerId} AND w.status = 'waiting_for_owner'
          AND (SELECT e.park_kind FROM workflow_run_events e
               WHERE e.workflow_run_id = w.id AND e.kind = 'parked'
               ORDER BY e.created_at DESC LIMIT 1) = 'runner_offline'
    `.execute(db);
    for (const row of rows) {
        try {
            if (row.item_id) {
                const item = await loadItem(row.item_id);
                await commentsService
                    .create({
                        author: 'agent',
                        agent_id: null,
                        issue_type: item?.type as IssueType,
                        issue_id: row.item_id,
                        body: `Runner **${row.runner_name}** is back: continuing the workflow.`,
                    })
                    .catch(() => undefined);
            }
            await resumeWorkflowRun(row.id);
        } catch (err) {
            appLog().warn({ err, runId: row.id }, '[workflow] auto-resume after runner reconnect failed');
        }
    }
}
// A Task queued while no runner could take it starts now, not on the
// next minute tick. After the resume, so resumed runs already hold their slots.
workflowHooks.online = async (runnerId) => {
    try {
        await resumeRunnerParkedRuns(runnerId);
    } finally {
        if (executionMode() === 'runner') await kickWorkflowDispatch('runner_online');
    }
};

/** A pinned run resumes only on its runner, which holds its worktree. */
async function assertRunnerOnline(runId: string): Promise<void> {
    const row = await db
        .selectFrom('workflow_runs as w')
        .leftJoin('runners as r', 'r.id', 'w.runner_id')
        .select(['w.runner_id', 'r.name'])
        .where('w.id', '=', runId)
        .executeTakeFirst();
    if (row && !row.runner_id && executionMode() === 'runner') throw new WorkflowStartError('conflict', RUNNER_REMOVED_REASON);
    if (row?.runner_id && !isRunnerOnline(row.runner_id)) {
        throw new WorkflowStartError('conflict', `Waiting for runner ${row.name ?? row.runner_id}: the run continues when it is back.`);
    }
}

export async function continueResumedRun(runId: string): Promise<void> {
    const run = await loadRun(runId);
    if (!run || run.status !== 'running') return;
    if (run.runner_id && !isRunnerOnline(run.runner_id)) {
        // A reply resumed it, but its runner is away: hold it until the runner is back.
        const name = (await db.selectFrom('runners').select('name').where('id', '=', run.runner_id).executeTakeFirst())?.name ?? run.runner_id;
        await parkFailed(run, run.parked_node_id ?? run.current_node_id, `Waiting for runner ${name}: the run continues when it is back.`, 'runner_offline');
        return;
    }
    if (await parkIfRunnerRemoved(run, run.parked_node_id ?? run.current_node_id)) return;
    // A For-each child resumes alone: its parent never parked on its account (call 1).
    if (run.parent_workflow_run_id && !run.foreach_child) {
        // The Owner answered on the sub-task: its Task run is working again.
        const reopened = await db
            .updateTable('workflow_runs')
            .set({ status: 'running', park_reason: null, park_hint: null, parked_node_id: null })
            .where('id', '=', run.parent_workflow_run_id)
            .where('status', '=', 'waiting_for_owner')
            .executeTakeFirst();
        const parent = await loadRun(run.parent_workflow_run_id);
        if (parent && Number(reopened.numUpdatedRows) > 0) {
            await recordRunEvent(parent.id, 'resumed');
            broadcastRun(parent, 'running', parent.current_node_id);
            if (parent.item_id) await setItemStatus(parent.item_id, 'in_progress', 'workflow_resumed');
        }
    }
    const parked = nodeById(run.graph_snapshot, run.parked_node_id);
    if (!parked) {
        // Parked before its first step (e.g. the API restarted while the
        // worktree was being prepared): start from the beginning.
        await goTo(run, firstStep(run.graph_snapshot));
        return;
    }
    broadcastRun(run, 'running', parked.id);
    // A sub-task's run shares its Task's worktree; the Task run refreshes it.
    // A For-each child has its own.
    if (parked.type !== 'end' && (!run.parent_workflow_run_id || run.foreach_child)) {
        // A parked run can wait days. Refresh the branch onto the latest
        // default branch so the next step sees what merged meanwhile.
        const workflow = await loadWorkflow(run.workflow_id);
        if (workflow?.use_worktree) {
            // A For-each child still publishes its branch only at End.
            const failure = await prepareWorktree(run, run.foreach_child ? false : pushesRunBranch(workflow));
            if (failure) {
                await parkFailed(run, parked.id, `Could not refresh the worktree onto the latest default branch: ${failure.message}`, failureKind(failure));
                return;
            }
        }
    }
    if (parked.type === 'owner') {
        await goTo(run, passTarget(run.graph_snapshot, parked.id));
        return;
    }
    if (parked.type === 'end') {
        await finishRun(run, parked);
        return;
    }
    if (parked.type === 'subtasks') {
        // Parked because a sub-task asked: resume that sub-task, not the step.
        const waiting = await db
            .updateTable('workflow_runs')
            .set({ status: 'running', park_reason: null, park_hint: null })
            .where('parent_workflow_run_id', '=', run.id)
            .where('status', '=', 'waiting_for_owner')
            .returning(['id', 'item_id'])
            .executeTakeFirst();
        if (waiting) {
            await recordRunEvent(waiting.id, 'resumed');
            if (waiting.item_id) await setItemStatus(waiting.item_id, 'in_progress', 'workflow_resumed');
            await continueResumedRun(waiting.id);
            return;
        }
        await runNextSubtask(run, parked);
        return;
    }
    // A For-each step re-runs only its repos that need attention or were
    // cancelled (call 3); the pass below starts them and re-routes.
    if (parked.type === 'foreach') await supersedeFailedRepos(run.id, parked);
    // Re-run the step that asked, with a fresh loop budget: the Owner's reply
    // is new information, not another bounce.
    await db.updateTable('workflow_runs').set({ loop_count: 0 }).where('id', '=', run.id).execute();
    run.loop_count = 0;
    await goTo(run, parked.id);
}

// ─── End / cancel ───────────────────────────────────────────────────────────

/** How `commitPending` (here and the runner's, in runner/src/git.ts) starts its message when nothing was committed. */
const COMMIT_FAILED = 'could not commit leftover changes: ';

async function commitPending(worktreePath: string, credentialId: string | null, runId: string, gitUrl: string): Promise<string | null> {
    let auth: Awaited<ReturnType<typeof buildGitAuth>> = null;
    try {
        auth = credentialId ? await buildGitAuth(credentialId, gitUrl) : null;
    } catch (err) {
        // A credential of another provider: commit nothing, so its token never
        // sits in the env the checkout's hooks run with. Delivery then fails
        // on this message (sync and push refuse it too).
        if (err instanceof CredentialMismatchError) return `could not commit leftover changes: ${err.message}`;
    }
    const env = gitInvokeEnv(auth?.configPath ?? null);
    try {
        const status = await exec('git', ['-C', worktreePath, 'status', '--porcelain'], { env, timeout: 60_000 });
        if (!status.stdout.trim()) return null;
        await exec('git', ['-C', worktreePath, ...stageArgs()], { env, timeout: 60_000 });
        const args = ['-c', 'core.hooksPath=.husky/_', '-C', worktreePath, 'commit', '-m', `chore(atlas): uncommitted changes from workflow run ${runId.slice(0, 8)}`];
        if (auth?.humanName && auth.humanEmail) args.push('--trailer', `Co-Authored-By: ${auth.humanName} <${auth.humanEmail}>`);
        await exec('git', args, { env, timeout: 60_000 });
        return 'committed leftover changes';
    } catch (err) {
        return `could not commit leftover changes: ${(err as Error).message}`;
    } finally {
        if (auth?.configPath) cleanupGitConfig(auth.configPath);
    }
}

interface DeliveryResult {
    pushed: boolean;
    prUrl: string | null;
    /** Every PR opened this delivery, in repo order. `prUrl` is its first. */
    prUrls: string[];
    /** Branches pushed to a host with no pull requests (generic git), in repo order. */
    branches: { repo: string; branch: string; url: string | null }[];
    /** Set when a delivery step the workflow asked for did not happen. */
    failure: string | null;
    /** The repo `failure` is about, so its hint reads that repo's host and credential. */
    failureRepoId: string | null;
    log: string[];
}

/** False only when git proves the branch has nothing beyond the atlas .gitignore commit. */
async function hasChanges(worktreePath: string, base: string): Promise<boolean> {
    try {
        await exec('git', ['-C', worktreePath, 'diff', '--quiet', `origin/${base}`, 'HEAD', '--', '.', ':!.gitignore'], {
            env: gitInvokeEnv(null),
            timeout: 60_000,
        });
        return false;
    } catch {
        return true;
    }
}

type RunRepo = Awaited<ReturnType<typeof runRepos>>['repos'][number]['repo'];

/**
 * The git steps of delivery (`git.op`). A runner-pinned run does
 * them on its runner with the user's own git and `gh`; any other run does them
 * here with the repo's credential, exactly as before P3.
 */
interface DeliveryOps {
    commitPending(repo: RunRepo, path: string): Promise<string | null>;
    hasChanges(repo: RunRepo, path: string, base: string): Promise<boolean>;
    syncBase(repo: RunRepo, path: string, base: string): Promise<SyncBaseResult>;
    unfinishedMerge(repo: RunRepo, path: string, base: string): Promise<string | null>;
    /** Where the owner finds this repo's checkout, for a park message. */
    where(path: string): Promise<string>;
    push(repo: RunRepo, path: string, target: string): Promise<{ pushed: boolean; alreadyUpToDate: boolean; error?: string | null | undefined }>;
    openPr(repo: RunRepo, path: string, pr: { branch: string; base: string; title: string; body: string }): Promise<{ url: string | null; error?: string | null | undefined }>;
    cleanup(repo: RunRepo, path: string, branch: string): Promise<string[]>;
    removeWorkspace(workspace: string): void;
}

// `deliver` reaches openPr only for a repo whose host has pull requests.
function prsOf(repo: RunRepo): PullRequests {
    const prs = providerFor(repo.git_url).pr;
    if (!prs) throw new Error('no pull-request support');
    return prs;
}

function deliveryOps(run: RunRow): DeliveryOps {
    const leftovers = `chore(atlas): uncommitted changes from workflow run ${run.id.slice(0, 8)}`;
    if (run.runner_id) {
        const runnerId = run.runner_id;
        // The runner masks only the secrets it was sent; a fetch or merge hook can print any of them.
        const gitOn = async (repo: RunRepo): Promise<GitRun> => {
            const mask = await secretValues(run.project_id);
            return async (args) => {
                const r = await runnerGitOp(run, repo.id, { op: 'exec', args });
                const stdout = Buffer.from(r.stdout_b64 ?? '', 'base64').toString('utf8');
                return { code: r.code ?? 1, stdout: redactSecretValues(stdout, mask), stderr: redactSecretValues(r.stderr ?? '', mask) };
            };
        };
        return {
            commitPending: async (repo) => (await runnerGitOp(run, repo.id, { op: 'commitPending', message: leftovers })).message ?? null,
            hasChanges: async (repo, _path, base) => (await runnerGitOp(run, repo.id, { op: 'hasChanges', base })).changed ?? true,
            syncBase: async (repo, _path, base) => syncWithBase(await gitOn(repo), base),
            unfinishedMerge: async (repo, _path, base) => unfinishedMerge(await gitOn(repo), base),
            where: async () => {
                const row = await db.selectFrom('runners').select('name').where('id', '=', runnerId).executeTakeFirst();
                return `on runner ${row?.name ?? runnerId}, ${run.worktree_path ?? 'its workspace'}`;
            },
            push: async (repo, _path, target) => {
                const r = await runnerGitOp(run, repo.id, { op: 'push', target });
                return { pushed: r.pushed ?? false, alreadyUpToDate: r.already_up_to_date ?? false, error: r.message };
            },
            openPr: async (repo, path, pr) => {
                const prs = prsOf(repo);
                if (opensOnServer(prs, repo)) {
                    return prs.open({ worktreePath: path, branch: pr.branch, base: pr.base, title: pr.title, body: pr.body, credentialId: repo.credential_id, projectId: repo.id, gitUrl: repo.git_url });
                }
                const r = await runnerGitOp(run, repo.id, { op: 'openPr', base: pr.base, title: pr.title, body: pr.body, ...prs.runnerWire });
                return { url: r.url ?? null, error: r.message };
            },
            cleanup: async (repo) => {
                await runnerGitOp(run, repo.id, { op: 'cleanup' });
                return [];
            },
            // The runner removes the workspace folder with its last checkout.
            removeWorkspace: () => undefined,
        };
    }
    return {
        commitPending: (repo, path) => commitPending(path, repo.credential_id, run.id, repo.git_url),
        hasChanges: (_repo, path, base) => hasChanges(path, base),
        syncBase: (repo, path, base) => syncWorktreeWithBase(path, base, repo.credential_id, repo.id, repo.git_url),
        unfinishedMerge: (_repo, path, base) => unfinishedMergeIn(path, base),
        where: async (path) => `on the server, ${path}`,
        push: (repo, path, target) => pushWorktree(path, target, repo.credential_id, repo.id),
        openPr: (repo, path, pr) =>
            prsOf(repo).open({ worktreePath: path, branch: pr.branch, base: pr.base, title: pr.title, body: pr.body, credentialId: repo.credential_id, projectId: repo.id, gitUrl: repo.git_url }),
        cleanup: async (repo, path, branch) => {
            if (!repo.git_path) return [];
            const cleanup = await cleanupWorktreeAfterPush({
                itemId: null,
                projectId: repo.id,
                repoGitPath: repo.git_path,
                worktreePath: path,
                branch,
                credentialId: repo.credential_id,
                gitUrl: repo.git_url,
            });
            return cleanup.warnings;
        },
        removeWorkspace: (workspace) => rmSync(workspace, { recursive: true, force: true }),
    };
}

async function deliver(run: RunRow, opts: { openPr: boolean }): Promise<DeliveryResult> {
    const ops = deliveryOps(run);
    const log: string[] = [];
    const result: DeliveryResult = { pushed: false, prUrl: null, prUrls: [], branches: [], failure: null, failureRepoId: null, log };
    const workflow = await loadWorkflow(run.workflow_id);
    if (!workflow || !run.worktree_path || !run.branch || !run.project_id) return result;
    const project = await db.selectFrom('projects').select(['id', 'name']).where('id', '=', run.project_id).executeTakeFirst();
    if (!project) return result;
    const branch = run.branch;
    const { repos, workspace } = await runRepos(run);
    const item = run.item_id ? await loadItem(run.item_id) : undefined;
    const title = item ? `[${item.id}] ${String(item.title).slice(0, 80)}` : `[${workflow.name}] ${project.name}`;
    const body = [
        `Opened by the **${workflow.name}** workflow.`,
        '',
        ...(item ? [`- Task: ${item.id}`] : [`- Project: ${project.name}`]),
        `- Workflow run: \`${run.id}\``,
        ...(await subtaskSummaryLines(run)),
        ...(await runReceiptLines(run)),
    ].join('\n');
    const opened: { repo: (typeof repos)[number]['repo']; path: string; base: string; url: string }[] = [];

    // ADR 0017 — each repo of the Task delivers on its own, and a repo the
    // Task did not change is skipped (its PR would be empty).
    for (const { repo, path } of repos) {
        const tag = workspace ? `${repo.name}: ` : '';
        const fail = (why: string) => {
            result.failure ??= why;
            result.failureRepoId ??= repo.id;
        };
        const base = repo.default_branch?.trim() ? repo.default_branch : 'main';
        let pushOk = !workflow.push_code;
        if (workflow.push_code) {
            const syncs = opts.openPr && workflow.raises_pr && !workflow.push_to_default && repo.max_concurrent_tasks > 1;
            // A conflict park asks the owner to merge by hand; committing what
            // they left half done would push conflict markers to the PR.
            const unfinished = syncs ? await ops.unfinishedMerge(repo, path, base) : null;
            if (unfinished) {
                const why = `The merge in the run's checkout (${await ops.where(path)}) is not finished: ${unfinished}. Resolve and commit it, or run \`git merge --abort\``;
                log.push(tag + why);
                fail(tag + why);
                continue;
            }
            const committed = await ops.commitPending(repo, path);
            if (committed) log.push(tag + committed);
            // Pushing past a failed commit reports the host's "No commits between …" instead of why the work never landed.
            // A stopped run still pushes what it had committed.
            if (opts.openPr && committed?.startsWith(COMMIT_FAILED)) {
                fail(`${tag}Commit failed: ${committed.slice(COMMIT_FAILED.length)}`);
                continue;
            }
            // ADR 0040 — Tasks sharing a repo merge its moved default branch in
            // first, so the PR is not conflicting and `hasChanges` compares
            // against the base this branch now contains.
            if (syncs) {
                const sync = await ops.syncBase(repo, path, base);
                if (!sync.ok) {
                    const why = sync.conflicts.length
                        ? `${branch} conflicts with ${base} (${fileList(sync.conflicts)}). In the run's checkout (${await ops.where(path)}) run \`git merge origin/${base}\`, fix the conflicts and commit`
                        : `Could not merge ${base} into ${branch}: ${sync.detail || 'unknown error'}`;
                    log.push(tag + why);
                    fail(tag + why);
                    continue;
                }
                if (sync.merged) log.push(`${tag}merged ${base}`);
            }
            // A single repo too: a Task that needed no change would open a PR holding only Atlas's .gitignore commit.
            if (!(await ops.hasChanges(repo, path, base))) {
                log.push(`${tag}no changes`);
                continue;
            }
            // Verification is the workflow's own Script steps (ADR 0028): a
            // workflow with none pushes what its agents reported. The pre-push
            // gate that ran `project_repos.verify_command` is gone; a repo's
            // `test_command` runs only through a Script step, never here.
            // push_to_default publishes straight onto the default branch; on a
            // non-fast-forward pushWorktree rebases onto it and retries once.
            const target = workflow.push_to_default ? base : branch;
            const push = await ops.push(repo, path, target);
            pushOk = push.pushed || push.alreadyUpToDate;
            if (push.pushed) result.pushed = true;
            log.push(pushOk ? `${tag}pushed ${target}` : `${tag}push failed: ${push.error ?? 'unknown'}`);
            if (!pushOk) fail(`${tag}Push failed: ${push.error ?? 'unknown error'}`);
            if (workspace) await db.updateTable('workflow_runs').set({ updated_at: new Date().toISOString() }).where('id', '=', run.id).execute();
        }

        // A run stopped mid-push opens no PR.
        const stopped = (await loadRun(run.id))?.status === 'cancelled';
        const wantsPr = !stopped && opts.openPr && workflow.raises_pr && workflow.push_code && !workflow.push_to_default && pushOk;
        if (wantsPr && providerFor(repo.git_url).pr === null) {
            // A push-only host: the branch is the deliverable. Its link is a
            // `branch` link, never `items.pr_url`, so nothing reads it as a PR.
            const url = branchUrl(repo, branch);
            log.push(`${tag}branch pushed: ${branch}`);
            result.branches.push({ repo: repo.name, branch, url });
            if (url && item) {
                try {
                    await externalLinks.create({ itemId: item.id, url, linkKind: 'branch', title: `${repo.name}: ${branch}`, externalRef: branch, createdByRunId: null, actorAgentId: null });
                } catch (err) {
                    log.push(`${tag}could not link the branch: ${(err as Error).message}`);
                }
            }
        } else if (wantsPr) {
            const pr = await ops.openPr(repo, path, { branch, base, title, body: withCredit(body) });
            if (pr.url) {
                opened.push({ repo, path, base, url: pr.url });
                log.push(`${tag}pr: ${pr.url}`);
                if (item) {
                    // Agents read the PR from `pr_url` (Automation checks the dev PR is merged).
                    if (opened.length === 1) await db.updateTable('items').set({ pr_url: pr.url }).where('id', '=', item.id).execute();
                    try {
                        const hit = prProviderFor(pr.url);
                        await externalLinks.create({
                            itemId: item.id,
                            url: pr.url,
                            linkKind: 'pull_request',
                            // The server's gh may not see the repo (runner mode, no credential): the title we opened it with stands in.
                            title: (hit ? await hit.provider.pr.title(pr.url).catch(() => null) : null) ?? title,
                            externalRef: hit?.ref.number ?? null,
                            createdByRunId: null,
                            actorAgentId: null,
                        });
                    } catch (err) {
                        log.push(`${tag}could not link the PR: ${(err as Error).message}`);
                    }
                }
            } else {
                log.push(`${tag}pr failed: ${pr.error ?? 'unknown'}`);
                fail(`${tag}Pull request failed: ${pr.error ?? 'unknown error'}`);
            }
        }
    }
    result.prUrl = opened[0]?.url ?? null;
    // F-018 — keep every PR, not just the first. `prUrl` stays the first so
    // agents and `items.pr_url` are unchanged.
    result.prUrls = opened.map((o) => o.url);

    // No PR carries the receipt on a push-only host, so the Task does. Only on
    // a delivery that succeeded: a parked one re-runs on resume and posts then.
    if (item && result.branches.length && !result.failure) {
        const lines = result.branches.map((b) => `- ${b.repo}: \`${b.branch}\`${b.url ? ` — ${b.url}` : ''}`).join('\n');
        const head = `**Branch pushed** (this git host has no pull-request support in Atlas):\n\n${lines}\n\n`;
        try {
            // A resume after a later step threw (cleanup) delivers again; this
            // run's receipt is already on the Task, so it is not posted twice.
            const posted = (await commentsService.list('task', item.id)).some((c) => c.body.startsWith(head) && c.created_at >= run.started_at);
            if (!posted) await commentsService.create({
                author: 'agent',
                agent_id: null,
                issue_type: 'task',
                issue_id: item.id,
                body: `${head}${body}`,
                system: true,
            });
        } catch (err) {
            log.push(`could not post the run receipt: ${(err as Error).message}`);
        }
    }

    // Each PR names its siblings: they only make sense merged together. An
    // existing PR gets its body edited, so this second pass is safe to repeat.
    if (opened.length > 1) {
        for (const o of opened) {
            const siblings = opened.filter((x) => x !== o).map((x) => `- ${x.repo.name}: ${x.url}`);
            await ops.openPr(o.repo, o.path, { branch, base: o.base, title, body: withCredit([body, '', '**Also part of this Task:**', ...siblings].join('\n')) });
        }
    }

    // Any delivery failure keeps the worktrees so a resumed run can retry
    // from exactly this state. Without a push the worktree and its branch are
    // the only copy of the work ("keep local"), so they stay too.
    if (workflow.push_code && !result.failure) {
        for (const { repo, path } of repos) log.push(...(await ops.cleanup(repo, path, branch)));
        if (workspace) ops.removeWorkspace(workspace);
    }
    return result;
}

async function finishRun(run: RunRow, endNode: IWorkflowNode): Promise<void> {
    if (run.foreach_child && endNode.result === 'skipped') {
        await skipRepoRun(run, endNode);
        return;
    }
    // A For-each child delivers its own PR below; a sub-task's run never does.
    if (run.parent_workflow_run_id && !run.foreach_child) {
        await finishChildRun(run, endNode);
        return;
    }
    if (run.item_id && (await sendBackToSubtasks(run, endNode))) return;

    await db
        .updateTable('workflow_runs')
        .set({ current_node_id: endNode.id })
        .where('id', '=', run.id)
        .execute();
    broadcastRun(run, 'running', endNode.id);
    let delivery: DeliveryResult;
    try {
        delivery = await deliver(run, { openPr: true });
    } catch (err) {
        await parkFailed(run, endNode.id, `Delivery failed: ${(err as Error).message}. Resume the run to retry delivery.`, failureKind(err, 'delivery_failed'));
        return;
    }
    if (delivery.failure) {
        // Parked at End: fixing the cause (e.g. the project credential) and
        // resuming re-runs delivery against the kept worktree.
        await parkFailed(run, endNode.id, `${delivery.failure}. Resume the run to retry delivery.`, 'delivery_failed', undefined, delivery.failureRepoId);
        return;
    }

    const now = new Date().toISOString();
    const live = await db
        .updateTable('workflow_runs')
        .set({ status: 'completed', finished_at: now, pr_url: delivery.prUrl, pr_urls: JSON.stringify(delivery.prUrls) as never })
        .where('id', '=', run.id)
        .where('status', '!=', 'cancelled')
        .executeTakeFirst();
    if (Number(live.numUpdatedRows) === 0) return;
    broadcastRun(run, 'completed', endNode.id);
    if (run.foreach_child) {
        // No notification per repo (call 11): the parent reports the batch.
        await onForeachChildDone(run.id);
        return;
    }

    const workflow = await loadWorkflow(run.workflow_id);
    const name = workflow?.name ?? 'Workflow';
    if (run.item_id) {
        // A PR waits for review, and so does a Task whose sub-tasks do: the
        // Owner closes them after verifying the branch.
        const openSubtask = await db
            .selectFrom('items')
            .select('id')
            .where('parent_id', '=', run.item_id)
            .where('status', '!=', 'done')
            .executeTakeFirst();
        // A branch pushed to a host without PRs waits for review the same way.
        // Every repo of a run pushes the run's one branch.
        const pushedBranch = delivery.branches[0]?.branch;
        const forReview = Boolean(delivery.prUrl || pushedBranch);
        const finalStatus = forReview || openSubtask ? 'in_review' : 'done';
        await setItemStatus(run.item_id, finalStatus, `workflow_completed: ${name}`, { clearAssignee: true });
        const suffix = delivery.prUrl ? ` PR: ${delivery.prUrl}` : pushedBranch ? ` Branch pushed: ${pushedBranch}` : '';
        await notifyOwner(
            run,
            `${name} finished ${run.item_id}.${suffix}${delivery.log.length ? ` (${delivery.log.join('; ')})` : ''}`,
            forReview ? 'needs_you' : 'update',
            forReview ? 'item.status_changed:in_review' : 'workflow.finished',
        );
    } else {
        await notifyOwner(run, `${name} finished.${delivery.prUrl ? ` PR: ${delivery.prUrl}` : ''}`, 'update', 'workflow.finished');
    }
    // Start the next queued Task now instead of waiting for the next tick.
    void kickWorkflowDispatch('finished');
}

/**
 * End gate for a Task run with Sub-tasks steps: the run is complete only when
 * every sub-task is. A sub-task created after its step already passed (e.g. a
 * fix a QA step asked for) sends the run back to the step that claims it —
 * counted in `gate_rounds` against `max_loops`, apart from the reviewers'
 * fail loops; one that no step claims parks the run.
 * Returns true when the run did not reach End.
 */
async function sendBackToSubtasks(run: RunRow, endNode: IWorkflowNode): Promise<boolean> {
    const steps = run.graph_snapshot.nodes.filter((n) => n.type === 'subtasks');
    if (!run.item_id || steps.length === 0) return false;
    for (const step of steps) {
        const open = await openSubtasksQuery(run.item_id, run.graph_snapshot, step).executeTakeFirst();
        if (!open) continue;
        const maxLoops = await loopBudget(run);
        const rounds = run.gate_rounds + 1;
        if (rounds > maxLoops) {
            await park(run, endNode.id, `Sent back for late sub-tasks ${maxLoops} times: sub-task ${open.id} is still open`, 'loop_limit');
            return true;
        }
        await db.updateTable('workflow_runs').set({ gate_rounds: rounds }).where('id', '=', run.id).execute();
        run.gate_rounds = rounds;
        await runNextSubtask(run, step);
        return true;
    }
    const stray = await db
        .selectFrom('items')
        .select('id')
        .where('parent_id', '=', run.item_id)
        .where('type', '=', 'sub_task')
        .where('status', 'not in', ['in_review', 'done'])
        .orderBy('created_at', 'asc')
        .execute();
    if (stray.length === 0) return false;
    await park(
        run,
        endNode.id,
        `No Sub-tasks step runs ${stray.map((i) => i.id).join(', ')} (no matching label). Label or close them, then resume.`,
        'wiring_gap',
    );
    return true;
}

/**
 * A For-each child that reached an End marked `skipped` (its filter said the
 * repo does not apply, call 5): no push, no PR; its checkout is removed.
 */
async function skipRepoRun(run: RunRow, endNode: IWorkflowNode): Promise<void> {
    if (run.worktree_path && run.branch) {
        const ops = deliveryOps(run);
        try {
            const { repos } = await runRepos(run);
            for (const { repo, path } of repos) await ops.cleanup(repo, path, run.branch);
        } catch (err) {
            appLog().warn({ err, runId: run.id }, '[workflow] skipped repo run: worktree cleanup failed');
        }
    }
    const live = await db
        .updateTable('workflow_runs')
        .set({ status: 'completed', result: 'skipped', finished_at: new Date().toISOString(), current_node_id: endNode.id })
        .where('id', '=', run.id)
        .where('status', '!=', 'cancelled')
        .executeTakeFirst();
    if (Number(live.numUpdatedRows) === 0) return;
    broadcastRun(run, 'completed', endNode.id);
    await onForeachChildDone(run.id);
}

/** A sub-task's run never delivers: its work stays on the Task's branch. */
async function finishChildRun(run: RunRow, endNode: IWorkflowNode): Promise<void> {
    // The next sub-task starts from a clean tree, in every repo of the Task.
    if (run.worktree_path) {
        const ops = deliveryOps(run);
        try {
            for (const { repo, path } of (await runRepos(run)).repos) {
                const committed = await ops.commitPending(repo, path);
                if (committed?.startsWith(COMMIT_FAILED)) throw new Error(`${repo.name}: ${committed}`);
            }
        } catch (err) {
            await parkFailed(run, endNode.id, `Could not commit the sub-task's changes: ${(err as Error).message}`, failureKind(err, 'delivery_failed'));
            return;
        }
    }
    const live = await db
        .updateTable('workflow_runs')
        .set({ status: 'completed', finished_at: new Date().toISOString(), current_node_id: endNode.id })
        .where('id', '=', run.id)
        .where('status', '!=', 'cancelled')
        .executeTakeFirst();
    if (Number(live.numUpdatedRows) === 0) return;
    broadcastRun(run, 'completed', endNode.id);
    const workflow = await loadWorkflow(run.workflow_id);
    if (run.item_id) {
        await setItemStatus(run.item_id, 'in_review', `workflow_completed: ${workflow?.name ?? 'Workflow'}`, { clearAssignee: true });
    }

    const parent = run.parent_workflow_run_id ? await loadRun(run.parent_workflow_run_id) : undefined;
    if (!parent) return;
    if (run.setup_done && !parent.setup_done) {
        await db.updateTable('workflow_runs').set({ setup_done: true }).where('id', '=', parent.id).execute();
        parent.setup_done = true;
    }
    const step = nodeById(parent.graph_snapshot, run.parent_node_id);
    if (!step || parent.status !== 'running' || parent.current_node_id !== step.id) return;
    await runNextSubtask(parent, step);
}

/**
 * The PR body's list of what the Task's sub-tasks did, for the Owner's
 * review — every sub-task any run of this Task finished, so a run that
 * continues after review keeps the earlier ones in the list.
 */
async function subtaskSummaryLines(run: RunRow): Promise<string[]> {
    if (!run.item_id) return [];
    const rows = await db
        .selectFrom('workflow_runs as wr')
        .innerJoin('items as i', 'i.id', 'wr.item_id')
        .select(['wr.id as run_id', 'i.id as item_id', 'i.title'])
        .where('i.parent_id', '=', run.item_id)
        .where('wr.parent_workflow_run_id', 'is not', null)
        .where('wr.status', '=', 'completed')
        .orderBy('wr.started_at', 'asc')
        .execute();
    if (rows.length === 0) return [];
    const steps = await db
        .selectFrom('agent_runs')
        .select(['workflow_run_id', 'outcome_summary'])
        .where('workflow_run_id', 'in', rows.map((r) => r.run_id))
        .where('outcome_kind', '=', 'done')
        .orderBy('created_at', 'asc')
        .execute();
    // The last passing step's summary per sub-task; a re-run sub-task keeps its latest run.
    const summaryByRun = new Map(steps.map((st) => [st.workflow_run_id, st.outcome_summary]));
    const byItem = new Map(rows.map((r) => [r.item_id, r]));
    const oneLine = (text: string | null | undefined) => (text ?? '').replace(/\s+/g, ' ').trim().slice(0, 300);
    return [
        '',
        '## Sub-tasks',
        '',
        ...[...byItem.values()].map((r) => {
            const summary = oneLine(summaryByRun.get(r.run_id));
            return `- **${r.item_id}** ${r.title}${summary ? ` — ${summary}` : ''}`;
        }),
    ];
}

export async function cancelWorkflowRun(runId: string): Promise<void> {
    // Stopping a sub-task stops its Task: the sub-tasks share one branch. A
    // For-each child has its own branch and stops alone.
    const target = await loadRun(runId);
    if (target?.parent_workflow_run_id && !target.foreach_child) {
        const parent = await loadRun(target.parent_workflow_run_id);
        if (parent && (parent.status === 'running' || parent.status === 'waiting_for_owner')) {
            await cancelWorkflowRun(parent.id);
            return;
        }
    }
    const [run] = await markCancelled([runId]);
    if (!run) return;
    // Its sub-task runs, or its For-each children: none starts after this,
    // since the parent is no longer running.
    const children = await db
        .updateTable('workflow_runs')
        .set({ status: 'cancelled', finished_at: new Date().toISOString() })
        .where('parent_workflow_run_id', '=', runId)
        .where('status', 'in', ['running', 'waiting_for_owner'])
        .returningAll()
        .execute();
    await stopCancelledRuns([run, ...(children as unknown as RunRow[])]);
    // A stopped For-each child counts as cancelled; its slot goes to the next repo.
    if (run.foreach_child) await onForeachChildDone(run.id);
    void kickWorkflowDispatch('finished');
}

// Stopped For-each children keep their committed work: pushed in the
// background, at most STOPPED_PUSH_LIMIT at a time per API process. The queue
// is durable: a stopped child is marked `stopped_push = 'pending'` first, and a
// push claims its row with a lease (`stopped_push_claimed_at`) before it runs,
// then marks it 'pushed' or 'failed'. The reconcile tick requeues a 'pending'
// row whose lease is free or stale, so a restart loses no push and no two
// processes push the same child at once. The ids in memory are only this
// process's work list.
const STOPPED_PUSH_LIMIT = 4;
/** A push still running after this long is taken to have died with its process. */
const STOPPED_PUSH_LEASE_MS = 15 * 60_000;
const stoppedPushQueue: string[] = [];
/**
 * Pushes this process is running now. A push that outlasts its lease is
 * requeued by the tick; this keeps it from starting again here alongside itself.
 */
const stoppedPushesRunning = new Set<string>();
let stoppedPushesActive = 0;
let stoppedPushesIdle: Promise<void> = Promise.resolve();
let markStoppedPushesIdle: (() => void) | null = null;

function queueStoppedPush(runId: string): void {
    if (stoppedPushQueue.includes(runId) || stoppedPushesRunning.has(runId)) return;
    stoppedPushQueue.push(runId);
    if (!markStoppedPushesIdle) stoppedPushesIdle = new Promise((resolve) => (markStoppedPushesIdle = resolve));
    while (stoppedPushesActive < STOPPED_PUSH_LIMIT && stoppedPushQueue.length > 0) {
        stoppedPushesActive++;
        void drainStoppedPushes();
    }
}

/**
 * Take the push of `runId` if it is a stopped run still pending and nobody
 * holds a live lease on it. Returns the run and this claim's lease stamp.
 */
async function claimStoppedPush(runId: string): Promise<{ run: RunRow; claimedAt: string } | null> {
    const now = Date.now();
    const stale = new Date(now - STOPPED_PUSH_LEASE_MS).toISOString();
    const claimedAt = new Date(now).toISOString();
    const row = await db
        .updateTable('workflow_runs')
        .set({ stopped_push_claimed_at: claimedAt })
        .where('id', '=', runId)
        .where('status', '=', 'cancelled')
        .where('stopped_push', '=', 'pending')
        .where((eb) => eb.or([eb('stopped_push_claimed_at', 'is', null), eb('stopped_push_claimed_at', '<', stale)]))
        .returningAll()
        .executeTakeFirst();
    return row ? { run: row as unknown as RunRow, claimedAt } : null;
}

async function drainStoppedPushes(): Promise<void> {
    for (let id = stoppedPushQueue.shift(); id; id = stoppedPushQueue.shift()) {
        stoppedPushesRunning.add(id);
        try {
            await pushStoppedChild(id);
        } finally {
            stoppedPushesRunning.delete(id);
        }
    }
    stoppedPushesActive--;
    if (stoppedPushesActive === 0) {
        markStoppedPushesIdle?.();
        markStoppedPushesIdle = null;
    }
}

/** Claim, push and record one stopped child's push. */
async function pushStoppedChild(id: string): Promise<void> {
    let outcome: 'pushed' | 'failed' = 'failed';
    let claimedAt: string | null = null;
    try {
        const claim = await claimStoppedPush(id);
        if (!claim) return;
        claimedAt = claim.claimedAt;
        const result = await deliver(claim.run, { openPr: false });
        if (result.failure) appLog().warn({ runId: id, failure: result.failure }, '[workflow] stopped For-each child: push failed');
        else outcome = 'pushed';
    } catch (err) {
        // The worktree stays on disk when delivery fails.
        appLog().warn({ err, runId: id }, '[workflow] stopped For-each child: push failed');
    }
    if (claimedAt === null) return;
    // Only under this push's own lease: a push that outlived it was taken over
    // by another process, whose outcome is the one that stands.
    await db
        .updateTable('workflow_runs')
        .set({ stopped_push: outcome, stopped_push_claimed_at: null })
        .where('id', '=', id)
        .where('stopped_push', '=', 'pending')
        .where('stopped_push_claimed_at', '=', claimedAt)
        .execute()
        .catch((err: unknown) => appLog().warn({ err, runId: id }, '[workflow] stopped For-each child: could not record the push'));
}

/**
 * The reconcile tick's half of the durable queue: every stopped For-each child
 * whose push is still pending and not held under a live lease (its process
 * restarted, or it never began) is queued here. Returns how many.
 */
async function requeueStoppedPushes(): Promise<number> {
    const stale = new Date(Date.now() - STOPPED_PUSH_LEASE_MS).toISOString();
    const rows = await db
        .selectFrom('workflow_runs')
        .select('id')
        .where('stopped_push', '=', 'pending')
        .where((eb) => eb.or([eb('stopped_push_claimed_at', 'is', null), eb('stopped_push_claimed_at', '<', stale)]))
        .orderBy('finished_at')
        .limit(200)
        .execute();
    for (const r of rows) queueStoppedPush(r.id);
    return rows.length;
}

/** Resolves once every queued push of a stopped For-each child has been tried (tests, shutdown). */
export function stoppedPushesSettled(): Promise<void> {
    return stoppedPushesIdle;
}

/**
 * Shutdown: waits, at most `timeoutMs`, for the runs begun in the background
 * (runner-pinned runs, For-each children) and the stopped-child pushes this
 * process started, and for any work those start in
 * turn. False when time ran out: a begin cut short leaves its child to the
 * reconcile tick, and a push cut short keeps its lease until a live replica's
 * tick finds it stale.
 */
export async function backgroundWorkSettled(timeoutMs: number): Promise<boolean> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timedOut = new Promise<false>((resolve) => {
        timer = setTimeout(() => resolve(false), timeoutMs);
    });
    const settled = (async (): Promise<true> => {
        while (pendingBegins.size > 0 || stoppedPushesActive > 0) await Promise.all([beginsSettled(), stoppedPushesSettled()]);
        return true;
    })();
    try {
        return await Promise.race([settled, timedOut]);
    } finally {
        clearTimeout(timer);
    }
}

/** Marks these runs cancelled if still in one of `from`; returns the ones it changed. */
async function markCancelled(ids: string[], from: WorkflowRunStatus[] = ['running', 'waiting_for_owner']): Promise<RunRow[]> {
    if (ids.length === 0) return [];
    const rows = await db
        .updateTable('workflow_runs')
        .set({ status: 'cancelled', finished_at: new Date().toISOString() })
        .where('id', 'in', ids)
        .where('status', 'in', from)
        .returningAll()
        .execute();
    return rows as unknown as RunRow[];
}

/**
 * What follows a run being marked cancelled: its live steps and runner jobs
 * stop, its committed work is kept (no PR), and its Task waits for the Owner.
 */
async function stopCancelledRuns(runs: RunRow[]): Promise<void> {
    if (runs.length === 0) return;
    const ids = runs.map((r) => r.id);
    for (const r of runs) broadcastRun(r, 'cancelled', r.current_node_id);
    const live = await db
        .selectFrom('agent_runs')
        .select('id')
        .where('workflow_run_id', 'in', ids)
        .where('status', 'in', ['queued', 'in_progress'])
        .execute();
    for (const step of live) {
        await db
            .updateTable('agent_runs')
            .set({ status: 'cancelled', completed_at: new Date().toISOString() })
            .where('id', '=', step.id)
            .execute();
        await cancelRun(step.id).catch(() => ({ cancelled: false }));
    }
    // A Script step's command runs as a runner job, not an agent run: stop it too.
    await cancelWorkflowRunJobs(ids).catch(() => 0);

    // Keep what the agents committed, but a stopped run opens no PR. A
    // sub-task's run owns no delivery of its own (it works in its Task's
    // worktree). A run whose runner was removed has its worktree on that
    // machine, not here.
    for (const r of runs) {
        if (r.parent_workflow_run_id && !r.foreach_child) continue;
        if (!r.runner_id && executionMode() !== 'local') continue;
        // A For-each child owns its worktree too, but a batch can stop
        // hundreds at once: their pushes go to the background, off the request.
        if (r.foreach_child) {
            await db.updateTable('workflow_runs').set({ stopped_push: 'pending', stopped_push_claimed_at: null }).where('id', '=', r.id).execute();
            queueStoppedPush(r.id);
            continue;
        }
        try {
            await deliver(r, { openPr: false });
        } catch {
            /* the worktree stays on disk when delivery fails */
        }
    }
    for (const r of runs) {
        if (r.item_id) await setItemStatus(r.item_id, 'waiting_for_info', 'workflow_run_cancelled', { clearAssignee: true });
    }
}

// ─── Reconcile + dispatch tick ──────────────────────────────────────────────

export async function reconcileWorkflowRuns(now: Date = new Date()): Promise<number> {
    // Retries whose timer died with its replica; before the stale check, which they would otherwise trip.
    const due = await db
        .selectFrom('agent_runs')
        .select(['id', 'workflow_run_id', 'node_id'])
        .where('retry_at', '<=', now.toISOString())
        .execute();
    for (const r of due) {
        // reason: only scheduleStepRetry sets retry_at, and only on a workflow step.
        await retryStep(r.workflow_run_id!, r.node_id!, r.id).catch((err: unknown) => {
            console.warn(`[workflow-retry] ${r.workflow_run_id}: ${(err as Error).message}`);
        });
    }
    const cutoff = new Date(now.getTime() - WORKFLOW_RECONCILE_AFTER_MS).toISOString();
    const stale = await db
        .selectFrom('workflow_runs as wr')
        .select(['wr.id'])
        .where('wr.status', '=', 'running')
        .where('wr.updated_at', '<', cutoff)
        .where(({ not, exists, selectFrom }) =>
            not(
                exists(
                    selectFrom('agent_runs as ar')
                        .select('ar.id')
                        .whereRef('ar.workflow_run_id', '=', 'wr.id')
                        .where('ar.status', 'in', ['queued', 'in_progress']),
                ),
            ),
        )
        // A Task run at its Sub-tasks step works through its running child;
        // the child is reconciled on its own, and its park reaches the Task.
        .where(({ not, exists, selectFrom }) =>
            not(
                exists(
                    selectFrom('workflow_runs as c')
                        .select('c.id')
                        .whereRef('c.parent_workflow_run_id', '=', 'wr.id')
                        .where('c.status', '=', 'running'),
                ),
            ),
        )
        // A run on a For-each step waits on its children, and with every child
        // parked or pending (the tick gated) nothing touches it for a while.
        // The pass below covers it instead.
        .where(sql<boolean>`not ${atForeachStep('wr')}`)
        .execute();
    for (const { id } of stale) {
        const run = await loadRun(id);
        if (run) await parkFailed(run, run.current_node_id, 'A step stopped reporting back (the API may have restarted)', 'lost_step');
    }
    await reconcileForeachParents();
    await requeueStoppedPushes().catch((err: unknown) => appLog().warn({ err }, '[workflow-reconcile] stopped pushes could not be requeued'));
    return stale.length;
}

export function computeNextWorkflowFire(cronExpr: string, from: Date, timezone?: string): Date | null {
    try {
        return new Cron(cronExpr, { paused: true, ...(timezone ? { timezone } : {}) }).nextRun(from) ?? null;
    } catch {
        return null;
    }
}

// A Task's repos as projectReposService.forTask sees them: its repo_ids, or
// the project's first repo when it names none (pre-0018 rows).
function effectiveRepos(alias: string): RawBuilder<string[]> {
    return sql<string[]>`(case when jsonb_array_length(${sql.ref(`${alias}.repo_ids`)}) > 0 then ${sql.ref(`${alias}.repo_ids`)}
        else coalesce((select jsonb_build_array(pr.id) from project_repos pr
            where pr.project_id = ${sql.ref(`${alias}.project_id`)}
            order by pr.position, pr.created_at limit 1), '[]'::jsonb) end)`;
}

// The repos of the Task under `alias` that are full: as many other Tasks have
// a top-level run running or parked there as the repo's max_concurrent_tasks
// (default 1, ADR 0029/0040), since runs in one checkout edit the same files
// and their pull requests conflict. One row per full repo, with its oldest
// holder. A repo id with no project_repos row counts as limit 1. Eval Tasks
// (`is_test`) are throwaway and nobody merges their PRs, so they neither hold
// a slot nor wait for one. A running For-each child holds its repo too, named
// by its workflow; a parked one does not hold Tasks up (it may wait days).
function fullRepos(alias: string): RawBuilder<{ repo_name: string; repo_limit: number; holder_id: string; holder_title: string; started_at: string }> {
    return sql`select coalesce(r.name, rid) as repo_name, coalesce(r.max_concurrent_tasks, 1) as repo_limit,
            h.id as holder_id, h.title as holder_title, h.started_at
        from jsonb_array_elements_text(${effectiveRepos(alias)}) rid
        left join project_repos r on r.id = rid
        cross join lateral (select hs.id, hs.title, hs.started_at, count(*) over () as held from (
                select bi.id, bi.title, busy.started_at
                from workflow_runs busy
                join items bi on bi.id = busy.item_id
                where busy.status in ('running', 'waiting_for_owner')
                  and busy.parent_workflow_run_id is null
                  and bi.is_test = false
                  and bi.id <> ${sql.ref(`${alias}.id`)}
                  and ${effectiveRepos('bi')} ? rid
                union all
                select cw.name, cw.name, c.started_at
                from workflow_runs c
                join workflows cw on cw.id = c.workflow_id
                where c.repo_id = rid and c.status = 'running'
            ) hs
            order by hs.started_at, hs.id limit 1) h
        where not ${sql.ref(`${alias}.is_test`)}
          and h.held >= coalesce(r.max_concurrent_tasks, 1)`;
}

// The `depends_on` targets of the Task under `alias` that are not done yet.
function unmetDeps(alias: string): RawBuilder<{ id: string }> {
    return sql`select t.id from item_links l
        join items t on t.id = l.to_id
        where l.from_id = ${sql.ref(`${alias}.id`)}
          and l.relation_type = 'depends_on'
          and t.status <> 'done'`;
}

/**
 * The repo of this Task that has no free slot, with its limit and its oldest
 * holder, or null. At limit 1 everywhere it names the same holder as before
 * per-repo limits: the full repo whose oldest holder started first.
 */
export async function repoAtLimitFor(
    itemId: string,
    on: Kysely<DB> = db,
): Promise<{ repo_name: string; limit: number; holder_id: string; holder_title: string } | null> {
    const { rows } = await sql<{ repo_name: string; limit: number; holder_id: string; holder_title: string }>`select
            f.repo_name, f.repo_limit as "limit", f.holder_id, f.holder_title
        from items i
        cross join lateral (${fullRepos('i')}) f
        where i.id = ${itemId}
        order by f.started_at, f.holder_id limit 1`.execute(on);
    return rows[0] ?? null;
}

/**
 * Why dispatch skips each of these Tasks, budget aside, in one query: its
 * unmet `depends_on` targets (lowest id first) and its full repo (name, limit,
 * oldest holder), picked as `repoAtLimitFor` picks it. The same predicates
 * `oldestReadyItem` filters on.
 */
export async function dispatchBlockers(
    itemIds: string[],
): Promise<Array<{ id: string; deps: string[]; full: { repo_name: string; limit: number; holder_id: string } | null }>> {
    if (itemIds.length === 0) return [];
    const { rows } = await sql<{ id: string; deps: string[]; full: { repo_name: string; limit: number; holder_id: string } | null }>`select i.id,
            array(select d.id from (${unmetDeps('i')}) d order by length(d.id), d.id) as deps,
            (select jsonb_build_object('repo_name', f.repo_name, 'limit', f.repo_limit, 'holder_id', f.holder_id)
                from (${fullRepos('i')}) f order by f.started_at, f.holder_id limit 1) as "full"
        from items i
        where i.id in (${sql.join(itemIds)})`.execute(db);
    return rows;
}

async function schedulingTimezone(): Promise<string | undefined> {
    const row = await db.selectFrom('org_settings').select('scheduling_timezone').where('id', '=', 1).executeTakeFirst();
    return row?.scheduling_timezone;
}

async function oldestReadyItem(workflowId: string, readyByLastFire: boolean, skip: string[] = []): Promise<string | null> {
    let q = db
        .selectFrom('items as i')
        .select('i.id')
        .where('i.workflow_id', '=', workflowId)
        .where('i.status', '=', 'ready')
        .where(({ not, exists, selectFrom }) =>
            not(
                exists(
                    selectFrom('workflow_runs as wr')
                        .select('wr.id')
                        .whereRef('wr.item_id', '=', 'i.id')
                        .where('wr.status', 'in', ['running', 'waiting_for_owner']),
                ),
            ),
        )
        .where(sql<boolean>`not exists (${fullRepos('i')})`)
        // Skip items still waiting on a depends_on target, so one blocked
        // item doesn't hold the whole queue (startWorkflowRun would refuse it).
        .where(sql<boolean>`not exists (${unmetDeps('i')})`)
        .$call(dispatchOrder)
        .limit(1);
    if (readyByLastFire) {
        q = q.where(sql<boolean>`i.updated_at <= (SELECT w.last_run_at FROM workflows w WHERE w.id = ${workflowId})`);
    }
    if (skip.length > 0) q = q.where('i.id', 'not in', skip);
    const row = await q.executeTakeFirst();
    return row?.id ?? null;
}

/**
 * One dispatch pass. A workflow runs up to `max_parallel_runs` Tasks at once,
 * each in its own worktree. Parked runs don't hold a slot, so one unanswered
 * question doesn't stall every other Task. Sub-task runs are started by their
 * Task run, never here.
 */
export function tickWorkflowDispatch(now: Date = new Date()): Promise<number> {
    return enqueueDispatch(() => dispatchPass(now));
}

async function dispatchPass(now: Date): Promise<number> {
    // Over the org budget: nothing starts, and nothing is reported as a failed dispatch.
    if (await budgetBlock({ userId: null, projectId: null }, now)) return 0;
    let started = await tickForeachParents();
    const workflows = await db
        .selectFrom('workflows')
        .selectAll()
        .where('status', '=', 'active')
        .where('trigger', 'in', ['schedule', 'item_ready'])
        .execute();
    const tz = await schedulingTimezone();
    for (const wf of workflows) {
        try {
            const running = await db
                .selectFrom('workflow_runs')
                .select((eb) => eb.fn.countAll().as('n'))
                .where('workflow_id', '=', wf.id)
                .where('status', '=', 'running')
                .where('parent_workflow_run_id', 'is', null)
                .executeTakeFirstOrThrow();
            let free = wf.max_parallel_runs - Number(running.n);

            if (wf.trigger === 'schedule') {
                const due = wf.next_run_at !== null && new Date(wf.next_run_at).getTime() <= now.getTime();
                if (due) {
                    const next = wf.cron_expr ? computeNextWorkflowFire(wf.cron_expr, now, tz) : null;
                    // The DB clock stamps the fire: "ready at the fire" is then
                    // compared against items.updated_at on one clock (the
                    // Postgres VM's clock can run ms ahead of the host's).
                    await db
                        .updateTable('workflows')
                        .set({ next_run_at: next?.toISOString() ?? null, last_run_at: sql`now()` as never })
                        .where('id', '=', wf.id)
                        .execute();
                    wf.last_run_at = now.toISOString();
                } else if (wf.next_run_at === null && wf.cron_expr) {
                    const next = computeNextWorkflowFire(wf.cron_expr, now, tz);
                    await db.updateTable('workflows').set({ next_run_at: next?.toISOString() ?? null }).where('id', '=', wf.id).execute();
                }
                if (free <= 0) continue;
                if (wf.input_kind === 'none') {
                    if (due) {
                        // Runner mode: a scheduled project run waits for its user's runner, or a shared one, like a Task does.
                        const runnerId = executionMode() === 'runner' ? await pickRunner(wf.run_as_user_id, wf, wf.project_id) : null;
                        if (executionMode() === 'local' || runnerId) {
                            await startWorkflowRun(wf.id, null, undefined, { runnerId, startedByUserId: wf.run_as_user_id });
                            started++;
                        }
                    }
                    continue;
                }
                // A scheduled item workflow drains the items that were ready
                // at its last fire; later arrivals wait for the next fire.
                if (!wf.last_run_at || wf.input_kind !== 'item') continue;
                started += await startReadyItems(wf, free, true);
                continue;
            }

            if (wf.input_kind !== 'item') continue;
            started += await startReadyItems(wf, free, false);
        } catch (err) {
            // Over budget reaches here only from a scheduled project run, whose
            // fire is already consumed: it is reported, not lost silently.
            await reportDispatchFailure(wf, (err as Error).message);
        }
    }
    return started;
}

/**
 * Start up to `free` ready Tasks of an item workflow. In runner mode
 * a Task starts only when its owner's runner, or a shared runner its project
 * allows, has a free slot; one with none is skipped (it stays queued), so it
 * never blocks the Tasks behind it.
 */
async function startReadyItems(
    wf: { id: string; name: string; graph: IWorkflowGraph; raises_pr: boolean; push_code: boolean; runner_labels: string[] },
    free: number,
    readyByLastFire: boolean,
): Promise<number> {
    let started = 0;
    const skip: string[] = [];
    while (started < free) {
        const itemId = await oldestReadyItem(wf.id, readyByLastFire, skip);
        if (!itemId) break;
        const item = await db.selectFrom('items').select(['owner_user_id', 'project_id', 'repo_ids']).where('id', '=', itemId).executeTakeFirst();
        let runnerId: string | null = null;
        if (executionMode() === 'runner') {
            runnerId = await pickRunner(item?.owner_user_id ?? null, wf, item?.project_id ?? null, item?.repo_ids ?? null);
            if (!runnerId) {
                skip.push(itemId);
                continue;
            }
        }
        try {
            await startWorkflowRun(wf.id, itemId, undefined, { runnerId });
            started++;
        } catch (err) {
            // Over budget is a wait: the Task stays queued, and the Tasks behind it still start.
            if (err instanceof OverBudgetError) {
                skip.push(itemId);
                continue;
            }
            // Told to the Task's owner, and the Tasks behind it still start.
            await reportDispatchFailure(wf, (err as Error).message, { item_id: itemId, project_id: item?.project_id ?? null });
            skip.push(itemId);
        }
    }
    return started;
}

const DISPATCH_FAILURE_REARM_MS = 60 * 60 * 1000;

/**
 * A failed dispatch used to be a `console.warn` nobody reads, leaving the Task
 * at `ready` forever with no trace in the UI. Notify once per distinct message
 * per workflow — the tick runs every minute and would otherwise spam — and
 * re-arm hourly so a long-running failure doesn't go quiet for good.
 */
async function reportDispatchFailure(
    wf: { id: string; name: string },
    message: string,
    item: { item_id: string; project_id: string | null } | null = null,
): Promise<void> {
    const text = `${wf.name}: could not start ${item ? item.item_id : 'a queued item'} — ${message}`;
    const link = `/workflows/${wf.id}`;
    try {
        // The notification rows are the dedupe, so it holds across replicas and restarts;
        // the dispatch lock keeps two passes from both missing it.
        const seen = await db
            .selectFrom('notifications')
            .select('id')
            .where('external_event_key', '=', 'workflow.failed')
            .where('link_url', '=', link)
            .where('message', '=', text)
            .where('created_at', '>', new Date(Date.now() - DISPATCH_FAILURE_REARM_MS).toISOString() as never)
            .executeTakeFirst();
        if (seen) return;
        const n = await notificationsService.create({
            event_type: 'workflow_run',
            event_key: 'workflow.failed',
            message: text,
            kind: 'needs_you',
            agent_id: null,
            // The Task owner hears about their Task; only a workflow-level failure goes to admins.
            issue_type: item ? 'task' : null,
            issue_id: item?.item_id ?? null,
            project_id: item?.project_id ?? null,
            link_url: link,
        });
        await sendExternalForEach(n, 'workflow.failed');
    } catch (err) {
        appLog().warn({ err, workflowId: wf.id }, '[workflow-dispatch] failure notification failed');
    }
}

// Every dispatch pass — the minute tick and each kick — runs one after
// another, on this replica by the chain and across replicas by the
// `atlas:dispatch` advisory lock. Two overlapping passes could both pick the
// same ready Task; the loser's insert then hits the one-live-run index and is
// reported to the Owner as a failed dispatch. Through the chain, one pass per
// replica at a time holds or waits for the lock.
let dispatchChain: Promise<unknown> = Promise.resolve();
// The kick waiting behind the current pass, if any. It has not started, so it
// will see everything queued until it does: later kicks just join it.
let queuedKick: Promise<void> | null = null;

function enqueueDispatch<T>(pass: () => Promise<T>): Promise<T> {
    const next = dispatchChain.then(() => withAdvisoryLock('atlas:dispatch', pass));
    dispatchChain = next.catch(() => undefined);
    return next;
}

/**
 * Resolves once every dispatch pass queued so far, and any queued while
 * waiting, has run (tests: a kick left by one test must not fire in the next).
 */
export async function dispatchSettled(): Promise<void> {
    for (let seen = dispatchChain; ; seen = dispatchChain) {
        await seen;
        if (seen === dispatchChain) return;
    }
}

/**
 * Start whatever is dispatchable now instead of waiting for the minute tick:
 * called when a Task is queued, becomes Ready, loses its last blocker, or a
 * run frees a slot. Fire-and-forget — it never throws, so a request that
 * queued a Task never fails because dispatch did. The tick stays the fallback.
 */
export function kickWorkflowDispatch(reason: string): Promise<void> {
    if (queuedKick) return queuedKick;
    // The catch also covers the dispatch lock itself (a Postgres blip), and the
    // finally frees the slot even when the pass never ran.
    const kick: Promise<void> = enqueueDispatch(async () => {
        queuedKick = null;
        await dispatchPass(new Date());
    })
        .catch((err: unknown) => {
            console.warn(`[workflow-dispatch] kick (${reason}) failed: ${(err as Error).message}`);
        })
        .finally(() => {
            if (queuedKick === kick) queuedKick = null;
        });
    queuedKick = kick;
    return kick;
}
