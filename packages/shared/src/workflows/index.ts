// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { z } from 'zod';
import type { AgentCli, AgentEffort, IFailureHint, ITask, RunOutcomeKind, RunStatus, SchedulePreset } from '../types/index.js';
import { RunnerLabelsSchema, SchedulePresetSchema } from '../schemas/index.js';
import { parseConditionExpression } from './condition.js';
import { OUTPUT_KEY_RE, secretRefs } from './template.js';

// `script` runs a command the Owner typed on the step, in every repo the Task
// touches, with no AI in the loop. Atlas runs it, saves the full output under
// `.atlas/checks/`, and routes on the exit code: 0 takes the pass edge, anything
// else takes the fail edge, where a fixer picks the failure up from that log.
// Atlas decides nothing about the stack; the Owner says what "green" means.
//
// `foreach` runs a loop workflow (`input_kind: 'repo'`) once per repo of the
// project (a child run each); `condition`
// routes on a run var (pass = true, fail = false); `http` sends a request and
// `extract` reads a value out of a repo file, both writing vars.
export const WORKFLOW_NODE_TYPES = ['start', 'agent', 'owner', 'subtasks', 'script', 'foreach', 'condition', 'http', 'extract', 'end'] as const;
export type WorkflowNodeType = (typeof WORKFLOW_NODE_TYPES)[number];

export const WORKFLOW_EDGE_KINDS = ['pass', 'fail'] as const;
export type WorkflowEdgeKind = (typeof WORKFLOW_EDGE_KINDS)[number];

// `sub_task` marks a sub-workflow: it only runs inside a Task's workflow, on
// one sub-task at a time, from a Sub-tasks step (ADR 0015). `repo` marks a
// workflow that runs once on one repo, from a For-each step.
export const WORKFLOW_INPUT_KINDS = ['item', 'none', 'sub_task', 'repo'] as const;
export type WorkflowInputKind = (typeof WORKFLOW_INPUT_KINDS)[number];

export const WORKFLOW_TRIGGERS = ['manual', 'schedule', 'item_ready'] as const;
export type WorkflowTrigger = (typeof WORKFLOW_TRIGGERS)[number];

export const WORKFLOW_RUN_STATUSES = ['running', 'waiting_for_owner', 'completed', 'cancelled', 'error'] as const;
export type WorkflowRunStatus = (typeof WORKFLOW_RUN_STATUSES)[number];

export const WORKFLOW_HTTP_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as const;
export const WORKFLOW_EXTRACT_MODES = ['regex', 'json', 'xml'] as const;

export interface IWorkflowHttp {
    method: (typeof WORKFLOW_HTTP_METHODS)[number];
    url: string;
    headers?: Record<string, string> | undefined;
    body?: string | undefined;
    /** 1-300, default 30. */
    timeout_s?: number | undefined;
    /** Default true: 2xx takes pass, anything else fail. False always takes pass. */
    route_on_status?: boolean | undefined;
    /** Output key to a JSON path in the response body. */
    pick?: Record<string, string> | undefined;
}

export interface IWorkflowExtract {
    /** A path or glob inside the repo. */
    file: string;
    mode: (typeof WORKFLOW_EXTRACT_MODES)[number];
    pattern: string;
    /** The output key; the step sets `<label>.<var>`. */
    var: string;
}

export interface IWorkflowNode {
    id: string;
    type: WorkflowNodeType;
    agent_id?: string | undefined;
    /** Sub-tasks only: the sub-workflow each matching sub-task runs through. */
    sub_workflow_id?: string | undefined;
    /**
     * Sub-tasks: run the Task's open sub-tasks carrying this label; unset, the
     * sub-tasks no other Sub-tasks step in the graph claims. Script: the step's
     * name, used for its log file and on the run page.
     */
    label?: string | undefined;
    /** Script only: the command Atlas runs, verbatim, in each repo of the Task. */
    command?: string | undefined;
    /** For-each only: the repos to loop over; unset means every repo of the project. */
    repo_ids?: string[] | undefined;
    /** For-each only: how many repo runs go at once (1-50, default 5). */
    max_parallel?: number | undefined;
    /** Condition only: `<var> <op> <value>` or `<var> exists`. */
    expression?: string | undefined;
    /** HTTP only: the request. Its `label` namespaces the vars it sets. */
    http?: IWorkflowHttp | undefined;
    /** Extract only: the file value to read. Its `label` namespaces the var it sets. */
    extract?: IWorkflowExtract | undefined;
    /** End only: `skipped` ends the run as skipped (a For-each child that does not apply). */
    result?: 'skipped' | undefined;
    position: { x: number; y: number };
}

