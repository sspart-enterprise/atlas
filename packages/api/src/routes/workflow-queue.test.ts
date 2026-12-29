// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { App } from '../http/app.js';
import type { IWorkflowQueue } from '@atlas/shared';

vi.mock('../routes/events.js', () => ({
    eventsRoutes: async () => undefined,
    broadcastSSE: vi.fn(),
}));

import { addMember, buildTestApp, createTestUser } from '../../tests/_auth.js';
import { closeTestDb, testDb, truncateAll } from '../../tests/_pg-db.js';
import { insertAgent, insertItem, insertProject, insertProjectRepo } from '../../tests/_items.js';
import { SIMULATED_CAPS, connectFake, makeRunner, makeSharedRunner } from '../../tests/_fake-runner.js';
import { resetRunnerGateway } from '../services/runner-rpc.js';

let app: App;

const EMPTY_GRAPH = JSON.stringify({ nodes: [], edges: [] });

async function workflow(
    id: string,
    project_id: string,
    input_kind: 'item' | 'none' | 'sub_task' = 'item'
) {
    await testDb.insertInto('workflows').values({ id, project_id, name: id, input_kind }).execute();
}

async function run(
    id: string,
    workflow_id: string,
    item_id: string | null,
    status: string,
    extra: Record<string, unknown> = {}
) {
    await testDb
        .insertInto('workflow_runs')
        .values({
            id,
            workflow_id,
            item_id,
            project_id: 'p1',
            status: status as never,
            graph_snapshot: EMPTY_GRAPH,
            ...extra,
        })
        .execute();
}

async function queueFor(workflowId: string, ...itemIds: string[]) {
    await testDb
        .updateTable('items')
        .set({ workflow_id: workflowId })
        .where('id', 'in', itemIds)
        .execute();
}

async function getQueue(query = ''): Promise<IWorkflowQueue> {
    const res = await app.inject({ method: 'GET', url: `/api/workflow-queue${query}` });
    expect(res.statusCode).toBe(200);
    return res.json();
}

beforeEach(async () => {
    await truncateAll();
    await insertProject('p1', 'ATL');
    await insertProject('p2', 'OTH');
    if (!app) {
        app = await buildTestApp({ logger: false });
        await app.ready();
    }
});

afterAll(async () => {
    if (app) await app.close();
    await closeTestDb();
});

