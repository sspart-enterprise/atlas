import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as WorktreeOrchestratorModule from '../services/worktree-orchestrator.js';
import type { FastifyInstance } from 'fastify';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

vi.mock('../routes/events.js', () => ({ eventsRoutes: async () => undefined, broadcastSSE: vi.fn() }));

// A step spawn only records a live agent_runs row; no CLI, no git.
vi.mock('../services/agent-runner.js', () => ({
    spawnAgentRun: vi.fn(async (opts: { agentId: string; issueId?: string | null; workflowRun?: { id: string; nodeId: string } | null }) => {
        const { testDb } = await import('../../tests/_pg-db.js');
        const id = randomUUID();
        await testDb
            .insertInto('agent_runs')
            .values({
                id,
                agent_id: opts.agentId,
                item_id: opts.issueId ?? null,
                status: 'in_progress',
                workflow_run_id: opts.workflowRun?.id ?? null,
                node_id: opts.workflowRun?.nodeId ?? null,
            })
            .execute();
        return id;
    }),
    runOutputRegistry: new Map<string, string>(),
    cancelRun: vi.fn(async () => ({ cancelled: false, pidKilled: null })),
}));
vi.mock('../services/worktree-orchestrator.js', async (importOriginal) => ({
    ...(await importOriginal<typeof WorktreeOrchestratorModule>()),
    ensureWorktree: vi.fn(async () => ({ path: '/tmp/wf', branch: 'atlas/wf/x', freshlyCreated: true })),
    pushWorktree: vi.fn(async () => ({ pushed: true, alreadyUpToDate: false })),
    openPullRequest: vi.fn(async () => ({ opened: false, url: null, alreadyExists: false })),
    cleanupWorktreeAfterPush: vi.fn(async () => ({ worktreeRemoved: true, branchDeleted: true, dbCleared: false, warnings: [] })),
}));

vi.mock('../services/license-key.js', async () => ({
    LICENSE_PUBLIC_KEY_PEM: (await import('../../tests/_license.js')).TEST_LICENSE_PUBLIC_KEY_PEM,
}));

import { addMember, buildTestApp, createTestUser, runAs } from '../../tests/_auth.js';
import { daysFrom, testLicense } from '../../tests/_license.js';
import { installLicense, loadLicense } from '../services/license.js';
import { closeTestDb, testDb, truncateAll } from '../../tests/_pg-db.js';
import { insertAgent, insertItem, insertProject, insertProjectRepo } from '../../tests/_items.js';
import { rescheduleWorkflows, workflowsService } from '../services/workflows.js';
import type { IWorkflow } from '@atlas/shared';
import { recordGateResult } from '../services/run-gate-results.js';
import { beginsSettled, stoppedPushesSettled } from '../services/workflow-engine.js';

/** Delivery's full agent closure: its own graph's four plus Build's and Test's. */
// Derived, not restated: every agent the Delivery template needs, its
// sub-templates' included. The hardcoded list this replaces went stale the
// moment the graph grew a docs sub-workflow, four gate fixers and a release
// reviewer, and the symptom was an opaque 500 from create-from-template.
const DELIVERY_AGENT_IDS = workflowsService.templateAgentIds('delivery');
const templateVersion = (id: string): number =>
    workflowsService.listTemplates().find((t) => t.id === id)?.version ?? 0;

let app: FastifyInstance;

const graph = {
    nodes: [
        { id: 'start', type: 'start', position: { x: 0, y: 0 } },
        { id: 'coder', type: 'agent', agent_id: 'agent-coder', position: { x: 200, y: 0 } },
        { id: 'end', type: 'end', position: { x: 400, y: 0 } },
    ],
    edges: [
        { id: 'e1', source: 'start', target: 'coder', kind: 'pass' },
        { id: 'e2', source: 'coder', target: 'end', kind: 'pass' },
    ],
};

async function createWorkflow(overrides: Record<string, unknown> = {}) {
    const res = await app.inject({
        method: 'POST',
        url: '/api/workflows',
        payload: { name: 'Dev', project_id: 'p1', graph, ...overrides },
    });
    return res;
}

beforeEach(async () => {
    await truncateAll();
    await insertProject('p1', 'ATL', { git_path: '/tmp/repo' });
    await insertAgent({ id: 'agent-coder', status: 'active' });
    await insertItem({ id: 'ATL-1', type: 'task', project_id: 'p1', title: 'Task', status: 'ready' });
    app = await buildTestApp({ logger: false });
    await app.ready();
});

afterAll(async () => {
    if (app) await app.close();
    await closeTestDb();
});