export interface IWorkflowEdge {
    id: string;
    source: string;
    target: string;
    kind: WorkflowEdgeKind;
}

export interface IWorkflowGraph {
    nodes: IWorkflowNode[];
    edges: IWorkflowEdge[];
}

export interface IWorkflow {
    id: string;
    project_id: string | null;
    name: string;
    description: string | null;
    status: 'active' | 'inactive';
    graph: IWorkflowGraph;
    input_kind: WorkflowInputKind;
    trigger: WorkflowTrigger;
    use_worktree: boolean;
    push_code: boolean;
    raises_pr: boolean;
    /** End pushes HEAD straight to the default branch and opens no PR. */
    push_to_default: boolean;
    max_loops: number;
    /** How many Task runs of this workflow may run at once. */
    max_parallel_runs: number;
    schedule_preset: SchedulePreset | null;
    schedule_time_of_day: string | null;
    schedule_weekday: number | null;
    cron_expr: string | null;
    /** A runner must carry all of these to take a Task of this workflow. */
    runner_labels: string[];
    next_run_at: string | null;
    last_run_at: string | null;
    /**
     * The marketplace template id (`"delivery"`) or published-entry id this
     * workflow came from, and the version that was pulled. Mirrors the pair on
     * `IAgent`, and works the same way: NULL means "not from a marketplace
     * source" — a hand-built workflow, which is never stale.
     *
     * `marketplace_source_id` is also the lookup key when resolving a
     * template's sub-workflows. It used to be the workflow's NAME, so renaming
     * a sub-workflow forked it and an unrelated workflow that happened to share
     * the name got adopted as a build step.
     */
    marketplace_source_id: string | null;
    marketplace_pulled_version: number | null;
    /**
     * When the upstream was last taken. `updated_at <= marketplace_pulled_at`
     * means nothing has been edited since, which is what makes an automatic
     * upgrade safe — `updated_at` alone cannot say, because the upgrade
     * itself moves it.
     */
    marketplace_pulled_at: string | null;
    /**
     * The source has a newer version than `marketplace_pulled_version`.
     * Computed per read, mirroring the agent marketplace gate; null when
     * the workflow has no upstream.
     */
    upgrade_available: boolean;
    created_at: string;
    updated_at: string;
}

export interface IWorkflowRun {
    id: string;
    workflow_id: string;
    item_id: string | null;
    project_id: string | null;
    status: WorkflowRunStatus;
    graph_snapshot: IWorkflowGraph;
    /** Set on a sub-task's run: the Task run whose Sub-tasks step started it. */
    parent_workflow_run_id: string | null;
    parent_node_id: string | null;
    current_node_id: string | null;
    parked_node_id: string | null;
    /** Why the run is waiting for the Owner; null unless `waiting_for_owner`. */
    park_reason: string | null;
    /** The fix for a failed park, computed once when it parked; null when none applies. */
    park_hint: IFailureHint | null;
    loop_count: number;
    branch: string | null;
    worktree_path: string | null;
    setup_done: boolean;
    /** The FIRST pull request this run opened. Agents read this one. */
    pr_url: string | null;
    /**
     * ADR 0017/0018 — every PR the run opened, in repo order, `pr_url` first.
     * A multi-repo Task opens one per repo it changed; this is the complete
     * set. Empty when the run opened none.
     */
    pr_urls: string[];
    /** Set on a For-each child run: the repo it runs on. */
    repo_id: string | null;
    /** `skipped` when it ended on a skipping End; null otherwise. */
    result: 'skipped' | null;
    /** A For-each child a retry replaced: kept for history, no longer counted. */
    superseded_at: string | null;
    started_at: string;
    updated_at: string;
    finished_at: string | null;
}

/** A run with its vars: the single-run detail only, never a list (a For-each batch would repeat them per child). */
export interface IWorkflowRunWithVars extends IWorkflowRun {
    /** Vars the run's steps have set (`KEY=value` outputs, HTTP and Extract results). */
    vars: Record<string, string>;
}

export interface IWorkflowGraphError {
    node_id: string | null;
    message: string;
}

const ID = /* @__PURE__ */ z.string().min(1).max(200);
const OutputKey = /* @__PURE__ */ z.string().regex(OUTPUT_KEY_RE);
const Label = /* @__PURE__ */ z.string().trim().min(1).max(40);

