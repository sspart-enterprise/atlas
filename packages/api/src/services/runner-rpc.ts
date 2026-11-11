import { randomUUID } from 'node:crypto';
import {
    RUNNER_CLOSE,
    RUNNER_PROTOCOL_VERSION,
    type IRunnerCapabilities,
    type RunnerJobType,
    type RunnerToServer,
    type ServerToRunner,
} from '@atlas/shared';
import { sql } from 'kysely';
import { db } from '../db/kysely-client.js';
import { appLog } from './app-log.js';
import { publicOrigin } from './principal.js';
import { replicaHooks, replicaId, replicaTimings } from './replica.js';
import { busBroadcast, busHooks, onBus } from './replica-bus.js';
import type { RunnerRow } from './runners.js';

// The runner gateway and `callRunner`. Each connected
// runner holds one socket; a job is a promise here that its `job.result`
// settles. A runner that drops keeps its jobs for a grace period: if it
// reconnects (laptop sleep, Wi-Fi blip) and still runs them, they reattach;
// if not, they fail with `RunnerGoneError` and the engine parks the run
// `runner_offline`.
//
// A runner's socket is held by one API replica (`runners.connected_replica`);
// every other replica mirrors it from the database (`remote`) so it is online
// everywhere. A server restart drops in-flight promises; `reconcileWorkflowRuns`
// is the backstop, and a result the runner resends afterwards is acknowledged
// and dropped.

/** Mutable so tests can shrink the windows; production never changes them. */
export const runnerTimings = {
    /** No heartbeat for this long: the connection is dead (spec: 60 s). */
    leaseMs: 60_000,
    /** A dropped runner's jobs wait this long to reattach (spec: 5 min). */
    graceMs: 5 * 60_000,
    sweepMs: 5_000,
    helloTimeoutMs: 10_000,
};

/** The runner is offline, revoked, or dropped and did not come back within the grace period. */
export class RunnerGoneError extends Error {
    constructor(
        public readonly runnerId: string,
        message: string,
    ) {
        super(message);
        this.name = 'RunnerGoneError';
    }
}

interface ISocket {
    send(data: string): void;
    close(code?: number, reason?: string): void;
    terminate?(): void;
    on(event: 'message', cb: (data: Buffer | string) => void): void;
    on(event: 'close', cb: () => void): void;
}

interface IConnection {
    runner: RunnerRow;
    socket: ISocket;
    instance: string;
    os: string;
    capabilities: IRunnerCapabilities;
    lastSeen: number;
    liveJobs: Set<string>;
    /** Set once this replica's claim on the row committed; see `refreshRemoteRunners`. */
    claimSeq: number | null;
}

interface IPendingJob {
    id: string;
    runnerId: string;
    type: RunnerJobType;
    payload: unknown;
    agentRunId: string | null;
    onEvent?: ((stream: string, lines: string[]) => void) | undefined;
    resolve: (result: unknown) => void;
    reject: (err: Error) => void;
    timeout: NodeJS.Timeout | null;
    grace: NodeJS.Timeout | null;
}

const connections = new Map<string, IConnection>();
const pending = new Map<string, IPendingJob>();
/** Runners whose socket another live replica holds, as read from `runners`. */
let remote = new Map<string, { replica: string; os: string; capabilities: IRunnerCapabilities }>();
let claimSeq = 0;
let onlinePeak = 0;

/** Set by `terminal-relay.ts`: PTY traffic and the moments a runner arrives or leaves. */
export const terminalHooks: {
    message: ((runnerId: string, msg: Extract<RunnerToServer, { type: 'pty.data' | 'session.status' }>) => void) | null;
    hello: ((runnerId: string, liveSessions: string[]) => Promise<void>) | null;
    drop: ((runnerId: string) => void) | null;
} = { message: null, hello: null, drop: null };
/** Set by `workflow-engine.ts`: continues the runs a runner's absence parked, then kicks dispatch. */
export const workflowHooks: { online: ((runnerId: string) => Promise<void>) | null } = { online: null };
let sweeper: NodeJS.Timeout | null = null;