describe('workflow CRUD', () => {
    it('creates, lists, updates and deletes a workflow', async () => {
        const created = await createWorkflow();
        expect(created.statusCode).toBe(201);
        const wf = created.json();
        expect(wf).toMatchObject({ name: 'Dev', trigger: 'manual', input_kind: 'item', graph });

        const list = await app.inject({ method: 'GET', url: '/api/workflows?project_id=p1' });
        expect(list.json()).toHaveLength(1);

        const patched = await app.inject({
            method: 'PATCH',
            url: `/api/workflows/${wf.id}`,
            payload: { name: 'Dev v2', trigger: 'schedule', schedule_preset: 'daily', schedule_time_of_day: '09:30' },
        });
        expect(patched.statusCode).toBe(200);
        expect(patched.json()).toMatchObject({ name: 'Dev v2', cron_expr: '30 9 * * *' });
        expect(patched.json().next_run_at).not.toBeNull();

        const del = await app.inject({ method: 'DELETE', url: `/api/workflows/${wf.id}` });
        expect(del.statusCode).toBe(204);
        expect((await app.inject({ method: 'GET', url: `/api/workflows/${wf.id}` })).statusCode).toBe(404);
    });

    it('a save based on an older version is refused, so it cannot undo another editor', async () => {
        const wf = (await createWorkflow()).json();
        const patch = (payload: object) => app.inject({ method: 'PATCH', url: `/api/workflows/${wf.id}`, payload });
        // Tab B saves first.
        const b = await patch({ name: 'Renamed in B', base_updated_at: wf.updated_at });
        expect(b.statusCode).toBe(200);
        // Tab A still holds the version it opened.
        const a = await patch({ name: 'Stale A', description: 'A edit', base_updated_at: wf.updated_at });
        expect(a.statusCode).toBe(409);
        expect(a.json().error).toMatch(/Someone else saved this workflow/);
        expect((await app.inject({ method: 'GET', url: `/api/workflows/${wf.id}` })).json().name).toBe('Renamed in B');
        // Saving on top of the current version goes through; no base = no check (MCP, scripts).
        expect((await patch({ description: 'A edit', base_updated_at: b.json().updated_at })).statusCode).toBe(200);
        expect((await patch({ description: 'no base' })).statusCode).toBe(200);
    });

    it('a scheduled workflow acts for whoever switched it on or changed when it fires, never for a run', async () => {
        const runAsOf = async (id: string) =>
            (await testDb.selectFrom('workflows').select('run_as_user_id').where('id', '=', id).executeTakeFirstOrThrow()).run_as_user_id;
        const a = await createTestUser({ org_role: 'admin' });
        const b = await createTestUser({ org_role: 'admin' });
        const created = await app.inject({
            method: 'POST',
            url: '/api/workflows',
            headers: { cookie: a.cookie },
            payload: { name: 'Digest', project_id: 'p1', graph, trigger: 'schedule', schedule_preset: 'daily', schedule_time_of_day: '08:00' },
        });
        expect(created.statusCode).toBe(201);
        const id = created.json().id as string;
        expect(await runAsOf(id)).toBe(a.user.id);

        // A rename doesn't change who it acts for; switching it off and on does.
        const patch = (payload: object) => app.inject({ method: 'PATCH', url: `/api/workflows/${id}`, headers: { cookie: b.cookie }, payload });
        expect((await patch({ name: 'Digest v2' })).statusCode).toBe(200);
        expect(await runAsOf(id)).toBe(a.user.id);
        expect((await patch({ status: 'inactive' })).statusCode).toBe(200);
        expect((await patch({ status: 'active' })).statusCode).toBe(200);
        expect(await runAsOf(id)).toBe(b.user.id);

        // The route hands the service no person for a run, so a run's save leaves it alone.
        await workflowsService.update(id, { schedule_time_of_day: '09:00' });
        expect(await runAsOf(id)).toBe(b.user.id);
    });

    it('stores runner_labels and refuses a bad one', async () => {
        const wf = (await createWorkflow()).json();
        expect(wf.runner_labels).toEqual([]);
        const ok = await app.inject({ method: 'PATCH', url: `/api/workflows/${wf.id}`, payload: { runner_labels: ['gpu'] } });
        expect(ok.statusCode).toBe(200);
        expect(ok.json().runner_labels).toEqual(['gpu']);
        expect((await app.inject({ method: 'GET', url: `/api/workflows/${wf.id}` })).json().runner_labels).toEqual(['gpu']);
        const bad = await app.inject({ method: 'PATCH', url: `/api/workflows/${wf.id}`, payload: { runner_labels: ['Has Space'] } });
        expect(bad.statusCode).toBe(400);
    });

    // An empty graph on a self-starting trigger would be picked up by the very
    // next dispatch tick and run every ready Task through nothing.
    it('creates a self-triggering workflow inactive until its graph has an agent', async () => {
        const emptyGraph = {
            nodes: [
                { id: 'start', type: 'start', position: { x: 0, y: 0 } },
                { id: 'end', type: 'end', position: { x: 200, y: 0 } },
            ],
            edges: [{ id: 'e1', source: 'start', target: 'end', kind: 'pass' }],
        };

        const blank = await createWorkflow({ graph: emptyGraph, trigger: 'item_ready' });
        expect(blank.statusCode).toBe(201);
        expect((blank.json() as IWorkflow).status).toBe('inactive');

        // A real graph self-starts as before…
        const withAgent = await createWorkflow({ trigger: 'item_ready' });
        expect((withAgent.json() as IWorkflow).status).toBe('active');

        // …as does an empty one that can only be started by hand.
        const manual = await createWorkflow({ graph: emptyGraph, trigger: 'manual' });
        expect((manual.json() as IWorkflow).status).toBe('active');

        // An explicit status still wins.
        const forced = await createWorkflow({
            graph: emptyGraph,
            trigger: 'item_ready',
            status: 'active',
        });
        expect((forced.json() as IWorkflow).status).toBe('active');
    });

    it('rejects an invalid graph with per-node errors', async () => {
        const res = await createWorkflow({
            graph: { nodes: [graph.nodes[0], graph.nodes[1]], edges: [graph.edges[0]] },
        });
        expect(res.statusCode).toBe(400);
        const errors = res.json().details.graph_errors as Array<{ node_id: string | null; message: string }>;
        expect(errors).toContainEqual({ node_id: null, message: 'A workflow needs at least one End node' });
        expect(errors).toContainEqual({ node_id: 'coder', message: 'Needs exactly one pass connection' });
    });

    it('rejects a graph that references an unknown agent', async () => {
        const res = await createWorkflow({
            graph: { ...graph, nodes: graph.nodes.map((n) => (n.id === 'coder' ? { ...n, agent_id: 'agent-ghost' } : n)) },
        });
        expect(res.statusCode).toBe(400);
        expect(res.json().details.graph_errors).toContainEqual({ node_id: 'coder', message: 'Agent agent-ghost does not exist' });
    });

    it('requires a project for item workflows', async () => {
        const res = await createWorkflow({ project_id: null });
        expect(res.statusCode).toBe(400);
    });

    it('lists the shipped templates with valid graphs', async () => {
        const res = await app.inject({ method: 'GET', url: '/api/workflows/templates' });
        const ids = (res.json() as Array<{ id: string }>).map((t) => t.id).sort();
        expect(ids).toEqual(['ai-readiness', 'build', 'delivery', 'docs', 'migrate-all-repos', 'migrate-all-repos-loop', 'quick', 'test']);
    });

    // Quick change is the short path: no PO Writer, no spec, no Sub-tasks
    // steps — the Coder works the Task itself and one Script step runs the tests.
    it('creates Quick change as a Task workflow with one Tests script and its fixer pair', async () => {
        const agents = workflowsService.templateAgentIds('quick');
        expect([...agents].sort()).toEqual([
            'agent-code-reviewer',
            'agent-coder',
            'agent-coverage-fixer',
            'agent-fix-reviewer',
        ]);
        for (const a of agents.filter((x) => x !== 'agent-coder')) await insertAgent({ id: a, status: 'active' });

        const res = await app.inject({ method: 'POST', url: '/api/workflows/from-template', payload: { template_id: 'quick', project_id: 'p1' } });
        expect(res.statusCode).toBe(201);
        const wf = res.json() as IWorkflow;
        expect(wf).toMatchObject({
            name: 'Quick change',
            input_kind: 'item',
            trigger: 'item_ready',
            use_worktree: true,
            push_code: true,
            raises_pr: true,
            marketplace_source_id: 'quick',
        });
        expect(wf.graph.nodes.some((n) => n.type === 'subtasks')).toBe(false);
        // The Owner types the command on the step; the template ships it empty.
        expect(wf.graph.nodes.filter((n) => n.type === 'script')).toEqual([
            expect.objectContaining({ label: 'Tests', command: '' }),
        ]);
        // It creates no sub-workflows: nothing besides itself lands in the project.
        const all = (await app.inject({ method: 'GET', url: '/api/workflows?project_id=p1' })).json() as IWorkflow[];
        expect(all.map((w) => w.name)).toEqual(['Quick change']);
    });

    it('creates Migrate all repos with its For-each step pointing at this project’s loop workflow', async () => {
        const agents = workflowsService.templateAgentIds('migrate-all-repos');
        expect(agents).toEqual(['agent-coder']);

        const res = await app.inject({ method: 'POST', url: '/api/workflows/from-template', payload: { template_id: 'migrate-all-repos', project_id: 'p1' } });
        expect(res.statusCode).toBe(201);
        const parent = res.json() as IWorkflow;
        expect(parent).toMatchObject({ name: 'Migrate all repos', input_kind: 'none', marketplace_source_id: 'migrate-all-repos' });
        const all = (await app.inject({ method: 'GET', url: '/api/workflows?project_id=p1' })).json() as IWorkflow[];
        const child = all.find((w) => w.name === 'Migrate one repo');
        expect(child).toMatchObject({ input_kind: 'repo', marketplace_source_id: 'migrate-all-repos-loop' });
        expect(parent.graph.nodes.filter((n) => n.type === 'foreach')).toEqual([
            expect.objectContaining({ sub_workflow_id: child?.id }),
        ]);
        const nodes = (child as IWorkflow).graph.nodes;
        // Two different Ends: skipped and PR.
        const ends = nodes.filter((n) => n.type === 'end');
        expect(ends).toHaveLength(2);
        expect(ends.filter((n) => n.result === 'skipped')).toHaveLength(1);
        expect(ends.filter((n) => n.result === undefined)).toHaveLength(1);
        // The repo filter is one Script step over every csproj and props file
        // (TargetFramework or TargetFrameworks, Directory.Build.props included):
        // its fail edge is the skipped End. No Extract or Condition gates it.
        expect(nodes.filter((n) => n.type === 'extract' || n.type === 'condition')).toEqual([]);
        const filter = nodes.find((n) => n.type === 'script' && n.label === 'filter');
        expect(filter).toMatchObject({ command: "grep -rqE '<TargetFrameworks?>[^<]*net8\\.0' --include=*.csproj --include=*.props ." });
        const skipped = nodes.find((n) => n.type === 'end' && n.result === 'skipped');
        const edges = (child as IWorkflow).graph.edges;
        expect(edges).toContainEqual(expect.objectContaining({ source: filter?.id, target: skipped?.id, kind: 'fail' }));
        expect(edges.find((e) => e.source === 'start')?.target).toBe(filter?.id);
        expect(nodes.find((n) => n.type === 'script' && n.label === 'build')).toMatchObject({ command: 'dotnet build && dotnet test' });
    });

    it('Migrate one repo’s filter finds net8.0 wherever a .NET repo declares it (I4)', () => {
        const loop = workflowsService.listTemplates().find((t) => t.id === 'migrate-all-repos-loop');
        const command = loop?.graph.nodes.find((n) => n.type === 'script' && n.label === 'filter')?.command ?? '';
        const matches = (files: Record<string, string>) => {
            const dir = mkdtempSync(join(tmpdir(), 'atlas-filter-'));
            try {
                for (const [name, body] of Object.entries(files)) {
                    mkdirSync(join(dir, dirname(name)), { recursive: true });
                    writeFileSync(join(dir, name), body);
                }
                return spawnSync('sh', ['-c', command], { cwd: dir }).status === 0;
            } finally {
                rmSync(dir, { recursive: true, force: true });
            }
        };
        const proj = (tag: string, tf: string) => `<Project><PropertyGroup><${tag}>${tf}</${tag}></PropertyGroup></Project>`;
        // A first csproj on netstandard does not hide a later net8.0 one.
        expect(matches({ 'a/Lib.csproj': proj('TargetFramework', 'netstandard2.0'), 'b/App.csproj': proj('TargetFramework', 'net8.0') })).toBe(true);
        expect(matches({ 'App.csproj': proj('TargetFrameworks', 'net6.0;net8.0') })).toBe(true);
        expect(matches({ 'Directory.Build.props': proj('TargetFramework', 'net8.0'), 'src/App.csproj': '<Project Sdk="Microsoft.NET.Sdk" />' })).toBe(true);
        expect(matches({ 'App.csproj': proj('TargetFramework', 'net9.0') })).toBe(false);
        expect(matches({ 'README.md': 'net8.0' })).toBe(false);
    });

    it('creates Delivery with its Sub-tasks steps pointing at this project’s Build and Test sub-workflows', async () => {
        for (const a of DELIVERY_AGENT_IDS.filter((x) => x !== 'agent-coder')) await insertAgent({ id: a, status: 'active' });

        const res = await app.inject({ method: 'POST', url: '/api/workflows/from-template', payload: { template_id: 'delivery', project_id: 'p1' } });
        expect(res.statusCode).toBe(201);
        const all = (await app.inject({ method: 'GET', url: '/api/workflows' })).json() as Array<{ id: string; name: string; input_kind: string }>;
        const byName = (name: string) => all.find((w) => w.name === name);
        expect(byName('Build sub-task')).toMatchObject({ input_kind: 'sub_task' });
        expect(byName('Test sub-task')).toMatchObject({ input_kind: 'sub_task' });
        expect(byName('Docs sub-task')).toMatchObject({ input_kind: 'sub_task' });
        const steps = (res.json().graph.nodes as Array<{ id: string; type: string }>).filter((n) => n.type === 'subtasks');
        expect(steps).toEqual([
            // Unlabelled on purpose: it is the catch-all, so a sub-task that
            // arrives with no label is still built rather than stranding the run.
            expect.objectContaining({ id: 'build', sub_workflow_id: byName('Build sub-task')?.id }),
            expect.objectContaining({ id: 'test', sub_workflow_id: byName('Test sub-task')?.id, label: 'qa' }),
            expect.objectContaining({ id: 'docs', sub_workflow_id: byName('Docs sub-task')?.id, label: 'doc' }),
        ]);

        // Three Script steps, Lint, Build and Tests, each with its command left for
        // the Owner to type (ADR 0028). None names an agent: Atlas runs them, and
        // a fixer is dispatched only on a red one.
        const scripts = (res.json().graph.nodes as Array<{ type: string; label?: string; command?: string; agent_id?: string }>)
            .filter((n) => n.type === 'script');
        expect(scripts.map((n) => [n.label, n.command, n.agent_id])).toEqual([
            ['Lint', '', undefined],
            ['Build', '', undefined],
            ['Tests', '', undefined],
        ]);
        expect(res.json().max_loops).toBe(12);

        // A sub-workflow a Sub-tasks step uses can't be deleted from under it.
        const del = await app.inject({ method: 'DELETE', url: `/api/workflows/${byName('Build sub-task')?.id ?? ''}` });
        expect(del.statusCode).toBe(409);
    });

    // Every agent Delivery needs to RUN, not just the four its own graph
    // names — the other six live in the Build and Test sub-templates. Scanning
    // only the parent graph left them uninstalled whenever the sub-workflow
    // already existed, and the run then parked on a missing agent. Asserted
    // against the template files directly: this is a pure rollup, no DB.
    it('rolls up the sub-templates’ agents for a template', () => {
        const ids = workflowsService.templateAgentIds('delivery').sort();
        expect(ids).toEqual([
            'agent-architect',
            'agent-architect-reviewer',
            'agent-automation',
            'agent-automation-reviewer',
            'agent-code-reviewer',
            'agent-coder',
            'agent-coverage-fixer',
            'agent-doc-reviewer',
            'agent-doc-writer',
            'agent-fix-reviewer',
            'agent-hygiene-fixer',
            'agent-po-reviewer',
            'agent-po-writer',
            'agent-qa-reviewer',
            'agent-qa-writer',
            'agent-release-reviewer',
        ]);
        // The Script steps name no agent, so the roll-up is the agents the fixers,
        // reviewers and sub-templates name. The parent graph alone does not carry
        // all of them; the rest belong to the Build, Test and Docs sub-templates.
        expect(workflowsService.templateAgentIds('build').sort()).toEqual(['agent-code-reviewer', 'agent-coder']);
        // An id that names no template resolves to no agents rather than
        // throwing: callers feed this straight into dependency resolution, and
        // a throw there would fail an import over a stale reference.
        expect(workflowsService.templateAgentIds('no-such-template')).toEqual([]);
    });

    // Provenance is what makes a template-created workflow upgradable. Without
    // it the workflow was a detached copy the moment it was written, and an
    // improved upstream template could never reach it.
    it('records the template it came from, on the workflow and its sub-workflows', async () => {
        // `agent-coder` is already created by beforeEach.
        for (const a of DELIVERY_AGENT_IDS.filter((x) => x !== 'agent-coder')) await insertAgent({ id: a, status: 'active' });
        const res = await app.inject({ method: 'POST', url: '/api/workflows/from-template', payload: { template_id: 'delivery', project_id: 'p1' } });
        expect(res.statusCode).toBe(201);
        expect(res.json()).toMatchObject({ marketplace_source_id: 'delivery', marketplace_pulled_version: templateVersion('delivery') });

        const rows = await testDb.selectFrom('workflows').select(['name', 'marketplace_source_id', 'marketplace_pulled_version']).execute();
        const byName = (n: string) => rows.find((r) => r.name === n);
        expect(byName('Build sub-task')).toMatchObject({ marketplace_source_id: 'build', marketplace_pulled_version: templateVersion('build') });
        expect(byName('Test sub-task')).toMatchObject({ marketplace_source_id: 'test', marketplace_pulled_version: templateVersion('test') });
    });

    // A workflow that never came from the marketplace has no pull to compare
    // against, so it is never "edited since" — the import path must treat it as
    // a plain local workflow, not as one it may overwrite.
    it('treats a workflow with no pull as not edited since one', () => {
        const hand = { updated_at: '2026-09-22T10:00:00.000Z', marketplace_pulled_at: null } as unknown as IWorkflow;
        expect(workflowsService.isEditedSincePull(hand)).toBe(false);
    });

    // The other half of the upgrade route. `upgradeFromPublished` is covered in
    // workflow-bundle.test.ts; this is the template path, where the source is
    // a file on disk rather than a stored bundle.
    //
    // The explicit upgrade applies OVER local edits on purpose — asking for it
    // IS the decision, the same contract as accepting an agent upgrade. The
    // automatic path (import) is the one that checks for edits first, because
    // there nobody asked.
    it('re-applies the template over local edits and clears the upgrade flag', async () => {
        for (const a of DELIVERY_AGENT_IDS.filter((x) => x !== 'agent-coder')) await insertAgent({ id: a, status: 'active' });
        const made = (await app.inject({ method: 'POST', url: '/api/workflows/from-template', payload: { template_id: 'delivery', project_id: 'p1' } })).json() as IWorkflow;

        // Drift the pointer behind the shipped template and edit the copy, the
        // way a real workflow behind an improved upstream looks.
        await testDb.updateTable('workflows').set({ marketplace_pulled_version: 0, description: 'my own notes', max_loops: 3 }).where('id', '=', made.id).execute();
        const before = (await app.inject({ method: 'GET', url: `/api/workflows/${made.id}` })).json() as IWorkflow;
        expect(before.upgrade_available).toBe(true);
        expect(before.description).toBe('my own notes');

        const res = await app.inject({ method: 'POST', url: `/api/workflows/${made.id}/upgrade` });

        expect(res.statusCode).toBe(200);
        const after = res.json() as IWorkflow;
        expect(after.marketplace_pulled_version).toBe(templateVersion('delivery'));
        // The upgrade is the path that needs the loop budget — it is where an
        // existing workflow's graph grows failable steps while the row still
        // carries the old `max_loops`. Wiring it into create alone left every
        // install parking on a limit the new graph was never meant to hit.
        expect(after.max_loops).toBe(12);
        expect(after.upgrade_available).toBe(false);
        // The Owner asked, so the template's description won.
        expect(after.description).not.toBe('my own notes');
        // The name is the Owner's and is never overwritten by an upgrade.
        expect(after.name).toBe(made.name);
    });

    it('an upgrade never lowers a loop budget the Owner raised past the template', async () => {
        for (const a of DELIVERY_AGENT_IDS.filter((x) => x !== 'agent-coder')) await insertAgent({ id: a, status: 'active' });
        const made = (await app.inject({ method: 'POST', url: '/api/workflows/from-template', payload: { template_id: 'delivery', project_id: 'p1' } })).json() as IWorkflow;
        await testDb.updateTable('workflows').set({ marketplace_pulled_version: 0, max_loops: 20 }).where('id', '=', made.id).execute();

        const res = await app.inject({ method: 'POST', url: `/api/workflows/${made.id}/upgrade` });

        expect(res.statusCode).toBe(200);
        expect(res.json()).toMatchObject({ max_loops: 20, marketplace_pulled_version: templateVersion('delivery'), upgrade_available: false });
    });

    // Every early exit of the upgrade route, so a bad id fails loudly instead
    // of writing a graph from the wrong source onto a workflow.
    it('reads the shipped templates once per process', () => {
        expect(workflowsService.listTemplates()).toBe(workflowsService.listTemplates());
    });

    it('flags upgrades for a whole list in one published_workflows query', async () => {
        await testDb
            .insertInto('published_workflows')
            .values({ id: 'pub-1', name: 'Shared', bundle: Buffer.from('x'), version: 3 })
            .execute();
        const row = (id: string, source: string, pulled: number) => ({
            id,
            project_id: 'p1',
            name: id,
            marketplace_source_id: source,
            marketplace_pulled_version: pulled,
        });
        await testDb
            .insertInto('workflows')
            .values([
                row('w-tpl-old', 'delivery', 0),
                row('w-tpl-new', 'delivery', templateVersion('delivery')),
                row('w-pub-old', 'pub-1', 2),
                row('w-pub-sub', 'pub-1:build', 2),
                row('w-pub-new', 'pub-1', 3),
                row('w-gone', 'pub-deleted', 1),
            ])
            .execute();
        const flags = Object.fromEntries(
            (await workflowsService.list('p1')).map((w) => [w.id, w.upgrade_available]),
        );
        expect(flags).toEqual({
            'w-tpl-old': true,
            'w-tpl-new': false,
            'w-pub-old': true,
            'w-pub-sub': true,
            'w-pub-new': false,
            'w-gone': false,
        });
    });

    it('refuses to upgrade a workflow with no marketplace source, and 404s an unknown one', async () => {
        const hand = (await createWorkflow({ name: 'Hand-built' })).json() as IWorkflow;
        const noSource = await app.inject({ method: 'POST', url: `/api/workflows/${hand.id}/upgrade` });
        expect(noSource.statusCode).toBe(400);
        expect(noSource.json().error).toMatch(/did not come from the marketplace/);

        const missing = await app.inject({ method: 'POST', url: `/api/workflows/${randomUUID()}/upgrade` });
        expect(missing.statusCode).toBe(404);
    });

    // Sub-workflows used to be matched by NAME, so renaming one made the next
    // Delivery fork a second copy instead of reusing it — and any workflow that
    // happened to carry the template's name got adopted as a build step
    // whatever its graph contained.
    it('reuses a renamed sub-workflow through its provenance instead of forking', async () => {
        // `agent-coder` is already created by beforeEach.
        for (const a of DELIVERY_AGENT_IDS.filter((x) => x !== 'agent-coder')) await insertAgent({ id: a, status: 'active' });
        const first = await app.inject({ method: 'POST', url: '/api/workflows/from-template', payload: { template_id: 'delivery', project_id: 'p1' } });
        expect(first.statusCode).toBe(201);
        const build = await testDb.selectFrom('workflows').select('id').where('marketplace_source_id', '=', 'build').executeTakeFirstOrThrow();
        await testDb.updateTable('workflows').set({ name: 'Renamed by the Owner' }).where('id', '=', build.id).execute();

        const second = await app.inject({ method: 'POST', url: '/api/workflows/from-template', payload: { template_id: 'delivery', project_id: 'p1' } });
        expect(second.statusCode).toBe(201);
        const builds = await testDb.selectFrom('workflows').select('id').where('marketplace_source_id', '=', 'build').execute();
        expect(builds).toHaveLength(1);
        const step = (second.json().graph.nodes as Array<{ id: string; sub_workflow_id?: string }>).find((n) => n.id === 'build');
        expect(step?.sub_workflow_id).toBe(build.id);
    });

    it('rejects a Sub-tasks step that points at a Task workflow, and a scheduled sub-workflow', async () => {
        const task = (await createWorkflow()).json();
        const withStep = {
            nodes: [
                { id: 'start', type: 'start', position: { x: 0, y: 0 } },
                { id: 'subs', type: 'subtasks', sub_workflow_id: task.id, position: { x: 200, y: 0 } },
                { id: 'end', type: 'end', position: { x: 400, y: 0 } },
            ],
            edges: [
                { id: 'e1', source: 'start', target: 'subs', kind: 'pass' },
                { id: 'e2', source: 'subs', target: 'end', kind: 'pass' },
            ],
        };
        const res = await createWorkflow({ name: 'Delivery', graph: withStep });
        expect(res.statusCode).toBe(400);
        expect(res.json().details.graph_errors).toContainEqual({ node_id: 'subs', message: 'Pick a sub-task workflow for this step' });

        const scheduled = await createWorkflow({ input_kind: 'sub_task', trigger: 'schedule', schedule_preset: 'daily' });
        expect(scheduled.statusCode).toBe(400);
    });

    it('rejects push to the default branch together with a pull request', async () => {
        const res = await createWorkflow({ push_to_default: true, raises_pr: true });
        expect(res.statusCode).toBe(400);
        expect((await createWorkflow({ push_to_default: true })).json()).toMatchObject({ push_to_default: true, raises_pr: false });
    });

    // This used to assert the opposite: creating from a template flipped EVERY
    // agent its graph named to `active`, on the reasoning that an inactive
    // agent parks the run. But an agent that is already here and paused was
    // paused BY the Owner, and silently undoing that is worse than a workflow
    // that waits — they get no say and no notice. The run-parks problem is
    // handled where it belongs: the builder warns on the step, the import
    // reports `agents.paused`, and an agent the resolution INSTALLS is
    // activated on the way in (nobody paused that one — see
    // `services/marketplace.test.ts`, which has a catalog to install from).
    it('does not re-activate an agent the Owner paused', async () => {
        await insertAgent({ id: 'agent-ai-readiness', status: 'inactive' });
        const res = await app.inject({ method: 'POST', url: '/api/workflows/from-template', payload: { template_id: 'ai-readiness', project_id: 'p1' } });
        expect(res.statusCode).toBe(201);
        const agent = await testDb.selectFrom('agents').select('status').where('id', '=', 'agent-ai-readiness').executeTakeFirstOrThrow();
        expect(agent.status).toBe('inactive');
    });
});

