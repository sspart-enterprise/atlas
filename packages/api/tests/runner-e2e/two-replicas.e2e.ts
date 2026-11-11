// Two API replicas on one Postgres. Replica A is this test process (in-process
// app, the same replica/bus registrations main.ts makes, no minute poller);
// replica B is a real `src/main.ts` child process, mocked nowhere; a small TCP
// front stands in for the load balancer. The real `atlas-runner` connects
// through the front. The cases share one org, project and runner and run in
// order; the last one kills B mid-step.
//
// B verifies the stored licence with the real public key, so it sees it as
// invalid: only `read_only` blocks work (`isLicenseWritable`), so B still starts runs.
// Run: `pnpm -F @atlas/api test:runner-e2e`.
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { createServer, connect, type AddressInfo, type Socket } from 'node:net';
import { fileURLToPath } from 'node:url';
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
import { cleanupRunners, cookieOf, deliveryWorkflow, freePort, installFakeClis, machine, queueTask, register, runOf, scratch, tuneFakeClaude, until, type IRegistered } from './_harness.js';

vi.mock('../../src/services/license-key.js', async () => ({
    LICENSE_PUBLIC_KEY_PEM: (await import('../_license.js')).TEST_LICENSE_PUBLIC_KEY_PEM,
}));

const API_DIR = fileURLToPath(new URL('../..', import.meta.url));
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

// ── replica B: a real main.ts ────────────────────────────────────────────────

interface IReplicaB {
    port: number;
    pid: number;
    out: () => string;
    kill: () => void;
    exited: Promise<void>;
}

async function startB(port: number, publicUrl: string): Promise<IReplicaB> {
    const env: NodeJS.ProcessEnv = {
        ...process.env,
        DATABASE_URL: process.env['DATABASE_URL'],
        API_PORT: String(port),
        ATLAS_MCP_PORT: String(await freePort()),
        ATLAS_EXECUTION: 'runner',
        ATLAS_PUBLIC_URL: publicUrl,
        ATLAS_MASTER_KEY: process.env['ATLAS_MASTER_KEY'],
        ATLAS_LOG_FILE: 'off',
    };
    const child = spawn(process.execPath, ['--import', 'tsx', 'src/main.ts'], { cwd: API_DIR, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let out = '';
    const keep = (c: Buffer) => {
        out = (out + c.toString()).slice(-200_000);
    };
    child.stdout.on('data', keep);
    child.stderr.on('data', keep);
    let gone = false;
    const exited = new Promise<void>((resolve) =>
        child.on('exit', () => {
            gone = true;
            resolve();
        }),
    );
    try {
        await until(
            'replica B ready',
            async () => {
                if (gone) throw new Error(`replica B exited during boot:\n${out}`);
                return (await fetch(`http://127.0.0.1:${port}/api/ready`).catch(() => null))?.status === 200;
            },
            120_000,
        );
    } catch (err) {
        // `b` is never assigned, so afterAll cannot stop it.
        child.kill('SIGKILL');
        throw err;
    }
    // Set by spawn once the process started, which /api/ready answering proves.
    const pid = child.pid as number;
    return { port, pid, out: () => out, kill: () => void child.kill('SIGKILL'), exited };
}

// ── the balancer ─────────────────────────────────────────────────────────────

interface IFront {
    url: string;
    prefer: (port: number) => void;
    close: () => Promise<void>;
}

/** Each new connection goes to the preferred target, or to the next one that accepts. */
function front(targets: number[]): Promise<IFront> {
    let preferred = targets[0] as number;
    const open = new Set<Socket>();
    const server = createServer((down) => {
        down.pause();
        open.add(down);
        down.on('close', () => open.delete(down));
        down.on('error', () => undefined);
        const order = [preferred, ...targets.filter((t) => t !== preferred)];
        const attempt = (i: number): void => {
            const target = order[i];
            if (target === undefined) {
                down.destroy();
                return;
            }
            const up = connect(target, '127.0.0.1');
            up.once('error', () => attempt(i + 1));
            up.once('connect', () => {
                up.removeAllListeners('error');
                open.add(up);
                up.on('error', () => down.destroy());
                up.on('close', () => {
                    open.delete(up);
                    down.destroy();
                });
                down.on('close', () => up.destroy());
                down.pipe(up);
                up.pipe(down);
            });
        };
        attempt(0);
    });
    return new Promise((resolve) =>
        server.listen(0, '127.0.0.1', () =>
            resolve({
                url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
                prefer: (p) => {
                    preferred = p;
                },
                close: () =>
                    new Promise<void>((r) => {
                        for (const s of open) s.destroy();
                        server.close(() => r());
                    }),
            }),
        ),
    );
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
let b: IReplicaB;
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
    member = { id: (login.json() as { id: string }).id, cookie: cookieOf(login) };
    projectId = await ensureTestProject();
    await testDb.insertInto('project_members').values({ project_id: projectId, user_id: member.id, role: 'member' }).onConflict((oc) => oc.doNothing()).execute();
    workflowId = await deliveryWorkflow(projectId);

    // B's public URL is the front's.
    const bPort = await freePort();
    lb = await front([aPort, bPort]);
    b = await startB(bPort, lb.url);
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
});