function send(socket: ISocket, msg: ServerToRunner): void {
    try {
        socket.send(JSON.stringify(msg));
    } catch {
        /* the close handler takes it from here */
    }
}

/** A message outside any job (PTY input, attach/detach). False when the runner is not connected. */
export function sendToRunner(runnerId: string, msg: ServerToRunner): boolean {
    const conn = connections.get(runnerId);
    if (!conn) return false;
    send(conn.socket, msg);
    return true;
}

export function isRunnerOnline(runnerId: string): boolean {
    return connections.has(runnerId) || remote.has(runnerId);
}

export function onlineRunnerIds(): string[] {
    return [...new Set([...connections.keys(), ...remote.keys()])];
}

/** What a connected runner reported in its hello; null when it is not connected. */
export function runnerInfo(runnerId: string): { os: string; capabilities: IRunnerCapabilities } | null {
    const c = connections.get(runnerId) ?? remote.get(runnerId);
    return c ? { os: c.os, capabilities: c.capabilities } : null;
}

const onlineCount = (): number => onlineRunnerIds().length;

/** Check-in: the most runners online at once since the last read; the read resets it. */
export function takeRunnersOnlinePeak(): number {
    const now = onlineCount();
    const peak = Math.max(onlinePeak, now);
    onlinePeak = now;
    return peak;
}

async function setJobStatus(jobId: string, status: 'running' | 'done' | 'failed' | 'lost' | 'cancelled', result?: unknown): Promise<void> {
    const now = new Date().toISOString();
    await db
        .updateTable('runner_jobs')
        .set({
            status,
            ...(status === 'running' ? { started_at: now } : { finished_at: now }),
            ...(result !== undefined ? { result: JSON.stringify(result) } : {}),
        })
        .where('id', '=', jobId)
        .where('status', 'in', status === 'running' ? ['sent'] : ['queued', 'sent', 'running'])
        .execute()
        .catch((err: unknown) => appLog().warn({ err, jobId }, '[runner] job status write failed'));
}

function settle(job: IPendingJob): void {
    pending.delete(job.id);
    if (job.timeout) clearTimeout(job.timeout);
    if (job.grace) clearTimeout(job.grace);
}

/** A dropped runner's job did not come back in time. */
function loseJob(job: IPendingJob, why: string): void {
    settle(job);
    void setJobStatus(job.id, 'lost');
    job.reject(new RunnerGoneError(job.runnerId, why));
}

function startGrace(runnerId: string): void {
    for (const job of pending.values()) {
        if (job.runnerId !== runnerId || job.grace) continue;
        job.grace = setTimeout(() => loseJob(job, 'The runner went offline and did not come back in time'), runnerTimings.graceMs);
        job.grace.unref?.();
    }
}

/** Only while this replica still holds the row: another replica may have taken the runner since. */
async function markOffline(runnerId: string): Promise<void> {
    await db
        .updateTable('runners')
        .set({ status: 'offline', connected_replica: null })
        .where('id', '=', runnerId)
        .where('connected_replica', '=', replicaId())
        .execute()
        .catch(() => undefined);
}

function dropConnection(conn: IConnection): void {
    if (connections.get(conn.runner.id) !== conn) return;
    connections.delete(conn.runner.id);
    startGrace(conn.runner.id);
    void markOffline(conn.runner.id).then(() => busBroadcast({ t: 'runners.changed' }));
    terminalHooks.drop?.(conn.runner.id);
}

/** A runner another replica held is gone: its jobs here wait out their grace. */
function onRunnerGone(runnerId: string): void {
    startGrace(runnerId);
    terminalHooks.drop?.(runnerId);
}

/** A runner now held by another replica (new, or moved there). Task 7 routes its jobs. */
function onRunnerMoved(_runnerId: string): void {}

let refreshing: Promise<void> = Promise.resolve();

/**
 * Re-read which runners other live replicas hold. Serialized so an older read
 * never lands after a newer one; idempotent, so a redelivered or missed
 * `runners.changed` only costs a read.
 */
