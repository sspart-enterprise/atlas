// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { z } from 'zod';
import { CreateWorkflowSchema, FOREACH_CHILD_STATES, UpdateWorkflowSchema, WorkflowGraphSchema, WorkflowStepSchema, buildWorkflowGraph, foreachChildState } from '@atlas/shared';
import type { ForeachChildState, IWorkflowGraph, WorkflowInputKind, WorkflowRunStatus, WorkflowStep } from '@atlas/shared';
import type { ToolRegistration } from '../registrations.js';
import { defined, toToolResult } from './util.js';

// ADR 0051 — workflows for the Atlas Assistant: build them, attach Tasks,
// start and watch runs. Agents in runs never get these: only workflows route
// work (ADR 0014), and an agent editing its own pipeline would undo that.
// Each tool calls the route the Workflows page uses, so the same graph checks
// answer (400 `graph_errors` the model can fix and resend).

const enc = encodeURIComponent;

const STEPS_HELP = [
    'Describe the pipeline as `steps`, in order; Atlas lays it out as Start → steps → End:',
    '- `{agent_id}` an agent step (ids from list_agents);',
    "- `{script, label?}` a shell command in each repo of the Task, routed on its exit code (e.g. `{script: 'npm test', label: 'Tests'}`);",
    '- `{owner: true}` waits for the person to approve;',
    '- `{subtasks, label?}` runs the Task’s sub-tasks through sub-workflow `subtasks`;',
    "- `{foreach: <repo workflow id>, repo_ids?, max_parallel?}` (a project workflow, `input_kind: 'none'`) runs that `input_kind: 'repo'` workflow once per repo (all the project's repos, or `repo_ids`), up to `max_parallel` at a time;",
    "- `{condition: <expression on run vars>, else_step: <step index, 0-based, or 'skip'>}` continues to the next step when true, else jumps to `else_step`;",
    '- `{http: {...}, label, on_fail?}` calls a URL and stores picked parts of the answer in run vars;',
    '- `{extract: {file, mode, pattern, var}, label, on_fail?}` reads one value from a file in each repo (regex, json or xml) and writes it to run var `var`.',
    "An agent, script, HTTP or extract step may add `on_fail: <step index, 0-based>` to loop back on failure (e.g. tests → back to the coder). In a repo workflow, `on_fail: 'skip'` (or a condition's `else_step: 'skip'`) ends on a skipped End: the repo does not apply, so no PR and it counts as skipped. Pass `graph` instead only to place nodes yourself.",
].join('\n');

const stepsOrGraph = {
    steps: z.array(WorkflowStepSchema).min(1).max(98).optional(),
    graph: WorkflowGraphSchema.optional(),
};

/** `inputKind`, when the call names one, lets the builder refuse `'skip'` outside a repo workflow before the API is asked. */
function graphFrom(a: { steps?: WorkflowStep[]; graph?: IWorkflowGraph }, inputKind?: unknown): IWorkflowGraph | undefined {
    return a.steps ? buildWorkflowGraph(a.steps, inputKind as WorkflowInputKind | undefined) : a.graph;
}

type ChildState = ForeachChildState;

interface RunWithChildren {
    foreach: Array<{ targets: Array<{ repo_id: string; repo_name: string }> }>;
    repo_children: Array<{ repo_id: string | null; status: WorkflowRunStatus; result: 'skipped' | null; superseded_at: string | null }>;
}

/** Keep the live (not superseded) repo runs in one state; `pending` has no run, so list the targets without one. */
function filterChildren(run: RunWithChildren, state: ChildState): RunWithChildren & { repo_pending?: Array<{ repo_id: string; repo_name: string }> } {
    const live = run.repo_children.filter((c) => !c.superseded_at);
    if (state !== 'pending') return { ...run, repo_children: live.filter((c) => foreachChildState(c) === state) };
    const started = new Set(live.map((c) => c.repo_id));
    const seen = new Set<string>();
    const repo_pending = run.foreach
        .flatMap((f) => f.targets)
        .filter((t) => !started.has(t.repo_id) && !seen.has(t.repo_id) && seen.add(t.repo_id));
    return { ...run, repo_children: [], repo_pending };
}

