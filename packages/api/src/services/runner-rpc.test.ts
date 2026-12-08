// The runner gateway driven through a fake socket: the protocol edges the
// in-process integration test (runner-integration.test.ts) cannot provoke on
// purpose — refusals, a second process, heartbeats lapsing, grace expiry,
// timeouts and cancels.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { RUNNER_CLOSE, RUNNER_PROTOCOL_VERSION } from '@atlas/shared';
import { FakeSocket, SIMULATED_CAPS, connectFake, helloMsg, makeRunner, until } from '../../tests/_fake-runner.js';
import { closeTestDb, testDb, truncateAll } from '../../tests/_pg-db.js';
import { insertAgent } from '../../tests/_items.js';
import { createPeer, type Peer } from '../../tests/_peer.js';
import { refreshLive, replicaId, replicaTimings, startReplica, stopReplica } from './replica.js';
import { busHooks, startBus, stopBus } from './replica-bus.js';
import {
    RunnerGoneError,
    attachRunnerSocket,
    callRunner,
    cancelAgentRunJob,
    cancelWorkflowRunJobs,
    closeRunnerSockets,
    disconnectRunner,
    isRunnerOnline,
    loseJobsOf,
    onlineRunnerIds,
    refreshRemoteRunners,
    registerRunnerBus,
    releaseRunnersOf,
    resetRunnerGateway,
    runnerInfo,
    runnerTimings,
    sendToRunner,
    takeRunnersOnlinePeak,
    terminalHooks,
} from './runner-rpc.js';
import type { RunnerRow } from './runners.js';

const CAPS = SIMULATED_CAPS;
const saved = { ...runnerTimings };

class TerminatingSocket extends FakeSocket {
    terminated = false;
    terminate(): void {
        this.terminated = true;
        this.close();
    }
}

let runner: RunnerRow;

const connect = (r: RunnerRow = runner, over: Record<string, unknown> = {}, sock?: FakeSocket) => connectFake(r, over, sock);
const hello = helloMsg;

let busRegistered = false;
function registerBusOnce(): void {
    if (busRegistered) return;
    busRegistered = true;
    registerRunnerBus();
}

async function jobRow(id: string) {
    return testDb.selectFrom('runner_jobs').selectAll().where('id', '=', id).executeTakeFirstOrThrow();
}

beforeEach(async () => {
    await truncateAll();
    resetRunnerGateway();
    runner = await makeRunner();
});
afterEach(() => {
    resetRunnerGateway();
    Object.assign(runnerTimings, saved);
    terminalHooks.message = null;
    terminalHooks.hello = null;
    terminalHooks.drop = null;
});
afterAll(async () => {
    await closeTestDb();
});