const HttpSchema = /* @__PURE__ */ z.object({
    method: z.enum(WORKFLOW_HTTP_METHODS),
    url: z.string().min(1).max(2000),
    headers: z.record(z.string().min(1).max(200), z.string().max(4000)).optional(),
    body: z.string().max(100_000).optional(),
    timeout_s: z.number().int().min(1).max(300).optional(),
    route_on_status: z.boolean().optional(),
    pick: z.record(OutputKey, z.string().min(1).max(500)).optional(),
});
const ExtractSchema = /* @__PURE__ */ z.object({
    file: z.string().min(1).max(500),
    mode: z.enum(WORKFLOW_EXTRACT_MODES),
    pattern: z.string().min(1).max(1000),
    var: OutputKey,
});
const MaxParallel = /* @__PURE__ */ z.number().int().min(1).max(50);

export const WorkflowGraphSchema: z.ZodType<IWorkflowGraph> = /* @__PURE__ */ z.object({
    nodes: z
        .array(
            z.object({
                id: ID,
                type: z.enum(WORKFLOW_NODE_TYPES),
                agent_id: ID.optional(),
                command: z.string().max(4000).optional(),
                sub_workflow_id: ID.optional(),
                label: Label.optional(),
                repo_ids: z.array(ID).max(500).optional(),
                max_parallel: MaxParallel.optional(),
                expression: z.string().max(1000).optional(),
                http: HttpSchema.optional(),
                extract: ExtractSchema.optional(),
                result: z.literal('skipped').optional(),
                position: z.object({ x: z.number(), y: z.number() }),
            }),
        )
        .max(100),
    edges: z
        .array(z.object({ id: ID, source: ID, target: ID, kind: z.enum(WORKFLOW_EDGE_KINDS) }))
        .max(300),
});

/** A list row: the run plus the title of the item it worked on. */
export interface IWorkflowRunSummary extends IWorkflowRun {
    item_title: string | null;
    /** A For-each child run: the name of its repo. */
    repo_name: string | null;
}

/** Where one repo of a For-each step stands, judged by its latest child run. */
export const FOREACH_CHILD_STATES = ['pending', 'running', 'needs_attention', 'completed', 'skipped', 'cancelled'] as const;
export type ForeachChildState = (typeof FOREACH_CHILD_STATES)[number];

/**
 * No child yet is pending. A parked or errored child needs the Owner and frees
 * its slot; only reaching an End marked `skipped` counts as skipped. The API
 * counts with it and the MCP `get_workflow_run` filter matches with it.
 */
export function foreachChildState(row: { status: WorkflowRunStatus; result: 'skipped' | null } | undefined): ForeachChildState {
    if (!row) return 'pending';
    switch (row.status) {
        case 'running':
            return 'running';
        case 'waiting_for_owner':
        case 'error':
            return 'needs_attention';
        case 'completed':
            return row.result === 'skipped' ? 'skipped' : 'completed';
        case 'cancelled':
            return 'cancelled';
    }
}

/** How one For-each step's per-repo runs are doing. */
export interface IForeachProgress {
    node_id: string;
    total: number;
    pending: number;
    running: number;
    needs_attention: number;
    completed: number;
    skipped: number;
    cancelled: number;
    targets: Array<{ repo_id: string; repo_name: string }>;
    /** Why the step's last pass could not start a pending repo (no free runner, a missing CLI, a full repo); absent when nothing waits. */
    waiting_reason?: string;
}

/** One agent step inside a workflow run — an `agent_runs` row projected for the run view. */
export interface IWorkflowRunStep {
    id: string;
    node_id: string | null;
    agent_id: string;
    agent_name: string | null;
    status: RunStatus;
    cli: AgentCli | null;
    model: string | null;
    effort: AgentEffort | null;
    outcome_kind: RunOutcomeKind | null;
    outcome_summary: string | null;
    outcome_reason: string | null;
    total_cost_usd: number | null;
    started_at: string | null;
    completed_at: string | null;
}

/** One evaluation of a Condition step: which way it went and what it read. */
export interface IWorkflowConditionResult {
    node_id: string;
    result: boolean;
    /** The expression and the value it read, e.g. `repo_name != api | repo_name = "web"`. */
    detail: string;
    at: string;
}

export interface IWorkflowRunDetail extends IWorkflowRunSummary, IWorkflowRunWithVars {
    workflow_name: string;
    /** Who owns the run's Task (a sub-task run: its own owner, else its Task's); null = nobody. */
    item_owner_user_id: string | null;
    steps: IWorkflowRunStep[];
    /** The sub-task runs a Task run's Sub-tasks steps started, oldest first. */
    children: IWorkflowRunSummary[];
    /** Per For-each step progress. */
    foreach: IForeachProgress[];
    /** The per-repo runs a For-each step started, oldest first; without vars (open the child run for its own). */
    repo_children: IWorkflowRunSummary[];
    /** Every Condition evaluation of this run, oldest first. */
    conditions: IWorkflowConditionResult[];
    /** What the run's own steps and its sub-task runs' steps cost together. */
    total_cost_usd: number;
}

