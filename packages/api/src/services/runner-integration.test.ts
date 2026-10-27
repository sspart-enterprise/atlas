// Spec §12 runner integration: a real `atlas-runner` started in-process,
// connected to the test server over loopback WebSocket, with
// ATLAS_AI_ENABLED off (simulated agent steps). Nothing in the engine, the
// gateway or the runner is mocked.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { IRunnerCapabilities } from '@atlas/shared';
import { configureRunner, startRunner, type IRunnerHandle } from '@atlas/runner';
import { buildApp } from '../server.js';
import { createTestUser, TEST_ORIGIN } from '../../tests/_auth.js';
import { closeTestDb, testDb, truncateAll } from '../../tests/_pg-db.js';
import { insertAgent, insertItem } from '../../tests/_items.js';
import { ensureTestProject } from './test-project.js';
import { workflowsService } from './workflows.js';
import { kickWorkflowDispatch } from './workflow-engine.js';
import { resetRunnerGateway, runnerTimings } from './runner-rpc.js';
import { resetDeviceCodes } from './runners.js';

const scratch = mkdtempSync(join(tmpdir(), 'atlas-runner-int-'));
const SIMULATED: IRunnerCapabilities = {
    claude: false,
    copilot: false,
    ollama: false,
    gh: false,
    git: true,
    versions: {},
    logged_in: { gh: null },
    simulated: true,
};
const saved = { ...runnerTimings };
const savedEnv = { ...process.env };

let app: FastifyInstance;
let url = '';
const runners: IRunnerHandle[] = [];

async function until<T>(what: string, fn: () => Promise<T | null | undefined | false>, timeoutMs = 60_000): Promise<T> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
        const v = await fn();
        if (v) return v;
        if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
        await new Promise((r) => setTimeout(r, 50));
    }
}

/** The device-code flow, end to end: configure prints a code, the user approves it, the runner gets its token. */
async function registerRunner(cookie: string, name: string): Promise<{ token: string; runnerId: string }> {
    let code = '';
    const configured = configureRunner({
        url,
        name,
        workspace: join(scratch, name),
        intervalMs: 50,
        log: (line) => {
            const m = /enter code\s+(\S+)/.exec(line);
            if (m?.[1]) code = m[1];
        },
    });
    await until('the device code', async () => code);
    const approve = await app.inject({ method: 'POST', url: '/api/runners/approve', headers: { cookie, origin: TEST_ORIGIN }, payload: { user_code: code, approve: true } });
    expect(approve.statusCode).toBe(200);
    const config = await configured;
    return { token: config.token, runnerId: config.runner_id };
}

async function launch(token: string, name: string): Promise<IRunnerHandle> {
    const handle = await startRunner({
        url,
        token,
        name,
        workspace: join(scratch, name),
        stateDir: join(scratch, `${name}-state`),
        proxyPort: 0,
        aiEnabled: false,
        capabilities: SIMULATED,
        heartbeatMs: 200,
        log: () => undefined,
    });
    runners.push(handle);
    await handle.ready;
    return handle;
}

async function deliveryWorkflow(projectId: string): Promise<string> {
    for (const id of workflowsService.templateAgentIds('delivery')) await insertAgent({ id, status: 'active' });
    const wf = await workflowsService.createFromTemplate('delivery', projectId);
    // The template ships its Script steps empty; a run parks until the Owner types them.
    const graph = {
        ...wf.graph,
        nodes: wf.graph.nodes.map((n) => (n.type === 'script' ? { ...n, command: n.id === 'check-tests' ? 'node --test' : 'node -e "process.exit(0)"' } : n)),
    };
    // No GitHub in tests: deliver by pushing the branch to the sample repo, no PR.
    await testDb
        .updateTable('workflows')
        .set({ graph: JSON.stringify(graph), raises_pr: false, push_code: true, status: 'active', trigger: 'item_ready' })
        .where('id', '=', wf.id)
        .execute();
    return wf.id;
}

async function queueTask(projectId: string, workflowId: string, ownerId: string): Promise<string> {
    const repo = await testDb.selectFrom('project_repos').select('id').where('project_id', '=', projectId).executeTakeFirstOrThrow();
    const id = await insertItem({ type: 'task', project_id: projectId, title: 'Runner task', status: 'ready', repo_ids: [repo.id] });
    await testDb.updateTable('items').set({ owner_user_id: ownerId, workflow_id: workflowId }).where('id', '=', id).execute();
    return id;
}

async function runOf(itemId: string) {
    return testDb.selectFrom('workflow_runs').selectAll().where('item_id', '=', itemId).where('parent_workflow_run_id', 'is', null).executeTakeFirst();
}