describe('hello', () => {
    it('welcomes a runner, records what it reported and marks it online', async () => {
        const sock = await connect();
        expect(sock.of('welcome')[0]).toEqual({ type: 'welcome', runner_id: runner.id, name: 'laptop' });
        expect(isRunnerOnline(runner.id)).toBe(true);
        expect(onlineRunnerIds()).toEqual([runner.id]);
        expect(runnerInfo(runner.id)).toEqual({ os: 'linux', capabilities: CAPS });
        expect(runnerInfo('nope')).toBeNull();
        const row = await testDb.selectFrom('runners').selectAll().where('id', '=', runner.id).executeTakeFirstOrThrow();
        expect(row).toMatchObject({ status: 'online', hostname: 'box', version: '1.2.3', workspace_path: '/work' });
    });

    it('refuses a runner speaking another protocol version', async () => {
        const sock = await connect(runner, { protocol: RUNNER_PROTOCOL_VERSION + 1 });
        expect(sock.of('refused')[0]).toMatchObject({ reason: 'version' });
        expect(sock.closed).toEqual({ code: RUNNER_CLOSE.refused, reason: 'version' });
        expect(isRunnerOnline(runner.id)).toBe(false);
    });

    // Protocol 5 (Gemini, W10 64404f24), 6 (runner env, W11 49da01be), 7 (step outputs, step.exec): the message names the server's version.
    it('refuses a protocol 3 runner (before GitLab) with the update message', async () => {
        expect(RUNNER_PROTOCOL_VERSION).toBe(7);
        const sock = await connect(runner, { protocol: 3 });
        expect(sock.of('refused')[0]).toMatchObject({ reason: 'version', message: expect.stringContaining('Update your runner: this server speaks runner protocol 7, yours speaks 3.') });
        expect(isRunnerOnline(runner.id)).toBe(false);
    });

    it('refuses a protocol 5 runner (before the runner env file) and stores nothing it sent', async () => {
        const sock = await connect(runner, { protocol: 5, capabilities: { ...CAPS, claude: true } });
        expect(sock.of('refused')[0]).toMatchObject({ reason: 'version', message: expect.stringContaining('this server speaks runner protocol 7, yours speaks 5') });
        expect(sock.closed).toEqual({ code: RUNNER_CLOSE.refused, reason: 'version' });
        expect(isRunnerOnline(runner.id)).toBe(false);
        expect((await testDb.selectFrom('runners').select('capabilities').where('id', '=', runner.id).executeTakeFirstOrThrow()).capabilities).toBeNull();
    });

    it('refuses a protocol 6 runner (before step outputs and step.exec) with the update message', async () => {
        const sock = await connect(runner, { protocol: 6 });
        expect(sock.of('refused')[0]).toMatchObject({ reason: 'version', message: expect.stringContaining('Update your runner: this server speaks runner protocol 7, yours speaks 6.') });
        expect(sock.closed).toEqual({ code: RUNNER_CLOSE.refused, reason: 'version' });
        expect(isRunnerOnline(runner.id)).toBe(false);
    });

    it('stores and serves normalized capabilities when a hello leaves Wave 11 fields out', async () => {
        const { arch: _a, tools: _t, env_keys: _k, env_file: _f, probed_at: _p, ...old } = CAPS;
        await connect(runner, { capabilities: { ...old, claude: true, logged_in: { gh: true } } });
        const want = { ...CAPS, claude: true, arch: '', logged_in: { gh: true, glab: null, claude: null, codex: null, copilot: null, gemini: null, opencode: null } };
        expect(runnerInfo(runner.id)?.capabilities).toEqual(want);
        const row = await testDb.selectFrom('runners').select('capabilities').where('id', '=', runner.id).executeTakeFirstOrThrow();
        expect(row.capabilities).toEqual(want);
    });

    it('refuses a second process using the same runner', async () => {
        const first = await connect();
        const second = await connect(runner, { instance: 'inst-2' });
        expect(second.of('refused')[0]).toMatchObject({ reason: 'already_connected' });
        expect(second.closed?.code).toBe(RUNNER_CLOSE.refused);
        expect(first.closed).toBeNull();
    });

    it('replaces the old socket when the same process reconnects', async () => {
        const first = await connect();
        const second = await connect();
        expect(first.closed).toEqual({ code: RUNNER_CLOSE.replaced, reason: 'replaced' });
        expect(second.of('welcome')).toHaveLength(1);
        // The replaced socket's close does not take the new connection down.
        expect(isRunnerOnline(runner.id)).toBe(true);
    });

    it('closes a socket that never says hello', async () => {
        runnerTimings.helloTimeoutMs = 20;
        const sock = new FakeSocket();
        attachRunnerSocket(sock, runner);
        await until(() => sock.closed !== null, 'hello timeout');
        expect(sock.closed).toEqual({ code: 1008, reason: 'no hello' });
    });

    it('ignores garbage and anything before hello', async () => {
        const sock = new FakeSocket();
        attachRunnerSocket(sock, runner);
        sock.receive('{not json');
        sock.receive({ type: 'heartbeat', live_jobs: [], live_sessions: [] });
        expect(sock.sent).toEqual([]);
        sock.close();
    });

    it('runs the terminal hello hook and survives it failing', async () => {
        const seen: string[][] = [];
        terminalHooks.hello = async (_id, live) => {
            seen.push(live);
            throw new Error('reconcile broke');
        };
        const sock = await connect(runner, { live_sessions: ['s1'] });
        expect(seen).toEqual([['s1']]);
        expect(sock.of('welcome')).toHaveLength(1);
    });

    it('handles traffic and a close that arrive while the hello is still reconciling', async () => {
        // Regression: the connection used to be wired only after the hello
        // hook finished, so frames sent right after `welcome` were dropped and
        // a socket closing meanwhile stayed "online" until the lease sweep.
        let release = () => {};
        terminalHooks.hello = () => new Promise<void>((r) => (release = r));
        const frames: unknown[] = [];
        terminalHooks.message = (_id, msg) => frames.push(msg);
        const sock = new FakeSocket();
        attachRunnerSocket(sock, runner);
        sock.receive(hello());
        await until(() => sock.of('welcome').length > 0, 'welcome');
        sock.receive({ type: 'pty.data', session_id: 's', data: 'aGk=', viewers: [`${replicaId()}.v`] });
        expect(frames).toHaveLength(1);
        sock.close();
        expect(isRunnerOnline(runner.id)).toBe(false);
        release();
    });

    it('a socket that closes while its row is written gets no welcome', async () => {
        const sock = new FakeSocket();
        attachRunnerSocket(sock, runner);
        sock.receive(hello());
        sock.close();
        await until(async () => (await testDb.selectFrom('runners').select('last_seen_at').where('id', '=', runner.id).executeTakeFirstOrThrow()).last_seen_at !== null, 'row written', 30_000);
        await new Promise((r) => setTimeout(r, 50));
        expect(sock.of('welcome')).toHaveLength(0);
        expect(isRunnerOnline(runner.id)).toBe(false);
    });

    it('logs a hello that fails to persist instead of throwing', async () => {
        const sock = new FakeSocket();
        // Postgres rejects a NUL byte in text, so the hello's runners update throws.
        attachRunnerSocket(sock, runner);
        sock.receive(hello({ workspace_path: '\u0000' }));
        await until(() => isRunnerOnline(runner.id), 'connection');
        await new Promise((r) => setTimeout(r, 50));
        expect(sock.of('welcome')).toHaveLength(0);
    });
});

describe('traffic', () => {
    it('relays PTY frames to the terminal hook and refreshes the lease on heartbeat', async () => {
        const frames: unknown[] = [];
        terminalHooks.message = (_id, msg) => frames.push(msg);
        const sock = await connect();
        sock.receive({ type: 'pty.data', session_id: 's', data: 'aGk=', viewers: [`${replicaId()}.v`] });
        sock.receive({ type: 'session.status', session_id: 's', status: 'exited' });
        expect(frames).toHaveLength(2);
        await testDb.updateTable('runners').set({ status: 'offline' }).where('id', '=', runner.id).execute();
        sock.receive({ type: 'heartbeat', live_jobs: [], live_sessions: [] });
        await until(async () => (await testDb.selectFrom('runners').select('status').where('id', '=', runner.id).executeTakeFirstOrThrow()).status === 'online', 'heartbeat write');
    });

    it('sendToRunner reaches a connected runner only', async () => {
        const sock = await connect();
        expect(sendToRunner(runner.id, { type: 'ack', job_id: 'x' })).toBe(true);
        expect(sock.of('ack')).toHaveLength(1);
        expect(sendToRunner('offline-runner', { type: 'ack', job_id: 'x' })).toBe(false);
    });

    it('a send that throws is swallowed', async () => {
        const sock = await connect();
        sock.throwOnSend = true;
        expect(sendToRunner(runner.id, { type: 'ack', job_id: 'x' })).toBe(true);
    });

    it('reports the online peak since the last read', async () => {
        const other = await makeRunner('desk');
        await connect();
        const sock2 = await connect(other);
        sock2.close();
        expect(takeRunnersOnlinePeak()).toBe(2);
        expect(takeRunnersOnlinePeak()).toBe(1);
    });
});