const WorkflowFieldsSchema = /* @__PURE__ */ z.object({
    name: z.string().trim().min(1).max(200),
    description: z.string().max(4000).nullable(),
    project_id: ID.nullable(),
    status: z.enum(['active', 'inactive']),
    graph: WorkflowGraphSchema,
    input_kind: z.enum(WORKFLOW_INPUT_KINDS),
    trigger: z.enum(WORKFLOW_TRIGGERS),
    use_worktree: z.boolean(),
    push_code: z.boolean(),
    raises_pr: z.boolean(),
    push_to_default: z.boolean(),
    max_loops: z.number().int().min(1).max(20),
    max_parallel_runs: z.number().int().min(1).max(10),
    schedule_preset: SchedulePresetSchema.nullable(),
    schedule_time_of_day: z
        .string()
        .regex(/^([01]\d|2[0-3]):[0-5]\d$/)
        .nullable(),
    schedule_weekday: z.number().int().min(0).max(6).nullable(),
    cron_expr: z.string().max(200).nullable(),
    runner_labels: RunnerLabelsSchema,
});

export const CreateWorkflowSchema = /* @__PURE__ */ WorkflowFieldsSchema.partial().extend({
    name: WorkflowFieldsSchema.shape.name,
});
export type CreateWorkflowInput = z.infer<typeof CreateWorkflowSchema>;

export const UpdateWorkflowSchema = /* @__PURE__ */ WorkflowFieldsSchema.partial().extend({
    /** The `updated_at` the editor loaded. If someone saved since, the save is refused (409). */
    base_updated_at: z.string().datetime().optional(),
});
export type UpdateWorkflowInput = z.infer<typeof UpdateWorkflowSchema>;

export const StartWorkflowRunSchema = /* @__PURE__ */ z.object({
    item_id: ID.optional(),
    /**
     * Continue a Task after review: start at the first Sub-tasks step instead
     * of Start, on the Task's existing branch, so only its open sub-tasks run
     * and End updates the same pull request (ADR 0015).
     */
    from_subtasks: z.boolean().optional(),
});

/** Queue an item for a workflow, or take it off every workflow with null. */
export const SetItemWorkflowSchema = /* @__PURE__ */ z.object({ workflow_id: ID.nullable() });
export const BulkQueueSchema = /* @__PURE__ */ z.object({ item_ids: z.array(ID).min(1).max(100) });

export interface IBulkQueueResult {
    queued: string[];
    failed: Array<{ id: string; error: string }>;
}

export const CreateWorkflowFromTemplateSchema = /* @__PURE__ */ z.object({
    template_id: ID,
    project_id: ID,
});

/** A shipped starter workflow. Agent nodes reference catalog agent ids. */
export interface IWorkflowTemplate {
    id: string;
    name: string;
    description: string;
    /**
     * Bumped by hand when the template's graph or copy changes, so a workflow
     * created from it can tell it has fallen behind. The whole catalog was
     * reset to 1 on 2026-09-22; before that templates carried no version at
     * all, which is why a workflow made from one could never be upgraded.
     */
    version: number;
    input_kind: WorkflowInputKind;
    trigger: WorkflowTrigger;
    use_worktree: boolean;
    push_code: boolean;
    raises_pr: boolean;
    push_to_default?: boolean;
    /**
     * Loop budget for a run created from this template. One `loop_count` is
     * shared by every fail edge in a run, so a graph with many failable steps
     * needs more than the column default of 3 — the Delivery template has six
     * reviewer pairs, four gates and a release reviewer, and 3 would park a
     * Task that simply took two rounds in two different places.
     */
    max_loops?: number | undefined;
    graph: IWorkflowGraph;
}

/** What one workflow is doing and has lined up (GET /api/workflow-queue). */
export interface IWorkflowQueueEntry {
    workflow: IWorkflow;
    /** Task runs working now; a Task's sub-task runs live inside its run. */
    running: IWorkflowRunSummary[];
    /** Task runs parked on the Owner. They don't hold a parallel slot. */
    waiting: IWorkflowRunSummary[];
    /** Ready Tasks assigned to this workflow, in the order dispatch picks them. */
    queued: ITask[];
}