describe('workflow runs over HTTP', () => {
    // Gate nodes spawn no agent, so they have no `agent_runs` row and cannot
    // appear on the run's `steps`. Until this route existed their verdicts were
    // readable only from Postgres — which is how a `skipped` gate passed for a
    // verified one on the golden set.
    it('serves a run\'s gate verdicts, keeping a skip distinct from a pass', async () => {
        const wf = (await createWorkflow()).json();
        const start = await app.inject({ method: 'POST', url: `/api/workflows/${wf.id}/runs`, payload: { item_id: 'ATL-1' } });
        const runId = start.json().run_id as string;

        const empty = await app.inject({ method: 'GET', url: `/api/workflow-runs/${runId}/gate-results` });
        expect(empty.statusCode).toBe(200);
        expect(empty.json()).toEqual([]);

        await recordGateResult({ workflow_run_id: runId, script_id: 'gate-hygiene', verdict: 'pass' });
        await recordGateResult({
            workflow_run_id: runId,
            script_id: 'gate-visual',
            verdict: 'skipped',
            output_tail: 'gate-visual: skipped - no UI files changed and no markup added',
        });

        const res = await app.inject({ method: 'GET', url: `/api/workflow-runs/${runId}/gate-results` });
        expect(res.statusCode).toBe(200);
        expect(res.json().map((g: { script_id: string; verdict: string }) => [g.script_id, g.verdict])).toEqual([
            ['gate-hygiene', 'pass'],
            ['gate-visual', 'skipped'],
        ]);
    });

    it('404s the gate verdicts of a run that does not exist', async () => {
        const res = await app.inject({ method: 'GET', url: '/api/workflow-runs/no-such-run/gate-results' });
        expect(res.statusCode).toBe(404);
    });

    it('starts a run on an item, shows its steps, and stops it', async () => {
        const wf = (await createWorkflow()).json();
        const start = await app.inject({ method: 'POST', url: `/api/workflows/${wf.id}/runs`, payload: { item_id: 'ATL-1' } });
        expect(start.statusCode).toBe(202);
        const runId = start.json().run_id as string;
        await beginsSettled();

        const detail = await app.inject({ method: 'GET', url: `/api/workflow-runs/${runId}` });
        expect(detail.json()).toMatchObject({ status: 'running', workflow_name: 'Dev', item_title: 'Task', current_node_id: 'coder' });
        expect(detail.json().steps).toHaveLength(1);

        const itemRuns = await app.inject({ method: 'GET', url: '/api/items/ATL-1/workflow-runs' });
        expect(itemRuns.json()).toHaveLength(1);

        const again = await app.inject({ method: 'POST', url: `/api/workflows/${wf.id}/runs`, payload: { item_id: 'ATL-1' } });
        expect(again.statusCode).toBe(409);

        const stopped = await app.inject({ method: 'POST', url: `/api/workflow-runs/${runId}/stop` });
        expect(stopped.json()).toMatchObject({ status: 'cancelled' });

        const resume = await app.inject({ method: 'POST', url: `/api/workflow-runs/${runId}/resume` });
        expect(resume.statusCode).toBe(409);

        // Workflow start and stop are audited.
        const audit = await testDb.selectFrom('audit_log').select(['action', 'target_id']).where('action', 'in', ['workflow.start', 'workflow.stop']).orderBy('id').execute();
        expect(audit).toEqual([
            { action: 'workflow.start', target_id: runId },
            { action: 'workflow.stop', target_id: runId },
        ]);
    });

    it('returns 400 when an item workflow is started without an item', async () => {
        const wf = (await createWorkflow()).json();
        const res = await app.inject({ method: 'POST', url: `/api/workflows/${wf.id}/runs`, payload: {} });
        expect(res.statusCode).toBe(400);
    });

    it('locks item status and assignee while a run is working it', async () => {
        const wf = (await createWorkflow()).json();
        await app.inject({ method: 'POST', url: `/api/workflows/${wf.id}/runs`, payload: { item_id: 'ATL-1' } });

        const status = await app.inject({ method: 'PATCH', url: '/api/tasks/ATL-1/status', payload: { status: 'done' } });
        expect(status.statusCode).toBe(409);
        expect(status.json().error).toBe('A workflow run is working on this item and owns its status and assignee. Stop the run to change them by hand.');
        const assign = await app.inject({ method: 'PATCH', url: '/api/tasks/ATL-1/assign', payload: { assignee_agent_id: null } });
        expect(assign.statusCode).toBe(409);
        // Field edits (e.g. an agent writing spec_md) stay allowed.
        const fields = await app.inject({ method: 'PATCH', url: '/api/tasks/ATL-1', payload: { title: 'Task renamed' } });
        expect(fields.statusCode).toBe(200);
    });

    it('locks a sub-task the same way while a run holds it', async () => {
        const wf = (await createWorkflow()).json();
        await insertItem({ id: 'ATL-2', type: 'sub_task', project_id: 'p1', parent_id: 'ATL-1', title: 'Sub' });
        await testDb
            .insertInto('workflow_runs')
            .values({ id: 'wr-sub', workflow_id: wf.id, item_id: 'ATL-2', project_id: 'p1', graph_snapshot: JSON.stringify(graph) })
            .execute();

        const status = await app.inject({ method: 'PATCH', url: '/api/sub-tasks/ATL-2/status', payload: { status: 'ready' } });
        expect(status.statusCode).toBe(409);
        const assign = await app.inject({ method: 'PATCH', url: '/api/sub-tasks/ATL-2/assign', payload: { assignee_agent_id: null } });
        expect(assign.statusCode).toBe(409);
        // The parent task is not held by that run.
        const parent = await app.inject({ method: 'PATCH', url: '/api/tasks/ATL-1/assign', payload: { assignee_agent_id: null } });
        expect(parent.statusCode).toBe(200);
    });

    it('deleting a workflow step run cancels its workflow run', async () => {
        const wf = (await createWorkflow()).json();
        const runId = (await app.inject({ method: 'POST', url: `/api/workflows/${wf.id}/runs`, payload: { item_id: 'ATL-1' } })).json().run_id;
        await beginsSettled();
        const step = await testDb.selectFrom('agent_runs').select('id').where('workflow_run_id', '=', runId).executeTakeFirstOrThrow();

        const del = await app.inject({ method: 'DELETE', url: `/api/run/${step.id}` });
        expect(del.statusCode).toBe(204);
        const run = await testDb.selectFrom('workflow_runs').select('status').where('id', '=', runId).executeTakeFirstOrThrow();
        expect(run.status).toBe('cancelled');
        const item = await testDb.selectFrom('items').select('status').where('id', '=', 'ATL-1').executeTakeFirstOrThrow();
        expect(item.status).toBe('waiting_for_info');
    });

    it('stopping a workflow step through /api/run stops its workflow run', async () => {
        const wf = (await createWorkflow()).json();
        const runId = (await app.inject({ method: 'POST', url: `/api/workflows/${wf.id}/runs`, payload: { item_id: 'ATL-1' } })).json().run_id;
        await beginsSettled();
        const step = await testDb.selectFrom('agent_runs').select('id').where('workflow_run_id', '=', runId).executeTakeFirstOrThrow();

        await app.inject({ method: 'POST', url: `/api/run/${step.id}/stop` });
        const run = await testDb.selectFrom('workflow_runs').select('status').where('id', '=', runId).executeTakeFirstOrThrow();
        expect(run.status).toBe('cancelled');
    });

    it('queues an item for a workflow and refuses a workflow from another project', async () => {
        const wf = (await createWorkflow()).json();
        const set = await app.inject({ method: 'PUT', url: '/api/items/ATL-1/workflow', payload: { workflow_id: wf.id } });
        expect(set.statusCode).toBe(204);
        const task = await app.inject({ method: 'GET', url: '/api/tasks/ATL-1' });
        expect(task.json().workflow_id).toBe(wf.id);

        await insertProject('p2', 'OTH', { git_path: '/tmp/repo2' });
        const other = (await createWorkflow({ project_id: 'p2', name: 'Other' })).json();
        const refused = await app.inject({ method: 'PUT', url: '/api/items/ATL-1/workflow', payload: { workflow_id: other.id } });
        expect(refused.statusCode).toBe(400);
    });
});

