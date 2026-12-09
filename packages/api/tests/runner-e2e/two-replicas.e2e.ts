// Two API replicas on one Postgres. Replica A is this test process (in-process
// app, the same replica/bus registrations main.ts makes, no minute poller);
// replica B is a real `src/main.ts` child process, mocked nowhere; a small TCP
// front stands in for the load balancer. The real `atlas-runner` connects
// through the front. The cases share one org, project and runner and run in
// order; case e kills B mid-step, case f kills a second B mid log-sink drain.
//
// B verifies the stored licence with the real public key, so it sees it as
// invalid: only `read_only` blocks work (`isLicenseWritable`), so B still starts runs.
// Run: `pnpm -F @atlas/api test:runner-e2e`.
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { ICheckoutPrepareResult, ICommandRunResult } from '@atlas/shared';
import { buildApp } from '../../src/server.js';
import { TEST_ORIGIN } from '../_auth.js';
import { closeTestDb, testDb, truncateAll } from '../_pg-db.js';
import { testLicense } from '../_license.js';
import { ensureTestProject } from '../../src/services/test-project.js';
import { ensureSetupToken } from '../../src/services/setup.js';
import { registerLicenseBus } from '../../src/services/license.js';
import { reapRunsOf } from '../../src/services/orphan-runs.js';
import { refreshLive, replicaHooks, replicaId, setReplicaState, startReplica, stopReplica } from '../../src/services/replica.js';
import { busBroadcast, onBus, startBus, stopBus } from '../../src/services/replica-bus.js';
import { registerSseBus } from '../../src/services/sse-streams.js';
import { callRunner, isRunnerOnline, registerRunnerBus, resetRunnerGateway } from '../../src/services/runner-rpc.js';
import { runScheduledTick } from '../../src/services/agent-schedule-registry.js';
import { startLogSinkDrain, stopLogSinkDrain } from '../../src/services/log-sink-drain.js';
import { makeTlsPair, startFakeWebhook } from '../_log-receivers.js';
import { cleanupRunners, cookieOf, deliveryWorkflow, freePort, installFakeClis, machine, queueTask, register, runOf, scratch, tuneFakeClaude, until, type IRegistered } from './_harness.js';
import { front, startReplicaProcess, type IFront, type IReplicaProcess } from './_replicas.js';

vi.mock('../../src/services/license-key.js', async () => ({
    LICENSE_PUBLIC_KEY_PEM: (await import('../_license.js')).TEST_LICENSE_PUBLIC_KEY_PEM,
}));

const savedEnv = { ...process.env };

// ── replica A: this process ──────────────────────────────────────────────────

let app: FastifyInstance;
let aPort = 0;
let aUrl = '';

async function startA(): Promise<void> {
    // main.ts's order: hooks before the first beat, bus handlers before the bus.
    registerRunnerBus();
    replicaHooks.dead.push(async (dead) => {
        await reapRunsOf(dead);
    });
    // Not main.ts's default (log + process.exit): exiting would take the test runner down.
    await startReplica({ onFenced: () => console.error('[two-replicas] replica A was fenced') });
    onBus('replica.joined', () => {
        refreshLive().catch(() => undefined);
    });
    registerSseBus();
    registerLicenseBus();
    await startBus();
    busBroadcast({ t: 'replica.joined' });
    app = await buildApp({ logger: false });
    await app.listen({ port: 0, host: '127.0.0.1' });
    aPort = (app.server.address() as AddressInfo).port;
    aUrl = `http://127.0.0.1:${aPort}`;
    setReplicaState('ready');
}

// ── helpers ──────────────────────────────────────────────────────────────────

interface ISse {
    events: Array<{ type: string }>;
    close: () => void;
}

async function openSse(base: string, cookie: string): Promise<ISse> {
    const ctrl = new AbortController();
    const res = await fetch(`${base}/api/events`, { headers: { cookie }, signal: ctrl.signal });
    expect(res.status).toBe(200);
    const events: Array<{ type: string }> = [];
    const reader = (res.body as ReadableStream<Uint8Array>).getReader();
    const dec = new TextDecoder();
    void (async () => {
        let buf = '';
        try {
            for (;;) {
                const { done, value } = await reader.read();
                if (done) return;
                buf += dec.decode(value, { stream: true });
                for (let i = buf.indexOf('\n\n'); i !== -1; i = buf.indexOf('\n\n')) {
                    const chunk = buf.slice(0, i);
                    buf = buf.slice(i + 2);
                    for (const line of chunk.split('\n')) if (line.startsWith('data: ')) events.push(JSON.parse(line.slice(6)) as { type: string });
                }
            }
        } catch {
            /* aborted by close() */
        }
    })();
    return { events, close: () => ctrl.abort() };
}