describe('callRunner', () => {
    it('rejects at once when the runner is offline, naming it', async () => {
        await expect(callRunner(runner.id, 'command.run', {})).rejects.toThrow('Runner laptop is offline');
        await expect(callRunner('ghost', 'command.run', {})).rejects.toBeInstanceOf(RunnerGoneError);
        await expect(callRunner('ghost', 'command.run', {})).rejects.toThrow('Runner ghost is offline');
    });

    it('stores a redacted payload, streams events, and resolves on the result', async () => {
        const sock = await connect();
        const events: Array<[string, string[]]> = [];
        const call = callRunner<{ out: string }>(runner.id, 'command.run', { cmd: 'ls', run_token: 'secret', prompt: 'p' }, {
            onEvent: (s, l) => events.push([s, l]),
            workflowRunId: null,
        });
        await until(() => sock.of('job.start').length > 0, 'job.start');
        const start = sock.of('job.start')[0]!;
        expect(start.payload).toEqual({ cmd: 'ls', run_token: 'secret', prompt: 'p' });
        expect((await jobRow(start.job_id)).payload_redacted).toEqual({ cmd: 'ls' });

        sock.receive({ type: 'job.event', job_id: start.job_id, stream: 'stdout', lines: ['a'] });
        await until(async () => (await jobRow(start.job_id)).status === 'running', 'running');
        sock.receive({ type: 'job.event', job_id: start.job_id, stream: 'stdout', lines: ['b'] });
        sock.receive({ type: 'job.result', job_id: start.job_id, ok: true, result: { out: 'done' } });
        await expect(call).resolves.toEqual({ out: 'done' });
        expect(events).toEqual([['stdout', ['a']], ['stdout', ['b']]]);
        await until(async () => (await jobRow(start.job_id)).status === 'done', 'done');
        expect(sock.of('ack').map((a) => a.job_id)).toEqual([start.job_id]);
    });

    it('keeps only the exit code of an agent run and rejects on a failed result', async () => {
        const sock = await connect();
        const run = callRunner(runner.id, 'agent.run', null);
        const fail = callRunner(runner.id, 'command.run', 'not-an-object').catch((e: Error) => e);
        await until(() => sock.of('job.start').length === 2, 'two starts');
        // Each call records its job row before it sends, so under load the two starts can arrive in either order.
        const a = sock.of('job.start').find((j) => j.job_type === 'agent.run');
        const b = sock.of('job.start').find((j) => j.job_type === 'command.run');
        sock.receive({ type: 'job.result', job_id: a!.job_id, ok: true, result: { exit: 0, transcript: 'long' } });
        sock.receive({ type: 'job.result', job_id: b!.job_id, ok: false, error: 'boom' });
        await expect(run).resolves.toEqual({ exit: 0, transcript: 'long' });
        expect(((await fail) as Error).message).toBe('boom');
        await until(async () => (await jobRow(b!.job_id)).status === 'failed', 'failed');
        expect((await jobRow(a!.job_id)).result).toEqual({ exit: 0 });
        expect((await jobRow(b!.job_id)).result).toEqual({ error: 'boom' });
        expect((await jobRow(a!.job_id)).payload_redacted).toEqual({});
    });

    it('an agent result without an exit code stores null; a job event for an unknown job is ignored', async () => {
        const sock = await connect();
        const run = callRunner(runner.id, 'agent.run', {});
        await until(() => sock.of('job.start').length > 0, 'start');
        const id = sock.of('job.start')[0]!.job_id;
        sock.receive({ type: 'job.event', job_id: 'unknown', stream: 'stdout', lines: ['x'] });
        sock.receive({ type: 'job.result', job_id: id, ok: true, result: {} });
        await run;
        await until(async () => (await jobRow(id)).status === 'done', 'done');
        expect((await jobRow(id)).result).toEqual({ exit: null });
    });

    it('acknowledges a result for a job it no longer knows', async () => {
        const sock = await connect();
        sock.receive({ type: 'job.result', job_id: 'stale', ok: true, result: null });
        await until(() => sock.of('ack').length > 0, 'ack');
        expect(sock.of('ack')[0]).toEqual({ type: 'ack', job_id: 'stale' });
    });

    it('times out, cancels the job on the runner and marks it failed', async () => {
        const sock = await connect();
        const call = callRunner(runner.id, 'command.run', {}, { timeoutMs: 30 });
        await expect(call).rejects.toThrow('did not answer within 30 ms');
        const id = sock.of('job.start')[0]!.job_id;
        expect(sock.of('job.cancel')).toEqual([{ type: 'job.cancel', job_id: id }]);
        await until(async () => (await jobRow(id)).status === 'failed', 'failed');
    });

    it('times out after the runner has gone without sending a cancel', async () => {
        runnerTimings.graceMs = 60_000;
        const sock = await connect();
        const call = callRunner(runner.id, 'command.run', {}, { timeoutMs: 40 });
        await until(() => sock.of('job.start').length > 0, 'start');
        sock.close();
        await expect(call).rejects.toThrow('did not answer');
        expect(sock.of('job.cancel')).toHaveLength(0);
    });
});

describe('cancelAgentRunJob', () => {
    it('cancels the job running an agent run, and reports false when there is none', async () => {
        const agentId = await insertAgent();
        await testDb.insertInto('agent_runs').values({ id: 'ar-1', agent_id: agentId, status: 'in_progress' } as never).execute();
        const sock = await connect();
        expect(await cancelAgentRunJob('no-run')).toBe(false);
        void callRunner(runner.id, 'command.run', {}).catch(() => undefined);
        void callRunner(runner.id, 'agent.run', {}, { agentRunId: 'ar-1' }).catch(() => undefined);
        await until(() => sock.of('job.start').length === 2, 'starts');
        const id = sock.of('job.start').find((m) => m.job_type === 'agent.run')!.job_id;
        expect(await cancelAgentRunJob('ar-1')).toBe(true);
        expect(sock.of('job.cancel')).toEqual([{ type: 'job.cancel', job_id: id }]);
        await until(async () => (await jobRow(id)).status === 'cancelled', 'cancelled');
    });

    it('marks the job cancelled even when its runner has dropped', async () => {
        runnerTimings.graceMs = 60_000;
        const agentId = await insertAgent();
        await testDb.insertInto('agent_runs').values({ id: 'ar-2', agent_id: agentId, status: 'in_progress' } as never).execute();
        const sock = await connect();
        void callRunner(runner.id, 'agent.run', {}, { agentRunId: 'ar-2' }).catch(() => undefined);
        await until(() => sock.of('job.start').length === 1, 'start');
        sock.close();
        expect(await cancelAgentRunJob('ar-2')).toBe(true);
        expect(sock.of('job.cancel')).toHaveLength(0);
    });
});