describe('queueing and run cost', () => {
    it('assigning a workflow to a draft Task queues it as Ready; other statuses stay', async () => {
        const wf = (await createWorkflow()).json();
        await insertItem({ id: 'ATL-5', type: 'task', project_id: 'p1', title: 'Draft task', status: 'draft' });
        await insertItem({ id: 'ATL-6', type: 'task', project_id: 'p1', title: 'Waiting task', status: 'waiting_for_info' });
        for (const id of ['ATL-5', 'ATL-6']) {
            const res = await app.inject({ method: 'PUT', url: `/api/items/${id}/workflow`, payload: { workflow_id: wf.id } });
            expect(res.statusCode).toBe(204);
        }
        const status = async (id: string) =>
            (await testDb.selectFrom('items').select('status').where('id', '=', id).executeTakeFirstOrThrow()).status;
        expect(await status('ATL-5')).toBe('ready');
        expect(await status('ATL-6')).toBe('waiting_for_info');
    });

    it('a run’s cost includes its sub-task runs', async () => {
        const wf = (await createWorkflow()).json();
        const runId = (await app.inject({ method: 'POST', url: `/api/workflows/${wf.id}/runs`, payload: { item_id: 'ATL-1' } })).json().run_id as string;
        await beginsSettled();
        await insertItem({ id: 'ATL-9', type: 'sub_task', project_id: 'p1', parent_id: 'ATL-1', parent_type: 'task', title: 'Sub' });
        await testDb
            .insertInto('workflow_runs')
            .values({ id: 'child-1', workflow_id: wf.id, item_id: 'ATL-9', project_id: 'p1', graph_snapshot: JSON.stringify(graph), parent_workflow_run_id: runId, parent_node_id: 'coder', status: 'completed' })
            .execute();
        await testDb.updateTable('agent_runs').set({ total_cost_usd: 0.25 }).where('workflow_run_id', '=', runId).execute();
        await testDb
            .insertInto('agent_runs')
            .values({ id: randomUUID(), agent_id: 'agent-coder', item_id: 'ATL-9', status: 'completed', workflow_run_id: 'child-1', node_id: 'coder', total_cost_usd: 1.5 })
            .execute();

        const detail = (await app.inject({ method: 'GET', url: `/api/workflow-runs/${runId}` })).json();
        expect(detail.total_cost_usd).toBeCloseTo(1.75);
    });

    it('a run carries its Task owner (a sub-task run inherits the Task’s), so the UI can hide Stop', async () => {
        const { user: owner } = await createTestUser({ org_role: 'member' });
        await testDb.updateTable('items').set({ owner_user_id: owner.id }).where('id', '=', 'ATL-1').execute();
        const wf = (await createWorkflow()).json();
        const runId = (await app.inject({ method: 'POST', url: `/api/workflows/${wf.id}/runs`, payload: { item_id: 'ATL-1' } })).json().run_id as string;
        await insertItem({ id: 'ATL-9', type: 'sub_task', project_id: 'p1', parent_id: 'ATL-1', parent_type: 'task', title: 'Sub' });
        await testDb
            .insertInto('workflow_runs')
            .values({ id: 'child-1', workflow_id: wf.id, item_id: 'ATL-9', project_id: 'p1', graph_snapshot: JSON.stringify(graph), parent_workflow_run_id: runId, parent_node_id: 'coder', status: 'running' })
            .execute();

        expect((await app.inject({ method: 'GET', url: `/api/workflow-runs/${runId}` })).json().item_owner_user_id).toBe(owner.id);
        expect((await app.inject({ method: 'GET', url: '/api/workflow-runs/child-1' })).json().item_owner_user_id).toBe(owner.id);
        await testDb.updateTable('items').set({ owner_user_id: null }).where('id', '=', 'ATL-1').execute();
        expect((await app.inject({ method: 'GET', url: `/api/workflow-runs/${runId}` })).json().item_owner_user_id).toBeNull();
    });
});