describe('GET /api/workflow-queue', () => {
    it('lists Tasks that share updated_at in id order, as dispatch picks them', async () => {
        await workflow('wf-dev', 'p1');
        for (const id of ['ATL-9', 'ATL-5', 'ATL-1']) {
            await insertItem({ id, type: 'task', project_id: 'p1', title: id, status: 'ready' });
        }
        await queueFor('wf-dev', 'ATL-9', 'ATL-5', 'ATL-1');
        await testDb.updateTable('items').set({ updated_at: '2026-01-01T00:00:00.000Z' as never }).where('id', 'in', ['ATL-9', 'ATL-5', 'ATL-1']).execute();
        const ids = (await getQueue()).workflows[0].queued.map((t) => t.id);
        expect(ids).toEqual(['ATL-1', 'ATL-5', 'ATL-9']);
    });

    it('lists queued Tasks urgent, high, normal, low, then oldest first', async () => {
        await workflow('wf-dev', 'p1');
        const rows = [['low', 'low'], ['normal', 'normal'], ['no priority', null], ['high', 'high'], ['urgent', 'urgent'], ['urgent2', 'urgent']] as const;
        for (const [i, [title, priority]] of rows.entries()) {
            await insertItem({ id: `ATL-${i + 1}`, type: 'task', project_id: 'p1', title, status: 'ready' });
            await testDb.updateTable('items').set({ priority: priority as never }).where('id', '=', `ATL-${i + 1}`).execute();
            await queueFor('wf-dev', `ATL-${i + 1}`);
        }
        const titles = (await getQueue()).workflows[0].queued.map((t) => t.title);
        expect(titles).toEqual(['urgent', 'urgent2', 'high', 'normal', 'no priority', 'low']);
    });

    it('groups live Task runs and queued Tasks under their workflow, in dispatch order', async () => {
        await workflow('wf-dev', 'p1');
        await insertItem({
            id: 'ATL-1',
            type: 'task',
            project_id: 'p1',
            title: 'Running one',
            status: 'in_progress',
        });
        await insertItem({
            id: 'ATL-2',
            type: 'task',
            project_id: 'p1',
            title: 'Parked one',
            status: 'waiting_for_info',
        });
        await insertItem({
            id: 'ATL-3',
            type: 'task',
            project_id: 'p1',
            title: 'Newer',
            status: 'ready',
        });
        await insertItem({
            id: 'ATL-4',
            type: 'task',
            project_id: 'p1',
            title: 'Older',
            status: 'ready',
        });
        await insertItem({
            id: 'ATL-5',
            type: 'sub_task',
            project_id: 'p1',
            parent_id: 'ATL-1',
            parent_type: 'task',
            status: 'in_progress',
        });
        await queueFor('wf-dev', 'ATL-1', 'ATL-2', 'ATL-3', 'ATL-4');
        // The updated_at trigger stamps every write; touching ATL-3 makes it the newer one.
        await testDb
            .updateTable('items')
            .set({ title: 'Newer' })
            .where('id', '=', 'ATL-3')
            .execute();
        await run('r-1', 'wf-dev', 'ATL-1', 'running', { current_node_id: 'subtasks' });
        await run('r-2', 'wf-dev', 'ATL-2', 'waiting_for_owner', { park_reason: 'Which API?' });
        // A sub-task's run lives inside its Task's run, never on the queue.
        await run('r-child', 'wf-dev', 'ATL-5', 'running', { parent_workflow_run_id: 'r-1' });
        await run('r-done', 'wf-dev', null, 'completed');

        const { workflows, unassigned } = await getQueue();
        expect(workflows).toHaveLength(1);
        const [entry] = workflows;
        expect(entry?.workflow).toMatchObject({ id: 'wf-dev', max_parallel_runs: 1 });
        expect(entry?.running.map((r) => [r.id, r.item_title, r.current_node_id])).toEqual([
            ['r-1', 'Running one', 'subtasks'],
        ]);
        expect(entry?.waiting.map((r) => [r.id, r.park_reason])).toEqual([['r-2', 'Which API?']]);
        expect(entry?.queued.map((t) => t.id)).toEqual(['ATL-4', 'ATL-3']);
        expect(entry?.queued[0]).toMatchObject({
            title: 'Older',
            workflow_id: 'wf-dev',
            status: 'ready',
        });
        expect(unassigned).toEqual([]);
    });

    // A Jira source with no workflow imports its Task as a DRAFT on purpose
    // (ADR 0016). That draft used to appear nowhere in the UI — the import
    // notification was its only trace — so it belongs in this list too. Dispatch
    // is unchanged: `oldestReadyItem` still only ever takes `ready`.
    it('lists paused workflows and Tasks no workflow will pick up, draft or ready', async () => {
        await workflow('wf-dev', 'p1');
        await testDb
            .updateTable('workflows')
            .set({ status: 'inactive' })
            .where('id', '=', 'wf-dev')
            .execute();
        await insertItem({
            id: 'ATL-1',
            type: 'task',
            project_id: 'p1',
            title: 'Loose',
            status: 'ready',
        });
        await insertItem({
            id: 'ATL-2',
            type: 'task',
            project_id: 'p1',
            title: 'Draft',
            status: 'draft',
        });

        const { workflows, unassigned } = await getQueue();
        expect(workflows.map((e) => [e.workflow.id, e.workflow.status])).toEqual([
            ['wf-dev', 'inactive'],
        ]);
        expect(unassigned.map((t) => t.id).sort()).toEqual(['ATL-1', 'ATL-2']);
    });

    it('never counts a draft as queued on a workflow', async () => {
        await workflow('wf-dev', 'p1');
        await insertItem({ id: 'ATL-1', type: 'task', project_id: 'p1', status: 'ready' });
        await insertItem({ id: 'ATL-2', type: 'task', project_id: 'p1', status: 'draft' });
        await queueFor('wf-dev', 'ATL-1', 'ATL-2');

        const { workflows, unassigned } = await getQueue();
        expect(workflows[0]?.queued.map((t) => t.id)).toEqual(['ATL-1']);
        expect(unassigned).toEqual([]);
    });

    it('skips sub-task workflows, and project-run workflows unless one of their runs is live', async () => {
        await workflow('wf-build', 'p1', 'sub_task');
        await workflow('wf-news', 'p1', 'none');
        await workflow('wf-idle', 'p1', 'none');
        await run('r-news', 'wf-news', null, 'running');

        const { workflows } = await getQueue();
        expect(workflows.map((e) => e.workflow.id)).toEqual(['wf-news']);
        expect(workflows[0]?.running.map((r) => r.id)).toEqual(['r-news']);
    });

    it('scopes workflows and Tasks to project_id', async () => {
        await workflow('wf-a', 'p1');
        await workflow('wf-b', 'p2');
        await insertItem({ id: 'ATL-1', type: 'task', project_id: 'p1', status: 'ready' });
        await insertItem({ id: 'OTH-1', type: 'task', project_id: 'p2', status: 'ready' });

        const scoped = await getQueue('?project_id=p2');
        expect(scoped.workflows.map((e) => e.workflow.id)).toEqual(['wf-b']);
        expect(scoped.unassigned.map((t) => t.id)).toEqual(['OTH-1']);
        expect((await getQueue()).unassigned.map((t) => t.id).sort()).toEqual(['ATL-1', 'OTH-1']);
    });
});