export function refreshRemoteRunners(): Promise<void> {
    refreshing = refreshing.catch(() => undefined).then(readRemote);
    return refreshing;
}

async function readRemote(): Promise<void> {
    const seqAtRead = claimSeq;
    const rows = await db
        .selectFrom('runners')
        .select(['id', 'os', 'capabilities', 'connected_replica'])
        .where('status', '=', 'online')
        .where('revoked_at', 'is', null)
        .where('connected_replica', '!=', replicaId())
        .where('connected_replica', 'in', (qb) =>
            qb
                .selectFrom('api_replicas')
                .select('id')
                .where('heartbeat_at', '>', sql<Date>`now() - make_interval(secs => ${replicaTimings.deadMs / 1000})`),
        )
        .execute();
    const prev = remote;
    const next = new Map<string, { replica: string; os: string; capabilities: IRunnerCapabilities }>();
    for (const r of rows) {
        // Not null: filtered by the `in` above. `os`/`capabilities` are written by the same hello that claims.
        next.set(r.id, { replica: r.connected_replica as string, os: r.os ?? '', capabilities: r.capabilities as IRunnerCapabilities });
    }
    remote = next;
    for (const [id, info] of next) {
        const conn = connections.get(id);
        if (conn) {
            // A socket whose claim committed after this read started is newer than the row we read:
            // it stays, and the runner is not mirrored.
            if (conn.claimSeq === null || conn.claimSeq > seqAtRead) {
                next.delete(id);
                continue;
            }
            // The runner process moved to another replica.
            connections.delete(id);
            conn.socket.close(RUNNER_CLOSE.replaced, 'replaced');
        }
        if (prev.get(id)?.replica !== info.replica) onRunnerMoved(id);
    }
    for (const id of prev.keys()) if (!next.has(id) && !connections.has(id)) onRunnerGone(id);
    onlinePeak = Math.max(onlinePeak, onlineCount());
}

/** Dead hook: the runners a dead replica held are offline until they reconnect to a live one. */
export async function releaseRunnersOf(deadId: string): Promise<void> {
    await db.updateTable('runners').set({ status: 'offline', connected_replica: null }).where('connected_replica', '=', deadId).execute();
    busBroadcast({ t: 'runners.changed' });
    await refreshRemoteRunners();
}

/** Shutdown: hand every local runner back; each reconnects (to a live replica) by itself. */
export async function closeRunnerSockets(): Promise<void> {
    const conns = [...connections.values()];
    connections.clear();
    await Promise.all(conns.map((c) => markOffline(c.runner.id)));
    for (const c of conns) c.socket.close(1001, 'server shutting down');
    busBroadcast({ t: 'runners.changed' });
}

/** Called from main.ts (not at module load: replica-bus → replica → … → runner-rpc is an import cycle). */
export function registerRunnerBus(): void {
    onBus('runners.changed', refreshRemoteRunners);
    replicaHooks.beat.push(refreshRemoteRunners);
    replicaHooks.dead.push(releaseRunnersOf);
    busHooks.reconnected.push(() => {
        refreshRemoteRunners().catch((err: unknown) => appLog().warn({ err }, '[runner] presence refresh after reconnect failed'));
    });
}

/** Close a runner's socket (revoke, user deactivated). Its jobs fail at once: it is not coming back. */
export function disconnectRunner(runnerId: string, reason: 'revoked'): void {
    const conn = connections.get(runnerId);
    if (conn) {
        send(conn.socket, { type: 'refused', reason, message: 'This runner was revoked. Configure it again to reconnect.' });
        connections.delete(runnerId);
        conn.socket.close(RUNNER_CLOSE.refused, 'revoked');
    }
    for (const job of pending.values()) if (job.runnerId === runnerId) loseJob(job, 'The runner was revoked');
}

function ensureSweeper(): void {
    if (sweeper) return;
    sweeper = setInterval(() => {
        const cutoff = Date.now() - runnerTimings.leaseMs;
        for (const conn of connections.values()) {
            if (conn.lastSeen >= cutoff) continue;
            appLog().warn({ runnerId: conn.runner.id }, '[runner] no heartbeat — offline');
            dropConnection(conn);
            if (conn.socket.terminate) conn.socket.terminate();
            else conn.socket.close();
        }
    }, runnerTimings.sweepMs);
    sweeper.unref?.();
}