describe('workflow run routes — edges', () => {
    async function projectWorkflow() {
        return (await createWorkflow({ name: 'Nightly', input_kind: 'none', use_worktree: false })).json() as IWorkflow;
    }

    it('starts a project-level run from a request with no body, and audits it with no item', async () => {
        const wf = await projectWorkflow();
        const res = await app.inject({ method: 'POST', url: `/api/workflows/${wf.id}/runs` });
        expect(res.statusCode).toBe(202);
        const runId = res.json().run_id as string;
        const run = await testDb.selectFrom('workflow_runs').select(['item_id', 'started_by_user_id']).where('id', '=', runId).executeTakeFirstOrThrow();
        expect(run.item_id).toBeNull();
        expect(run.started_by_user_id).not.toBeNull();
        const audit = await testDb.selectFrom('audit_log').select(['action', 'detail']).where('action', '=', 'workflow.start').executeTakeFirstOrThrow();
        expect(audit).toMatchObject({ action: 'workflow.start', detail: { workflow_id: wf.id, item_id: null } });
    });

    it('a run started by an agent run token is started by no user', async () => {
        const wf = await projectWorkflow();
        const res = await app.inject({
            method: 'POST',
            url: `/api/workflows/${wf.id}/runs`,
            headers: { ...(await runAs('agent-coder', 'p1')), cookie: '' },
        });
        expect(res.statusCode).toBe(202);
        const run = await testDb.selectFrom('workflow_runs').select('started_by_user_id').where('id', '=', res.json().run_id).executeTakeFirstOrThrow();
        expect(run.started_by_user_id).toBeNull();
    });

    it('404s a start on a workflow that does not exist', async () => {
        const res = await app.inject({ method: 'POST', url: '/api/workflows/no-such/runs', payload: { item_id: 'ATL-1' } });
        expect(res.statusCode).toBe(404);
        expect(res.json().error).toBe('Workflow not found');
    });

    it('409s a start on a Task that depends on one not done, naming the blockers', async () => {
        const wf = await (await createWorkflow()).json();
        await insertItem({ id: 'ATL-3', type: 'task', project_id: 'p1', title: 'Blocker', status: 'ready' });
        await testDb.insertInto('item_links').values({ from_id: 'ATL-1', to_id: 'ATL-3', relation_type: 'depends_on' }).execute();
        const res = await app.inject({ method: 'POST', url: `/api/workflows/${wf.id}/runs`, payload: { item_id: 'ATL-1' } });
        expect(res.statusCode).toBe(409);
        expect(res.json().error).toBe('This item depends on items that are not done yet');
        expect(JSON.stringify(res.json())).toContain('ATL-3');
    });

    it('passes any other start error through untouched: a read-only licence is 403, not a 400', async () => {
        const wf = await (await createWorkflow()).json();
        await installLicense(
            testLicense({ issued_at: daysFrom(new Date(), -400).toISOString(), expires_at: daysFrom(new Date(), -20).toISOString() }),
            { user_id: null, ip: null },
            'upload',
        );
        await loadLicense();
        try {
            const res = await app.inject({ method: 'POST', url: `/api/workflows/${wf.id}/runs`, payload: { item_id: 'ATL-1' } });
            expect(res.statusCode).toBe(403);
        } finally {
            await testDb.updateTable('org_settings').set({ license: null }).execute();
            await loadLicense();
        }
    });

    it.each([
        ['GET', '/api/workflow-runs/no-such-run'],
        ['POST', '/api/workflow-runs/no-such-run/stop'],
        ['POST', '/api/workflow-runs/no-such-run/resume'],
    ] as const)('%s %s is 404 for a run that does not exist', async (method, url) => {
        const res = await app.inject({ method, url });
        expect(res.statusCode).toBe(404);
        expect(res.json().error).toBe('Workflow run not found');
    });

    it('resumes a parked run and returns it running', async () => {
        const wf = await (await createWorkflow()).json();
        const runId = (await app.inject({ method: 'POST', url: `/api/workflows/${wf.id}/runs`, payload: { item_id: 'ATL-1' } })).json().run_id as string;
        await testDb.updateTable('workflow_runs').set({ status: 'waiting_for_owner', parked_node_id: 'coder', park_reason: 'why?' }).where('id', '=', runId).execute();
        await testDb.updateTable('agent_runs').set({ status: 'completed' }).where('workflow_run_id', '=', runId).execute();
        const res = await app.inject({ method: 'POST', url: `/api/workflow-runs/${runId}/resume` });
        expect(res.statusCode).toBe(200);
        expect(res.json()).toMatchObject({ status: 'running', park_reason: null, current_node_id: 'coder' });
    });

    it('rejects a workflow assignment with no body', async () => {
        const res = await app.inject({ method: 'PUT', url: '/api/items/ATL-1/workflow' });
        expect(res.statusCode).toBe(400);
    });
});

