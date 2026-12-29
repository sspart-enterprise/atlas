// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { scopeProjectsOrNull, workflowRunWorkCols, workWhere, type IWorkScope } from './authz.js';
// Workflow CRUD, starter templates and run read-models (ADR 0014). Execution
// lives in `workflow-engine.ts`.

import { randomUUID } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
    WorkflowGraphSchema,
    validateWorkflowGraph,
    type AgentEffort,
    type CreateWorkflowInput,
    type IBulkQueueResult,
    type IWorkflow,
    type IFailureHint,
    type IWorkflowGraph,
    type IWorkflowConditionResult,
    type IWorkflowRunDetail,
    type IWorkflowRunSummary,
    type IWorkflowTemplate,
    type IssueType,
    type UpdateWorkflowInput,
} from '@atlas/shared';
import { sql } from 'kysely';
import { db } from '../db/kysely-client.js';
import { ApiError } from '../utils/errors.js';
import { materializeCron } from './cron-materializer.js';
import { computeNextWorkflowFire, foreachProgress, kickWorkflowDispatch } from './workflow-engine.js';
import { marketplaceService } from './marketplace.js';
import { eventsLog } from './events-log.js';
import { broadcastSSE } from '../routes/events.js';
import { itemScope } from './sse-streams.js';

const TEMPLATES_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'marketplace', 'workflows');
let templatesCache: IWorkflowTemplate[] | null = null;
// Sub-tasks nodes in templates name their sub-workflow by template
// (`template:build`); it resolves to that template's workflow in the same
// project, created from the template when the project lacks it.
const TEMPLATE_REF = 'template:';

function asWorkflow(row: Record<string, unknown>): IWorkflow {
    return {
        id: row['id'] as string,
        project_id: (row['project_id'] as string | null) ?? null,
        name: row['name'] as string,
        description: (row['description'] as string | null) ?? null,
        status: row['status'] as IWorkflow['status'],
        graph: row['graph'] as IWorkflowGraph,
        input_kind: row['input_kind'] as IWorkflow['input_kind'],
        trigger: row['trigger'] as IWorkflow['trigger'],
        use_worktree: row['use_worktree'] as boolean,
        push_code: row['push_code'] as boolean,
        raises_pr: row['raises_pr'] as boolean,
        push_to_default: row['push_to_default'] as boolean,
        max_loops: row['max_loops'] as number,
        max_parallel_runs: row['max_parallel_runs'] as number,
        schedule_preset: (row['schedule_preset'] as IWorkflow['schedule_preset']) ?? null,
        schedule_time_of_day: (row['schedule_time_of_day'] as string | null) ?? null,
        schedule_weekday: (row['schedule_weekday'] as number | null) ?? null,
        cron_expr: (row['cron_expr'] as string | null) ?? null,
        runner_labels: row['runner_labels'] as string[],
        next_run_at: (row['next_run_at'] as string | null) ?? null,
        last_run_at: (row['last_run_at'] as string | null) ?? null,
        marketplace_source_id: (row['marketplace_source_id'] as string | null) ?? null,
        marketplace_pulled_version: (row['marketplace_pulled_version'] as number | null) ?? null,
        // toISOString, NOT String(): pg hands back a Date, and String(Date)
        // drops milliseconds. Truncating to the second made `updated_at`
        // (full precision) look later than the pull on a row nobody had
        // touched, so untouched workflows read as Owner-edited and quietly
        // stopped accepting upgrades.
        marketplace_pulled_at: row['marketplace_pulled_at'] ? new Date(row['marketplace_pulled_at'] as string).toISOString() : null,
        // Filled in by `withUpgradeFlags`; resolving the source's current
        // version needs a lookup the row mapper has no business doing.
        upgrade_available: false,
        created_at: row['created_at'] as string,
        updated_at: new Date(row['updated_at'] as string).toISOString(),
    };
}

export function asRunSummary(row: Record<string, unknown>): IWorkflowRunSummary {
    return {
        id: row['id'] as string,
        workflow_id: row['workflow_id'] as string,
        item_id: (row['item_id'] as string | null) ?? null,
        project_id: (row['project_id'] as string | null) ?? null,
        status: row['status'] as IWorkflowRunSummary['status'],
        graph_snapshot: row['graph_snapshot'] as IWorkflowGraph,
        parent_workflow_run_id: (row['parent_workflow_run_id'] as string | null) ?? null,
        parent_node_id: (row['parent_node_id'] as string | null) ?? null,
        current_node_id: (row['current_node_id'] as string | null) ?? null,
        parked_node_id: (row['parked_node_id'] as string | null) ?? null,
        park_reason: (row['park_reason'] as string | null) ?? null,
        park_hint: (row['park_hint'] as IFailureHint | null) ?? null,
        loop_count: row['loop_count'] as number,
        branch: (row['branch'] as string | null) ?? null,
        worktree_path: (row['worktree_path'] as string | null) ?? null,
        setup_done: row['setup_done'] as boolean,
        pr_url: (row['pr_url'] as string | null) ?? null,
        pr_urls: (row['pr_urls'] as string[] | null) ?? [],
        // repo_name is joined by the callers that need it (`getRun`: the run itself and its repo children).
        repo_id: (row['repo_id'] as string | null) ?? null,
        result: (row['result'] as 'skipped' | null) ?? null,
        superseded_at: (row['superseded_at'] as string | null) ?? null,
        repo_name: (row['repo_name'] as string | null) ?? null,
        started_at: row['started_at'] as string,
        updated_at: row['updated_at'] as string,
        finished_at: (row['finished_at'] as string | null) ?? null,
        item_title: (row['item_title'] as string | null) ?? null,
    };
}

