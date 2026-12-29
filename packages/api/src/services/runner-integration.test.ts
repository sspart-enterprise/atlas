// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
// Runner integration: a real `atlas-runner` started in-process,
// connected to the test server over loopback WebSocket, with
// ATLAS_AI_ENABLED off (simulated agent steps). Nothing in the engine, the
// gateway or the runner is mocked.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import type { App } from '../http/app.js';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { IRunnerCapabilities } from '@atlas/shared';
import { configureRunner, startRunner, type IRunnerHandle, type IStartRunnerOptions } from '@atlas/runner';
import { buildApp } from '../server.js';
import { createTestUser, TEST_ORIGIN } from '../../tests/_auth.js';
import { closeTestDb, testDb, truncateAll } from '../../tests/_pg-db.js';
import { insertAgent, insertItem } from '../../tests/_items.js';
import { ensureTestProject } from './test-project.js';
import { workflowsService } from './workflows.js';
import { agentTestsService } from './agent-tests.js';
import { kickWorkflowDispatch } from './workflow-engine.js';
import { resetRunnerGateway, runnerTimings } from './runner-rpc.js';

const scratch = mkdtempSync(join(tmpdir(), 'atlas-runner-int-'));
const SIMULATED: IRunnerCapabilities = {
    claude: false,
    copilot: false,
    ollama: false,
    gh: false,
    glab: false,
    git: true,
    versions: {},
    logged_in: { gh: null, glab: null },
    simulated: true,
};
const saved = { ...runnerTimings };
const savedEnv = { ...process.env };

let app: App;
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
        // Never the developer's real ~/.claude.json / ~/.copilot.
        home: join(scratch, 'home'),
        clis: { claude: false, copilot: false },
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

async function launch(token: string, name: string, extra: Partial<IStartRunnerOptions> = {}): Promise<IRunnerHandle> {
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
        ...extra,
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
    // Runner configs go to the scratch folder, not the developer's ~/.atlas-runner.
    process.env['ATLAS_RUNNER_HOME'] = join(scratch, 'runner-home');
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
    Object.assign(runnerTimings, saved);
});

afterAll(async () => {
    await app.close();
    for (const k of ['ATLAS_CLAUDE_BINARY', 'ATLAS_RUNNER_HOME', 'ATLAS_EXECUTION', 'ATLAS_AI_ENABLED', 'ATLAS_WORKSPACE_PATH', 'ATLAS_RUNNER_SIM_STEP_MS', 'GIT_AUTHOR_NAME', 'GIT_AUTHOR_EMAIL', 'GIT_COMMITTER_NAME', 'GIT_COMMITTER_EMAIL']) {
        if (savedEnv[k] === undefined) delete process.env[k];
        else process.env[k] = savedEnv[k];
    }
    await closeTestDb();
    rmSync(scratch, { recursive: true, force: true });
});