describe('cancelWorkflowRunJobs', () => {
    it('cancels a stopped run\'s command jobs, not its agent jobs or other runs\' jobs', async () => {
        const agentId = await insertAgent();
        await testDb.insertInto('workflows').values({ id: 'wf-c', name: 'wf-c', input_kind: 'none', use_worktree: false } as never).execute();
        await testDb
            .insertInto('workflow_runs')
            .values(['wr-stop', 'wr-other'].map((id) => ({ id, workflow_id: 'wf-c', status: 'running', graph_snapshot: '{}' })) as never)
            .execute();
        await testDb.insertInto('agent_runs').values({ id: 'ar-3', agent_id: agentId, status: 'in_progress' } as never).execute();
        const sock = await connect();
        expect(await cancelWorkflowRunJobs([])).toBe(0);
        void callRunner(runner.id, 'command.run', { n: 1 }, { workflowRunId: 'wr-stop' }).catch(() => undefined);
        void callRunner(runner.id, 'agent.run', {}, { workflowRunId: 'wr-stop', agentRunId: 'ar-3' }).catch(() => undefined);
        void callRunner(runner.id, 'command.run', { n: 2 }, { workflowRunId: 'wr-other' }).catch(() => undefined);
        await until(() => sock.of('job.start').length === 3, 'starts');
        const stopId = sock.of('job.start').find((m) => (m.payload as { n?: number }).n === 1)!.job_id;
        expect(await cancelWorkflowRunJobs(['wr-stop'])).toBe(1);
        expect(sock.of('job.cancel')).toEqual([{ type: 'job.cancel', job_id: stopId }]);
        await until(async () => (await jobRow(stopId)).status === 'cancelled', 'cancelled');
    });
});

describe('drops, grace and revoke', () => {
    it('a dropped runner goes offline; its job reattaches and is resent when the runner comes back without it', async () => {
        const sock = await connect();
        const drops: string[] = [];
        terminalHooks.drop = (id) => drops.push(id);
        const call = callRunner(runner.id, 'command.run', { n: 1 });
        await until(() => sock.of('job.start').length > 0, 'start');
        const id = sock.of('job.start')[0]!.job_id;
        sock.close();
        expect(isRunnerOnline(runner.id)).toBe(false);
        expect(drops).toEqual([runner.id]);
        await until(async () => (await testDb.selectFrom('runners').select('status').where('id', '=', runner.id).executeTakeFirstOrThrow()).status === 'offline', 'offline');

        const back = await connect();
        expect(back.of('job.start')).toEqual([{ type: 'job.start', job_id: id, job_type: 'command.run', payload: { n: 1 } }]);
        back.receive({ type: 'job.result', job_id: id, ok: true, result: 7 });
        await expect(call).resolves.toBe(7);
    });

    it('a job the runner still holds is not resent on reconnect', async () => {
        const sock = await connect();
        const call = callRunner(runner.id, 'command.run', {});
        await until(() => sock.of('job.start').length > 0, 'start');
        const id = sock.of('job.start')[0]!.job_id;
        sock.close();
        const back = await connect(runner, { live_jobs: [id] });
        expect(back.of('job.start')).toHaveLength(0);
        back.receive({ type: 'job.result', job_id: id, ok: true, result: 1 });
        await expect(call).resolves.toBe(1);
    });

    it('a job whose runner does not return within the grace period is lost', async () => {
        runnerTimings.graceMs = 30;
        const sock = await connect();
        const call = callRunner(runner.id, 'command.run', {});
        await until(() => sock.of('job.start').length > 0, 'start');
        const id = sock.of('job.start')[0]!.job_id;
        sock.close();
        await expect(call).rejects.toBeInstanceOf(RunnerGoneError);
        await until(async () => (await jobRow(id)).status === 'lost', 'lost');
    });

    it('revoking closes the socket and fails its jobs at once', async () => {
        const sock = await connect();
        const call = callRunner(runner.id, 'command.run', {});
        await until(() => sock.of('job.start').length > 0, 'start');
        disconnectRunner(runner.id, 'revoked');
        await expect(call).rejects.toThrow('The runner was revoked');
        expect(sock.of('refused')[0]).toMatchObject({ reason: 'revoked' });
        expect(sock.closed?.code).toBe(RUNNER_CLOSE.refused);
        // Revoking a runner that is not connected is a no-op.
        disconnectRunner('ghost', 'revoked');
    });

    it('the sweeper drops a runner whose heartbeats stopped (terminate when available, close otherwise)', async () => {
        runnerTimings.sweepMs = 10;
        runnerTimings.leaseMs = 30;
        const other = await makeRunner('desk');
        const a = await connect(runner, {}, new TerminatingSocket());
        const b = await connect(other);
        await until(() => !isRunnerOnline(runner.id) && !isRunnerOnline(other.id), 'sweep');
        expect(a.terminated).toBe(true);
        expect(b.closed).not.toBeNull();
    });

    it('the sweeper leaves a runner with a fresh heartbeat alone', async () => {
        runnerTimings.sweepMs = 10;
        runnerTimings.leaseMs = 60_000;
        await connect();
        await new Promise((r) => setTimeout(r, 50));
        expect(isRunnerOnline(runner.id)).toBe(true);
    });
});