/** A POST to B: its public origin is the front's. */
function postB(body: unknown, cookie: string): RequestInit {
    return { method: 'POST', headers: { cookie, origin: lb.url, 'content-type': 'application/json' }, body: JSON.stringify(body) };
}

async function tickRow() {
    return testDb.selectFrom('cluster_ticks').select('last_run_at').where('name', '=', 'minute').executeTakeFirst();
}

async function runnerRow(id: string) {
    return testDb.selectFrom('runners').select(['connected_replica', 'status']).where('id', '=', id).executeTakeFirstOrThrow();
}

async function liveAgentStep(itemId: string) {
    return testDb
        .selectFrom('agent_runs')
        .innerJoin('workflow_runs', 'workflow_runs.id', 'agent_runs.workflow_run_id')
        .innerJoin('runner_jobs', 'runner_jobs.agent_run_id', 'agent_runs.id')
        .select(['agent_runs.id', 'agent_runs.replica_id'])
        .where('workflow_runs.item_id', '=', itemId)
        .where('agent_runs.status', '=', 'in_progress')
        // `running`: the CLI started and emitted, so it read the pause from fake-claude.json.
        .where('runner_jobs.status', '=', 'running')
        .executeTakeFirst();
}

// ── state shared by the ordered cases ────────────────────────────────────────

let admin = { id: '', cookie: '' };
let member = { id: '', cookie: '' };
let projectId = '';
let workflowId = '';
let lb: IFront;
let b: IReplicaProcess;
let bUrl = '';
let runner: IRegistered;

beforeAll(async () => {
    installFakeClis();
    process.env['ATLAS_AI_ENABLED'] = 'false';
    // Shared by both replicas, as in a real deployment.
    process.env['ATLAS_WORKSPACE_PATH'] = join(scratch, 'server-workspace');
    for (const k of ['GIT_AUTHOR_NAME', 'GIT_COMMITTER_NAME']) process.env[k] = 'Runner E2E';
    for (const k of ['GIT_AUTHOR_EMAIL', 'GIT_COMMITTER_EMAIL']) process.env[k] = 'e2e@runner.test';
    await truncateAll();
    await startA();

    const token = (await ensureSetupToken({ warn: () => undefined })) as string;
    const setup = await app.inject({
        method: 'POST',
        url: '/api/setup',
        headers: { origin: TEST_ORIGIN },
        payload: { setup_token: token, admin: { email: 'ada@acme.test', display_name: 'Ada', password: 'correct horse battery' }, org_name: 'Acme', scheduling_timezone: 'UTC', license: testLicense({ mode: 'offline' }) },
    });
    expect(setup.statusCode).toBe(201);
    admin = { id: (await testDb.selectFrom('users').select('id').where('email', '=', 'ada@acme.test').executeTakeFirstOrThrow()).id, cookie: cookieOf(setup) };
    const created = await app.inject({
        method: 'POST',
        url: '/api/admin/users',
        headers: { cookie: admin.cookie, origin: TEST_ORIGIN },
        payload: { email: 'bob@acme.test', display_name: 'Bob', org_role: 'member', password: 'another long password' },
    });
    expect(created.statusCode).toBe(201);
    const login = await app.inject({ method: 'POST', url: '/api/auth/login', headers: { origin: TEST_ORIGIN }, payload: { email: 'bob@acme.test', password: 'another long password' } });
    expect(login.statusCode).toBe(200);
    // An admin-set password must be replaced before anything else opens (fb873252).
    const own = await app.inject({
        method: 'POST',
        url: '/api/auth/password',
        headers: { cookie: cookieOf(login), origin: TEST_ORIGIN },
        payload: { current_password: 'another long password', new_password: 'bob’s own long password' },
    });
    expect(own.statusCode).toBe(204);
    member = { id: (login.json() as { id: string }).id, cookie: cookieOf(own) };
    projectId = await ensureTestProject();
    await testDb.insertInto('project_members').values({ project_id: projectId, user_id: member.id, role: 'member' }).onConflict((oc) => oc.doNothing()).execute();
    workflowId = await deliveryWorkflow(projectId);

    // B's public URL is the front's.
    const bPort = await freePort();
    lb = await front([aPort, bPort]);
    // B shares A's workspace and data dir (as before the spawn moved to _replicas.ts).
    b = await startReplicaProcess({
        port: bPort,
        publicUrl: lb.url,
        env: { ATLAS_WORKSPACE_PATH: process.env['ATLAS_WORKSPACE_PATH'], ATLAS_DATA_DIR: process.env['ATLAS_DATA_DIR'] },
    });
    bUrl = `http://127.0.0.1:${b.port}`;
}, 240_000);