describe('workflow service — refusals and edges', () => {
    const subGraph = (subId: string) => ({
        nodes: [
            { id: 'start', type: 'start', position: { x: 0, y: 0 } },
            { id: 'subs', type: 'subtasks', sub_workflow_id: subId, position: { x: 0, y: 0 } },
            { id: 'end', type: 'end', position: { x: 0, y: 0 } },
        ],
        edges: [
            { id: 'e1', source: 'start', target: 'subs', kind: 'pass' },
            { id: 'e2', source: 'subs', target: 'end', kind: 'pass' },
        ],
    });

    it('rejects a Sub-tasks step whose sub-workflow is missing or belongs to another project', async () => {
        const missing = await createWorkflow({ graph: subGraph('no-such-workflow') });
        expect(missing.statusCode).toBe(400);
        expect(missing.json().error).toBe('Workflow no-such-workflow does not exist');

        await insertProject('p2', 'OTH', { git_path: '/tmp/repo2' });
        const foreign = (await createWorkflow({ name: 'Foreign build', project_id: 'p2', input_kind: 'sub_task' })).json() as IWorkflow;
        const res = await createWorkflow({ graph: subGraph(foreign.id) });
        expect(res.statusCode).toBe(400);
        expect(res.json().error).toBe('The sub-workflow belongs to a different project');
    });

    it('rejects a For-each step whose loop workflow is missing, not a repo workflow, or in another project (M9)', async () => {
        const loopGraph = (subId: string) => ({
            nodes: [
                { id: 'start', type: 'start', position: { x: 0, y: 0 } },
                { id: 'loop', type: 'foreach', sub_workflow_id: subId, position: { x: 0, y: 0 } },
                { id: 'end', type: 'end', position: { x: 0, y: 0 } },
            ],
            edges: [
                { id: 'e1', source: 'start', target: 'loop', kind: 'pass' },
                { id: 'e2', source: 'loop', target: 'end', kind: 'pass' },
            ],
        });
        const project = { input_kind: 'none', use_worktree: false };
        const missing = await createWorkflow({ ...project, graph: loopGraph('no-such-workflow') });
        expect(missing.statusCode).toBe(400);
        expect(missing.json().details.graph_errors).toContainEqual({ node_id: 'loop', message: 'Workflow no-such-workflow does not exist' });

        const task = (await createWorkflow({ name: 'A Task workflow' })).json() as IWorkflow;
        const notRepo = await createWorkflow({ ...project, graph: loopGraph(task.id) });
        expect(notRepo.statusCode).toBe(400);
        expect(notRepo.json().error).toBe('Pick a repo workflow for this For-each step');

        await insertProject('p2', 'OTH', { git_path: '/tmp/repo2' });
        const foreign = (await createWorkflow({ name: 'Foreign loop', project_id: 'p2', input_kind: 'repo' })).json() as IWorkflow;
        const res = await createWorkflow({ ...project, graph: loopGraph(foreign.id) });
        expect(res.statusCode).toBe(400);
        expect(res.json().error).toBe('The loop workflow belongs to a different project');

        const mine = (await createWorkflow({ name: 'Mine', input_kind: 'repo' })).json() as IWorkflow;
        expect((await createWorkflow({ ...project, name: 'Loop', graph: loopGraph(mine.id) })).statusCode).toBe(201);
    });

    it('a scheduled workflow needs a schedule; a daily one with no time runs at 09:00', async () => {
        const none = await createWorkflow({ trigger: 'schedule' });
        expect(none.statusCode).toBe(400);
        expect(none.json().error).toBe('A scheduled workflow needs a schedule');

        const daily = await createWorkflow({ trigger: 'schedule', schedule_preset: 'daily' });
        expect(daily.statusCode).toBe(201);
        expect(daily.json()).toMatchObject({ cron_expr: '0 9 * * *' });
        expect(daily.json().next_run_at).not.toBeNull();
    });

    it('a repository workflow with no project is refused', async () => {
        const res = await createWorkflow({ project_id: null, input_kind: 'none', use_worktree: true });
        expect(res.statusCode).toBe(400);
        expect(res.json().error).toBe('Pick a project — this workflow works on items or a repository');
    });

    it('re-times every scheduled workflow on a new timezone', async () => {
        const wf = (await createWorkflow({ trigger: 'schedule', schedule_preset: 'daily', schedule_time_of_day: '09:00' })).json() as IWorkflow;
        await rescheduleWorkflows('Asia/Kolkata');
        const after = await workflowsService.get(wf.id);
        // 09:00 in Kolkata is 03:30 UTC.
        expect(new Date(after?.next_run_at ?? 0).toISOString()).toMatch(/T03:30:00/);
    });

    it('a list mixing marketplace and hand-made workflows flags only the former', async () => {
        for (const a of DELIVERY_AGENT_IDS.filter((x) => x !== 'agent-coder')) await insertAgent({ id: a, status: 'active' });
        await workflowsService.createFromTemplate('build', 'p1');
        await createWorkflow({ name: 'Hand made' });
        const list = await workflowsService.list('p1');
        expect(list.find((w) => w.name === 'Hand made')).toMatchObject({ marketplace_source_id: null, upgrade_available: false });
        expect(list.some((w) => w.marketplace_source_id === 'build')).toBe(true);
    });

    it('update and delete 404 an unknown workflow; delete 409s one with a live run', async () => {
        expect((await app.inject({ method: 'PATCH', url: '/api/workflows/no-such', payload: { name: 'x' } })).statusCode).toBe(404);
        expect((await app.inject({ method: 'DELETE', url: '/api/workflows/no-such' })).statusCode).toBe(404);

        const wf = (await createWorkflow()).json() as IWorkflow;
        await app.inject({ method: 'POST', url: `/api/workflows/${wf.id}/runs`, payload: { item_id: 'ATL-1' } });
        const del = await app.inject({ method: 'DELETE', url: `/api/workflows/${wf.id}` });
        expect(del.statusCode).toBe(409);
        expect(del.json().error).toBe('Stop this workflow’s live runs before deleting it');
    });

    it('update re-validates and saves a new graph', async () => {
        const wf = (await createWorkflow()).json() as IWorkflow;
        const bad = await app.inject({ method: 'PATCH', url: `/api/workflows/${wf.id}`, payload: { graph: subGraph('no-such-workflow') } });
        expect(bad.statusCode).toBe(400);
        const emptied = { nodes: [graph.nodes[0], graph.nodes[2]], edges: [{ id: 'e', source: 'start', target: 'end', kind: 'pass' }] };
        const ok = await app.inject({ method: 'PATCH', url: `/api/workflows/${wf.id}`, payload: { graph: emptied } });
        expect(ok.statusCode).toBe(200);
        expect(ok.json().graph).toEqual(emptied);
    });

    it('lists a workflow’s runs, newest first', async () => {
        const wf = (await createWorkflow()).json() as IWorkflow;
        const runId = (await app.inject({ method: 'POST', url: `/api/workflows/${wf.id}/runs`, payload: { item_id: 'ATL-1' } })).json().run_id;
        const res = await app.inject({ method: 'GET', url: `/api/workflows/${wf.id}/runs` });
        expect(res.json()).toMatchObject([{ id: runId, item_title: 'Task' }]);
    });

    it('template paths refuse an unknown template, project or workflow', async () => {
        expect(await workflowsService.resolveTemplateRef('template:no-such', 'p1')).toBeUndefined();
        await expect(workflowsService.createFromTemplate('no-such', 'p1')).rejects.toMatchObject({ status: 404, message: 'Template not found' });
        await expect(workflowsService.createFromTemplate('build', 'no-such-project')).rejects.toMatchObject({ status: 404, message: 'Project not found' });
        await expect(workflowsService.applySource('no-such', { name: 'x' }, graph as never, 1)).rejects.toMatchObject({ status: 404 });
        await expect(workflowsService.upgradeFromTemplate('no-such')).rejects.toMatchObject({ status: 404 });

        const local = (await createWorkflow()).json() as IWorkflow;
        await expect(workflowsService.upgradeFromTemplate(local.id)).rejects.toMatchObject({ status: 400, message: 'This workflow did not come from the marketplace' });
        await testDb.updateTable('workflows').set({ marketplace_source_id: 'retired-template' }).where('id', '=', local.id).execute();
        await expect(workflowsService.upgradeFromTemplate(local.id)).rejects.toMatchObject({ status: 404, message: 'Template not found' });
        await testDb
            .insertInto('workflows')
            .values({ id: 'wf-org', project_id: null, name: 'Org', graph: JSON.stringify(graph), input_kind: 'none', use_worktree: false, marketplace_source_id: 'build' } as never)
            .execute();
        await expect(workflowsService.upgradeFromTemplate('wf-org')).rejects.toMatchObject({ status: 400, message: 'Workflow has no project' });
    });

    it('queueing refuses an unknown item, a sub-task, an unknown workflow, one that takes no Tasks, and a Task with no repos', async () => {
        const wf = (await createWorkflow()).json() as IWorkflow;
        const put = (item: string, workflow_id: string | null) =>
            app.inject({ method: 'PUT', url: `/api/items/${item}/workflow`, payload: { workflow_id } });

        expect((await put('ATL-404', wf.id)).statusCode).toBe(404);
        await insertItem({ id: 'ATL-7', type: 'sub_task', project_id: 'p1', parent_id: 'ATL-1', parent_type: 'task', title: 'Sub', repo_ids: ['p1'] });
        const sub = await put('ATL-7', wf.id);
        expect(sub.statusCode).toBe(400);
        expect(sub.json().error).toBe('Only Tasks are queued for workflows');
        expect((await put('ATL-1', 'no-such')).statusCode).toBe(404);
        const project = (await createWorkflow({ name: 'Nightly', input_kind: 'none', use_worktree: false })).json() as IWorkflow;
        const noTasks = await put('ATL-1', project.id);
        expect(noTasks.statusCode).toBe(400);
        expect(noTasks.json().error).toBe('That workflow does not take Tasks');

        await testDb.updateTable('items').set({ repo_ids: JSON.stringify([]) }).where('id', '=', 'ATL-1').execute();
        const noRepos = await put('ATL-1', wf.id);
        expect(noRepos.statusCode).toBe(409);
        expect(noRepos.json().error).toBe('This Task has no repos — add one to the project first');
    });

    it('unqueueing clears the workflow and leaves the status alone', async () => {
        const wf = (await createWorkflow()).json() as IWorkflow;
        await app.inject({ method: 'PUT', url: '/api/items/ATL-1/workflow', payload: { workflow_id: wf.id } });
        const res = await app.inject({ method: 'PUT', url: '/api/items/ATL-1/workflow', payload: { workflow_id: null } });
        expect(res.statusCode).toBe(204);
        const item = await testDb.selectFrom('items').select(['workflow_id', 'status']).where('id', '=', 'ATL-1').executeTakeFirstOrThrow();
        expect(item).toEqual({ workflow_id: null, status: 'ready' });
    });
});