async function onHello(
    socket: ISocket,
    runner: RunnerRow,
    msg: Extract<RunnerToServer, { type: 'hello' }>,
    accepted: (conn: IConnection) => void,
): Promise<void> {
    if (msg.protocol !== RUNNER_PROTOCOL_VERSION) {
        send(socket, {
            type: 'refused',
            reason: 'version',
            message: `Update your runner: this server speaks runner protocol ${RUNNER_PROTOCOL_VERSION}, yours speaks ${msg.protocol}. Reinstall it: npm i -g ${publicOrigin()}/runner/atlas-runner.tgz`,
        });
        socket.close(RUNNER_CLOSE.refused, 'version');
        return;
    }
    const existing = connections.get(runner.id);
    if (existing && existing.instance !== msg.instance) {
        // One configured name is one runner; its workspace and locks are single-owner.
        send(socket, { type: 'refused', reason: 'already_connected', message: `Runner "${runner.name}" is already connected from another process.` });
        socket.close(RUNNER_CLOSE.refused, 'already connected');
        return;
    }
    if (existing) {
        // The same process reconnecting before its old socket was noticed dead.
        connections.delete(runner.id);
        existing.socket.close(RUNNER_CLOSE.replaced, 'replaced');
    }
    const conn: IConnection = {
        runner,
        socket,
        instance: msg.instance,
        os: msg.os,
        capabilities: msg.capabilities,
        lastSeen: Date.now(),
        liveJobs: new Set(msg.live_jobs),
        claimSeq: null,
    };
    connections.set(runner.id, conn);
    // Accept traffic (and a close) from here on, not after the awaits below:
    // a result or PTY frame the runner sends right after `welcome` would
    // otherwise be dropped, and a socket closing mid-hello never deregistered.
    accepted(conn);
    ensureSweeper();
    const deadAfter = sql<Date>`now() - make_interval(secs => ${replicaTimings.deadMs / 1000})`;
    // The claim: refused while a live replica holds a different process under this name.
    // The same process (it moved, or the old socket is not noticed dead yet) takes over.
    const claimed = await db
        .updateTable('runners')
        .set({
            status: 'online',
            last_seen_at: new Date().toISOString(),
            hostname: msg.hostname,
            os: msg.os,
            version: msg.version,
            capabilities: JSON.stringify(msg.capabilities),
            workspace_path: msg.workspace_path,
            connected_replica: replicaId(),
            connected_instance: msg.instance,
        })
        .where('id', '=', runner.id)
        .where((eb) =>
            eb.or([
                eb('connected_replica', 'is', null),
                eb('connected_replica', '=', replicaId()),
                eb('status', '=', 'offline'),
                eb('connected_instance', '=', msg.instance),
                eb('connected_replica', 'not in', eb.selectFrom('api_replicas').select('id').where('heartbeat_at', '>', deadAfter)),
            ]),
        )
        .returning('id')
        .executeTakeFirst();
    if (!claimed) {
        if (connections.get(runner.id) === conn) connections.delete(runner.id);
        send(socket, { type: 'refused', reason: 'already_connected', message: `Runner "${runner.name}" is already connected from another process.` });
        socket.close(RUNNER_CLOSE.refused, 'already connected');
        return;
    }
    conn.claimSeq = ++claimSeq;
    onlinePeak = Math.max(onlinePeak, onlineCount());
    // The socket closed while the row was written: its jobs are in their grace period now,
    // and the offline write may have run before the claim landed.
    if (connections.get(runner.id) !== conn) {
        if (!connections.has(runner.id)) void markOffline(runner.id);
        return;
    }
    send(socket, { type: 'welcome', runner_id: runner.id, name: runner.name });
    busBroadcast({ t: 'runners.changed' });
    await (terminalHooks.hello?.(runner.id, msg.live_sessions) ?? Promise.resolve()).catch((err: unknown) => appLog().warn({ err }, '[runner] session reconcile failed'));
    if (connections.get(runner.id) !== conn) return;
    // Reattach: every job this runner owes us is either still running there
    // (it keeps going), answered while we were apart (it resends the result),
    // or never arrived (the resent start runs it). `job.start` is idempotent
    // on the runner, so resending is always safe.
    for (const job of pending.values()) {
        if (job.runnerId !== runner.id) continue;
        if (job.grace) {
            clearTimeout(job.grace);
            job.grace = null;
        }
        if (!conn.liveJobs.has(job.id)) send(socket, { type: 'job.start', job_id: job.id, job_type: job.type, payload: job.payload });
    }
    // Not awaited: resuming spawns steps, and the hello must not wait on them.
    onlineWork = (workflowHooks.online?.(runner.id) ?? Promise.resolve()).catch((err: unknown) => appLog().warn({ err }, '[runner] resuming parked runs failed'));
}