afterAll(async () => {
    b?.kill();
    await b?.exited;
    await lb?.close();
    await stopReplica().catch(() => undefined);
    await stopBus().catch(() => undefined);
    resetRunnerGateway();
    await app?.close();
    for (const k of ['ATLAS_AI_ENABLED', 'ATLAS_WORKSPACE_PATH', 'GIT_AUTHOR_NAME', 'GIT_AUTHOR_EMAIL', 'GIT_COMMITTER_NAME', 'GIT_COMMITTER_EMAIL']) {
        if (savedEnv[k] === undefined) delete process.env[k];
        else process.env[k] = savedEnv[k];
    }
    await closeTestDb();
    await cleanupRunners();
});

// ── the cases ────────────────────────────────────────────────────────────────

describe('two API replicas (A in process, B a real main.ts) behind one front', () => {
    it('a) both replicas are ready and see each other', async () => {
        expect((await fetch(`${aUrl}/api/ready`)).status).toBe(200);
        expect((await fetch(`${bUrl}/api/ready`)).status).toBe(200);
        expect(await testDb.selectFrom('api_replicas').select('id').execute()).toHaveLength(2);
    });

    it('b) an event caused on B reaches a browser stream on A', async () => {
        const stream = await openSse(aUrl, member.cookie);
        try {
            const res = await fetch(`${bUrl}/api/tasks`, postB({ project_id: projectId, title: 'made on B' }, member.cookie));
            expect(res.status).toBe(201);
            const ev = await until('counts_changed on A', () => stream.events.find((e) => e.type === 'counts_changed'), 15_000);
            expect(ev.type).toBe('counts_changed');
        } finally {
            stream.close();
        }
    });

    it('c) a minute B already ticked is skipped by A', async () => {
        // B's poller ticks on the minute boundary; wait for its claim, then try from A inside the same minute.
        await until(
            'B to claim a minute',
            async () => {
                const r = await tickRow();
                return r && Date.now() - new Date(r.last_run_at).getTime() < 40_000;
            },
            70_000,
        );
        const before = await tickRow();
        expect(await runScheduledTick()).toBe(false);
        expect(await tickRow()).toEqual(before);
    });

    it('d) a runner connected to B is online on A, and A can run a job on it', async () => {
        lb.prefer(b.port);
        runner = await register(app, admin.cookie, 'ha-box', await machine('ha'), lb.url);
        await until('the runner online on A', () => isRunnerOnline(runner.runnerId));
        expect((await runnerRow(runner.runnerId)).connected_replica).not.toBe(replicaId());

        const repo = await testDb.selectFrom('project_repos').selectAll().where('project_id', '=', projectId).executeTakeFirstOrThrow();
        const ref = { run_id: 'e2e-ha', repos: [{ id: repo.id, name: repo.name, url: repo.git_path, default_branch: repo.default_branch ?? 'main' }], branch: 'e2e/ha' };
        await callRunner<ICheckoutPrepareResult>(runner.runnerId, 'checkout.prepare', { ...ref, push_upstream: false, commit_message: null });
        const r = await callRunner<ICommandRunResult>(runner.runnerId, 'command.run', { ...ref, repo_id: repo.id, command: 'node -e "process.exit(0)"', timeout_ms: 60_000, redact: [], log: { step_id: 'ha', step_label: 'HA' } });
        expect(r).toMatchObject({ kind: 'pass' });
    });

    it('e) killing the replica that drives a Task and holds its runner does not lose the Task', async () => {
        tuneFakeClaude(runner.m, { sleepMs: 300_000 });
        // Draft: neither replica's dispatch picks it up; B starts it.
        const itemId = await queueTask(projectId, workflowId, admin.id, 'survives a replica', 'draft');
        const started = await fetch(`${bUrl}/api/workflows/${workflowId}/runs`, postB({ item_id: itemId }, admin.cookie));
        expect(started.status).toBe(202);
        const step = await until('an agent step running on the runner', () => liveAgentStep(itemId), 60_000);
        expect(step.replica_id).not.toBe(replicaId());
        tuneFakeClaude(runner.m, {});

        b.kill();
        await b.exited;
        lb.prefer(aPort);
        await until('the runner reconnected to A', async () => (await runnerRow(runner.runnerId)).connected_replica === replicaId(), 60_000);
        // A claims dead B within deadMs (30 s) plus one beat; its step is errored and retried.
        await until('the step reaped', async () => (await testDb.selectFrom('agent_runs').select('status').where('id', '=', step.id).executeTakeFirstOrThrow()).status === 'error', 90_000);
        // The claimer deletes B's row only after every dead hook (retry included) returns.
        await until('B row deleted', async () => (await testDb.selectFrom('api_replicas').select('id').execute()).length === 1, 30_000);
        const run = await until(
            'the run to complete on A',
            async () => {
                const r = await runOf(itemId);
                return r?.status === 'completed' ? r : null;
            },
            170_000,
        );
        expect(run.status).toBe('completed');
        // B's job was lost (and stopped on the runner); A ran the retry.
        expect((await testDb.selectFrom('runner_jobs').select('status').where('agent_run_id', '=', step.id).execute()).map((j) => j.status)).toEqual(['lost']);
        const retried = await testDb.selectFrom('agent_runs').select('id').where('workflow_run_id', '=', run.id).where('replica_id', '=', replicaId()).where('status', '=', 'completed').execute();
        expect(retried.length).toBeGreaterThan(0);
        // raises_pr is off: End moves the Task to done.
        expect((await testDb.selectFrom('items').select('status').where('id', '=', itemId).executeTakeFirstOrThrow()).status).toBe('done');
    }, 360_000);

    it('f) audit events reach the webhook, in order, once the replica delivering them is killed mid-drain', async () => {
        // A fresh B (case e killed the first). A, this process, does not drain until B is dead; B is a real main.ts, which does.
        b = await startReplicaProcess({ port: await freePort(), publicUrl: lb.url, env: { ATLAS_WORKSPACE_PATH: process.env['ATLAS_WORKSPACE_PATH'], ATLAS_DATA_DIR: process.env['ATLAS_DATA_DIR'] } });
        const secret = 'replica-kill-secret-0001';
        const tls = makeTlsPair();
        const hook = await startFakeWebhook({ secret, tls, respond: (n) => (n === 0 ? 'hang' : 200) });
        try {
            const headers = { cookie: admin.cookie, origin: TEST_ORIGIN };
            const sink = await app.inject({ method: 'POST', url: '/api/admin/log-sinks', headers, payload: { kind: 'webhook', name: 'kill-test', url: hook.url, secret, ca_pem: tls.cert } });
            expect(sink.statusCode).toBe(201);
            const sinkId = (sink.json() as { id: string }).id;
            for (const name of ['survives a replica 1', 'survives a replica 2', 'survives a replica 3']) {
                expect((await app.inject({ method: 'POST', url: '/api/admin/teams', headers, payload: { name } })).statusCode).toBe(201);
            }
            const queued = async () => (await testDb.selectFrom('log_sink_outbox').select('audit_id').where('sink_id', '=', sinkId).orderBy('audit_id').execute()).map((r) => String(r.audit_id));
            const teamIds = (await testDb.selectFrom('audit_log').select('id').where('action', '=', 'team.create').execute()).map((r) => String(r.id));
            expect(teamIds).toHaveLength(3);
            // B's drain picked the sink up, holds its lock, and the receiver never answers.
            await until('B to send the first batch', () => hook.deliveries.length === 1, 30_000);
            expect(hook.deliveries[0]?.events.length).toBeGreaterThan(0);
            const before = await queued();
            expect(before).toEqual(expect.arrayContaining(hook.deliveries[0]?.events.map((e) => String(e['id'])) ?? []));
            // Rows go only once a receiver accepts them: everything is still queued.
            expect(before.length).toBeGreaterThanOrEqual(hook.deliveries[0]?.events.length ?? 0);

            b.kill();
            await b.exited;
            startLogSinkDrain(); // A takes the freed lock on its next tick.
            await until('A to deliver what B held', async () => (await queued()).length === 0, 60_000);

            const resent = hook.deliveries.slice(1).flatMap((d) => d.events.map((e) => String(e['id'])));
            // At least once: every event that was queued when B died, and every team.create, reached the receiver after the kill.
            for (const id of [...before, ...teamIds]) expect(resent).toContain(id);
            // In per-sink order: ascending audit id across the deliveries.
            expect(resent).toEqual([...resent].sort((x, y) => (BigInt(x) < BigInt(y) ? -1 : BigInt(x) > BigInt(y) ? 1 : 0)));
            expect(hook.deliveries.every((d) => d.signatureOk)).toBe(true);
        } finally {
            stopLogSinkDrain();
            b.kill();
            await b.exited;
            await hook.close();
        }
    }, 180_000);
});