export interface IWorkflowQueue {
    workflows: IWorkflowQueueEntry[];
    /** Ready Tasks no workflow will pick up. */
    unassigned: ITask[];
    /**
     * Owners of queued Tasks that no runner open to them (their own, or a shared
     * one where the project allows it) can start now (Atlas Enterprise): their
     * Tasks wait. Empty when the server executes in-process.
     */
    owners_without_runner?: string[];
    /** Why each of `owners_without_runner` waits, by user id ("no runner online", "missing CLI copilot", …). */
    runner_wait_reasons?: Record<string, string>;
    /**
     * Why dispatch skips a queued Task right now, by Task id: over budget, an
     * unmet dependency, or its repo is busy. A Task with no owner also carries
     * its runner reason here (only a shared runner can take it).
     */
    task_wait_reasons?: Record<string, string>;
    /** The fix for each `runner_wait_reasons` entry, same keys, computed for the viewer. */
    runner_wait_hints?: Record<string, IFailureHint>;
    /** The fix for each `task_wait_reasons` entry, same keys. */
    task_wait_hints?: Record<string, IFailureHint>;
}

/** POST /api/workflows/import — a bundle unpacked into one project. */
/**
 * What resolving a workflow's agent dependencies actually did.
 *
 * Import used to be silent about this: an agent that already existed was
 * skipped whatever version it was, so a workflow could import "successfully"
 * onto agents that no longer matched the graph it shipped with, and the Owner
 * had no way to tell. Every agent an import touches now lands in exactly one
 * of these buckets.
 */
export interface IAgentDependencyReport {
    /** Not present before; installed from the catalog. */
    installed: string[];
    /** Back-linked, behind the catalog, and unedited — brought up to date. */
    upgraded: string[];
    /**
     * Behind the catalog but carrying Owner edits, so left exactly as they are.
     * The upgrade is still offered in the marketplace UI; nothing was lost.
     */
    skipped_edited: string[];
    /** Already current, or not back-linked to a catalog entry. */
    unchanged: string[];
    /**
     * Already here and NOT active. Resolution leaves their status alone — a
     * pause is a decision the Owner made — so the run would park on them. They
     * are reported rather than silently re-activated, which is what used to
     * happen. Agents installed by this same resolution are not here: they are
     * activated on the way in, because nobody paused them.
     */
    paused: string[];
}

/**
 * What an import did to the workflows themselves, as distinct from the agents.
 *
 * Importing the same marketplace entry twice used to fork the whole tree and
 * leave every copy with a NULL source id — unwanted duplicates that were also
 * unupgradable. Reuse is keyed on provenance now, and this says which happened.
 */
export interface IWorkflowDependencyReport {
    /** Not present before; created from the bundle. */
    created: string[];
    /** Already here, behind the entry, and unedited — brought up to date. */
    upgraded: string[];
    /** Already here and current. */
    reused: string[];
    /** Behind the entry but edited since it was pulled, so left untouched. */
    skipped_edited: string[];
}

export interface IWorkflowImportResult {
    workflow: IWorkflow;
    /** The sub-workflows its Sub-tasks steps use, created with it. */
    sub_workflows: IWorkflow[];
    /** Agent ids created from the bundle. */
    installed_agents: string[];
    /** Agent ids already installed here, used as they are. */
    reused_agents: string[];
    /** Per-agent detail behind the two lists above. */
    agents: IAgentDependencyReport;
    /** What happened to the workflow and its sub-workflows. */
    workflows: IWorkflowDependencyReport;
}

/**
 * A workflow the Owner published to the Marketplace. The row stores the
 * bundle `GET /api/workflows/:id/export` produces; everything past the
 * name is read from that bundle.
 */
export interface IPublishedWorkflow {
    id: string;
    name: string;
    description: string | null;
    /** The workflow it was published from; null once that workflow is deleted. */
    source_workflow_id: string | null;
    input_kind: WorkflowInputKind;
    trigger: WorkflowTrigger;
    push_code: boolean;
    raises_pr: boolean;
    push_to_default: boolean;
    /** Every agent it uses, its sub-workflows' included. */
    agent_ids: string[];
    /**
     * Bumped on every republish. Republishing overwrites the stored bundle in
     * place, so without this a consumer who used the entry yesterday had no way
     * to tell it changed today.
     */
    version: number;
    published_at: string;
    /** Equals `published_at` until it is published again. */
    updated_at: string;
}

/** GET /api/marketplace/workflows/:id — the entry plus what its preview draws. */
export interface IPublishedWorkflowDetail extends IPublishedWorkflow {
    graph: IWorkflowGraph;
    /** Its Sub-tasks steps' sub-workflows; `ref` is the step's `sub_workflow_id` in `graph`. */
    sub_workflows: Array<{ ref: string; name: string }>;
}