describe('bulk queue', () => {
    const queue = (wfId: string, item_ids: unknown) =>
        app.inject({ method: 'POST', url: `/api/workflows/${wfId}/queue`, payload: { item_ids } });
    const row = async (id: string) =>
        testDb.selectFrom('items').select(['workflow_id', 'status']).where('id', '=', id).executeTakeFirstOrThrow();

    it('a) queues every Task and promotes drafts to ready', async () => {
        const wf = (await createWorkflow()).json();
        await insertItem({ id: 'ATL-5', type: 'task', project_id: 'p1', status: 'draft' });
        const res = await queue(wf.id, ['ATL-1', 'ATL-5']);
        expect(res.statusCode).toBe(200);
        expect(res.json()).toEqual({ queued: ['ATL-1', 'ATL-5'], failed: [] });
        expect(await row('ATL-1')).toEqual({ workflow_id: wf.id, status: 'ready' });
        expect(await row('ATL-5')).toEqual({ workflow_id: wf.id, status: 'ready' });
    });

    it('b) reports each bad id and still queues the good ones', async () => {
        const wf = (await createWorkflow()).json();
        await insertItem({ id: 'ATL-8', type: 'sub_task', project_id: 'p1', parent_id: 'ATL-1', parent_type: 'task', repo_ids: ['p1'] });
        await insertItem({ id: 'ATL-9', type: 'task', project_id: 'p1', repo_ids: [] });
        await insertItem({ id: 'ATL-10', type: 'task', project_id: 'p1', status: 'done', repo_ids: ['p1'] });
        await insertItem({ id: 'ATL-11', type: 'task', project_id: 'p1', status: 'in_review', repo_ids: ['p1'] });
        const res = await queue(wf.id, ['ATL-1', 'ATL-8', 'NOPE-1', 'ATL-9', 'ATL-10', 'ATL-11']);
        expect(res.statusCode).toBe(200);
        expect(res.json()).toEqual({
            queued: ['ATL-1'],
            failed: [
                { id: 'ATL-8', error: 'Only Tasks are queued for workflows' },
                { id: 'NOPE-1', error: 'Item not found' },
                { id: 'ATL-9', error: 'This Task has no repos — add one to the project first' },
                { id: 'ATL-10', error: 'Only draft or ready Tasks are queued' },
                { id: 'ATL-11', error: 'Only draft or ready Tasks are queued' },
            ],
        });
        expect((await row('ATL-10')).workflow_id).toBeNull();
    });

    it('c) an id in a project the caller cannot see fails the whole request with 404 and queues nothing', async () => {
        const wf = (await createWorkflow()).json();
        await insertProject('p2', 'OTH', { git_path: '/tmp/repo2' });
        await insertItem({ id: 'OTH-1', type: 'task', project_id: 'p2', status: 'draft' });
        const { user, cookie } = await createTestUser({ org_role: 'member' });
        await addMember('p1', user.id, 'member');
        const res = await app.inject({
            method: 'POST',
            url: `/api/workflows/${wf.id}/queue`,
            headers: { cookie },
            payload: { item_ids: ['ATL-1', 'OTH-1'] },
        });
        expect(res.statusCode).toBe(404);
        expect((await row('ATL-1')).workflow_id).toBeNull();
        expect((await row('OTH-1')).workflow_id).toBeNull();
    });

    it('d) a viewer of the project gets 403', async () => {
        const wf = (await createWorkflow()).json();
        const { user, cookie } = await createTestUser({ org_role: 'member' });
        await addMember('p1', user.id, 'viewer');
        const res = await app.inject({
            method: 'POST',
            url: `/api/workflows/${wf.id}/queue`,
            headers: { cookie },
            payload: { item_ids: ['ATL-1'] },
        });
        expect(res.statusCode).toBe(403);
        expect((await row('ATL-1')).workflow_id).toBeNull();
    });

    it('f) an unknown workflow is 404 and queues nothing', async () => {
        const res = await queue('no-such-workflow', ['ATL-1']);
        expect(res.statusCode).toBe(404);
        expect(res.json().error).toBe('Workflow not found');
        expect((await row('ATL-1')).workflow_id).toBeNull();
    });

    it('e) duplicate ids are queued once', async () => {
        const wf = (await createWorkflow()).json();
        expect((await queue(wf.id, ['ATL-1', 'ATL-1'])).json()).toEqual({ queued: ['ATL-1'], failed: [] });
    });

    it('f) rejects an empty list and more than 100 ids with 400', async () => {
        const wf = (await createWorkflow()).json();
        expect((await queue(wf.id, [])).statusCode).toBe(400);
        expect((await queue(wf.id, Array.from({ length: 101 }, (_, i) => `X-${i}`))).statusCode).toBe(400);
    });

    it('g) a Task of another project than the workflow is reported, not queued', async () => {
        const wf = (await createWorkflow()).json();
        await insertProject('p2', 'OTH', { git_path: '/tmp/repo2' });
        await insertItem({ id: 'OTH-1', type: 'task', project_id: 'p2', status: 'draft' });
        const res = await queue(wf.id, ['OTH-1']);
        expect(res.json()).toEqual({ queued: [], failed: [{ id: 'OTH-1', error: 'That workflow belongs to a different project' }] });
        expect((await row('OTH-1')).workflow_id).toBeNull();
    });
});

// Wave 11, F16/F17 at response time (reviews M3, fix round F17): park hints as each viewer may read them.
describe('park hints per viewer on the run routes', () => {
    const runnerHint = { kind: 'cli_not_logged_in', message: 'Runner alice-laptop: Claude Code is not logged in', fix: 'Log in.', command: 'claude auth login', link: { label: 'Open alice-laptop', href: '/runners/r1' } };
    const credHint = { kind: 'credential_rejected', message: 'GitHub rejected credential "bot"', fix: 'Renew it.', command: null, link: { label: 'Service credentials', href: '/admin/credentials' } };
    let ann: { id: string; cookie: string };
    let bob: { id: string; cookie: string };

    beforeEach(async () => {
        const a = await createTestUser({ display_name: 'Alice' });
        const b = await createTestUser({ display_name: 'Bob' });
        ann = { id: a.user.id, cookie: a.cookie };
        bob = { id: b.user.id, cookie: b.cookie };
        await addMember('p1', ann.id, 'member');
        // A project admin, not an org admin: a plain member would get 404 on Alice's run (ADR 0058).
        await addMember('p1', bob.id, 'admin');
        await testDb.updateTable('items').set({ owner_user_id: ann.id, status: 'waiting_for_info' }).where('id', '=', 'ATL-1').execute();
        await insertItem({ id: 'ATL-2', type: 'sub_task', project_id: 'p1', parent_id: 'ATL-1', parent_type: 'task' });
        await testDb.updateTable('items').set({ owner_user_id: ann.id }).where('id', '=', 'ATL-2').execute();
        await testDb.insertInto('workflows').values({ id: 'wf-h', project_id: 'p1', name: 'Dev', input_kind: 'item', graph: JSON.stringify(graph) } as never).execute();
        const g = JSON.stringify(graph);
        await testDb
            .insertInto('workflow_runs')
            .values([
                { id: 'run-h', workflow_id: 'wf-h', item_id: 'ATL-1', project_id: 'p1', status: 'waiting_for_owner', graph_snapshot: g, park_reason: 'Not logged in', park_hint: JSON.stringify(runnerHint) },
                { id: 'child-h', workflow_id: 'wf-h', item_id: 'ATL-2', project_id: 'p1', status: 'waiting_for_owner', graph_snapshot: g, parent_workflow_run_id: 'run-h', park_reason: 'Bad credentials', park_hint: JSON.stringify(credHint) },
            ] as never)
            .execute();
    });

    const get = (url: string, cookie?: string) => app.inject({ method: 'GET', url, ...(cookie ? { headers: { cookie } } : {}) });
    const generic = { kind: 'cli_not_logged_in', message: "Alice's runner: Claude Code is not logged in", fix: 'They need to log in on that machine.', command: null, link: null };

    it('GET /api/workflow-runs/:id: an org admin reads everything, children too', async () => {
        const run = (await get('/api/workflow-runs/run-h')).json();
        expect(run.park_hint).toEqual(runnerHint);
        expect(run.children.find((c: { id: string }) => c.id === 'child-h').park_hint).toEqual(credHint);
    });

    it('GET /api/workflow-runs/:id: the owner sees "Runner alice-laptop" and its link; the child loses the /admin link', async () => {
        const run = (await get('/api/workflow-runs/run-h', ann.cookie)).json();
        expect(run.park_hint).toEqual(runnerHint);
        expect(run.children.find((c: { id: string }) => c.id === 'child-h').park_hint).toEqual({ ...credHint, link: null });
    });

    it('GET /api/workflow-runs/:id and the run lists: a project admin who is not the owner reads the generic copy', async () => {
        const run = (await get('/api/workflow-runs/run-h', bob.cookie)).json();
        expect(run.park_hint).toEqual(generic);
        expect(run.children.find((c: { id: string }) => c.id === 'child-h').park_hint).toEqual({ ...credHint, link: null });
        for (const url of ['/api/workflows/wf-h/runs', '/api/items/ATL-1/workflow-runs']) {
            const runs = (await get(url, bob.cookie)).json() as Array<{ id: string; park_hint: unknown }>;
            expect(runs.find((r) => r.id === 'run-h')?.park_hint, url).toEqual(generic);
        }
        const mine = (await get('/api/items/ATL-1/workflow-runs', ann.cookie)).json() as Array<{ id: string; park_hint: unknown }>;
        expect(mine.find((r) => r.id === 'run-h')?.park_hint).toEqual(runnerHint);
    });

    it("POST /api/workflow-runs/:id/stop answers the run as the owner may read it", async () => {
        await testDb.updateTable('workflow_runs').set({ park_hint: JSON.stringify(credHint) } as never).where('id', '=', 'run-h').execute();
        const res = await app.inject({ method: 'POST', url: '/api/workflow-runs/run-h/stop', headers: { cookie: ann.cookie } });
        expect(res.statusCode).toBe(200);
        expect(res.json().park_hint).toEqual({ ...credHint, link: null });
    });
});