export const WORKFLOW_TOOLS: ToolRegistration[] = [
    {
        name: 'list_workflows',
        title: 'List workflows',
        description: 'Workflows you can see (optionally one project’s): id, name, project, trigger, status.',
        group_name: 'WORKFLOWS',
        sort_order: 80,
        audience: 'assistant',
        risk: 'read',
        inputSchema: { project_id: z.string().min(1).optional() },
        handler: async ({ project_id }: { project_id?: string }, { client }) =>
            toToolResult(await client.call('GET', `/api/workflows${project_id ? `?project_id=${enc(project_id)}` : ''}`)),
    },
    {
        name: 'get_workflow',
        title: 'Get a workflow',
        description: 'One workflow by `id`, with its graph (nodes, edges) and settings.',
        group_name: 'WORKFLOWS',
        sort_order: 81,
        audience: 'assistant',
        risk: 'read',
        inputSchema: { id: z.string().min(1) },
        handler: async ({ id }: { id: string }, { client }) => toToolResult(await client.call('GET', `/api/workflows/${enc(id)}`)),
    },
    {
        name: 'list_workflow_templates',
        title: 'List workflow templates',
        description: 'The starter workflows Atlas ships (delivery, build, quick, test, docs…), installable into a project with create_workflow_from_template.',
        group_name: 'WORKFLOWS',
        sort_order: 82,
        audience: 'assistant',
        risk: 'read',
        inputSchema: {},
        handler: async (_args, { client }) => toToolResult(await client.call('GET', '/api/workflows/templates')),
    },
    {
        name: 'create_workflow_from_template',
        title: 'Create a workflow from a template',
        description: 'Install template `template_id` into project `project_id`, with the agents and sub-workflows it needs.',
        group_name: 'WORKFLOWS',
        sort_order: 83,
        audience: 'assistant',
        risk: 'write',
        confirm: true,
        inputSchema: { template_id: z.string().min(1), project_id: z.string().min(1) },
        handler: async (a: { template_id: string; project_id: string }, { client }) => toToolResult(await client.call('POST', '/api/workflows/from-template', a)),
    },
    {
        name: 'create_workflow',
        title: 'Create a workflow',
        description: [
            'Create a workflow. Required: `name`, and `steps` (or `graph`). Set `project_id` for one that works on Tasks.',
            STEPS_HELP,
            "Settings (defaults in brackets): `input_kind` ('item' Tasks [item] | 'none' | 'sub_task' | 'repo' a For-each loop workflow), `trigger` ('manual' [manual] | 'item_ready' | 'schedule' with `schedule_preset` / `schedule_time_of_day` / `schedule_weekday` / `cron_expr`), `push_code` [true], `raises_pr` [true], `push_to_default`, `max_loops` [3], `max_parallel_runs` [1], `runner_labels`.",
        ].join('\n'),
        group_name: 'WORKFLOWS',
        sort_order: 84,
        audience: 'assistant',
        risk: 'write',
        confirm: true,
        inputSchema: { ...CreateWorkflowSchema.shape, ...stepsOrGraph },
        handler: async ({ steps, graph, ...settings }: { steps?: WorkflowStep[]; graph?: IWorkflowGraph } & Record<string, unknown>, { client }) => {
            const built = graphFrom(defined({ steps, graph }), settings['input_kind'] ?? 'item');
            return toToolResult(await client.call('POST', '/api/workflows', { ...settings, ...(built ? { graph: built } : {}) }));
        },
    },
    {
        name: 'update_workflow',
        title: 'Edit a workflow',
        description: `Patch workflow \`id\`: any setting of create_workflow, and \`steps\` (or \`graph\`) to replace the pipeline. Read it with get_workflow first.\n${STEPS_HELP}`,
        group_name: 'WORKFLOWS',
        sort_order: 85,
        audience: 'assistant',
        risk: 'write',
        confirm: true,
        inputSchema: { id: z.string().min(1), ...UpdateWorkflowSchema.shape, ...stepsOrGraph },
        handler: async ({ id, steps, graph, ...settings }: { id: string; steps?: WorkflowStep[]; graph?: IWorkflowGraph } & Record<string, unknown>, { client }) => {
            const built = graphFrom(defined({ steps, graph }), settings['input_kind']);
            return toToolResult(await client.call('PATCH', `/api/workflows/${enc(id)}`, { ...settings, ...(built ? { graph: built } : {}) }));
        },
    },
    {
        name: 'delete_workflow',
        title: 'Delete a workflow',
        description: 'Permanently delete workflow `id`. Tasks attached to it are detached.',
        group_name: 'WORKFLOWS',
        sort_order: 86,
        audience: 'assistant',
        risk: 'destructive',
        inputSchema: { id: z.string().min(1) },
        handler: async ({ id }: { id: string }, { client }) => {
            await client.call('DELETE', `/api/workflows/${enc(id)}`);
            return toToolResult({ deleted: true, id });
        },
    },
    {
        name: 'set_item_workflow',
        title: "Set a Task's workflow",
        description: 'Attach Task `item_id` to `workflow_id` (one in the same project that takes Tasks), or detach it with null. An `item_ready` workflow then picks it up when it is Ready.',
        group_name: 'WORKFLOWS',
        sort_order: 87,
        audience: 'assistant',
        risk: 'write',
        confirm: true,
        inputSchema: { item_id: z.string().min(1), workflow_id: z.string().min(1).nullable() },
        handler: async ({ item_id, workflow_id }: { item_id: string; workflow_id: string | null }, { client }) =>
            toToolResult(await client.call('PUT', `/api/items/${enc(item_id)}/workflow`, { workflow_id })),
    },
    {
        name: 'queue_items',
        title: 'Queue Tasks for a workflow',
        description: 'Queue up to 100 Tasks (`item_ids`) on workflow `id`; they start as runner slots free up.',
        group_name: 'WORKFLOWS',
        sort_order: 88,
        audience: 'assistant',
        risk: 'write',
        inputSchema: { id: z.string().min(1), item_ids: z.array(z.string().min(1)).min(1).max(100) },
        handler: async ({ id, item_ids }: { id: string; item_ids: string[] }, { client }) =>
            toToolResult(await client.call('POST', `/api/workflows/${enc(id)}/queue`, { item_ids })),
    },
    {
        name: 'start_workflow_run',
        title: 'Start a workflow run',
        description: 'Run workflow `id` now, on Task `item_id` (a workflow that takes no item needs none). Returns `run_id`.',
        group_name: 'WORKFLOWS',
        sort_order: 89,
        audience: 'assistant',
        risk: 'write',
        inputSchema: { id: z.string().min(1), item_id: z.string().min(1).optional() },
        handler: async ({ id, item_id }: { id: string; item_id?: string }, { client }) =>
            toToolResult(await client.call('POST', `/api/workflows/${enc(id)}/runs`, defined({ item_id }))),
    },
    {
        name: 'get_workflow_run',
        title: 'Get a workflow run',
        description:
            'Run `run_id`: status, the step it is on, each step’s outcome and cost, sub-task runs, its own `vars`, `conditions` (each Condition evaluation: its step, true or false, and the value it read), and for For-each steps `foreach` (counts per step) and `repo_children` (one run per repo, without vars: get_workflow_run on a child for its own). `children_status` keeps only the repo runs in that state; `pending` instead lists the repos not started yet as `repo_pending`.',
        group_name: 'WORKFLOWS',
        sort_order: 90,
        audience: 'assistant',
        risk: 'read',
        inputSchema: { run_id: z.string().min(1), children_status: z.enum(FOREACH_CHILD_STATES).optional() },
        handler: async ({ run_id, children_status }: { run_id: string; children_status?: ChildState }, { client }) => {
            const run = await client.call<RunWithChildren>('GET', `/api/workflow-runs/${enc(run_id)}`);
            return toToolResult(children_status ? filterChildren(run, children_status) : run);
        },
    },
    {
        name: 'stop_workflow_run',
        title: 'Stop a workflow run',
        description: 'Stop run `run_id` and its running step.',
        group_name: 'WORKFLOWS',
        sort_order: 91,
        audience: 'assistant',
        risk: 'write',
        inputSchema: { run_id: z.string().min(1) },
        handler: async ({ run_id }: { run_id: string }, { client }) => toToolResult(await client.call('POST', `/api/workflow-runs/${enc(run_id)}/stop`, {})),
    },
    {
        name: 'retry_foreach_failed',
        title: 'Retry failed For-each repos',
        description: 'Start a fresh run for every repo of run `run_id`’s For-each step that failed or waits for the Owner. Returns how many `started`.',
        group_name: 'WORKFLOWS',
        sort_order: 97,
        audience: 'assistant',
        risk: 'write',
        inputSchema: { run_id: z.string().min(1) },
        handler: async ({ run_id }: { run_id: string }, { client }) => toToolResult(await client.call('POST', `/api/workflow-runs/${enc(run_id)}/foreach/retry-failed`, {})),
    },
    {
        name: 'cancel_foreach_waiting',
        title: 'Cancel waiting For-each repos',
        description: 'Cancel every repo run of run `run_id`’s For-each step that waits for the Owner. Returns how many `cancelled`.',
        group_name: 'WORKFLOWS',
        sort_order: 98,
        audience: 'assistant',
        risk: 'write',
        inputSchema: { run_id: z.string().min(1) },
        handler: async ({ run_id }: { run_id: string }, { client }) => toToolResult(await client.call('POST', `/api/workflow-runs/${enc(run_id)}/foreach/cancel-waiting`, {})),
    },
    {
        name: 'get_workflow_queue',
        title: 'Show the workflow queue',
        description: 'What each workflow is running and has lined up, and why a Task waits.',
        group_name: 'WORKFLOWS',
        sort_order: 92,
        audience: 'assistant',
        risk: 'read',
        inputSchema: {},
        handler: async (_args, { client }) => toToolResult(await client.call('GET', '/api/workflow-queue')),
    },
    {
        name: 'resume_workflow_run',
        title: 'Continue a workflow run',
        description: 'Continue run `run_id` that waits (an Owner step, a parked step after a fix): it moves on from where it stopped.',
        group_name: 'WORKFLOWS',
        sort_order: 93,
        audience: 'assistant',
        risk: 'write',
        inputSchema: { run_id: z.string().min(1) },
        handler: async ({ run_id }: { run_id: string }, { client }) => toToolResult(await client.call('POST', `/api/workflow-runs/${enc(run_id)}/resume`, {})),
    },
    {
        name: 'list_agent_runs',
        title: 'List agent runs',
        description: "Agent runs, newest first: who ran on what, status, outcome, cost. Filter by `item_id` (with `issue_type`), `project_id`, `agent_id`, `status` (comma-separated, e.g. 'in_progress,queued'); `limit` ≤ 100 (default 20).",
        group_name: 'WORKFLOWS',
        sort_order: 94,
        audience: 'all',
        risk: 'read',
        inputSchema: {
            item_id: z.string().min(1).optional(),
            issue_type: z.enum(['task', 'sub_task']).optional(),
            project_id: z.string().min(1).optional(),
            agent_id: z.string().min(1).optional(),
            status: z.string().min(1).optional(),
            limit: z.number().int().min(1).max(100).optional(),
        },
        handler: async (a: { item_id?: string; issue_type?: string; project_id?: string; agent_id?: string; status?: string; limit?: number }, { client }) => {
            const params = new URLSearchParams(
                defined({ issue_id: a.item_id, issue_type: a.issue_type, project_id: a.project_id, agent_id: a.agent_id, status: a.status, limit: String(a.limit ?? 20) }),
            );
            return toToolResult(await client.call('GET', `/api/run?${params.toString()}`));
        },
    },
    {
        name: 'get_agent_run',
        title: 'Get an agent run',
        description: 'One agent run by `id`: agent, item, status, outcome block, error, cost and output.',
        group_name: 'WORKFLOWS',
        sort_order: 95,
        audience: 'all',
        risk: 'read',
        inputSchema: { id: z.string().min(1) },
        handler: async ({ id }: { id: string }, { client }) => toToolResult(await client.call('GET', `/api/run/${enc(id)}`)),
    },
    {
        name: 'list_runners',
        title: 'List your runners',
        description: 'Your Atlas runners (the machines that run agents and scripts): name, online, CLIs and logins it has, labels. A script or workflow needs one online.',
        group_name: 'WORKFLOWS',
        sort_order: 96,
        audience: 'assistant',
        risk: 'read',
        inputSchema: {},
        handler: async (_args, { client }) => toToolResult(await client.call('GET', '/api/runners')),
    },
];