/** POST /api/marketplace/workflows/:id/use */
export const UsePublishedWorkflowSchema = /* @__PURE__ */ z.object({ project_id: ID });

/**
 * Structural rules. Pass `inputKind` to also check the rules that depend on
 * what the workflow runs on (Sub-tasks steps belong to Task workflows only).
 */
export function validateWorkflowGraph(graph: IWorkflowGraph, inputKind?: WorkflowInputKind): IWorkflowGraphError[] {
    const errors: IWorkflowGraphError[] = [];
    const ids = new Set(graph.nodes.map((n) => n.id));
    if (ids.size !== graph.nodes.length) errors.push({ node_id: null, message: 'Node ids must be unique' });

    const starts = graph.nodes.filter((n) => n.type === 'start');
    if (starts.length !== 1) errors.push({ node_id: null, message: 'A workflow needs exactly one Start node' });
    if (!graph.nodes.some((n) => n.type === 'end')) {
        errors.push({ node_id: null, message: 'A workflow needs at least one End node' });
    }

    for (const e of graph.edges) {
        if (!ids.has(e.source) || !ids.has(e.target)) {
            errors.push({ node_id: null, message: `Connection ${e.id} points at a node that does not exist` });
        }
    }

    for (const n of graph.nodes) {
        const out = graph.edges.filter((e) => e.source === n.id);
        const passCount = out.filter((e) => e.kind === 'pass').length;
        const failCount = out.length - passCount;
        if (n.type !== 'agent' && n.agent_id) {
            errors.push({ node_id: n.id, message: 'Only agent steps reference an agent' });
        }
        if (n.type === 'agent' && !n.agent_id) errors.push({ node_id: n.id, message: 'Choose an agent for this node' });
        // A script step with no command is legal to save (templates ship with
        // empty ones); it runs each repo's test command, or parks when none has one.
        if (n.type !== 'script' && n.command !== undefined) {
            errors.push({ node_id: n.id, message: 'Only Script steps take a command' });
        }
        if (n.type !== 'subtasks' && n.type !== 'foreach' && n.sub_workflow_id) {
            errors.push({ node_id: n.id, message: 'Only Sub-tasks and For-each steps take a sub-workflow' });
        }
        // A Sub-tasks label picks sub-tasks; on a Script step it is only the name
        // its log file and the run page show; on HTTP and Extract it prefixes the
        // vars the step sets.
        if (!['subtasks', 'script', 'http', 'extract', 'foreach'].includes(n.type) && n.label) {
            errors.push({ node_id: n.id, message: 'Only Sub-tasks, Script, HTTP, Extract and For-each steps take a label' });
        }
        if (n.type !== 'http' && n.http) errors.push({ node_id: n.id, message: 'Only HTTP steps take a request' });
        if (n.type !== 'extract' && n.extract) errors.push({ node_id: n.id, message: 'Only Extract steps take extract settings' });
        if (n.type !== 'condition' && n.expression !== undefined) {
            errors.push({ node_id: n.id, message: 'Only Condition steps take an expression' });
        }
        if (n.type !== 'foreach' && (n.repo_ids !== undefined || n.max_parallel !== undefined)) {
            errors.push({ node_id: n.id, message: 'Only For-each steps take repos or a parallel limit' });
        }
        if (n.type !== 'end' && n.result !== undefined) errors.push({ node_id: n.id, message: 'Only End steps take a result' });
        if (n.type === 'end' && n.result === 'skipped' && inputKind !== undefined && inputKind !== 'repo') {
            errors.push({ node_id: n.id, message: 'Only a repo workflow (run by a For-each step) can end as skipped' });
        }
        if (n.type === 'http' && n.http && secretRefs(n.http.url).length > 0) {
            errors.push({ node_id: n.id, message: 'Secrets go in a header or the body, never the URL' });
        }
        if (n.type === 'http' || n.type === 'extract') {
            if (!n.label) errors.push({ node_id: n.id, message: 'Name this step: its label prefixes the variables it sets' });
            if (n.type === 'http' && !n.http) errors.push({ node_id: n.id, message: 'Fill in the HTTP request' });
            if (n.type === 'extract' && !n.extract) errors.push({ node_id: n.id, message: 'Fill in the extract settings' });
        }
        if (n.type === 'condition') {
            const parsed = parseConditionExpression(n.expression ?? '');
            if ('error' in parsed) errors.push({ node_id: n.id, message: parsed.error });
        }
        if (n.type === 'foreach') {
            if (!n.sub_workflow_id) errors.push({ node_id: n.id, message: 'Choose the loop workflow' });
            if (inputKind !== undefined && inputKind !== 'none') {
                errors.push({ node_id: n.id, message: 'Only project workflows can loop over repos' });
            }
        }
        if (n.type === 'subtasks') {
            if (!n.sub_workflow_id) errors.push({ node_id: n.id, message: 'Choose the sub-workflow for these sub-tasks' });
            if (inputKind !== undefined && inputKind !== 'item') {
                errors.push({ node_id: n.id, message: 'Only workflows that run on a Task can have a Sub-tasks step' });
            }
        }
        if (n.type === 'start' && graph.edges.some((e) => e.target === n.id)) {
            errors.push({ node_id: n.id, message: 'Nothing can connect into Start' });
        }
        if (n.type === 'end') {
            if (out.length > 0) errors.push({ node_id: n.id, message: 'End cannot have outgoing connections' });
            continue;
        }
        // A script carries a fail edge for the same reason an agent does: it is
        // the connection the run takes when the step says no. `findPassLoop` only
        // walks pass edges, so `script --fail--> fixer --pass--> script` is a legal
        // cycle and every traversal increments `loop_count`, which `max_loops`
        // still bounds.
        // HTTP, Extract and For-each fail the same way; a Condition's fail edge is its
        // "false" branch and is required.
        const canFail = ['agent', 'script', 'http', 'extract', 'foreach'].includes(n.type);
        if (!canFail && n.type !== 'condition' && failCount > 0) {
            errors.push({ node_id: n.id, message: 'Only agent, script, HTTP, extract and for-each steps can have a fail connection' });
        }
        if (n.type === 'condition') {
            if (failCount === 0) errors.push({ node_id: n.id, message: 'Needs a false (fail) connection' });
            if (failCount > 1) errors.push({ node_id: n.id, message: 'At most one fail connection' });
        }
        if (passCount !== 1) errors.push({ node_id: n.id, message: 'Needs exactly one pass connection' });
        if (canFail && failCount > 1) errors.push({ node_id: n.id, message: 'At most one fail connection' });
    }

    if (starts.length === 1) {
        const reached = new Set(starts.map((s) => s.id));
        const stack = [...reached];
        for (let id = stack.pop(); id !== undefined; id = stack.pop()) {
            for (const e of graph.edges) {
                if (e.source === id && !reached.has(e.target)) {
                    reached.add(e.target);
                    stack.push(e.target);
                }
            }
        }
        for (const n of graph.nodes) {
            if (!reached.has(n.id)) errors.push({ node_id: n.id, message: 'Not reachable from Start' });
        }
    }

    // The engine caps loops by counting fail-edge traversals; a cycle of
    // pass edges would never touch that counter and could spin forever.
    const loopAt = findPassLoop(graph);
    if (loopAt !== null) {
        errors.push({ node_id: loopAt, message: 'Pass connections form a loop; loop back with a fail connection instead' });
    }

    return errors;
}