beforeAll(async () => {
    process.env['ATLAS_EXECUTION'] = 'runner';
    process.env['ATLAS_AI_ENABLED'] = 'false';
    process.env['ATLAS_WORKSPACE_PATH'] = join(scratch, 'server-workspace');
    process.env['GIT_AUTHOR_NAME'] = 'Runner Test';
    process.env['GIT_AUTHOR_EMAIL'] = 'runner@test';
    process.env['GIT_COMMITTER_NAME'] = 'Runner Test';
    process.env['GIT_COMMITTER_EMAIL'] = 'runner@test';
    app = await buildApp({ logger: false });
    await app.listen({ port: 0, host: '127.0.0.1' });
    url = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
});

beforeEach(async () => {
    await truncateAll();
    process.env['ATLAS_RUNNER_SIM_STEP_MS'] = '10';
});

afterEach(async () => {
    for (const r of runners.splice(0)) await r.kill();
    resetRunnerGateway();
    resetDeviceCodes();
    Object.assign(runnerTimings, saved);
});

afterAll(async () => {
    await app.close();
    for (const k of ['ATLAS_EXECUTION', 'ATLAS_AI_ENABLED', 'ATLAS_WORKSPACE_PATH', 'ATLAS_RUNNER_SIM_STEP_MS', 'GIT_AUTHOR_NAME', 'GIT_AUTHOR_EMAIL', 'GIT_COMMITTER_NAME', 'GIT_COMMITTER_EMAIL']) {
        if (savedEnv[k] === undefined) delete process.env[k];
        else process.env[k] = savedEnv[k];
    }
    await closeTestDb();
    rmSync(scratch, { recursive: true, force: true });
});