async function assertValidGraph(
    graph: IWorkflowGraph,
    w: Pick<IWorkflow, 'input_kind' | 'project_id'> & { id?: string },
): Promise<void> {
    const errors = validateWorkflowGraph(graph, w.input_kind);
    const agentIds = [...new Set(graph.nodes.flatMap((n) => (n.agent_id ? [n.agent_id] : [])))];
    if (agentIds.length > 0) {
        const found = await db.selectFrom('agents').select('id').where('id', 'in', agentIds).execute();
        const known = new Set(found.map((a) => a.id));
        for (const node of graph.nodes) {
            if (node.agent_id && !known.has(node.agent_id)) {
                errors.push({ node_id: node.id, message: `Agent ${node.agent_id} does not exist` });
            }
        }
    }
    // Sub-tasks steps run a sub-task workflow, For-each steps a repo workflow;
    // either one must already exist in the same project (a template creates
    // its child workflow first, so its `template:` ref is resolved by now).
    const runsSub = (n: IWorkflowGraph['nodes'][number]) => (n.type === 'subtasks' || n.type === 'foreach') && !!n.sub_workflow_id;
    const subIds = [...new Set(graph.nodes.flatMap((n) => (runsSub(n) ? [n.sub_workflow_id as string] : [])))];
    if (subIds.length > 0) {
        const subs = await db.selectFrom('workflows').select(['id', 'input_kind', 'project_id']).where('id', 'in', subIds).execute();
        const byId = new Map(subs.map((sw) => [sw.id, sw]));
        for (const node of graph.nodes) {
            if (!runsSub(node)) continue;
            const sub = byId.get(node.sub_workflow_id as string);
            const loop = node.type === 'foreach';
            if (!sub) errors.push({ node_id: node.id, message: `Workflow ${node.sub_workflow_id} does not exist` });
            else if (loop && sub.input_kind !== 'repo') errors.push({ node_id: node.id, message: 'Pick a repo workflow for this For-each step' });
            else if (!loop && sub.input_kind !== 'sub_task') errors.push({ node_id: node.id, message: 'Pick a sub-task workflow for this step' });
            else if (sub.project_id !== w.project_id) {
                errors.push({ node_id: node.id, message: loop ? 'The loop workflow belongs to a different project' : 'The sub-workflow belongs to a different project' });
            }
        }
    }
    const [first] = errors;
    if (first) throw new ApiError('validation_error', first.message, 400, { graph_errors: errors });
}

/** Rules across the scalar fields; `w` is the workflow as it will be saved. */
function assertDeliveryRules(w: Pick<IWorkflow, 'input_kind' | 'trigger' | 'push_code' | 'raises_pr' | 'push_to_default'>): void {
    // A sub-workflow runs only inside its Task's run, on the Task's worktree,
    // and never delivers on its own.
    if (w.input_kind === 'sub_task' && w.trigger !== 'manual') {
        throw new ApiError('validation_error', 'A sub-task workflow only runs from a Task workflow’s Sub-tasks step', 400);
    }
    if (w.push_to_default && (!w.push_code || w.raises_pr)) {
        throw new ApiError('validation_error', 'Pushing to the default branch needs push on and pull request off', 400);
    }
}

interface ScheduleFields {
    trigger: IWorkflow['trigger'];
    schedule_preset: IWorkflow['schedule_preset'];
    schedule_time_of_day: string | null;
    schedule_weekday: number | null;
    cron_expr: string | null;
}

/** Materializes the preset into `cron_expr` and the next fire time. */
async function resolveSchedule(s: ScheduleFields): Promise<{ cron_expr: string | null; next_run_at: string | null }> {
    if (s.trigger !== 'schedule') return { cron_expr: s.cron_expr, next_run_at: null };
    if (!s.schedule_preset) {
        throw new ApiError('validation_error', 'A scheduled workflow needs a schedule', 400);
    }
    let cron: string;
    try {
        cron = materializeCron({
            preset: s.schedule_preset,
            time_of_day: s.schedule_time_of_day ?? '09:00',
            weekday: s.schedule_weekday,
            cron_expression: s.cron_expr ?? '',
        }).cron_expression;
    } catch (err) {
        throw new ApiError('validation_error', (err as Error).message, 400);
    }
    const org = await db.selectFrom('org_settings').select('scheduling_timezone').where('id', '=', 1).executeTakeFirst();
    const next = computeNextWorkflowFire(cron, new Date(), org?.scheduling_timezone ?? undefined);
    return { cron_expr: cron, next_run_at: next?.toISOString() ?? null };
}

/** The org scheduling timezone changed: re-time every scheduled workflow on the new clock. */
export async function rescheduleWorkflows(timezone: string): Promise<void> {
    const rows = await db
        .selectFrom('workflows')
        .select(['id', 'cron_expr'])
        .where('trigger', '=', 'schedule')
        .where('cron_expr', 'is not', null)
        .execute();
    const now = new Date();
    for (const row of rows) {
        const next = computeNextWorkflowFire(row.cron_expr as string, now, timezone);
        await db.updateTable('workflows').set({ next_run_at: next?.toISOString() ?? null }).where('id', '=', row.id).execute();
    }
}