describe('across replicas: presence', () => {
    let peer: Peer;
    let sock: FakeSocket;
    const caps = { ...CAPS, claude: true };
    const runnerRow = (id: string) => testDb.selectFrom('runners').selectAll().where('id', '=', id).executeTakeFirstOrThrow();
    const setRunner = (id: string, set: Record<string, unknown>) =>
        testDb
            .updateTable('runners')
            .set({ ...set, ...(set['capabilities'] ? { capabilities: JSON.stringify(set['capabilities']) } : {}) } as never)
            .where('id', '=', id)
            .execute();
    const settle = () => new Promise((r) => setTimeout(r, 100));
    const helloAs = (s: FakeSocket, r: RunnerRow, over: Record<string, unknown>) => connect(r, over, s);

    beforeAll(async () => {
        replicaTimings.beatMs = 3_600_000;
        registerBusOnce();
        await startBus();
    });
    beforeEach(async () => {
        await startReplica({ onFenced: () => undefined });
        peer = await createPeer();
        sock = new FakeSocket();
    });
    afterEach(async () => {
        await peer.close();
    });
    afterAll(async () => {
        await stopBus();
        await stopReplica();
    });

    it('a) a hello records which replica and which runner process hold the socket', async () => {
        await helloAs(sock, runner, { instance: 'i1' });
        expect(await runnerRow(runner.id)).toMatchObject({ status: 'online', connected_replica: replicaId(), connected_instance: 'i1' });
        await until(() => peer.received.some((m) => m.t === 'runners.changed'), 'runners.changed');
    });
    it('b) a second process under the same name is refused while a live replica holds the first', async () => {
        await setRunner(runner.id, { status: 'online', connected_replica: peer.id, connected_instance: 'other' });
        await helloAs(sock, runner, { instance: 'i1' });
        expect(sock.sent.at(-1)).toMatchObject({ type: 'refused', reason: 'already_connected' });
        expect(sock.closed?.code).toBe(RUNNER_CLOSE.refused);
        expect(isRunnerOnline(runner.id)).toBe(false);
        expect((await runnerRow(runner.id)).connected_replica).toBe(peer.id);
    });
    it('c) the same runner process reconnecting here takes over from the other replica', async () => {
        await setRunner(runner.id, { status: 'online', connected_replica: peer.id, connected_instance: 'i1' });
        await helloAs(sock, runner, { instance: 'i1' });
        expect(sock.sent.some((m) => m.type === 'welcome')).toBe(true);
        expect((await runnerRow(runner.id)).connected_replica).toBe(replicaId());
    });
    it('d) a runner last held by a replica that is gone is accepted', async () => {
        await setRunner(runner.id, { status: 'online', connected_replica: 'no-such-replica', connected_instance: 'other' });
        await helloAs(sock, runner, { instance: 'i1' });
        expect(sock.sent.some((m) => m.type === 'welcome')).toBe(true);
    });
    it('e) a runner held by another replica is online here too, with what it reported', async () => {
        await setRunner(runner.id, { status: 'online', connected_replica: peer.id, os: 'win32', capabilities: caps });
        await peer.broadcast({ t: 'runners.changed' });
        await until(() => isRunnerOnline(runner.id), 'mirror');
        expect(onlineRunnerIds()).toContain(runner.id);
        expect(runnerInfo(runner.id)).toEqual({ os: 'win32', capabilities: caps });
        expect(takeRunnersOnlinePeak()).toBe(1);
    });
    it('e2) a mirrored row an older runner wrote reads with every Wave 11 field filled', async () => {
        await setRunner(runner.id, { status: 'online', connected_replica: peer.id, os: 'linux', capabilities: { claude: true, logged_in: { gh: false } } });
        await peer.broadcast({ t: 'runners.changed' });
        await until(() => isRunnerOnline(runner.id), 'mirror');
        expect(runnerInfo(runner.id)?.capabilities).toMatchObject({ claude: true, tools: {}, env_keys: [], arch: '', env_file: '', probed_at: '', logged_in: { gh: false, claude: null, gemini: null } });
    });
    it('e3) a capabilities frame (Re-check) updates the connection and the row, and tells the other replicas', async () => {
        await helloAs(sock, runner, { instance: 'i1' });
        peer.received.length = 0;
        sock.receive({ type: 'capabilities', capabilities: { ...CAPS, tools: { java: '21.0.1' }, probed_at: '2026-11-12T10:00:00Z' } });
        await until(() => peer.received.some((m) => m.t === 'runners.changed'), 'runners.changed');
        expect(runnerInfo(runner.id)?.capabilities.tools).toEqual({ java: '21.0.1' });
        expect((await runnerRow(runner.id)).capabilities).toMatchObject({ tools: { java: '21.0.1' }, probed_at: '2026-11-12T10:00:00Z' });
    });
    it('e4) a capabilities frame leaves the row alone once another replica holds the runner; junk is ignored', async () => {
        await helloAs(sock, runner, { instance: 'i1' });
        await setRunner(runner.id, { connected_replica: peer.id });
        peer.received.length = 0;
        sock.receive({ type: 'capabilities', capabilities: { ...CAPS, tools: { make: '4.4' } } });
        await until(() => peer.received.some((m) => m.t === 'runners.changed'), 'runners.changed');
        expect(runnerInfo(runner.id)?.capabilities.tools).toEqual({ make: '4.4' });
        expect((await runnerRow(runner.id)).capabilities).toMatchObject({ tools: {} });
        peer.received.length = 0;
        sock.receive({ type: 'capabilities', capabilities: 'nope' });
        await settle();
        expect(runnerInfo(runner.id)?.capabilities.tools).toEqual({ make: '4.4' });
        expect(peer.received.some((m) => m.t === 'runners.changed')).toBe(false);
    });
    it('e5) a capabilities frame on a replaced socket is ignored', async () => {
        const old = await helloAs(sock, runner, { instance: 'i1' });
        await connect(runner, { instance: 'i1' });
        old.receive({ type: 'capabilities', capabilities: { ...CAPS, tools: { stale: '1' } } });
        await settle();
        expect(runnerInfo(runner.id)?.capabilities.tools).toEqual({});
    });
    it('f) an old socket closing here does not mark offline a runner another replica now holds', async () => {
        await helloAs(sock, runner, { instance: 'i1' });
        await setRunner(runner.id, { connected_replica: peer.id });
        sock.close();
        await settle();
        expect((await runnerRow(runner.id)).status).toBe('online');
    });
    it('g) when the other replica announces it took the runner, the local socket is closed as replaced', async () => {
        await helloAs(sock, runner, { instance: 'i1' });
        await setRunner(runner.id, { connected_replica: peer.id });
        await peer.broadcast({ t: 'runners.changed' });
        await until(() => sock.closed?.code === RUNNER_CLOSE.replaced, 'replaced');
        expect(isRunnerOnline(runner.id)).toBe(true);
        expect((await runnerRow(runner.id)).status).toBe('online');
    });
    it('g2) a mirrored runner that goes offline starts the grace of jobs waiting on it', async () => {
        const drops: string[] = [];
        terminalHooks.drop = (id) => drops.push(id);
        await setRunner(runner.id, { status: 'online', connected_replica: peer.id });
        await refreshRemoteRunners();
        expect(isRunnerOnline(runner.id)).toBe(true);
        await setRunner(runner.id, { status: 'offline', connected_replica: null });
        await peer.broadcast({ t: 'runners.changed' });
        await until(() => !isRunnerOnline(runner.id), 'gone');
        expect(drops).toEqual([runner.id]);
    });
    it('g3) a heartbeat re-claims a row another replica’s late claim left offline', async () => {
        await helloAs(sock, runner, { instance: 'i1' });
        await setRunner(runner.id, { status: 'offline', connected_replica: null });
        sock.receive({ type: 'heartbeat', live_jobs: [], live_sessions: [] });
        await until(async () => (await runnerRow(runner.id)).status === 'online', 'healed');
        expect((await runnerRow(runner.id)).connected_replica).toBe(replicaId());
    });
    it('g4) a heartbeat leaves alone a row another replica holds', async () => {
        await helloAs(sock, runner, { instance: 'i1' });
        await setRunner(runner.id, { status: 'offline', connected_replica: peer.id });
        sock.receive({ type: 'heartbeat', live_jobs: [], live_sessions: [] });
        await settle();
        expect(await runnerRow(runner.id)).toMatchObject({ status: 'offline', connected_replica: peer.id });
    });
    it('g5) a runner held here is not mirrored, and a read older than its claim leaves it alone', async () => {
        await helloAs(sock, runner, { instance: 'i1' });
        await refreshRemoteRunners();
        expect(onlineRunnerIds()).toEqual([runner.id]);
        expect(sock.closed).toBeNull();
    });
    it('h) a dead replica’s runners go offline', async () => {
        await setRunner(runner.id, { status: 'online', connected_replica: 'dead1' });
        await releaseRunnersOf('dead1');
        expect(await runnerRow(runner.id)).toMatchObject({ status: 'offline', connected_replica: null });
    });
    it('i) closeRunnerSockets marks them offline and closes with 1001', async () => {
        await helloAs(sock, runner, { instance: 'i1' });
        await closeRunnerSockets();
        expect(sock.closed?.code).toBe(1001);
        expect(await runnerRow(runner.id)).toMatchObject({ status: 'offline', connected_replica: null });
        expect(isRunnerOnline(runner.id)).toBe(false);
    });
});