describe('GET /api/dashboard pipelines', () => {
    it('sends live runs in full but only counts the Tasks waiting behind them', async () => {
        await workflow('wf-dev', 'p1');
        await workflow('wf-quick', 'p1');
        await workflow('wf-build', 'p1', 'sub_task');
        await insertItem({
            id: 'ATL-1',
            type: 'task',
            project_id: 'p1',
            title: 'Running one',
            status: 'in_progress',
        });
        await insertItem({
            id: 'ATL-2',
            type: 'task',
            project_id: 'p1',
            title: 'Parked one',
            status: 'waiting_for_info',
        });
        await insertItem({ id: 'ATL-3', type: 'task', project_id: 'p1', status: 'ready' });
        await insertItem({ id: 'ATL-4', type: 'task', project_id: 'p1', status: 'ready' });
        await insertItem({ id: 'ATL-5', type: 'task', project_id: 'p1', status: 'draft' });
        await insertItem({ id: 'ATL-6', type: 'task', project_id: 'p1', status: 'ready' });
        await insertItem({ id: 'ATL-7', type: 'task', project_id: 'p1', status: 'draft' });
        await queueFor('wf-dev', 'ATL-1', 'ATL-3', 'ATL-4', 'ATL-5');
        await queueFor('wf-quick', 'ATL-2');
        await run('r-1', 'wf-dev', 'ATL-1', 'running', { current_node_id: 'coder' });
        await run('r-2', 'wf-quick', 'ATL-2', 'waiting_for_owner', { park_reason: 'Which API?' });
        await run('r-child', 'wf-dev', null, 'running', { parent_workflow_run_id: 'r-1' });

        const res = await app.inject({ method: 'GET', url: '/api/dashboard' });
        expect(res.statusCode).toBe(200);
        const { pipelines } = res.json();
        expect(
            pipelines.runs.map((r: { id: string; workflow_name: string; item_title: string }) => [
                r.id,
                r.workflow_name,
                r.item_title,
            ])
        ).toEqual([
            ['r-1', 'wf-dev', 'Running one'],
            ['r-2', 'wf-quick', 'Parked one'],
        ]);
        expect(pipelines.runs[0].graph_snapshot).toEqual({ nodes: [], edges: [] });
        // ATL-1 has a live run, ATL-5 is a draft: neither is queued.
        expect(pipelines.queued).toEqual([
            { workflow_id: 'wf-dev', workflow_name: 'wf-dev', count: 2 },
        ]);
        // ATL-6 (ready) and ATL-7 (draft) have no workflow.
        expect(pipelines.unassigned).toBe(2);
    });

    // In runner mode a queued Task only starts on its owner's runner.
    it('in runner mode, names the owners of queued Tasks who have no runner online', async () => {
        const prev = process.env['ATLAS_EXECUTION'];
        process.env['ATLAS_EXECUTION'] = 'runner';
        try {
            await workflow('wf-dev', 'p1');
            await insertItem({ id: 'ATL-1', type: 'task', project_id: 'p1', title: 'Ownerless', status: 'ready' });
            await queueFor('wf-dev', 'ATL-1');
            // A Task with no owner can only take a shared runner: it says so on the Task.
            expect(await getQueue()).toMatchObject({ owners_without_runner: [], task_wait_reasons: { 'ATL-1': 'no runner online' } });

            const { user } = await createTestUser({ org_role: 'member' });
            await testDb.insertInto('runners').values({ id: 'runner-off', user_id: user.id, name: 'laptop', token_hash: 'h-off' }).execute();
            await testDb.updateTable('items').set({ owner_user_id: user.id }).where('id', '=', 'ATL-1').execute();
            expect(await getQueue()).toMatchObject({ owners_without_runner: [user.id], runner_wait_reasons: { [user.id]: 'no runner online' } });

            // A second Task of the same owner is filed under the owner once, not again per Task.
            await insertItem({ id: 'ATL-2', type: 'task', project_id: 'p1', title: 'Second', status: 'ready' });
            await testDb.updateTable('items').set({ owner_user_id: user.id }).where('id', '=', 'ATL-2').execute();
            await queueFor('wf-dev', 'ATL-2');
            const q = await getQueue();
            expect(q.owners_without_runner).toEqual([user.id]);
            expect(q.task_wait_reasons).not.toHaveProperty('ATL-1');
            expect(q.task_wait_reasons).not.toHaveProperty('ATL-2');
        } finally {
            process.env['ATLAS_EXECUTION'] = prev;
        }
    });

    it('in runner mode, a free shared runner the project allows means no wait; one nobody labelled says so', async () => {
        const prev = process.env['ATLAS_EXECUTION'];
        process.env['ATLAS_EXECUTION'] = 'runner';
        try {
            await workflow('wf-dev', 'p1');
            const { user } = await createTestUser({ org_role: 'member' });
            await insertItem({ id: 'ATL-1', type: 'task', project_id: 'p1', title: 'Owned', status: 'ready' });
            await insertItem({ id: 'ATL-2', type: 'task', project_id: 'p1', title: 'Ownerless', status: 'ready' });
            await testDb.updateTable('items').set({ owner_user_id: user.id }).where('id', '=', 'ATL-1').execute();
            await queueFor('wf-dev', 'ATL-1', 'ATL-2');
            await connectFake(await makeSharedRunner('build-01', ['linux']));
            await testDb.updateTable('projects').set({ shared_runners: true }).where('id', '=', 'p1').execute();

            const free = await getQueue();
            expect(free.owners_without_runner).toEqual([]);
            expect(free.task_wait_reasons).toEqual({});

            await testDb.updateTable('workflows').set({ runner_labels: ['gpu'] }).where('id', '=', 'wf-dev').execute();
            expect(await getQueue()).toMatchObject({
                owners_without_runner: [user.id],
                runner_wait_reasons: { [user.id]: 'no runner labelled gpu' },
                task_wait_reasons: { 'ATL-2': 'no runner labelled gpu' },
            });
        } finally {
            resetRunnerGateway();
            process.env['ATLAS_EXECUTION'] = prev;
        }
    });

    it('in runner mode, judges each project on its own: shared runners serve only the one that allows them', async () => {
        const prev = process.env['ATLAS_EXECUTION'];
        process.env['ATLAS_EXECUTION'] = 'runner';
        try {
            await workflow('wf-p1', 'p1');
            await workflow('wf-p2', 'p2');
            const { user } = await createTestUser({ org_role: 'member' });
            await insertItem({ id: 'ATL-1', type: 'task', project_id: 'p1', title: 'Allowed', status: 'ready' });
            await insertItem({ id: 'OTH-1', type: 'task', project_id: 'p2', title: 'Not allowed', status: 'ready' });
            await testDb.updateTable('items').set({ owner_user_id: user.id }).where('id', '=', 'ATL-1').execute();
            await queueFor('wf-p1', 'ATL-1');
            await queueFor('wf-p2', 'OTH-1');
            await connectFake(await makeSharedRunner());
            await testDb.updateTable('projects').set({ shared_runners: true }).where('id', '=', 'p1').execute();

            // The owner's p1 Task can start; only the ownerless p2 Task waits.
            const q = await getQueue();
            expect(q.owners_without_runner).toEqual([]);
            expect(q.task_wait_reasons).toEqual({ 'OTH-1': 'no runner online' });

            await testDb.updateTable('items').set({ owner_user_id: user.id }).where('id', '=', 'OTH-1').execute();
            expect(await getQueue()).toMatchObject({ owners_without_runner: [user.id], runner_wait_reasons: { [user.id]: 'no runner online' } });
            expect((await getQueue('?project_id=p1')).owners_without_runner).toEqual([]);
        } finally {
            resetRunnerGateway();
            process.env['ATLAS_EXECUTION'] = prev;
        }
    });

    it('in runner mode, says why an online runner cannot take the Task: busy, or missing a CLI', async () => {
        const prev = process.env['ATLAS_EXECUTION'];
        process.env['ATLAS_EXECUTION'] = 'runner';
        try {
            await insertAgent({ id: 'ag-copilot', cli: 'copilot', model: 'gpt-5.4' });
            await workflow('wf-dev', 'p1');
            await testDb
                .updateTable('workflows')
                .set({ graph: JSON.stringify({ nodes: [{ id: 'n1', type: 'agent', agent_id: 'ag-copilot', position: { x: 0, y: 0 } }], edges: [] }) })
                .where('id', '=', 'wf-dev')
                .execute();
            const { user } = await createTestUser({ org_role: 'member' });
            await insertItem({ id: 'ATL-1', type: 'task', project_id: 'p1', title: 'Queued', status: 'ready' });
            await testDb.updateTable('items').set({ owner_user_id: user.id, workflow_id: 'wf-dev' }).where('id', '=', 'ATL-1').execute();

            const runner = await makeRunner('laptop', user.id);
            await connectFake(runner, { capabilities: { ...SIMULATED_CAPS, simulated: false, claude: true } });
            expect(await getQueue()).toMatchObject({ owners_without_runner: [user.id], runner_wait_reasons: { [user.id]: 'missing CLI copilot' } });

            resetRunnerGateway();
            await connectFake(runner);
            await testDb.updateTable('runners').set({ max_parallel_jobs: 1 }).where('id', '=', runner.id).execute();
            await run('r-busy', 'wf-dev', null, 'running', { runner_id: runner.id });
            expect(await getQueue()).toMatchObject({ owners_without_runner: [user.id], runner_wait_reasons: { [user.id]: 'all runners busy (max_parallel_jobs)' } });
        } finally {
            resetRunnerGateway();
            process.env['ATLAS_EXECUTION'] = prev;
        }
    });

    it('in runner mode, a CLI login a Task needs for its repo is that Task\'s wait, not its owner\'s', async () => {
        const prev = process.env['ATLAS_EXECUTION'];
        process.env['ATLAS_EXECUTION'] = 'runner';
        try {
            await workflow('wf-dev', 'p1');
            await testDb.updateTable('workflows').set({ raises_pr: true, push_code: true }).where('id', '=', 'wf-dev').execute();
            await insertProjectRepo('p1', { id: 'repo-gl', git_url: 'https://gitlab.com/acme/api.git' });
            const { user } = await createTestUser({ org_role: 'member' });
            await insertItem({ id: 'ATL-1', type: 'task', project_id: 'p1', title: 'On GitLab', status: 'ready', repo_ids: ['repo-gl'] });
            await insertItem({ id: 'ATL-2', type: 'task', project_id: 'p1', title: 'On GitHub', status: 'ready' });
            await testDb.updateTable('items').set({ owner_user_id: user.id }).where('id', 'in', ['ATL-1', 'ATL-2']).execute();
            await queueFor('wf-dev', 'ATL-1', 'ATL-2');
            const runner = await makeRunner('laptop', user.id);
            await connectFake(runner, { capabilities: { ...SIMULATED_CAPS, simulated: false, gh: true, logged_in: { gh: true, glab: null } } });

            const q = await getQueue();
            expect(q.task_wait_reasons).toEqual({ 'ATL-1': 'GitLab CLI not logged in' });
            // The owner's GitHub Task can start: the owner is not marked as waiting.
            expect(q.owners_without_runner).toEqual([]);
            expect(q.runner_wait_reasons).toEqual({});
        } finally {
            resetRunnerGateway();
            process.env['ATLAS_EXECUTION'] = prev;
        }
    });

    it('is empty with nothing set up', async () => {
        const res = await app.inject({ method: 'GET', url: '/api/dashboard' });
        expect(res.json().pipelines).toEqual({ runs: [], queued: [], unassigned: 0 });
    });
});