function assertProjectRule(w: Pick<IWorkflow, 'project_id' | 'input_kind' | 'use_worktree'>): void {
    if (!w.project_id && (w.input_kind === 'item' || w.use_worktree)) {
        throw new ApiError('validation_error', 'Pick a project — this workflow works on items or a repository', 400);
    }
}

function emptyGraph(): IWorkflowGraph {
    return {
        nodes: [
            { id: 'start', type: 'start', position: { x: 0, y: 0 } },
            { id: 'end', type: 'end', position: { x: 0, y: 260 } },
        ],
        edges: [{ id: 'e-start', source: 'start', target: 'end', kind: 'pass' }],
    };
}

function broadcastWorkflowsChanged(): void {
    broadcastSSE({ type: 'counts_changed', scope: 'sidenav' }, 'org');
}

/** Cost of every agent step across the given workflow runs. */
async function runCost(runIds: string[]): Promise<number> {
    const row = await db
        .selectFrom('agent_runs')
        .select((eb) => eb.fn.sum<string | number | null>('total_cost_usd').as('total'))
        .where('workflow_run_id', 'in', runIds)
        .executeTakeFirst();
    return Number(row?.total ?? 0);
}

/**
 * A run's Condition evaluations, oldest first. The engine records each as a
 * `condition` run event whose reason ends in ` | true` or ` | false` after the
 * expression and the value it read; the run page marks the step and lists them.
 */
async function conditionResults(runId: string): Promise<IWorkflowConditionResult[]> {
    const rows = await db
        .selectFrom('workflow_run_events')
        .select(['node_id', 'reason', 'created_at'])
        .where('workflow_run_id', '=', runId)
        .where('kind', '=', 'condition')
        .orderBy('created_at', 'asc')
        .orderBy('id', 'asc')
        .execute();
    return rows.flatMap((r) => {
        const reason = r.reason ?? '';
        const cut = reason.lastIndexOf(' | ');
        if (!r.node_id || cut < 0) return [];
        return [{ node_id: r.node_id, result: reason.slice(cut + 3) === 'true', detail: reason.slice(0, cut), at: new Date(r.created_at).toISOString() }];
    });
}