let onlineWork: Promise<void> = Promise.resolve();
/** Tests: the last hello's resume + dispatch kick, so a test starts from a settled runner. */
export function runnerOnlineSettled(): Promise<void> {
    return onlineWork;
}

async function onResult(socket: ISocket, msg: Extract<RunnerToServer, { type: 'job.result' }>): Promise<void> {
    const job = pending.get(msg.job_id);
    if (job) {
        settle(job);
        // An agent run's full transcript is in agent_runs already; keep the job row small. A command's
        // output is masked only with what the runner was sent, so it is never stored here (ADR 0036).
        const r = msg.ok ? (msg.result as { exit?: unknown; kind?: unknown; exit_code?: unknown; log_path?: unknown }) : null;
        const stored = !msg.ok
            ? { error: msg.error }
            : job.type === 'agent.run'
              ? { exit: r?.exit ?? null }
              : job.type === 'command.run'
                ? { kind: r?.kind ?? null, exit_code: r?.exit_code ?? null, log_path: r?.log_path ?? null }
                : msg.result;
        await setJobStatus(job.id, msg.ok ? 'done' : 'failed', stored);
        if (msg.ok) job.resolve(msg.result);
        else job.reject(new Error(msg.error));
    }
    // Acknowledge even an unknown job: the runner may forget it either way.
    send(socket, { type: 'ack', job_id: msg.job_id });
}

/** Wire one accepted `/api/runners/connect` socket. The principal hook already checked the token. */
export function attachRunnerSocket(socket: ISocket, runner: RunnerRow): void {
    let conn: IConnection | null = null;
    const helloTimer = setTimeout(() => {
        if (!conn) socket.close(1008, 'no hello');
    }, runnerTimings.helloTimeoutMs);
    socket.on('message', (data) => {
        let msg: RunnerToServer;
        try {
            msg = JSON.parse(data.toString()) as RunnerToServer;
        } catch {
            return;
        }
        if (msg.type === 'hello') {
            clearTimeout(helloTimer);
            void onHello(socket, runner, msg, (c) => {
                conn = c;
            })
                .catch((err: unknown) => appLog().error({ err }, '[runner] hello failed'));
            return;
        }
        if (!conn) return;
        conn.lastSeen = Date.now();
        if (msg.type === 'heartbeat') {
            conn.liveJobs = new Set(msg.live_jobs);
            if (connections.get(runner.id) !== conn) return;
            // Also re-claims a released row: another replica's late claim can find its socket gone and
            // mark the runner offline while this replica holds the live one.
            void db
                .updateTable('runners')
                .set({ last_seen_at: new Date().toISOString(), status: 'online', connected_replica: replicaId() })
                .where('id', '=', runner.id)
                .where((eb) => eb.or([eb('connected_replica', '=', replicaId()), eb('connected_replica', 'is', null)]))
                .execute()
                .catch(() => undefined);
        } else if (msg.type === 'job.event') {
            const job = pending.get(msg.job_id);
            if (job?.onEvent) job.onEvent(msg.stream, msg.lines);
            if (job && !conn.liveJobs.has(job.id)) {
                conn.liveJobs.add(job.id);
                void setJobStatus(job.id, 'running');
            }
        } else if (msg.type === 'pty.data' || msg.type === 'session.status') {
            terminalHooks.message?.(runner.id, msg);
        } else if (msg.type === 'job.result') {
            void onResult(socket, msg).catch((err: unknown) => appLog().error({ err }, '[runner] result failed'));
        }
    });
    socket.on('close', () => {
        clearTimeout(helloTimer);
        if (conn) dropConnection(conn);
    });
}