describe('runner integration (spec §12)', () => {
    it('runs a full Delivery Task on the owner’s runner against the sample repo and reaches End', async () => {
        const { user, cookie } = await createTestUser({ org_role: 'admin' });
        const { token, runnerId } = await registerRunner(cookie, 'laptop');
        await launch(token, 'laptop');
        const projectId = await ensureTestProject();
        const workflowId = await deliveryWorkflow(projectId);
        const itemId = await queueTask(projectId, workflowId, user.id);

        await kickWorkflowDispatch('test');
        const run = await until('the run to finish', async () => {
            const r = await runOf(itemId);
            return r && r.status !== 'running' ? r : null;
        }, 120_000);
        const parked = await testDb.selectFrom('workflow_runs').select(['status', 'park_reason']).where('id', '=', run.id).executeTakeFirst();
        expect(parked).toEqual({ status: 'completed', park_reason: null });
        expect(run.runner_id).toBe(runnerId);
        expect(run.current_node_id).toBe('end');

        const jobs = await testDb.selectFrom('runner_jobs').select(['type', 'status', 'payload_redacted']).where('workflow_run_id', '=', run.id).execute();
        expect(new Set(jobs.map((j) => j.type))).toEqual(new Set(['checkout.prepare', 'agent.run', 'command.run', 'git.op']));
        expect(jobs.every((j) => j.status === 'done')).toBe(true);
        // Spec §7.6: secrets, run tokens and staged files never reach the job log.
        for (const j of jobs) expect(Object.keys(j.payload_redacted)).not.toEqual(expect.arrayContaining(['run_token']));

        const steps = await testDb.selectFrom('agent_runs').select(['status', 'runner_id', 'outcome_kind']).where('workflow_run_id', '=', run.id).execute();
        expect(steps.length).toBeGreaterThanOrEqual(5);
        expect(steps.every((s) => s.status === 'completed' && s.runner_id === runnerId && s.outcome_kind === 'done')).toBe(true);
        const gates = await testDb.selectFrom('run_gate_results').select(['node_id', 'verdict']).where('workflow_run_id', '=', run.id).execute();
        expect(gates.map((g) => g.verdict)).toEqual(['pass', 'pass', 'pass']);
        expect(await testDb.selectFrom('runner_checkouts').select('runner_id').where('runner_id', '=', runnerId).execute()).toHaveLength(1);

        // End pushed the Task branch to the repo's origin from the runner's own clone.
        const repo = await testDb.selectFrom('project_repos').select('git_path').where('project_id', '=', projectId).executeTakeFirstOrThrow();
        expect(execFileSync('git', ['-C', repo.git_path, 'branch', '--list', `atlas/wf/${itemId}`], { encoding: 'utf8' })).toContain(itemId);
        const item = await testDb.selectFrom('items').select('status').where('id', '=', itemId).executeTakeFirstOrThrow();
        expect(item.status).toBe('done');
    }, 180_000);

    it('dispatches a Task only to its owner’s runner', async () => {
        const a = await createTestUser({ org_role: 'admin' });
        const b = await createTestUser({ org_role: 'member' });
        const ra = await registerRunner(a.cookie, 'a-laptop');
        await launch(ra.token, 'a-laptop');
        const projectId = await ensureTestProject();
        await testDb.insertInto('project_members').values({ project_id: projectId, user_id: b.user.id, role: 'member' }).execute();
        const workflowId = await deliveryWorkflow(projectId);
        const itemId = await queueTask(projectId, workflowId, b.user.id);

        await kickWorkflowDispatch('test');
        // Only A's runner is online: B's Task waits.
        expect(await runOf(itemId)).toBeUndefined();
        expect((await testDb.selectFrom('items').select('status').where('id', '=', itemId).executeTakeFirstOrThrow()).status).toBe('ready');
        // The Queue says whose runner it waits for.
        const queue = await app.inject({ method: 'GET', url: '/api/workflow-queue', headers: { cookie: a.cookie } });
        expect(queue.json().owners_without_runner).toEqual([b.user.id]);
        // A manual start says so too, instead of running on someone else's machine.
        const manual = await app.inject({ method: 'POST', url: `/api/workflows/${workflowId}/runs`, headers: { cookie: a.cookie, origin: TEST_ORIGIN }, payload: { item_id: itemId } });
        expect(manual.statusCode).toBe(409);
        expect(manual.json().error).toMatch(/No runner online for/);

        const rb = await registerRunner(b.cookie, 'b-laptop');
        await launch(rb.token, 'b-laptop');
        await kickWorkflowDispatch('test');
        const run = await until('B’s run', () => runOf(itemId));
        expect(run.runner_id).toBe(rb.runnerId);
    }, 180_000);

    it('parks the run runner_offline when the runner dies mid-step and does not come back', async () => {
        Object.assign(runnerTimings, { graceMs: 800, sweepMs: 100 });
        process.env['ATLAS_RUNNER_SIM_STEP_MS'] = '1000';
        const { user, cookie } = await createTestUser({ org_role: 'admin' });
        const { token } = await registerRunner(cookie, 'laptop');
        const handle = await launch(token, 'laptop');
        const projectId = await ensureTestProject();
        const itemId = await queueTask(projectId, await deliveryWorkflow(projectId), user.id);

        await kickWorkflowDispatch('test');
        await until('an agent step on the runner', async () => handle.liveJobs().length > 0 && (await testDb.selectFrom('agent_runs').select('id').where('status', '=', 'in_progress').executeTakeFirst()));
        await handle.kill();

        const run = await until('the park', async () => {
            const r = await runOf(itemId);
            return r?.status === 'waiting_for_owner' ? r : null;
        });
        const events = await testDb.selectFrom('workflow_run_events').select(['kind', 'park_kind']).where('workflow_run_id', '=', run.id).execute();
        expect(events).toContainEqual({ kind: 'parked', park_kind: 'runner_offline' });
        const lost = await testDb.selectFrom('runner_jobs').select('status').where('workflow_run_id', '=', run.id).where('type', '=', 'agent.run').executeTakeFirstOrThrow();
        expect(lost.status).toBe('lost');
        expect((await testDb.selectFrom('runners').select('status').executeTakeFirstOrThrow()).status).toBe('offline');
        // Spec §7.5: the run resumes only on its pinned runner.
        const resume = await app.inject({ method: 'POST', url: `/api/workflow-runs/${run.id}/resume`, headers: { cookie, origin: TEST_ORIGIN } });
        expect(resume.statusCode).toBe(409);
        expect(resume.json().error).toMatch(/Waiting for runner laptop/);
    }, 180_000);

    it('reattaches a step when the runner reconnects within the grace period', async () => {
        Object.assign(runnerTimings, { graceMs: 30_000 });
        process.env['ATLAS_RUNNER_SIM_STEP_MS'] = '300';
        const { user, cookie } = await createTestUser({ org_role: 'admin' });
        const { token } = await registerRunner(cookie, 'laptop');
        const handle = await launch(token, 'laptop');
        const projectId = await ensureTestProject();
        const itemId = await queueTask(projectId, await deliveryWorkflow(projectId), user.id);

        await kickWorkflowDispatch('test');
        const step = await until('an agent step on the runner', async () => handle.liveJobs().length > 0 && (await testDb.selectFrom('agent_runs').select('id').where('status', '=', 'in_progress').executeTakeFirst()));
        handle.disconnect(500);
        await until('the runner to show offline', async () => (await testDb.selectFrom('runners').select('status').executeTakeFirstOrThrow()).status === 'offline');

        const run = await until('the run to finish', async () => {
            const r = await runOf(itemId);
            return r && r.status !== 'running' ? r : null;
        }, 120_000);
        expect(run.status).toBe('completed');
        const first = await testDb.selectFrom('agent_runs').select(['status']).where('id', '=', step.id).executeTakeFirstOrThrow();
        expect(first.status).toBe('completed');
        expect(await testDb.selectFrom('runner_jobs').select('id').where('status', '=', 'lost').execute()).toHaveLength(0);
    }, 180_000);
});