describe('across replicas: jobs', () => {
    let peer: Peer;
    let sock: FakeSocket;
    type Sent = { type: string; job_id?: string };
    const setRunner = (id: string, set: Record<string, unknown>) => testDb.updateTable('runners').set(set as never).where('id', '=', id).execute();
    const toRunner = (p: Peer): Sent[] => p.received.filter((m) => m.t === 'runner.to').map((m) => m['msg'] as Sent);
    async function found<T>(fn: () => T | undefined, what: string): Promise<T> {
        let v: T | undefined;
        await until(() => (v = fn()) !== undefined, what);
        return v as T;
    }
    async function remoteRunner(): Promise<void> {
        await setRunner(runner.id, { status: 'online', connected_replica: peer.id, connected_instance: 'i1' });
        await peer.broadcast({ t: 'runners.changed' });
        await until(() => isRunnerOnline(runner.id), 'mirror');
    }
    async function insertJob(v: { runner_id: string; replica_id: string; status: string; agent_run_id?: string }): Promise<string> {
        const id = `job-${Math.random().toString(36).slice(2)}`;
        await testDb.insertInto('runner_jobs').values({ id, type: 'command.run', payload_redacted: '{}', ...v } as never).execute();
        return id;
    }

    beforeAll(async () => {
        replicaTimings.beatMs = 3_600_000;
        registerBusOnce();
        await startBus();
    });
    beforeEach(async () => {
        await startReplica({ onFenced: () => undefined });
        peer = await createPeer();
        sock = new FakeSocket();
    });
    afterEach(async () => {
        await peer.close();
    });
    afterAll(async () => {
        await stopBus();
        await stopReplica();
    });

    it('a) a job for a runner on another replica goes over the bus and its events and result come back', async () => {
        await remoteRunner();
        const lines: string[] = [];
        const p = callRunner<{ ok: number }>(runner.id, 'command.run', { cmd: 'x' }, { onEvent: (_s, l) => lines.push(...l) });
        const start = await found(() => toRunner(peer).find((m) => m.type === 'job.start'), 'start');
        const jobId = start.job_id as string;
        expect(await jobRow(jobId)).toMatchObject({ replica_id: replicaId(), status: 'sent' });
        await peer.sendTo(replicaId(), { t: 'runner.from', runnerId: runner.id, msg: { type: 'job.event', job_id: jobId, stream: 'stdout', lines: ['a', 'b'] } });
        await until(async () => (await jobRow(jobId)).status === 'running', 'running');
        await peer.sendTo(replicaId(), { t: 'runner.from', runnerId: runner.id, msg: { type: 'job.result', job_id: jobId, ok: true, result: { ok: 1 } } });
        await expect(p).resolves.toEqual({ ok: 1 });
        expect(lines).toEqual(['a', 'b']);
        await until(async () => (await jobRow(jobId)).status === 'done', 'done');
        await until(() => toRunner(peer).some((m) => m.type === 'ack' && m.job_id === jobId), 'ack');
    });
    it('a2) a result delivered twice settles once and is acked both times', async () => {
        await remoteRunner();
        const p = callRunner(runner.id, 'command.run', {});
        const start = await found(() => toRunner(peer).find((m) => m.type === 'job.start'), 'start');
        const result = { t: 'runner.from', runnerId: runner.id, msg: { type: 'job.result', job_id: start.job_id, ok: true, result: 1 } };
        await peer.sendTo(replicaId(), result);
        await expect(p).resolves.toBe(1);
        await peer.sendTo(replicaId(), result);
        await until(() => toRunner(peer).filter((m) => m.type === 'ack').length === 2, 'two acks');
    });
    it('b) the holding replica forwards another replica’s result and leaves the ack to it', async () => {
        await connect(runner, { instance: 'i1' }, sock);
        const jobId = await insertJob({ runner_id: runner.id, replica_id: peer.id, status: 'running' });
        sock.receive({ type: 'job.event', job_id: jobId, stream: 'stdout', lines: ['x'] });
        sock.receive({ type: 'job.result', job_id: jobId, ok: true, result: 7 });
        await until(() => peer.received.some((m) => m.t === 'runner.from' && (m['msg'] as Sent).type === 'job.result' && (m['msg'] as Sent).job_id === jobId), 'forwarded');
        expect(peer.received.filter((m) => m.t === 'runner.from').map((m) => (m['msg'] as Sent).type)).toEqual(['job.event', 'job.result']);
        expect(sock.sent.some((m) => m.type === 'ack')).toBe(false);
        await peer.sendTo(replicaId(), { t: 'runner.to', runnerId: runner.id, msg: { type: 'ack', job_id: jobId } });
        await until(() => sock.sent.some((m) => m.type === 'ack' && m.job_id === jobId), 'ack');
    });
    it('c) a result nobody is waiting for is acked and dropped', async () => {
        await connect(runner, { instance: 'i1' }, sock);
        const lost = await insertJob({ runner_id: runner.id, replica_id: 'dead1', status: 'lost' });
        const orphan = await insertJob({ runner_id: runner.id, replica_id: 'dead2', status: 'running' });
        sock.receive({ type: 'job.result', job_id: lost, ok: true, result: 1 });
        sock.receive({ type: 'job.result', job_id: orphan, ok: true, result: 1 });
        sock.receive({ type: 'job.result', job_id: 'unknown-job', ok: true, result: 1 });
        await until(() => sock.of('ack').length === 3, 'three acks');
        expect(peer.received.some((m) => m.t === 'runner.from')).toBe(false);
    });
    it('d) when the runner moves to a third replica the job start is sent again, there', async () => {
        await remoteRunner();
        const peer2 = await createPeer();
        try {
            const p = callRunner(runner.id, 'command.run', {});
            p.catch(() => undefined);
            const start = await found(() => toRunner(peer).find((m) => m.type === 'job.start'), 'start');
            await setRunner(runner.id, { connected_replica: peer2.id });
            await peer2.broadcast({ t: 'runners.changed' });
            await until(() => toRunner(peer2).some((m) => m.type === 'job.start' && m.job_id === start.job_id), 'resent start');
        } finally {
            await peer2.close();
        }
    });
    it('d2) when a runner held here moves to another replica its job start follows it', async () => {
        await connect(runner, { instance: 'i1' }, sock);
        const p = callRunner(runner.id, 'command.run', {});
        p.catch(() => undefined);
        await until(() => sock.of('job.start').length === 1, 'start');
        const jobId = sock.of('job.start')[0]!.job_id;
        await setRunner(runner.id, { connected_replica: peer.id });
        await peer.broadcast({ t: 'runners.changed' });
        await until(() => toRunner(peer).some((m) => m.type === 'job.start' && m.job_id === jobId), 'start follows');
        expect(sock.closed?.code).toBe(RUNNER_CLOSE.replaced);
    });
    it('e) when the runner disappears everywhere the job fails after the grace period', async () => {
        runnerTimings.graceMs = 100;
        await remoteRunner();
        const p = callRunner(runner.id, 'command.run', {});
        p.catch(() => undefined);
        await found(() => toRunner(peer).find((m) => m.type === 'job.start'), 'start');
        await setRunner(runner.id, { status: 'offline', connected_replica: null });
        await peer.broadcast({ t: 'runners.changed' });
        await expect(p).rejects.toBeInstanceOf(RunnerGoneError);
    });
    it('f) after the bus reconnects, the start of every remote job is sent again so a missed result is resent', async () => {
        await remoteRunner();
        const p = callRunner(runner.id, 'command.run', {});
        p.catch(() => undefined);
        await until(() => toRunner(peer).filter((m) => m.type === 'job.start').length === 1, 'start');
        for (const hook of busHooks.reconnected) hook();
        await until(() => toRunner(peer).filter((m) => m.type === 'job.start').length === 2, 'resent');
    });
    it('f2) another replica’s bus reconnecting also resends the starts', async () => {
        await remoteRunner();
        const p = callRunner(runner.id, 'command.run', {});
        p.catch(() => undefined);
        await until(() => toRunner(peer).filter((m) => m.type === 'job.start').length === 1, 'start');
        await peer.broadcast({ t: 'runner.resync' });
        await until(() => toRunner(peer).filter((m) => m.type === 'job.start').length === 2, 'resent');
    });
    it('g) Stop reaches a job this replica did not start', async () => {
        const agentId = await insertAgent();
        await testDb.insertInto('agent_runs').values({ id: 'ar-x', agent_id: agentId, status: 'in_progress' } as never).execute();
        await remoteRunner();
        const jobId = await insertJob({ runner_id: runner.id, replica_id: peer.id, status: 'running', agent_run_id: 'ar-x' });
        expect(await cancelAgentRunJob('ar-x')).toBe(true);
        await until(() => toRunner(peer).some((m) => m.type === 'job.cancel' && m.job_id === jobId), 'cancel');
        expect((await jobRow(jobId)).status).toBe('cancelled');
    });
    it('g2) a cancelled job’s result still reaches the replica that waits for it', async () => {
        await connect(runner, { instance: 'i1' }, sock);
        const jobId = await insertJob({ runner_id: runner.id, replica_id: peer.id, status: 'cancelled' });
        sock.receive({ type: 'job.result', job_id: jobId, ok: false, error: 'cancelled' });
        await until(() => peer.received.some((m) => m.t === 'runner.from'), 'forwarded');
    });
    it('g3) a job whose waiting replica died while the holder relayed it is cancelled at its next event', async () => {
        await connect(runner, { instance: 'i1' }, sock);
        const caller = await createPeer();
        try {
            const jobId = await insertJob({ runner_id: runner.id, replica_id: caller.id, status: 'running' });
            const event = { type: 'job.event', job_id: jobId, stream: 'stdout', lines: ['x'] };
            sock.receive(event);
            await until(() => caller.received.some((m) => m.t === 'runner.from'), 'relayed');
            await testDb.updateTable('runner_jobs').set({ status: 'lost' }).where('id', '=', jobId).execute();
            await testDb.deleteFrom('api_replicas').where('id', '=', caller.id).execute();
            await refreshLive();
            sock.receive(event);
            await until(() => sock.of('job.cancel').some((m) => m.job_id === jobId), 'cancel');
            expect(caller.received.filter((m) => m.t === 'runner.from')).toHaveLength(1);
        } finally {
            await caller.close();
        }
    });
    it('g4) a Stop that outran the job start is repeated by the holder at the first event', async () => {
        await connect(runner, { instance: 'i1' }, sock);
        const jobId = await insertJob({ runner_id: runner.id, replica_id: peer.id, status: 'cancelled' });
        sock.receive({ type: 'job.event', job_id: jobId, stream: 'stdout', lines: ['x'] });
        await until(() => sock.of('job.cancel').some((m) => m.job_id === jobId), 'cancel');
        await until(() => peer.received.some((m) => m.t === 'runner.from'), 'still relayed');
    });
    it('g5) a frame naming another runner’s job is not relayed', async () => {
        await connect(runner, { instance: 'i1' }, sock);
        const other = await makeRunner('desk');
        const jobId = await insertJob({ runner_id: other.id, replica_id: peer.id, status: 'running' });
        sock.receive({ type: 'job.result', job_id: jobId, ok: true, result: 1 });
        await until(() => sock.of('ack').length === 1, 'acked');
        expect(peer.received.some((m) => m.t === 'runner.from')).toBe(false);
    });
    it('h) a revoke on another replica closes the socket here and fails this replica’s jobs at once', async () => {
        await connect(runner, { instance: 'i1' }, sock);
        const p = callRunner(runner.id, 'command.run', {});
        await until(() => sock.of('job.start').length === 1, 'start');
        await setRunner(runner.id, { revoked_at: new Date().toISOString() });
        await peer.broadcast({ t: 'runner.revoked', runnerId: runner.id });
        await expect(p).rejects.toBeInstanceOf(RunnerGoneError);
        expect(sock.closed?.code).toBe(RUNNER_CLOSE.refused);
    });
    it('h3) a revoke message for a runner the database does not show revoked is ignored', async () => {
        await connect(runner, { instance: 'i1' }, sock);
        await peer.broadcast({ t: 'runner.revoked', runnerId: runner.id });
        await new Promise((r) => setTimeout(r, 200));
        expect(sock.closed).toBeNull();
    });
    it('h4) a runner re-keyed on another replica loses its socket here', async () => {
        await connect(runner, { instance: 'i1' }, sock);
        await setRunner(runner.id, { token_hash: 'h-rotated' });
        await peer.broadcast({ t: 'runner.revoked', runnerId: runner.id });
        await until(() => sock.closed?.code === RUNNER_CLOSE.refused, 'closed');
    });
    it('h5) a revoke message for a runner the database does not know is ignored; a revoke fails only that runner’s jobs', async () => {
        await connect(runner, { instance: 'i1' }, sock);
        await peer.broadcast({ t: 'runner.revoked', runnerId: 'runner-gone-from-the-db' });
        const other = await makeRunner('desk');
        const otherSock = new FakeSocket();
        await connect(other, { instance: 'i2' }, otherSock);
        const mine = callRunner(other.id, 'command.run', {});
        await until(() => otherSock.of('job.start').length === 1, 'start on desk');
        await setRunner(runner.id, { revoked_at: new Date().toISOString() });
        await peer.broadcast({ t: 'runner.revoked', runnerId: runner.id });
        await until(() => sock.closed?.code === RUNNER_CLOSE.refused, 'closed');
        expect(otherSock.closed).toBeNull();
        otherSock.receive({ type: 'job.result', job_id: otherSock.of('job.start')[0]!.job_id, ok: true, result: { still: 'here' } });
        await expect(mine).resolves.toEqual({ still: 'here' });
    });
    it('h2) a revoke here is announced to the other replicas', async () => {
        await connect(runner, { instance: 'i1' }, sock);
        disconnectRunner(runner.id, 'revoked');
        await until(() => peer.received.some((m) => m.t === 'runner.revoked' && m['runnerId'] === runner.id), 'announced');
    });
    it('i) a hello that still runs a job the server gave up on is told to cancel it', async () => {
        const lost = await insertJob({ runner_id: runner.id, replica_id: 'dead1', status: 'lost' });
        const live = await insertJob({ runner_id: runner.id, replica_id: peer.id, status: 'running' });
        await connect(runner, { instance: 'i1', live_jobs: [lost, live] }, sock);
        await until(() => sock.of('job.cancel').length > 0, 'cancel');
        expect(sock.of('job.cancel')).toEqual([{ type: 'job.cancel', job_id: lost }]);
    });
    it('j) a dead replica’s jobs are lost and cancelled on the runner', async () => {
        await connect(runner, { instance: 'i1' }, sock);
        const jobId = await insertJob({ runner_id: runner.id, replica_id: 'dead1', status: 'running' });
        // A replica stopped while a job was only sent (a terminal's checkout cleanup at shutdown, T3) leaves it 'sent'.
        const sent = await insertJob({ runner_id: runner.id, replica_id: 'dead1', status: 'sent' });
        const other = await insertJob({ runner_id: runner.id, replica_id: peer.id, status: 'running' });
        await loseJobsOf('dead1');
        expect((await jobRow(jobId)).status).toBe('lost');
        expect((await jobRow(sent)).status).toBe('lost');
        expect((await jobRow(other)).status).toBe('running');
        expect(sock.of('job.cancel')).toEqual(expect.arrayContaining([{ type: 'job.cancel', job_id: jobId }, { type: 'job.cancel', job_id: sent }]));
        expect(sock.of('job.cancel')).toHaveLength(2);
    });
});