/** Payload keys that never reach `runner_jobs.payload_redacted`. */
const SECRET_KEYS = new Set(['run_token', 'session_token', 'setup', 'redact', 'bundle', 'home_files', 'body', 'prompt', 'body_sh', 'evidence', 'initial_prompt']);

function redactPayload(payload: unknown): Record<string, unknown> {
    if (!payload || typeof payload !== 'object') return {};
    return Object.fromEntries(Object.entries(payload as Record<string, unknown>).filter(([k]) => !SECRET_KEYS.has(k)));
}

export interface ICallRunnerOptions {
    onEvent?: (stream: string, lines: string[]) => void;
    timeoutMs?: number;
    workflowRunId?: string | null;
    agentRunId?: string | null;
    cliSessionId?: string | null;
}

/**
 * Send one job to a runner and wait for its result. Rejects with
 * `RunnerGoneError` when the runner is not connected, is revoked, or drops and
 * does not reattach within the grace period.
 */
export async function callRunner<T>(runnerId: string, type: RunnerJobType, payload: unknown, opts: ICallRunnerOptions = {}): Promise<T> {
    const conn = connections.get(runnerId);
    if (!conn) {
        const row = await db.selectFrom('runners').select('name').where('id', '=', runnerId).executeTakeFirst();
        throw new RunnerGoneError(runnerId, `Runner ${row?.name ?? runnerId} is offline`);
    }
    const id = randomUUID();
    await db
        .insertInto('runner_jobs')
        .values({
            id,
            runner_id: runnerId,
            type,
            status: 'sent',
            payload_redacted: JSON.stringify(redactPayload(payload)),
            workflow_run_id: opts.workflowRunId ?? null,
            agent_run_id: opts.agentRunId ?? null,
            cli_session_id: opts.cliSessionId ?? null,
        })
        .execute();
    return new Promise<T>((resolve, reject) => {
        const job: IPendingJob = {
            id,
            runnerId,
            type,
            payload,
            agentRunId: opts.agentRunId ?? null,
            onEvent: opts.onEvent,
            resolve: resolve as (r: unknown) => void,
            reject,
            timeout: null,
            grace: null,
        };
        if (opts.timeoutMs) {
            job.timeout = setTimeout(() => {
                settle(job);
                void setJobStatus(id, 'failed', { error: 'timeout' });
                const c = connections.get(runnerId);
                if (c) send(c.socket, { type: 'job.cancel', job_id: id });
                reject(new Error(`The runner did not answer within ${opts.timeoutMs} ms`));
            }, opts.timeoutMs);
        }
        pending.set(id, job);
        send(conn.socket, { type: 'job.start', job_id: id, job_type: type, payload });
    });
}

/** Stop the runner job executing an agent run (Stop on a run page). */
export function cancelAgentRunJob(agentRunId: string): boolean {
    for (const job of pending.values()) {
        if (job.agentRunId !== agentRunId) continue;
        const c = connections.get(job.runnerId);
        if (c) send(c.socket, { type: 'job.cancel', job_id: job.id });
        void setJobStatus(job.id, 'cancelled');
        return true;
    }
    return false;
}

/** Test hook: forget every connection and job. */
export function resetRunnerGateway(): void {
    for (const c of connections.values()) c.socket.close();
    connections.clear();
    remote = new Map();
    for (const job of pending.values()) settle(job);
    pending.clear();
    onlinePeak = 0;
    if (sweeper) clearInterval(sweeper);
    sweeper = null;
}