function findPassLoop(graph: IWorkflowGraph): string | null {
    const next = new Map<string, string[]>();
    for (const e of graph.edges) {
        if (e.kind === 'pass') next.set(e.source, [...(next.get(e.source) ?? []), e.target]);
    }
    const state = new Map<string, 'visiting' | 'done'>();
    const visit = (id: string): string | null => {
        const seen = state.get(id);
        if (seen === 'done') return null;
        if (seen === 'visiting') return id;
        state.set(id, 'visiting');
        for (const target of next.get(id) ?? []) {
            const hit = visit(target);
            if (hit !== null) return hit;
        }
        state.set(id, 'done');
        return null;
    };
    for (const n of graph.nodes) {
        const hit = visit(n.id);
        if (hit !== null) return hit;
    }
    return null;
}

// ADR 0051 — a workflow as an ordered list of steps, the shape a person (or
// the Atlas Assistant) describes one in: "Coder, then the tests, back to
// Coder on fail, then review". `buildWorkflowGraph` turns it into a graph:
// Start → steps in order → End on pass edges, a fail edge where a step names
// `on_fail`, laid out top to bottom with the editor's row gap (Tidy up).
// `'skip'` instead of an index ends there on a skipped End (a repo workflow's
// "this repo does not apply"), added once and only when a step names it.

const STEP_ROW_GAP = 140;
const SKIP = 'skip';
const SKIPPED_END_ID = 'end-skipped';

const FailTarget = /* @__PURE__ */ z.union([z.number().int().min(0), z.literal(SKIP)]);
const OnFail = /* @__PURE__ */ FailTarget.optional().describe(
    "Index of the step a failure goes to, or 'skip' to end on a skipped End (a repo workflow's repo that does not apply). Agent, script, HTTP and extract steps only",
);