describe('GET /api/workflow-queue task_wait_reasons', () => {
    async function queued(...ids: string[]) {
        await workflow('wf-dev', 'p1');
        for (const id of ids) await insertItem({ id, type: 'task', project_id: 'p1', title: id, status: 'ready' });
        await queueFor('wf-dev', ...ids);
    }
    const dependsOn = (from_id: string, to_id: string) =>
        testDb.insertInto('item_links').values({ from_id, to_id, relation_type: 'depends_on' }).execute();
    const reasons = async () => (await getQueue()).task_wait_reasons ?? {};

    it('a) names the unmet dependency', async () => {
        await insertItem({ id: 'ATL-1', type: 'task', project_id: 'p1', title: 'A', status: 'in_progress' });
        await queued('ATL-2', 'ATL-3');
        await insertItem({ id: 'ATL-10', type: 'task', project_id: 'p1', title: 'A2', status: 'in_progress' });
        await insertItem({ id: 'ATL-9', type: 'task', project_id: 'p1', title: 'A3', status: 'ready' });
        await dependsOn('ATL-2', 'ATL-1');
        await dependsOn('ATL-3', 'ATL-10');
        await dependsOn('ATL-3', 'ATL-9');
        expect(await reasons()).toEqual({
            'ATL-2': 'Waiting for ATL-1 to be done',
            'ATL-3': 'Waiting for ATL-9 and 1 more to be done',
        });
    });

    it('b) names the Task holding the repo', async () => {
        await insertItem({ id: 'ATL-1', type: 'task', project_id: 'p1', title: 'A', status: 'in_progress' });
        await queued('ATL-2');
        await run('r1', 'wf-dev', 'ATL-1', 'running');
        expect(await reasons()).toEqual({ 'ATL-2': 'Waiting for ATL-1 to finish in the same repo' });
    });

    it('c) over budget wins over the other two', async () => {
        await insertItem({ id: 'ATL-1', type: 'task', project_id: 'p1', title: 'A', status: 'in_progress' });
        await queued('ATL-2');
        await run('r1', 'wf-dev', 'ATL-1', 'running');
        await dependsOn('ATL-2', 'ATL-1');
        await testDb.insertInto('budgets').values({ scope: 'project', project_id: 'p1', user_id: null, monthly_usd: 5 }).execute();
        await insertAgent({ id: 'agent-coder' });
        await testDb
            .insertInto('agent_runs')
            .values({ id: 'spent', agent_id: 'agent-coder', project_id: 'p1', status: 'completed', total_cost_usd: 6, completed_at: new Date().toISOString() })
            .execute();
        // Every Queue viewer sees it, so it names the budget but not the spend.
        expect((await reasons())['ATL-2']).toMatch(/^Over budget: project .*'s monthly budget is used up$/);
    });

    it('d) a Task that is only waiting its turn has no entry', async () => {
        await insertItem({ id: 'ATL-1', type: 'task', project_id: 'p1', title: 'A', status: 'in_progress' });
        await queued('ATL-2');
        await insertItem({ id: 'OTH-1', type: 'task', project_id: 'p2', title: 'C', status: 'ready' });
        await workflow('wf-oth', 'p2');
        await queueFor('wf-oth', 'OTH-1');
        await run('r1', 'wf-dev', 'ATL-1', 'running');
        expect(await reasons()).not.toHaveProperty('OTH-1');
    });

    it('e) two queued Tasks in one free repo: neither has a reason', async () => {
        await queued('ATL-1', 'ATL-2');
        expect(await reasons()).toEqual({});
    });

    it('f) a dependency that is done gives no reason', async () => {
        await insertItem({ id: 'ATL-1', type: 'task', project_id: 'p1', title: 'A', status: 'done' });
        await queued('ATL-2');
        await dependsOn('ATL-2', 'ATL-1');
        expect(await reasons()).toEqual({});
    });

    it('g) an eval Task neither holds a repo nor waits for one', async () => {
        await insertItem({ id: 'ATL-1', type: 'task', project_id: 'p1', title: 'A', status: 'in_progress' });
        await queued('ATL-2', 'ATL-3');
        await testDb.updateTable('items').set({ is_test: true }).where('id', 'in', ['ATL-1', 'ATL-2']).execute();
        await run('r1', 'wf-dev', 'ATL-1', 'running');
        expect(await reasons()).toEqual({});
    });

    it('i) names the repo and its limit when a queued Task waits for a slot', async () => {
        await testDb.updateTable('project_repos').set({ name: 'core', max_concurrent_tasks: 2 }).where('id', '=', 'p1').execute();
        await insertItem({ id: 'ATL-1', type: 'task', project_id: 'p1', title: 'A', status: 'in_progress' });
        await insertItem({ id: 'ATL-3', type: 'task', project_id: 'p1', title: 'B', status: 'in_progress' });
        await queued('ATL-2');
        await run('r1', 'wf-dev', 'ATL-1', 'running');
        await run('r3', 'wf-dev', 'ATL-3', 'waiting_for_owner');
        expect(await reasons()).toEqual({ 'ATL-2': 'Waiting for core: 2 Tasks are already running there.' });
    });

    it('j) one free slot of two: no reason', async () => {
        await testDb.updateTable('project_repos').set({ max_concurrent_tasks: 2 }).where('id', '=', 'p1').execute();
        await insertItem({ id: 'ATL-1', type: 'task', project_id: 'p1', title: 'A', status: 'in_progress' });
        await queued('ATL-2');
        await run('r1', 'wf-dev', 'ATL-1', 'running');
        expect(await reasons()).toEqual({});
    });

    it('h) an eval Task queued behind a real Task in its repo has no reason', async () => {
        await insertItem({ id: 'ATL-1', type: 'task', project_id: 'p1', title: 'A', status: 'in_progress' });
        await queued('ATL-2');
        await testDb.updateTable('items').set({ is_test: true }).where('id', '=', 'ATL-2').execute();
        await run('r1', 'wf-dev', 'ATL-1', 'running');
        expect(await reasons()).toEqual({});
    });
});

// Wave 11 (ADR 0049): a fix per wait reason, per viewer. F16: the owner's runner name, command and
// link only for the owner and org admins (reviews M3, M6); F17: no /admin link for anyone else.
describe('GET /api/workflow-queue wait hints', () => {
    let ann: { id: string; cookie: string };
    let bob: { id: string; cookie: string };
    const prev = process.env['ATLAS_EXECUTION'];
    const as = async (cookie?: string): Promise<IWorkflowQueue> => {
        const res = await app.inject({ method: 'GET', url: '/api/workflow-queue', ...(cookie ? { headers: { cookie } } : {}) });
        expect(res.statusCode).toBe(200);
        return res.json();
    };
    const owned = async (id: string, owner: string | null) => {
        await insertItem({ id, type: 'task', project_id: 'p1', title: id, status: 'ready' });
        await testDb.updateTable('items').set({ owner_user_id: owner }).where('id', '=', id).execute();
        await queueFor('wf-dev', id);
    };

    beforeEach(async () => {
        process.env['ATLAS_EXECUTION'] = 'runner';
        resetRunnerGateway();
        const a = await createTestUser({ display_name: 'Ann' });
        const b = await createTestUser({ display_name: 'Bob' });
        ann = { id: a.user.id, cookie: a.cookie };
        bob = { id: b.user.id, cookie: b.cookie };
        await addMember('p1', ann.id, 'member');
        // A project admin who is not an org admin: sees Ann's Tasks (ADR 0058) and reads the non-owner copy.
        await addMember('p1', bob.id, 'admin');
        await workflow('wf-dev', 'p1');
    });
    afterEach(() => {
        process.env['ATLAS_EXECUTION'] = prev;
        resetRunnerGateway();
    });

    it("an offline runner: the owner and an admin get the start command; another member waits for the owner's runner (F16)", async () => {
        await owned('ATL-1', ann.id);
        await testDb.insertInto('runners').values({ id: 'runner-off', user_id: ann.id, name: 'laptop', token_hash: 'h-off', last_seen_at: new Date(Date.now() - 3 * 3_600_000).toISOString() }).execute();
        const full = { kind: 'runner_offline', message: 'Runner laptop is offline (last seen 3 h ago)', fix: 'Start it on its machine.', command: 'atlas-runner run --name laptop', link: { label: 'My runners', href: '/runners' } };
        expect((await as(ann.cookie)).runner_wait_hints).toEqual({ [ann.id]: full });
        expect((await as()).runner_wait_hints).toEqual({ [ann.id]: full });
        expect((await as(bob.cookie)).runner_wait_hints).toEqual({ [ann.id]: { kind: 'runner_offline', message: "Waiting for Ann's runner", fix: 'They need to start it.', command: null, link: null } });
    });

    it('an ownerless Task with no shared runner: an admin reads the runner hint, a member the shared copy', async () => {
        await owned('ATL-1', null);
        expect((await as()).task_wait_hints).toEqual({ 'ATL-1': expect.objectContaining({ kind: 'runner_none' }) });
        expect((await as(bob.cookie)).task_wait_hints).toEqual({ 'ATL-1': { kind: 'runner_none', message: 'No shared runner is set up', fix: 'An org admin needs to add one.', command: null, link: null } });
    });

    it("missing tool (M6): filed under the Task; the owner reads their runner, another member the owner's runner has no java", async () => {
        await testDb.updateTable('projects').set({ required_tools: ['java'] }).where('id', '=', 'p1').execute();
        await owned('ATL-1', ann.id);
        await connectFake(await makeRunner('laptop', ann.id));
        const mine = await as(ann.cookie);
        expect(mine.runner_wait_hints).toEqual({});
        expect(mine.task_wait_reasons).toEqual({ 'ATL-1': 'missing tool java' });
        expect(mine.task_wait_hints?.['ATL-1']).toMatchObject({ kind: 'tool_missing', message: 'Runner laptop has no java' });
        expect((await as(bob.cookie)).task_wait_hints).toEqual({
            'ATL-1': { kind: 'tool_missing', message: "Ann's runner has no java", fix: "They need to install it on that machine or put it on PATH in the runner's env file.", command: null, link: null },
        });
    });

    it('missing tool on an ownerless Task: an admin reads "Shared runners have no java", a member "A shared runner has no java"', async () => {
        await testDb.updateTable('projects').set({ required_tools: ['java'], shared_runners: true }).where('id', '=', 'p1').execute();
        await owned('ATL-1', null);
        await connectFake(await makeSharedRunner('build-01'));
        expect((await as()).task_wait_hints?.['ATL-1']).toMatchObject({ kind: 'tool_missing', message: 'Shared runners have no java', link: { href: '/admin/runners' } });
        expect((await as(bob.cookie)).task_wait_hints?.['ATL-1']).toEqual({
            kind: 'tool_missing',
            message: 'A shared runner has no java',
            fix: "An org admin needs to install it on that machine or put it on PATH in the runner's env file.",
            command: null,
            link: null,
        });
    });

    it('over budget: the Budgets link for an admin; admin names and no link for a member', async () => {
        await owned('ATL-1', ann.id);
        await connectFake(await makeRunner('laptop', ann.id));
        await createTestUser({ org_role: 'admin', display_name: 'Zoe' });
        await testDb.insertInto('budgets').values({ scope: 'project', project_id: 'p1', user_id: null, monthly_usd: 5 }).execute();
        await insertAgent({ id: 'agent-coder' });
        await testDb.insertInto('agent_runs').values({ id: 'spent', agent_id: 'agent-coder', project_id: 'p1', status: 'completed', total_cost_usd: 6, completed_at: new Date().toISOString() }).execute();
        expect((await as()).task_wait_hints?.['ATL-1']).toMatchObject({ kind: 'budget_blocked', link: { label: 'Budgets', href: '/admin/budgets' } });
        const member = (await as(bob.cookie)).task_wait_hints?.['ATL-1'];
        expect(member).toMatchObject({ kind: 'budget_blocked', link: null });
        expect(member?.fix).toMatch(/^Ask an org admin \(.*Zoe.*\) to raise it, or wait for next month\.$/);
    });

    it('a busy repo or a dependency has no hint; get() without a viewer has no hint maps', async () => {
        await connectFake(await makeRunner('laptop', ann.id));
        await insertItem({ id: 'ATL-0', type: 'task', project_id: 'p1', title: 'dep', status: 'in_progress' });
        await owned('ATL-1', ann.id);
        await testDb.insertInto('item_links').values({ from_id: 'ATL-1', to_id: 'ATL-0', relation_type: 'depends_on' }).execute();
        const q = await as(ann.cookie);
        expect(q.task_wait_reasons).toEqual({ 'ATL-1': 'Waiting for ATL-0 to be done' });
        expect(q.task_wait_hints).toEqual({});
        const { workflowQueueService } = await import('../services/workflow-queue.js');
        const bare = await workflowQueueService.get();
        expect(bare).not.toHaveProperty('runner_wait_hints');
        expect(bare).not.toHaveProperty('task_wait_hints');
    });
});

// F16/F17 on the Queue's live runs and the dashboard (reviews M2, M3).
describe('park hints on live runs, per viewer', () => {
    const runnerHint = { kind: 'cli_not_logged_in', message: 'Runner laptop: Claude Code is not logged in', fix: 'Log in.', command: 'claude auth login', link: { label: 'Open laptop', href: '/runners/r1' } };
    const credHint = { kind: 'credential_rejected', message: 'GitHub rejected credential "bot"', fix: 'Renew it.', command: null, link: { label: 'Service credentials', href: '/admin/credentials' } };
    let ann: { id: string; cookie: string };
    let bob: { id: string; cookie: string };

    beforeEach(async () => {
        const a = await createTestUser({ display_name: 'Ann' });
        const b = await createTestUser({ display_name: 'Bob' });
        ann = { id: a.user.id, cookie: a.cookie };
        bob = { id: b.user.id, cookie: b.cookie };
        await addMember('p1', ann.id, 'member');
        // A project admin who is not an org admin: sees Ann's Tasks (ADR 0058) and reads the non-owner copy.
        await addMember('p1', bob.id, 'admin');
        await workflow('wf-dev', 'p1');
        await insertItem({ id: 'ATL-1', type: 'task', project_id: 'p1', title: 'Parked', status: 'waiting_for_info' });
        await insertItem({ id: 'ATL-2', type: 'task', project_id: 'p1', title: 'Parked 2', status: 'waiting_for_info' });
        await testDb.updateTable('items').set({ owner_user_id: ann.id }).where('id', 'in', ['ATL-1', 'ATL-2']).execute();
        await queueFor('wf-dev', 'ATL-1', 'ATL-2');
        await run('r-1', 'wf-dev', 'ATL-1', 'waiting_for_owner', { park_reason: 'Not logged in', park_hint: JSON.stringify(runnerHint) });
        await run('r-2', 'wf-dev', 'ATL-2', 'waiting_for_owner', { park_reason: 'Bad credentials', park_hint: JSON.stringify(credHint) });
    });

    const hints = (runs: Array<{ id: string; park_hint: unknown }>) => Object.fromEntries(runs.map((r) => [r.id, r.park_hint]));
    const queueRuns = async (cookie?: string) => hints(((await app.inject({ method: 'GET', url: '/api/workflow-queue', ...(cookie ? { headers: { cookie } } : {}) })).json() as IWorkflowQueue).workflows[0]!.waiting);
    const dashRuns = async (cookie?: string) => hints((await app.inject({ method: 'GET', url: '/api/dashboard', ...(cookie ? { headers: { cookie } } : {}) })).json().pipelines.runs);

    it('an org admin sees both hints in full on the Queue and the dashboard', async () => {
        for (const read of [queueRuns, dashRuns]) expect(await read()).toEqual({ 'r-1': runnerHint, 'r-2': credHint });
    });

    it('the Task owner keeps the runner hint but not the /admin link', async () => {
        for (const read of [queueRuns, dashRuns]) expect(await read(ann.cookie)).toEqual({ 'r-1': runnerHint, 'r-2': { ...credHint, link: null } });
    });

    it('another member gets no runner name, no /runners link, no command and no /admin link', async () => {
        for (const read of [queueRuns, dashRuns]) {
            expect(await read(bob.cookie)).toEqual({
                'r-1': { kind: 'cli_not_logged_in', message: "Ann's runner: Claude Code is not logged in", fix: 'They need to log in on that machine.', command: null, link: null },
                'r-2': { ...credHint, link: null },
            });
        }
    });
});