describe('runner integration', () => {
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
        // Secrets, run tokens and staged files never reach the job log.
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

        // park() writes the status, then the event: wait for the event.
        const run = await until('the park', async () => {
            const r = await runOf(itemId);
            if (r?.status !== 'waiting_for_owner') return null;
            const e = await testDb.selectFrom('workflow_run_events').select('id').where('workflow_run_id', '=', r.id).where('kind', '=', 'parked').executeTakeFirst();
            return e ? r : null;
        });
        const events = await testDb.selectFrom('workflow_run_events').select(['kind', 'park_kind']).where('workflow_run_id', '=', run.id).execute();
        expect(events).toContainEqual({ kind: 'parked', park_kind: 'runner_offline' });
        const lost = await testDb.selectFrom('runner_jobs').select('status').where('workflow_run_id', '=', run.id).where('type', '=', 'agent.run').executeTakeFirstOrThrow();
        expect(lost.status).toBe('lost');
        expect((await testDb.selectFrom('runners').select('status').executeTakeFirstOrThrow()).status).toBe('offline');
        // The run resumes only on its pinned runner.
        const resume = await app.inject({ method: 'POST', url: `/api/workflow-runs/${run.id}/resume`, headers: { cookie, origin: TEST_ORIGIN } });
        expect(resume.statusCode).toBe(409);
        expect(resume.json().error).toMatch(/Waiting for runner laptop/);

        // Owner ruling 2026-10-29: the runner coming back is enough; nobody presses Resume.
        await launch(token, 'laptop');
        await until('the run to continue', async () => (await runOf(itemId))?.status !== 'waiting_for_owner');
        const after = await testDb.selectFrom('workflow_run_events').select('kind').where('workflow_run_id', '=', run.id).execute();
        expect(after.map((e) => e.kind)).toContain('resumed');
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

// ── P4: the rest of execution on the caller's runner ──────

const FAKE_CLAUDE = fileURLToPath(new URL(`../../../../e2e/fixtures/fake-claude.${process.platform === 'win32' ? 'cmd' : 'js'}`, import.meta.url));

interface IStream {
    text: () => string;
    send: (s: string) => void;
    closed: Promise<void>;
}

/** A browser on the terminal stream: collects every frame as text. */
function openStream(sessionId: string, cookie: string): Promise<IStream> {
    return new Promise((resolve, reject) => {
        const ws = new WebSocket(`${url.replace(/^http/, 'ws')}/api/cli/sessions/${sessionId}/stream`, {
            headers: { cookie, origin: TEST_ORIGIN },
        } as unknown as string[]);
        ws.binaryType = 'arraybuffer';
        let buf = '';
        let onClosed: () => void = () => undefined;
        const closed = new Promise<void>((r) => (onClosed = r));
        ws.onmessage = (ev) => {
            buf += typeof ev.data === 'string' ? ev.data : Buffer.from(ev.data as ArrayBuffer).toString('utf8');
        };
        ws.onclose = () => onClosed();
        ws.onerror = () => reject(new Error('stream failed'));
        ws.onopen = () => resolve({ text: () => buf, send: (s) => ws.send(s), closed });
    });
}

async function doneJobTypes(where: { cli_session_id?: string; agent_run_id?: string } = {}): Promise<string[]> {
    let q = testDb.selectFrom('runner_jobs').select(['type', 'status']);
    if (where.cli_session_id) q = q.where('cli_session_id', '=', where.cli_session_id);
    if (where.agent_run_id) q = q.where('agent_run_id', '=', where.agent_run_id);
    return (await q.execute()).filter((j) => j.status === 'done').map((j) => j.type);
}

describe('remaining execution on the runner', () => {
    it('runs an ad-hoc Run-now on the caller’s runner, and refuses it with no runner online', async () => {
        const { cookie } = await createTestUser({ org_role: 'admin' });
        await insertAgent({ id: 'adhoc-agent', status: 'active' });
        const refused = await app.inject({ method: 'POST', url: '/api/run', headers: { cookie, origin: TEST_ORIGIN }, payload: { agent_id: 'adhoc-agent' } });
        expect(refused.statusCode).toBe(409);
        expect(refused.json().error).toMatch(/No runner online/);
        expect(await testDb.selectFrom('agent_runs').select('id').execute()).toHaveLength(0);

        const { token, runnerId } = await registerRunner(cookie, 'laptop');
        await launch(token, 'laptop');
        const res = await app.inject({ method: 'POST', url: '/api/run', headers: { cookie, origin: TEST_ORIGIN }, payload: { agent_id: 'adhoc-agent' } });
        expect(res.statusCode).toBe(202);
        const runId = res.json().runId as string;
        const run = await until('the ad-hoc run', async () => {
            const r = await testDb.selectFrom('agent_runs').select(['status', 'runner_id', 'outcome_kind']).where('id', '=', runId).executeTakeFirst();
            return r && !['queued', 'in_progress'].includes(r.status) ? r : null;
        });
        expect(run).toEqual({ status: 'completed', runner_id: runnerId, outcome_kind: 'done' });
        expect(await doneJobTypes({ agent_run_id: runId })).toEqual(['agent.run']);
    }, 120_000);

    it('relays a project terminal from the runner’s PTY: create, attach, type, pause, resume, review, stop', async () => {
        process.env['ATLAS_CLAUDE_BINARY'] = FAKE_CLAUDE;
        const opened: string[] = [];
        const { cookie } = await createTestUser({ org_role: 'admin' });
        const { token, runnerId } = await registerRunner(cookie, 'laptop');
        await launch(token, 'laptop', {
            capabilities: { ...SIMULATED, claude: true, versions: { claude: '9.9.9 (Claude Code)' } },
            opener: async (p) => {
                opened.push(p);
                return 'test opener';
            },
        });
        const projectId = await ensureTestProject();
        const repo = await testDb.selectFrom('project_repos').select(['id', 'git_path']).where('project_id', '=', projectId).executeTakeFirstOrThrow();

        const created = await app.inject({
            method: 'POST',
            url: '/api/cli/sessions',
            headers: { cookie, origin: TEST_ORIGIN },
            payload: { project_id: projectId, branch_name: 'p4term', cli: 'claude' },
        });
        expect(created.statusCode).toBe(201);
        const session = created.json() as { id: string; runner_id: string; worktree_path: string; status: string };
        expect(session.runner_id).toBe(runnerId);
        expect(session.status).toBe('active');
        expect(session.worktree_path.startsWith(join(scratch, 'laptop'))).toBe(true);
        // The `.atlas/` staging travelled as a bundle into the runner's checkout.
        expect(existsSync(join(session.worktree_path, '.atlas', 'constitution.md'))).toBe(true);

        const viewer = await openStream(session.id, cookie);
        await until('the PTY greeting through the relay', async () => viewer.text().includes('[fake-claude] new session'));
        expect(viewer.text()).toContain('"cmd":"ptyInfo"');
        viewer.send('hello relay\r');
        await until('the typed line echoed back', async () => viewer.text().includes('echo: hello relay'));

        const paused = await app.inject({ method: 'POST', url: `/api/cli/sessions/${session.id}/pause`, headers: { cookie, origin: TEST_ORIGIN } });
        expect(paused.json().status).toBe('paused');
        await viewer.closed;

        const resumed = await app.inject({ method: 'POST', url: `/api/cli/sessions/${session.id}/resume`, headers: { cookie, origin: TEST_ORIGIN } });
        expect(resumed.statusCode).toBe(200);
        expect(resumed.json().status).toBe('active');
        const again = await openStream(session.id, cookie);
        await until('the resumed PTY', async () => again.text().includes('resuming session'));

        // The Stop review reads the runner's checkout.
        writeFileSync(join(session.worktree_path, 'p4.txt'), 'from the terminal\n');
        const preflight = await app.inject({ method: 'POST', url: `/api/cli/sessions/${session.id}/preflight-stop`, headers: { cookie, origin: TEST_ORIGIN } });
        expect(preflight.json()).toMatchObject({ current_branch: 'p4term', unstaged: [{ code: '??', path: 'p4.txt' }] });
        const diff = await app.inject({ method: 'GET', url: `/api/cli/sessions/${session.id}/diff`, headers: { cookie } });
        expect(JSON.stringify(diff.json())).toContain('p4.txt');

        const stopped = await app.inject({
            method: 'POST',
            url: `/api/cli/sessions/${session.id}/stop`,
            headers: { cookie, origin: TEST_ORIGIN },
            payload: { files_to_stage: ['p4.txt'], commit_message: 'p4 terminal work', open_pull_request: false },
        });
        expect(stopped.statusCode).toBe(200);
        expect(stopped.json()).toMatchObject({ committed: true, pushed: true, session: { status: 'closed' } });
        const row = await testDb.selectFrom('cli_sessions').select(['status', 'transcript_jsonl']).where('id', '=', session.id).executeTakeFirstOrThrow();
        expect(row.status).toBe('closed');
        expect(row.transcript_jsonl).toContain('hello from fake claude');
        // The branch reached the repo's origin from the runner's clone, with the user's own git.
        expect(execFileSync('git', ['-C', repo.git_path, 'log', '-1', '--format=%s', 'p4term'], { encoding: 'utf8' }).trim()).toBe('p4 terminal work');
        expect(new Set(await doneJobTypes({ cli_session_id: session.id }))).toEqual(new Set(['terminal', 'git.op']));

        // Reveal opens the runner's own clone; CLIs come from the runner's hello.
        const reveal = await app.inject({ method: 'POST', url: `/api/projects/${projectId}/repos/${repo.id}/reveal`, headers: { cookie, origin: TEST_ORIGIN } });
        expect(reveal.statusCode).toBe(200);
        expect(reveal.json()).toMatchObject({ ok: true, opened_in: 'test opener' });
        expect(opened).toEqual([join(scratch, 'laptop', 'repos', repo.id)]);
        const clis = await app.inject({ method: 'GET', url: '/api/cli/availability', headers: { cookie } });
        expect(clis.json()).toContainEqual({ cli: 'claude', binary: 'claude', available: true, version: '9.9.9 (Claude Code)' });
        expect(clis.json()).toContainEqual({ cli: 'copilot', binary: 'copilot', available: false, version: null });
    }, 180_000);

    it('opens a standalone terminal on a folder picked through the runner’s fs RPC', async () => {
        process.env['ATLAS_CLAUDE_BINARY'] = FAKE_CLAUDE;
        const { cookie } = await createTestUser({ org_role: 'member' });
        const other = await createTestUser({ org_role: 'member' });
        const { token, runnerId } = await registerRunner(cookie, 'laptop');
        await launch(token, 'laptop');
        const folder = join(scratch, 'standalone-folder');
        mkdirSync(folder, { recursive: true });

        const list = await app.inject({ method: 'GET', url: `/api/runners/${runnerId}/fs?op=list&path=${encodeURIComponent(scratch)}`, headers: { cookie } });
        expect(list.statusCode).toBe(200);
        expect(list.json().entries).toContainEqual({ name: 'standalone-folder', is_directory: true });
        // Someone else's runner is not a folder picker for you.
        expect((await app.inject({ method: 'GET', url: `/api/runners/${runnerId}/fs?op=home`, headers: { cookie: other.cookie } })).statusCode).toBe(404);

        const relative = await app.inject({
            method: 'POST',
            url: '/api/cli/sessions/standalone',
            headers: { cookie, origin: TEST_ORIGIN },
            payload: { folder_path: 'relative/path', runner_id: runnerId },
        });
        expect(relative.statusCode).toBe(400);
        const created = await app.inject({
            method: 'POST',
            url: '/api/cli/sessions/standalone',
            headers: { cookie, origin: TEST_ORIGIN },
            payload: { folder_path: folder, runner_id: runnerId },
        });
        expect(created.statusCode).toBe(201);
        expect(created.json()).toMatchObject({ project_id: null, runner_id: runnerId, worktree_path: folder, title: 'standalone-folder' });
        const viewer = await openStream(created.json().id, cookie);
        await until('the standalone PTY', async () => viewer.text().includes('[fake-claude] new session'));
        const stopped = await app.inject({ method: 'POST', url: `/api/cli/sessions/${created.json().id}/stop`, headers: { cookie, origin: TEST_ORIGIN }, payload: {} });
        expect(stopped.json()).toMatchObject({ pushed: false, committed: false, session: { status: 'closed' } });
        expect(existsSync(folder)).toBe(true);
    }, 120_000);

    it('runs an agent test in a checkout on the runner and judges it there', async () => {
        const { cookie } = await createTestUser({ org_role: 'admin' });
        const { token, runnerId } = await registerRunner(cookie, 'laptop');
        await launch(token, 'laptop');
        await insertAgent({ id: 'agent-coder', status: 'active' });
        await ensureTestProject();
        const test = await agentTestsService.create({
            agent_id: 'agent-coder',
            name: 'on the runner',
            item_template: { issue_type: 'task', title: 'Runner test', description: 'body' },
            expectations: { judge_criteria: ['It answered'], script: { body_sh: 'test -f reply.txt' } },
        } as never);
        const res = await app.inject({ method: 'POST', url: `/api/agent-tests/${test.id}/run`, headers: { cookie, origin: TEST_ORIGIN }, payload: {} });
        expect(res.statusCode).toBe(202);
        const row = await until('the verdict', async () => {
            const r = await testDb.selectFrom('agent_test_runs').selectAll().where('agent_test_id', '=', test.id).executeTakeFirst();
            return r && r.verdict !== 'running' ? r : null;
        });
        expect(row.runner_id).toBe(runnerId);
        expect(row.worktree_path).toBeNull();
        expect((row.evidence as { base_sha?: string }).base_sha).toMatch(/^[0-9a-f]{40}$/);
        // A simulated runner asks the judge nothing: the same answer a local AI-off judge gives.
        expect(row.failures).toContain('judge: this test has criteria to grade, but AI is not enabled here');
        // The run also starts a memory regeneration in the background: wait for it too.
        const jobs = await until('every job to finish', async () => {
            const all = await testDb.selectFrom('runner_jobs').select(['type', 'status', 'payload_redacted']).where('runner_id', '=', runnerId).execute();
            return all.every((j) => j.status === 'done') ? all : null;
        });
        const ops = jobs.filter((j) => j.type === 'repo.op').map((j) => (j.payload_redacted as { op: string }).op);
        expect(new Set(ops)).toEqual(new Set(['testOpen', 'testCollect', 'testScript']));
        expect(jobs.map((j) => j.type)).toEqual(expect.arrayContaining(['agent.run', 'prompt.oneshot']));
    }, 120_000);

    it('regenerates agent memory on the caller’s runner', async () => {
        const { cookie } = await createTestUser({ org_role: 'admin' });
        await insertAgent({ id: 'agent-memo', status: 'active' });
        const refused = await app.inject({ method: 'POST', url: '/api/agents/agent-memo/memory/regenerate', headers: { cookie, origin: TEST_ORIGIN } });
        expect(refused.statusCode).toBe(409);
        const { token } = await registerRunner(cookie, 'laptop');
        await launch(token, 'laptop');
        const res = await app.inject({ method: 'POST', url: '/api/agents/agent-memo/memory/regenerate', headers: { cookie, origin: TEST_ORIGIN } });
        expect(res.statusCode).toBe(202);
        expect(res.json().version).toBeGreaterThan(1);
        expect(res.json().body_md).toContain('Simulated body');
        expect(await doneJobTypes()).toEqual(['prompt.oneshot']);
    }, 60_000);
});