export const WorkflowStepSchema = /* @__PURE__ */ z.union([
    z.object({ agent_id: ID, on_fail: OnFail }).strict(),
    z.object({ script: z.string().min(1).max(4000), label: z.string().trim().min(1).max(40).optional(), on_fail: OnFail }).strict(),
    z.object({ owner: z.literal(true) }).strict(),
    z.object({ subtasks: ID.describe('The sub-workflow each sub-task runs through'), label: z.string().trim().min(1).max(40).optional() }).strict(),
    z.object({ foreach: ID.describe('The loop workflow (input_kind repo) run once per repo'), repo_ids: z.array(ID).max(500).optional(), max_parallel: MaxParallel.optional() }).strict(),
    z.object({ condition: z.string().min(1).max(1000), else_step: FailTarget.describe("Index of the step the false branch goes to, or 'skip' to end on a skipped End") }).strict(),
    z.object({ http: HttpSchema, label: Label, on_fail: OnFail }).strict(),
    z.object({ extract: ExtractSchema, label: Label, on_fail: OnFail }).strict(),
]);
export type WorkflowStep = z.infer<typeof WorkflowStepSchema>;

export class WorkflowStepsError extends Error {}

/**
 * `inputKind`, when known, refuses `'skip'` outside a repo workflow: only a
 * For-each child can end as skipped (`validateWorkflowGraph` says the same).
 */
export function buildWorkflowGraph(steps: WorkflowStep[], inputKind?: WorkflowInputKind): IWorkflowGraph {
    const stepId = (i: number) => `step-${i + 1}`;
    const at = (row: number) => ({ x: 0, y: row * STEP_ROW_GAP });
    const nodes: IWorkflowNode[] = [{ id: 'start', type: 'start', position: at(0) }];
    steps.forEach((s, i) => {
        const node: IWorkflowNode = { id: stepId(i), type: 'agent', position: at(i + 1) };
        if ('agent_id' in s) node.agent_id = s.agent_id;
        else if ('script' in s) Object.assign(node, { type: 'script', command: s.script }, s.label ? { label: s.label } : {});
        else if ('owner' in s) node.type = 'owner';
        else if ('subtasks' in s) Object.assign(node, { type: 'subtasks', sub_workflow_id: s.subtasks }, s.label ? { label: s.label } : {});
        else if ('foreach' in s) {
            Object.assign(node, { type: 'foreach', sub_workflow_id: s.foreach });
            if (s.repo_ids) node.repo_ids = s.repo_ids;
            if (s.max_parallel !== undefined) node.max_parallel = s.max_parallel;
        } else if ('condition' in s) Object.assign(node, { type: 'condition', expression: s.condition });
        else if ('http' in s) Object.assign(node, { type: 'http', http: s.http, label: s.label });
        else Object.assign(node, { type: 'extract', extract: s.extract, label: s.label });
        nodes.push(node);
    });
    nodes.push({ id: 'end', type: 'end', position: at(steps.length + 1) });

    const edges: IWorkflowEdge[] = [];
    for (let i = 0; i < nodes.length - 1; i++) {
        const [from, to] = [nodes[i] as IWorkflowNode, nodes[i + 1] as IWorkflowNode];
        edges.push({ id: `pass-${from.id}`, source: from.id, target: to.id, kind: 'pass' });
    }
    let skips = false;
    steps.forEach((s, i) => {
        const failTo = 'condition' in s ? s.else_step : 'on_fail' in s ? s.on_fail : undefined;
        if (failTo === undefined) return;
        if (failTo === SKIP) {
            if (inputKind !== undefined && inputKind !== 'repo') {
                throw new WorkflowStepsError(`Step ${i + 1}: 'skip' ends on a skipped End, which only a repo workflow (input_kind 'repo') has`);
            }
            skips = true;
            edges.push({ id: `fail-${stepId(i)}`, source: stepId(i), target: SKIPPED_END_ID, kind: 'fail' });
            return;
        }
        const field = 'condition' in s ? 'else_step' : 'on_fail';
        if (failTo === i || failTo >= steps.length) throw new WorkflowStepsError(`Step ${i + 1}: ${field} must name another step (0–${steps.length - 1})`);
        edges.push({ id: `fail-${stepId(i)}`, source: stepId(i), target: stepId(failTo), kind: 'fail' });
    });
    if (skips) nodes.push({ id: SKIPPED_END_ID, type: 'end', result: 'skipped', position: { x: 320, y: (steps.length + 1) * STEP_ROW_GAP } });
    return { nodes, edges };
}

export * from './condition.js';
export * from './template.js';
export * from './actions.js';