export const workflowsService = {
    /** Project-less (org) workflows stay visible to everyone. */
    async list(projectId?: string, visible: readonly string[] | null = null): Promise<IWorkflow[]> {
        let q = db.selectFrom('workflows').selectAll().orderBy('name', 'asc');
        if (projectId) q = q.where('project_id', '=', projectId);
        q = scopeProjectsOrNull(q, 'project_id', visible);
        return this.withUpgradeFlags((await q.execute()).map((r) => asWorkflow(r as never)));
    },

    async get(id: string): Promise<IWorkflow | null> {
        const row = await db.selectFrom('workflows').selectAll().where('id', '=', id).executeTakeFirst();
        if (!row) return null;
        // One in, one out: withUpgradeFlags maps the list it is given.
        return (await this.withUpgradeFlags([asWorkflow(row as never)]))[0] as IWorkflow;
    },

    /**
     * Batch-resolves `upgrade_available` so a list costs one query per source.
     *
     * A source version that resolves to nothing (a deleted published entry, a
     * template that shipped out of the catalog) means "cannot tell", which is
     * "no upgrade" — never "upgrade to nothing". Three shapes of source id,
     * because a sub-workflow imported from a published entry belongs to that
     * entry rather than being one itself:
     *   `delivery`              a shipped template
     *   `<uuid>`                a published entry
     *   `<uuid>:<bundle-ref>`   a sub-workflow inside a published entry
     */
    async withUpgradeFlags(workflows: IWorkflow[]): Promise<IWorkflow[]> {
        const sourceIds = [...new Set(workflows.flatMap((w) => (w.marketplace_source_id ? [w.marketplace_source_id] : [])))];
        if (sourceIds.length === 0) return workflows;
        const entryOf = (id: string) => (id.includes(':') ? id.slice(0, id.indexOf(':')) : id);
        const templates = new Map(this.listTemplates().map((t) => [t.id, t.version]));
        const published = sourceIds.map(entryOf).filter((id) => !templates.has(id));
        const publishedVersions = new Map<string, number>();
        if (published.length > 0) {
            const rows = await db
                .selectFrom('published_workflows')
                .select(['id', 'version'])
                .where('id', 'in', [...new Set(published)])
                .execute();
            for (const r of rows) publishedVersions.set(r.id, r.version);
        }
        const versions = new Map(
            sourceIds.map((id) => [id, templates.get(entryOf(id)) ?? publishedVersions.get(entryOf(id)) ?? null]),
        );
        return workflows.map((w) => {
            const current = w.marketplace_source_id ? versions.get(w.marketplace_source_id) : null;
            return {
                ...w,
                upgrade_available:
                    current != null && w.marketplace_pulled_version != null && w.marketplace_pulled_version < current,
            };
        });
    },

    /**
     * `provenance` is a service-only argument on purpose. It is deliberately
     * NOT part of `CreateWorkflowSchema`: that schema is what `POST
     * /api/workflows` validates, so putting it there would let a client forge
     * `marketplace_source_id` and claim a workflow came from a template it
     * never came from — which is exactly the field upgrade resolution trusts.
     * Only the code that actually pulled from a marketplace source may set it.
     */
    async create(
        input: CreateWorkflowInput,
        provenance?: { source_id: string; pulled_version: number },
        runAsUserId: string | null = null
    ): Promise<IWorkflow> {
        const graph = input.graph ?? emptyGraph();
        const base = {
            project_id: input.project_id ?? null,
            input_kind: input.input_kind ?? 'item',
            use_worktree: input.use_worktree ?? true,
        };
        await assertValidGraph(graph, base);
        assertProjectRule(base);
        const delivery = {
            push_code: input.push_code ?? true,
            raises_pr: input.raises_pr ?? !input.push_to_default,
            push_to_default: input.push_to_default ?? false,
        };
        assertDeliveryRules({ ...base, ...delivery, trigger: input.trigger ?? 'manual' });
        // A self-triggering workflow with no agent in its graph would be swept
        // up by the very next dispatch tick, take every ready Task in the
        // project, and run each one through nothing — reaching End immediately
        // and delivering. Harmless while `manual` was the only default; not
        // once a blank workflow can be born `item_ready`. So it starts
        // inactive, and the builder's Active switch turns it on once there is
        // a graph worth running. An explicit `status` still wins.
        const selfStarting = (input.trigger ?? 'manual') !== 'manual';
        const hasAgentNode = graph.nodes.some((n) => n.type === 'agent');
        const status = input.status ?? (selfStarting && !hasAgentNode ? 'inactive' : 'active');
        const schedule = await resolveSchedule({
            trigger: input.trigger ?? 'manual',
            schedule_preset: input.schedule_preset ?? null,
            schedule_time_of_day: input.schedule_time_of_day ?? null,
            schedule_weekday: input.schedule_weekday ?? null,
            cron_expr: input.cron_expr ?? null,
        });
        const id = randomUUID();
        await db
            .insertInto('workflows')
            .values({
                id,
                name: input.name,
                description: input.description ?? null,
                ...base,
                status,
                graph: JSON.stringify(graph),
                trigger: input.trigger ?? 'manual',
                ...delivery,
                max_loops: input.max_loops ?? 3,
                runner_labels: input.runner_labels ?? [],
                max_parallel_runs: input.max_parallel_runs ?? 1,
                schedule_preset: input.schedule_preset ?? null,
                schedule_time_of_day: input.schedule_time_of_day ?? null,
                schedule_weekday: input.schedule_weekday ?? null,
                ...schedule,
                // A scheduled run has no Task owner, so it acts for whoever set it up.
                run_as_user_id: runAsUserId,
                marketplace_source_id: provenance?.source_id ?? null,
                marketplace_pulled_version: provenance?.pulled_version ?? null,
                // MUST come from the DB clock, not JS. `updated_at` is written by
                // the `workflows_set_updated_at` trigger with now(); a JS timestamp a
                // few ms behind makes `updated_at > marketplace_pulled_at` true on a
                // row nobody has touched, which reads as "Owner edited" forever and
                // silently stops every future upgrade.
                marketplace_pulled_at: provenance ? sql<string>`now()` : null,
            })
            .execute();
        broadcastWorkflowsChanged();
        return (await this.get(id)) as IWorkflow;
    },

    async update(id: string, input: UpdateWorkflowInput, runAsUserId: string | null = null): Promise<IWorkflow> {
        const { base_updated_at: base, ...patch } = input;
        const current = await this.get(id);
        if (!current) throw new ApiError('not_found', 'Workflow not found', 404);
        const defined = Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined));
        const merged = { ...current, ...defined } as IWorkflow;
        // A new input kind or project can invalidate the stored graph too.
        if (patch.graph || patch.input_kind || patch.project_id !== undefined) await assertValidGraph(merged.graph, merged);
        assertProjectRule(merged);
        assertDeliveryRules(merged);
        const schedule = await resolveSchedule(merged);
        const { graph, ...scalars } = patch;
        // Whoever switches it on or changes when it fires is who its scheduled runs act for.
        const firing = ['status', 'trigger', 'schedule_preset', 'schedule_time_of_day', 'schedule_weekday', 'cron_expr'].some((k) => k in defined);
        const r = await db
            .updateTable('workflows')
            .set({
                ...scalars,
                ...(graph ? { graph: JSON.stringify(graph) } : {}),
                ...schedule,
                ...(runAsUserId && firing ? { run_as_user_id: runAsUserId } : {}),
            })
            .where('id', '=', id)
            // Compared in the UPDATE, so two saves racing cannot both pass. The API
            // hands out updated_at to the millisecond; the column keeps microseconds.
            .$if(base !== undefined, (q) => q.where(sql<boolean>`date_trunc('milliseconds', updated_at) = ${base}::timestamptz`))
            .executeTakeFirst();
        if (base !== undefined && Number(r.numUpdatedRows) === 0) {
            throw new ApiError(
                'conflict',
                'Someone else saved this workflow after you opened it. Load their version to keep editing; your unsaved changes here would be lost.',
                409,
            );
        }
        broadcastWorkflowsChanged();
        // Switched on, made self-starting, given more slots or other runner
        // labels: its queue may start now rather than at the next tick.
        if (patch.status !== undefined || patch.trigger !== undefined || patch.max_parallel_runs !== undefined || patch.runner_labels !== undefined) {
            void kickWorkflowDispatch('workflow_updated');
        }
        return (await this.get(id)) as IWorkflow;
    },

    async remove(id: string): Promise<void> {
        const live = await db
            .selectFrom('workflow_runs')
            .select('id')
            .where('workflow_id', '=', id)
            .where('status', 'in', ['running', 'waiting_for_owner'])
            .executeTakeFirst();
        if (live) throw new ApiError('conflict', 'Stop this workflow’s live runs before deleting it', 409);
        const users = await this.workflowsUsingSubWorkflow(id);
        if (users.length > 0) {
            throw new ApiError('conflict', `Used as a sub-workflow by ${users.map((u) => u.name).join(', ')} — remove it from there first`, 409);
        }
        const res = await db.deleteFrom('workflows').where('id', '=', id).executeTakeFirst();
        if (Number(res.numDeletedRows) === 0) throw new ApiError('not_found', 'Workflow not found', 404);
        broadcastWorkflowsChanged();
    },

    // Shipped files never change while the server runs, so read them once.
    listTemplates(): IWorkflowTemplate[] {
        templatesCache ??= readdirSync(TEMPLATES_DIR)
            .filter((f) => f.endsWith('.json'))
            .map((f) => {
                const raw = JSON.parse(readFileSync(join(TEMPLATES_DIR, f), 'utf8')) as IWorkflowTemplate;
                return { ...raw, graph: WorkflowGraphSchema.parse(raw.graph) };
            })
            .sort((a, b) => a.name.localeCompare(b.name));
        return templatesCache;
    },

    /**
     * `template:<id>` → that template's workflow in this project, created from
     * the template when the project lacks it. Shared by create and upgrade so
     * the two can never disagree about which workflow a Sub-tasks step means.
     *
     * Matched on `marketplace_source_id`, not on name. Name-matching meant
     * renaming "Build sub-task" made the next Delivery create a second copy
     * instead of reusing it, and conversely any workflow that happened to carry
     * the template's name was adopted as a build step whatever its graph
     * contained. The name fallback stays for rows created before provenance
     * existed.
     */
    async resolveTemplateRef(ref: string | undefined, projectId: string): Promise<string | undefined> {
        if (!ref?.startsWith(TEMPLATE_REF)) return ref;
        const childTemplate = this.listTemplates().find((t) => `${TEMPLATE_REF}${t.id}` === ref);
        if (!childTemplate) return undefined;
        const existing = await db
            .selectFrom('workflows')
            .select('id')
            .where('project_id', '=', projectId)
            .where((eb) =>
                eb.or([
                    eb('marketplace_source_id', '=', childTemplate.id),
                    eb.and([eb('marketplace_source_id', 'is', null), eb('name', '=', childTemplate.name)]),
                ])
            )
            .executeTakeFirst();
        return (existing ?? (await this.createFromTemplate(childTemplate.id, projectId))).id;
    },

    /** Installs any catalog agents the template needs, then creates the workflow. */
    async createFromTemplate(templateId: string, projectId: string): Promise<IWorkflow> {
        const template = this.listTemplates().find((t) => t.id === templateId);
        if (!template) throw new ApiError('not_found', 'Template not found', 404);
        const project = await db.selectFrom('projects').select('id').where('id', '=', projectId).executeTakeFirst();
        if (!project) throw new ApiError('not_found', 'Project not found', 404);

        // Every agent this template needs, ITS SUB-TEMPLATES' INCLUDED.
        // Scanning only `template.graph` under-reported badly: Delivery's own
        // graph names four agents, but running it needs ten — the other six
        // belong to the Build and Test sub-templates. They used to arrive only
        // as a side effect of the recursive call below, and not at all when the
        // project already had a sub-workflow, so a stale sub-workflow left its
        // agents uninstalled and the run parked on a missing agent.
        const agentIds = [...new Set(this.templateAgentIds(templateId))];
        // Installs what's missing and brings back-linked, unedited agents up to
        // the catalog. Previously this only checked existence, so a template
        // could be applied onto agents several versions behind the graph it
        // shipped with — silently, and with no way to tell. Agents the Owner
        // has edited are left exactly as they are.
        // Activates what it installs (a brand-new agent's `inactive` is a
        // manifest leftover, not a decision) and leaves an agent the Owner
        // paused alone, reporting it instead. The blanket "activate every agent
        // the graph names" that used to sit here silently undid that pause; the
        // builder now warns on the step itself, which covers the hand-built and
        // imported paths too.
        await marketplaceService.resolveAgentDependencies(agentIds, { link: true });

        // `template:<id>` → that template's workflow in this project, created
        // from the template when the project lacks it.
        //
        // Matched on `marketplace_source_id`, not on name. Name-matching meant
        // renaming "Build sub-task" made the next Delivery create a second copy
        // instead of reusing it, and conversely any workflow that happened to
        // carry the template's name was adopted as a build step whatever its
        // graph contained. The name fallback stays for rows created before
        // provenance existed.
        const nodes = [];
        for (const { sub_workflow_id, ...rest } of template.graph.nodes) {
            const sub = await this.resolveTemplateRef(sub_workflow_id, projectId);
            nodes.push({ ...rest, ...(sub ? { sub_workflow_id: sub } : {}) });
        }

        return this.create({
            name: template.name,
            description: template.description,
            project_id: projectId,
            input_kind: template.input_kind,
            trigger: template.trigger,
            use_worktree: template.use_worktree,
            push_code: template.push_code,
            raises_pr: template.raises_pr,
            push_to_default: template.push_to_default ?? false,
            // A graph with many failable steps needs more than the column
            // default of 3; one `loop_count` is shared by all of them.
            ...(template.max_loops ? { max_loops: template.max_loops } : {}),
            graph: { nodes, edges: template.graph.edges },
        }, { source_id: template.id, pulled_version: template.version });
    },

    /**
     * Every agent id a template needs to run, walking its `template:` sub-refs.
     *
     * The web has had this rollup for a while (`pages/workflows/labels.ts`
     * `templateAgentIds`) and used it for display; the API did not, which is
     * why `createFromTemplate` installed four agents for Delivery when running
     * it needs ten. One level of recursion is enough: a `sub_task` workflow
     * cannot itself carry Sub-tasks steps (`validateWorkflowGraph`).
     */
    templateAgentIds(templateId: string): string[] {
        const templates = this.listTemplates();
        const root = templates.find((t) => t.id === templateId);
        if (!root) return [];
        const graphs = [root.graph];
        for (const node of root.graph.nodes) {
            const ref = node.sub_workflow_id;
            if (!ref?.startsWith(TEMPLATE_REF)) continue;
            const child = templates.find((t) => `${TEMPLATE_REF}${t.id}` === ref);
            if (child) graphs.push(child.graph);
        }
        return [...new Set(graphs.flatMap((g) => g.nodes.flatMap((n) => (n.agent_id ? [n.agent_id] : []))))];
    },

    /**
     * Has this workflow been edited since it last took its upstream?
     *
     * The `workflows_set_updated_at` trigger moves `updated_at` on every write,
     * including the upgrade's own, which is why the comparison is against
     * `marketplace_pulled_at` rather than `created_at`: the upgrade sets both
     * together, so the baseline resets and an upgraded workflow does not read as
     * edited forever after.
     */
    isEditedSincePull(w: IWorkflow): boolean {
        if (!w.marketplace_pulled_at) return false;
        return new Date(w.updated_at).getTime() > new Date(w.marketplace_pulled_at).getTime();
    },

    /**
     * Overwrite a workflow's portable fields and graph from its source, and
     * reset the pull baseline. Shared by both upgrade paths so a template
     * upgrade and a published-entry upgrade cannot drift apart.
     */
    async applySource(
        id: string,
        source: { name: string; description?: string | null | undefined },
        graph: IWorkflowGraph,
        version: number
    ): Promise<void> {
        const wf = await this.get(id);
        if (!wf) throw new ApiError('not_found', 'Workflow not found', 404);
        await assertValidGraph(graph, { input_kind: wf.input_kind, project_id: wf.project_id, id });
        await db
            .updateTable('workflows')
            .set({
                description: source.description ?? null,
                graph: JSON.stringify(graph),
                marketplace_pulled_version: version,
                // Same statement AND the same clock as the trigger's `updated_at`.
                // now() is fixed for the transaction, so the two are identical and
                // the row reads as untouched immediately after an upgrade.
                marketplace_pulled_at: sql<string>`now()`,
            })
            .where('id', '=', id)
            .execute();
        broadcastWorkflowsChanged();
    },

    /**
     * Re-apply a template to the workflow that came from it.
     *
     * Explicit, so it applies whatever the Owner has changed — asking for an
     * upgrade IS the decision. The automatic path (import) is the one that
     * checks `isEditedSincePull` first, because there nobody asked.
     */
    async upgradeFromTemplate(id: string): Promise<IWorkflow> {
        const wf = await this.get(id);
        if (!wf) throw new ApiError('not_found', 'Workflow not found', 404);
        if (!wf.marketplace_source_id) {
            throw new ApiError('validation_error', 'This workflow did not come from the marketplace', 400);
        }
        const template = this.listTemplates().find((t) => t.id === wf.marketplace_source_id);
        if (!template) throw new ApiError('not_found', 'Template not found', 404);
        if (!wf.project_id) throw new ApiError('validation_error', 'Workflow has no project', 400);

        // Same closure the initial create resolves, so an upgrade can never
        // leave the graph pointing at an agent that was added upstream.
        await marketplaceService.resolveAgentDependencies(this.templateAgentIds(template.id), { link: true });

        const nodes = [];
        for (const { sub_workflow_id, ...rest } of template.graph.nodes) {
            const sub = await this.resolveTemplateRef(sub_workflow_id, wf.project_id);
            nodes.push({ ...rest, ...(sub ? { sub_workflow_id: sub } : {}) });
        }
        const graph = { nodes, edges: template.graph.edges };
        await assertValidGraph(graph, { input_kind: template.input_kind, project_id: wf.project_id, id });
        await db
            .updateTable('workflows')
            .set({
                description: template.description,
                graph: JSON.stringify(graph),
                // The upgrade is the path that NEEDS the budget: it is where a
                // graph grows failable steps under a workflow still carrying
                // the old `max_loops`. Create alone would have left every
                // existing install parking on a loop limit the new graph was
                // never meant to hit. Only raised, never lowered — an Owner who
                // set a bigger budget by hand keeps it.
                ...(template.max_loops && template.max_loops > wf.max_loops
                    ? { max_loops: template.max_loops }
                    : {}),
                marketplace_pulled_version: template.version,
                marketplace_pulled_at: sql<string>`now()`,
            })
            .where('id', '=', id)
            .execute();
        broadcastWorkflowsChanged();
        return (await this.get(id)) as IWorkflow;
    },

    async listRuns(workflowId: string, limit = 50, work: IWorkScope | null = null): Promise<IWorkflowRunSummary[]> {
        const rows = await db
            .selectFrom('workflow_runs as wr')
            .leftJoin('items as i', 'i.id', 'wr.item_id')
            .selectAll('wr')
            .select('i.title as item_title')
            .where('wr.workflow_id', '=', workflowId)
            // A For-each child is listed under its parent's run, not as a run of its own.
            .where('wr.foreach_child', '=', false)
            .where(workWhere(work, ...workflowRunWorkCols('wr')))
            .orderBy('wr.started_at', 'desc')
            .limit(limit)
            .execute();
        return rows.map((r) => asRunSummary(r as never));
    },

    async listRunsForItem(itemId: string): Promise<IWorkflowRunSummary[]> {
        const rows = await db
            .selectFrom('workflow_runs as wr')
            .leftJoin('items as i', 'i.id', 'wr.item_id')
            .selectAll('wr')
            .select('i.title as item_title')
            .where('wr.item_id', '=', itemId)
            .orderBy('wr.started_at', 'desc')
            .limit(20)
            .execute();
        return rows.map((r) => asRunSummary(r as never));
    },

    /** Whether the run exists: a route that only needs its 404 (its authz rule already checked access) reads one key, not the detail. */
    async runExists(runId: string): Promise<boolean> {
        return (await db.selectFrom('workflow_runs').select('id').where('id', '=', runId).executeTakeFirst()) !== undefined;
    },

    async getRun(runId: string): Promise<IWorkflowRunDetail | null> {
        const row = await db
            .selectFrom('workflow_runs as wr')
            .innerJoin('workflows as w', 'w.id', 'wr.workflow_id')
            .leftJoin('items as i', 'i.id', 'wr.item_id')
            .leftJoin('items as pi', 'pi.id', 'i.parent_id')
            // A For-each child is named by its repo (the run page's title).
            .leftJoin('project_repos as pr', 'pr.id', 'wr.repo_id')
            .selectAll('wr')
            .select(['i.title as item_title', 'w.name as workflow_name', 'pr.name as repo_name'])
            // authz-routes `ownerOf`: a sub-task's own owner, else its Task's.
            .select((eb) => eb.fn.coalesce('i.owner_user_id', 'pi.owner_user_id').as('item_owner_user_id'))
            .where('wr.id', '=', runId)
            .executeTakeFirst();
        if (!row) return null;
        const steps = await db
            .selectFrom('agent_runs as ar')
            .leftJoin('agents as a', 'a.id', 'ar.agent_id')
            .select([
                'ar.id',
                'ar.node_id',
                'ar.agent_id',
                sql<string | null>`COALESCE(a.name, ar.agent_name)`.as('agent_name'),
                'ar.status',
                'ar.cli',
                'ar.model',
                'ar.effort',
                'ar.outcome_kind',
                'ar.outcome_summary',
                'ar.outcome_reason',
                'ar.total_cost_usd',
                'ar.started_at',
                'ar.completed_at',
            ])
            .where('ar.workflow_run_id', '=', runId)
            .orderBy('ar.created_at', 'asc')
            .execute();
        const kids = await db
            .selectFrom('workflow_runs as wr')
            .leftJoin('items as i', 'i.id', 'wr.item_id')
            .leftJoin('project_repos as pr', 'pr.id', 'wr.repo_id')
            .selectAll('wr')
            .select(['i.title as item_title', 'pr.name as repo_name'])
            .where('wr.parent_workflow_run_id', '=', runId)
            .orderBy('wr.started_at', 'asc')
            .orderBy('wr.id', 'asc')
            .execute();
        // Sub-task runs, and For-each children (every attempt per repo, a retry's included).
        const children = kids.filter((c) => !c.foreach_child);
        const repoChildren = kids.filter((c) => c.foreach_child);
        return {
            ...asRunSummary(row as never),
            // Only the run itself carries its vars: up to 256 x 4 KB, they would repeat per list row and per child.
            vars: (row.vars as Record<string, string> | null) ?? {},
            workflow_name: row.workflow_name,
            item_owner_user_id: row.item_owner_user_id ?? null,
            children: children.map((c) => asRunSummary(c as never)),
            foreach: await foreachProgress(row),
            repo_children: repoChildren.map((c) => asRunSummary(c as never)),
            conditions: await conditionResults(runId),
            total_cost_usd: await runCost([runId, ...kids.map((c) => c.id)]),
            steps: steps.map((s) => ({
                id: s.id,
                node_id: s.node_id ?? null,
                // '' = the agent was deleted (migration 007); agent_name still names it.
                agent_id: s.agent_id ?? '',
                agent_name: s.agent_name ?? null,
                status: s.status,
                cli: s.cli ?? null,
                model: s.model ?? null,
                // agent_runs.effort is plain text; the runner only writes AgentEffort values.
                effort: (s.effort as AgentEffort | null) ?? null,
                outcome_kind: s.outcome_kind ?? null,
                outcome_summary: s.outcome_summary ?? null,
                outcome_reason: s.outcome_reason ?? null,
                total_cost_usd: s.total_cost_usd === null ? null : Number(s.total_cost_usd),
                started_at: s.started_at ?? null,
                completed_at: s.completed_at ?? null,
            })),
        };
    },

    /** Queue (or unqueue) an item for a workflow. */
    /**
     * A workflow a Task of `projectId` can be queued on: it exists, takes Tasks
     * (`input_kind: 'item'`) and is global or this project's. Shared by the
     * rail, Task create and a project's default workflow, so all three refuse
     * the same workflows with the same errors.
     */
    async assertTakesTasks(workflowId: string, projectId: string): Promise<void> {
        const wf = await this.get(workflowId);
        if (!wf) throw new ApiError('not_found', 'Workflow not found', 404);
        if (wf.input_kind !== 'item') throw new ApiError('validation_error', 'That workflow does not take Tasks', 400);
        if (wf.project_id && wf.project_id !== projectId) {
            throw new ApiError('validation_error', 'That workflow belongs to a different project', 400);
        }
    },

    async setItemWorkflow(itemId: string, workflowId: string | null): Promise<void> {
        const item = await db
            .selectFrom('items')
            .select(['id', 'type', 'project_id', 'status', 'repo_ids'])
            .where('id', '=', itemId)
            .executeTakeFirst();
        if (!item) throw new ApiError('not_found', 'Item not found', 404);
        if (workflowId) {
            // ADR 0018 — a Task's repos can be removed out from under it; a run
            // with nothing to check out would fail at worktree provisioning.
            if (item.repo_ids.length === 0) {
                throw new ApiError('conflict', 'This Task has no repos — add one to the project first', 409);
            }
            // Sub-tasks run inside their Task's workflow run (ADR 0015).
            if (item.type !== 'task') throw new ApiError('validation_error', 'Only Tasks are queued for workflows', 400);
            await this.assertTakesTasks(workflowId, item.project_id);
        }
        // Assigning a draft Task queues it: dispatch only picks up Ready Tasks,
        // and "pick a workflow, then also set Ready" was one step too many.
        const queue = workflowId !== null && item.status === 'draft';
        await db
            .updateTable('items')
            .set({ workflow_id: workflowId, ...(queue ? { status: 'ready' } : {}) })
            .where('id', '=', itemId)
            .execute();
        if (queue) {
            await eventsLog.record({
                item_id: itemId,
                item_type: item.type as IssueType,
                event_type: 'status_changed',
                actor_agent_id: null,
                field: 'status',
                from_value: 'draft',
                to_value: 'ready',
                detail: `queued_for_workflow: ${workflowId}`,
            });
        }
        broadcastSSE({ type: 'counts_changed', issueType: item.type as IssueType, issueId: itemId }, itemScope(itemId));
        // Start it now if its workflow picks up Ready Tasks, instead of up to
        // a minute later on the tick.
        if (workflowId) void kickWorkflowDispatch('task_queued');
    },

    async queueItems(workflowId: string, itemIds: string[]): Promise<IBulkQueueResult> {
        if (!(await this.get(workflowId))) throw new ApiError('not_found', 'Workflow not found', 404);
        const result: IBulkQueueResult = { queued: [], failed: [] };
        // Dispatch and the Queue see only draft and ready Tasks; anything
        // further along would be "queued" and never run.
        const started = new Set(
            (
                await db
                    .selectFrom('items')
                    .select('id')
                    .where('id', 'in', itemIds)
                    .where('type', '=', 'task')
                    .where('status', 'not in', ['draft', 'ready'])
                    .execute()
            ).map((r) => r.id),
        );
        for (const id of new Set(itemIds)) {
            if (started.has(id)) {
                result.failed.push({ id, error: 'Only draft or ready Tasks are queued' });
                continue;
            }
            try {
                await this.setItemWorkflow(id, workflowId);
                result.queued.push(id);
            } catch (err) {
                if (!(err instanceof ApiError)) throw err;
                result.failed.push({ id, error: err.message });
            }
        }
        return result;
    },

    /** Delete guard: a workflow a Sub-tasks step runs cannot be deleted. */
    async workflowsUsingSubWorkflow(workflowId: string): Promise<Array<{ id: string; name: string }>> {
        return db
            .selectFrom('workflows')
            .select(['id', 'name'])
            .where('graph', '@>', JSON.stringify({ nodes: [{ sub_workflow_id: workflowId }] }) as never)
            .execute();
    },

    /** Agent delete guard: an agent a workflow graph uses cannot be deleted. */
    async workflowsUsingAgent(agentId: string): Promise<Array<{ id: string; name: string }>> {
        const rows = await db
            .selectFrom('workflows')
            .select(['id', 'name'])
            .where('graph', '@>', JSON.stringify({ nodes: [{ agent_id: agentId }] }) as never)
            .execute();
        return rows;
    },
};