describe('For-each bulk actions over HTTP', () => {
    async function startLoop(): Promise<{ parentId: string; kids: string[] }> {
        await insertProjectRepo('p1', { id: 'p1-r2', name: 'second', git_path: '/tmp/repo2' });
        const step = (id: string, type: string, extra: Record<string, unknown> = {}) => ({ id, type, position: { x: 0, y: 0 }, ...extra });
        await testDb
            .insertInto('workflows')
            .values({
                id: 'wf-child',
                project_id: 'p1',
                name: 'Per repo',
                input_kind: 'repo',
                graph: JSON.stringify({
                    nodes: [step('start', 'start'), step('coder', 'agent', { agent_id: 'agent-coder' }), step('end', 'end')],
                    edges: [
                        { id: 'a', source: 'start', target: 'coder', kind: 'pass' },
                        { id: 'b', source: 'coder', target: 'end', kind: 'pass' },
                    ],
                }),
            } as never)
            .execute();
        await testDb
            .insertInto('workflows')
            .values({
                id: 'wf-loop',
                project_id: 'p1',
                name: 'All repos',
                input_kind: 'none',
                use_worktree: false,
                graph: JSON.stringify({
                    nodes: [step('start', 'start'), step('loop', 'foreach', { sub_workflow_id: 'wf-child', max_parallel: 5 }), step('end', 'end')],
                    edges: [
                        { id: 'a', source: 'start', target: 'loop', kind: 'pass' },
                        { id: 'b', source: 'loop', target: 'end', kind: 'pass' },
                    ],
                }),
            } as never)
            .execute();
        const res = await app.inject({ method: 'POST', url: '/api/workflows/wf-loop/runs' });
        expect(res.statusCode).toBe(202);
        // The children begin after the answer (M10).
        await beginsSettled();
        const parentId = res.json().run_id as string;
        const kids = await testDb.selectFrom('workflow_runs').select('id').where('parent_workflow_run_id', '=', parentId).orderBy('started_at').execute();
        expect(kids).toHaveLength(2);
        return { parentId, kids: kids.map((k) => k.id) };
    }

    it('cancel-waiting cancels the waiting repo runs and answers the count', async () => {
        const { parentId, kids } = await startLoop();
        await testDb.updateTable('workflow_runs').set({ status: 'waiting_for_owner', park_reason: 'q' }).where('id', '=', kids[0]!).execute();
        const res = await app.inject({ method: 'POST', url: `/api/workflow-runs/${parentId}/foreach/cancel-waiting` });
        expect(res.statusCode).toBe(200);
        expect(res.json()).toEqual({ cancelled: 1 });
        const statuses = await testDb.selectFrom('workflow_runs').select(['id', 'status']).where('parent_workflow_run_id', '=', parentId).execute();
        expect(Object.fromEntries(statuses.map((s) => [s.id, s.status]))).toEqual({ [kids[0]!]: 'cancelled', [kids[1]!]: 'running' });
    });

    it('retry-failed starts a new run for the repo that needs attention', async () => {
        const { parentId, kids } = await startLoop();
        await testDb.updateTable('workflow_runs').set({ status: 'waiting_for_owner', park_reason: 'q' }).where('id', '=', kids[0]!).execute();
        const res = await app.inject({ method: 'POST', url: `/api/workflow-runs/${parentId}/foreach/retry-failed` });
        expect(res.statusCode).toBe(200);
        expect(res.json()).toEqual({ started: 1 });
        const detail = (await app.inject({ method: 'GET', url: `/api/workflow-runs/${parentId}` })).json();
        expect(detail.repo_children).toHaveLength(3);
        expect(detail.children).toEqual([]);
        expect(detail.foreach[0]).toMatchObject({ node_id: 'loop', total: 2, running: 2 });
    });

    it('retry-failed on a run that is not at a For-each step is 409, and an unknown run 404', async () => {
        const wf = (await createWorkflow({ name: 'Plain', input_kind: 'none', use_worktree: false })).json() as IWorkflow;
        const runId = (await app.inject({ method: 'POST', url: `/api/workflows/${wf.id}/runs` })).json().run_id as string;
        expect((await app.inject({ method: 'POST', url: `/api/workflow-runs/${runId}/foreach/retry-failed` })).statusCode).toBe(409);
        expect((await app.inject({ method: 'POST', url: '/api/workflow-runs/nope/foreach/retry-failed' })).statusCode).toBe(404);
        expect((await app.inject({ method: 'POST', url: '/api/workflow-runs/nope/foreach/cancel-waiting' })).statusCode).toBe(404);
    });

    it('stopping the batch answers before the stopped children are pushed, and every push is still tried (fix I2)', async () => {
        const { parentId, kids } = await startLoop();
        const { pushWorktree } = await import('../services/worktree-orchestrator.js');
        let release!: () => void;
        const gate = new Promise<void>((resolve) => (release = resolve));
        let finished = 0;
        vi.mocked(pushWorktree).mockClear();
        vi.mocked(pushWorktree).mockImplementation(async () => {
            await gate;
            finished++;
            return { pushed: true, alreadyUpToDate: false };
        });
        try {
            const res = await app.inject({ method: 'POST', url: `/api/workflow-runs/${parentId}/stop` });
            expect(res.statusCode).toBe(200);
            expect(finished).toBe(0);
            const statuses = await testDb.selectFrom('workflow_runs').select('status').where('id', 'in', kids).execute();
            expect(statuses.map((s) => s.status)).toEqual(['cancelled', 'cancelled']);
        } finally {
            release();
        }
        await stoppedPushesSettled();
        expect(finished).toBe(2);
        expect(vi.mocked(pushWorktree).mock.calls.map((c) => c[1]).sort()).toEqual(
            (await testDb.selectFrom('workflow_runs').select('branch').where('id', 'in', kids).execute()).map((r) => r.branch).sort(),
        );
        vi.mocked(pushWorktree).mockImplementation(async () => ({ pushed: true, alreadyUpToDate: false }));
    });

    it('audits retry-failed and cancel-waiting under their own actions (I8)', async () => {
        const { parentId, kids } = await startLoop();
        await testDb.updateTable('workflow_runs').set({ status: 'waiting_for_owner', park_reason: 'q' }).where('id', '=', kids[0]!).execute();
        await app.inject({ method: 'POST', url: `/api/workflow-runs/${parentId}/foreach/retry-failed` });
        await testDb.updateTable('workflow_runs').set({ status: 'waiting_for_owner', park_reason: 'q' }).where('id', '=', kids[1]!).execute();
        await app.inject({ method: 'POST', url: `/api/workflow-runs/${parentId}/foreach/cancel-waiting` });
        const audit = await testDb.selectFrom('audit_log').select(['action', 'target_id', 'detail']).where('target_id', '=', parentId).orderBy('id').execute();
        expect(audit.map((a) => [a.action, a.detail])).toEqual([
            ['workflow.start', { workflow_id: 'wf-loop', item_id: null }],
            ['workflow.foreach_retry', { started: 1 }],
            ['workflow.foreach_cancel_waiting', { cancelled: 1 }],
        ]);
    });

    it('the bulk actions check the run exists without loading its whole detail (I9)', async () => {
        const { parentId } = await startLoop();
        const spy = vi.spyOn(workflowsService, 'getRun');
        try {
            expect((await app.inject({ method: 'POST', url: `/api/workflow-runs/${parentId}/foreach/cancel-waiting` })).statusCode).toBe(200);
            expect((await app.inject({ method: 'POST', url: `/api/workflow-runs/${parentId}/foreach/retry-failed` })).statusCode).toBe(200);
            expect(spy).not.toHaveBeenCalled();
        } finally {
            spy.mockRestore();
        }
    });

    it('vars travel only in the run detail: not in run lists or repo_children (I5)', async () => {
        const { parentId, kids } = await startLoop();
        await testDb.updateTable('workflow_runs').set({ vars: JSON.stringify({ big: 'x'.repeat(100) }) } as never).where('id', 'in', [parentId, ...kids]).execute();
        const detail = (await app.inject({ method: 'GET', url: `/api/workflow-runs/${parentId}` })).json();
        expect(detail.vars).toEqual({ big: 'x'.repeat(100) });
        expect(detail.repo_children).toHaveLength(2);
        for (const c of detail.repo_children) expect(c).not.toHaveProperty('vars');
        const child = (await app.inject({ method: 'GET', url: `/api/workflow-runs/${kids[0]}` })).json();
        expect(child.vars).toMatchObject({ big: 'x'.repeat(100) });
        const list = (await app.inject({ method: 'GET', url: '/api/workflows/wf-loop/runs' })).json() as Array<Record<string, unknown>>;
        expect(list).toHaveLength(1);
        expect(list[0]).not.toHaveProperty('vars');
    });

    it('a project viewer gets 403 on retry-failed and cancel-waiting', async () => {
        const { parentId } = await startLoop();
        const { user, cookie } = await createTestUser({ org_role: 'member' });
        await addMember('p1', user.id, 'viewer');
        for (const action of ['retry-failed', 'cancel-waiting']) {
            const res = await app.inject({ method: 'POST', url: `/api/workflow-runs/${parentId}/foreach/${action}`, headers: { cookie } });
            expect(res.statusCode).toBe(403);
        }
        expect(await testDb.selectFrom('workflow_runs').select('id').where('parent_workflow_run_id', '=', parentId).execute()).toHaveLength(2);
    });
});
