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
import { liveReplicaIds, replicaHooks, replicaId, replicaTimings } from './replica.js';
import { busBroadcast, busHooks, busSendTo, onBus } from './replica-bus.js';
import { normalizeCapabilities } from './runner-capabilities.js';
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
// everywhere. A job is a promise on the replica that called `callRunner`
// (`runner_jobs.replica_id`); the holder is a pipe: `runner.to` carries frames
// down to the socket, `runner.from` carries a job's events and result back up.
// A server restart drops in-flight promises; `reconcileWorkflowRuns` is the
// backstop, and a result the runner resends afterwards is acknowledged and
// dropped.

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
    /** The token hash the claim saw; a `runner.revoked` from another replica closes the socket only if the row was revoked or re-keyed since. */
    tokenHash: string | null;
}

interface IPendingJob {
    id: string;
    runnerId: string;
    type: RunnerJobType;
    payload: unknown;
    onEvent?: ((stream: string, lines: string[]) => void) | undefined;
    resolve: (result: unknown) => void;
    reject: (err: Error) => void;
    timeout: NodeJS.Timeout | null;
    grace: NodeJS.Timeout | null;
    running: boolean;
}

const connections = new Map<string, IConnection>();
const pending = new Map<string, IPendingJob>();

export function gatewayCounts(): { sockets: number; pending: number } {
    return { sockets: connections.size, pending: pending.size };
}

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

/** To the runner's socket here, or over the bus to the replica holding it. False when no live replica holds it. */
export function sendToRunner(runnerId: string, msg: ServerToRunner): boolean {
    const conn = connections.get(runnerId);
    if (conn) {
        send(conn.socket, msg);
        return true;
    }
    const held = remote.get(runnerId);
    if (!held) return false;
    busSendTo(held.replica, { t: 'runner.to', runnerId, msg });
    return true;
}

const resend = (job: IPendingJob): boolean => sendToRunner(job.runnerId, { type: 'job.start', job_id: job.id, job_type: job.type, payload: job.payload });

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
    forgetRoutes(conn.runner.id);
    startGrace(conn.runner.id);
    void markOffline(conn.runner.id).then(() => busBroadcast({ t: 'runners.changed' }));
    terminalHooks.drop?.(conn.runner.id);
}

/** A runner another replica held is gone: its jobs here wait out their grace. */
function onRunnerGone(runnerId: string): void {
    startGrace(runnerId);
    terminalHooks.drop?.(runnerId);
}

/** A runner now held by another replica (new, or moved there): its jobs follow it. The runner ignores a start it is running and resends the result of one it finished. */
function onRunnerMoved(runnerId: string): void {
    for (const job of pending.values()) {
        if (job.runnerId !== runnerId) continue;
        if (job.grace) clearTimeout(job.grace);
        job.grace = null;
        resend(job);
    }
}

/** A frame sent while a bus connection was down is gone: resend every remote job's start, so a missed result comes back. */
// ponytail: resends every remote job's full payload, once per reconnect and once per replica's `runner.resync`;
// send a "results owed?" probe instead if payloads or replica counts grow.
function resyncRemoteJobs(): void {
    for (const job of pending.values()) if (remote.has(job.runnerId)) resend(job);
}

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
        next.set(r.id, { replica: r.connected_replica as string, os: r.os ?? '', capabilities: normalizeCapabilities(r.capabilities) as IRunnerCapabilities });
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
            forgetRoutes(id);
            conn.socket.close(RUNNER_CLOSE.replaced, 'replaced');
        }
        const was = prev.get(id)?.replica;
        // A runner that reconnected forgot its viewers: they reattach through the new holder.
        if (conn || (was !== undefined && was !== info.replica)) terminalHooks.drop?.(id);
        if (was !== info.replica) onRunnerMoved(id);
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

/**
 * Dead hook: the jobs a dead replica was waiting on are lost, and stopped on their runner. Without the
 * cancel, its agent CLI keeps writing in the worktree while the retried step starts a second one there.
 */
export async function loseJobsOf(deadId: string): Promise<void> {
    // On a booting replica's first beat the mirror is still empty (and the bus not started): a cancel that
    // cannot be routed now is sent by the holder at the job's next event, or at the runner's next hello.
    await refreshRemoteRunners();
    const rows = await db
        .updateTable('runner_jobs')
        .set({ status: 'lost', finished_at: new Date().toISOString() })
        .where('replica_id', '=', deadId)
        .where('status', 'in', ['queued', 'sent', 'running'])
        .returning(['id', 'runner_id'])
        .execute();
    for (const r of rows) sendToRunner(r.runner_id, { type: 'job.cancel', job_id: r.id });
}

/** Called from main.ts (not at module load: replica-bus → replica → … → runner-rpc is an import cycle). */
export function registerRunnerBus(): void {
    onBus('runners.changed', (m) => {
        if (typeof m['reconnected'] === 'string') terminalHooks.drop?.(m['reconnected']);
        return refreshRemoteRunners();
    });
    // The sender is unauthenticated: a frame is only ever passed to the socket held here, or matched to a job by its row.
    onBus('runner.to', (m) => {
        const conn = connections.get(m['runnerId'] as string);
        if (conn) send(conn.socket, m['msg'] as ServerToRunner);
    });
    onBus('runner.from', (m) => onFrame(m['runnerId'] as string, m['msg'] as RunnerToServer, null));
    onBus('runner.revoked', (m) => onRemoteRevoke(m['runnerId'] as string));
    onBus('runner.resync', resyncRemoteJobs);
    replicaHooks.beat.push(refreshRemoteRunners);
    // Order matters: cancel the dead replica's jobs while its runners still route, then release them.
    replicaHooks.dead.push(loseJobsOf, releaseRunnersOf);
    busHooks.reconnected.push(() => {
        resyncRemoteJobs();
        busBroadcast({ t: 'runner.resync' });
        refreshRemoteRunners().catch((err: unknown) => appLog().warn({ err }, '[runner] presence refresh after reconnect failed'));
    });
}

/** Another replica revoked or re-keyed a runner. The sender is unauthenticated, so the row decides. */
async function onRemoteRevoke(runnerId: string): Promise<void> {
    const row = await db.selectFrom('runners').select(['revoked_at', 'token_hash']).where('id', '=', runnerId).executeTakeFirst();
    if (!row) return;
    const conn = connections.get(runnerId);
    const rekeyed = conn !== undefined && conn.tokenHash !== null && conn.tokenHash !== row.token_hash;
    // A re-keyed runner held elsewhere: its jobs here wait out the grace and follow the new process.
    if (row.revoked_at !== null || rekeyed) dropRevoked(runnerId);
}

function dropRevoked(runnerId: string): void {
    const conn = connections.get(runnerId);
    if (conn) {
        send(conn.socket, { type: 'refused', reason: 'revoked', message: 'This runner was revoked. Configure it again to reconnect.' });
        connections.delete(runnerId);
        forgetRoutes(runnerId);
        conn.socket.close(RUNNER_CLOSE.refused, 'revoked');
    }
    remote.delete(runnerId);
    for (const job of pending.values()) if (job.runnerId === runnerId) loseJob(job, 'The runner was revoked');
}

/** Close a runner's socket (revoke, user deactivated), here and on every replica. Its jobs fail at once: it is not coming back. */
export function disconnectRunner(runnerId: string, _reason: 'revoked'): void {
    dropRevoked(runnerId);
    busBroadcast({ t: 'runner.revoked', runnerId });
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
            message: `Update your runner: this server speaks runner protocol ${RUNNER_PROTOCOL_VERSION}, yours speaks ${msg.protocol}. Reinstall it: curl -fsSLo atlas-runner.tgz ${publicOrigin()}/runner/atlas-runner.tgz && npm i -g --allow-scripts=node-pty,esbuild ./atlas-runner.tgz`,
        });
        socket.close(RUNNER_CLOSE.refused, 'version');
        return;
    }
    // Same protocol, but the frame is the runner's word: fill anything it left out.
    const capabilities = normalizeCapabilities(msg.capabilities) as IRunnerCapabilities;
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
        capabilities,
        lastSeen: Date.now(),
        liveJobs: new Set(msg.live_jobs),
        claimSeq: null,
        tokenHash: null,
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
            capabilities: JSON.stringify(capabilities),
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
        .returning(['id', 'token_hash'])
        .executeTakeFirst();
    if (!claimed) {
        if (connections.get(runner.id) === conn) connections.delete(runner.id);
        send(socket, { type: 'refused', reason: 'already_connected', message: `Runner "${runner.name}" is already connected from another process.` });
        socket.close(RUNNER_CLOSE.refused, 'already connected');
        return;
    }
    conn.claimSeq = ++claimSeq;
    conn.tokenHash = claimed.token_hash;
    onlinePeak = Math.max(onlinePeak, onlineCount());
    // The socket closed while the row was written: its jobs are in their grace period now,
    // and the offline write may have run before the claim landed.
    if (connections.get(runner.id) !== conn) {
        if (!connections.has(runner.id)) void markOffline(runner.id);
        return;
    }
    // The runner forgot every viewer when its previous connection dropped (`dropViewers`): they reattach,
    // here and on every replica (`reconnected`). Before the welcome, so a viewer attaching after it stays.
    terminalHooks.drop?.(runner.id);
    send(socket, { type: 'welcome', runner_id: runner.id, name: runner.name });
    busBroadcast({ t: 'runners.changed', reconnected: runner.id });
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
    // A job the runner still runs that nobody waits for any more (its replica died while the runner was away).
    if (msg.live_jobs.length > 0) {
        const over = await db
            .selectFrom('runner_jobs')
            .select('id')
            .where('id', 'in', msg.live_jobs)
            .where('status', 'in', ['done', 'failed', 'lost', 'cancelled'])
            .execute();
        for (const r of over) send(socket, { type: 'job.cancel', job_id: r.id });
    }
    // Not awaited: resuming spawns steps, and the hello must not wait on them.
    onlineWork = (workflowHooks.online?.(runner.id) ?? Promise.resolve()).catch((err: unknown) => appLog().warn({ err }, '[runner] resuming parked runs failed'));
}

let onlineWork: Promise<void> = Promise.resolve();
/** Tests: the last hello's resume + dispatch kick, so a test starts from a settled runner. */
export function runnerOnlineSettled(): Promise<void> {
    return onlineWork;
}

async function onResult(job: IPendingJob, msg: Extract<RunnerToServer, { type: 'job.result' }>): Promise<void> {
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
    sendToRunner(job.runnerId, { type: 'ack', job_id: msg.job_id });
}

type TerminalFrame = Extract<RunnerToServer, { type: 'pty.data' | 'session.status' }>;

/** A viewer id is `<replica id>.<uuid>` (`terminal-relay.ts`). */
const replicaOfViewer = (viewer: string): string => viewer.split('.', 1)[0] ?? '';

// ponytail: terminal bytes cross Postgres NOTIFY when browser and runner are on different replicas (one NOTIFY per frame). If typing lags under load, proxy the browser WebSocket to the holding replica instead.
/** Holder side: a PTY frame goes to the replicas whose viewers it names. In memory only: no database read per frame. */
function relayTerminal(runnerId: string, msg: TerminalFrame): void {
    const toReplica = (replica: string, m: TerminalFrame): void => {
        if (replica === replicaId()) terminalHooks.message?.(runnerId, m);
        else if (liveReplicaIds().includes(replica)) busSendTo(replica, { t: 'runner.from', runnerId, msg: m });
    };
    if (msg.type === 'pty.data') {
        const byReplica = new Map<string, string[]>();
        for (const v of msg.viewers) {
            const r = replicaOfViewer(v);
            byReplica.set(r, [...(byReplica.get(r) ?? []), v]);
        }
        for (const [r, viewers] of byReplica) toReplica(r, { ...msg, viewers });
        return;
    }
    if (msg.status === 'not_live' && msg.viewer) {
        toReplica(replicaOfViewer(msg.viewer), msg);
        return;
    }
    // `idle` raises one notification, here. `exited` closes viewers on every replica; the pause is a conditional update, so one replica announces it.
    terminalHooks.message?.(runnerId, msg);
    if (msg.status === 'exited') busBroadcast({ t: 'runner.from', runnerId, msg });
}

type JobFrame = Extract<RunnerToServer, { type: 'job.event' | 'job.result' }>;

/**
 * Holder side: where a job this replica did not start is relayed. Only a live route is kept (so a runner's
 * made-up job ids never grow it), checked against the live replicas at each frame and forgotten at the result
 * or when the runner leaves. Each lookup chains on the job's previous one, so its frames leave in order.
 */
const routes = new Map<string, { runnerId: string; route: Promise<string | null> }>();

function forgetRoutes(runnerId: string): void {
    for (const [jobId, r] of routes) if (r.runnerId === runnerId) routes.delete(jobId);
}

function ownerOf(runnerId: string, msg: JobFrame): Promise<string | null> {
    const jobId = msg.job_id;
    const prior = routes.get(jobId)?.route ?? Promise.resolve(null);
    const route = prior
        .then(async (cached) => {
            if (msg.type === 'job.event' && cached && liveReplicaIds().includes(cached)) return cached;
            const row = await db.selectFrom('runner_jobs').select(['replica_id', 'status', 'runner_id']).where('id', '=', jobId).executeTakeFirst();
            if (!row || row.runner_id !== runnerId) return null;
            // Still running a job the server gave up on or stopped (a dead caller's job, a Stop that outran the start):
            // stop it from here, where the runner is reachable.
            if (msg.type === 'job.event' && ['lost', 'failed', 'cancelled'].includes(row.status)) sendToRunner(runnerId, { type: 'job.cancel', job_id: jobId });
            // `cancelled` is still waiting: the runner's answer to the cancel settles the caller's promise.
            const owner = ['queued', 'sent', 'running', 'cancelled'].includes(row.status) ? row.replica_id : null;
            return owner && owner !== replicaId() && liveReplicaIds().includes(owner) ? owner : null;
        })
        .catch((err: unknown) => {
            appLog().warn({ err, jobId }, '[runner] job route lookup failed');
            return null;
        });
    routes.set(jobId, { runnerId, route });
    void route.then((owner) => {
        if ((owner === null || msg.type === 'job.result') && routes.get(jobId)?.route === route) routes.delete(jobId);
    });
    return route;
}

/**
 * One path for a job frame, from the socket held here (`conn`) or from the holder over the bus (`conn` null).
 * Idempotent: a frame delivered twice finds its job already settled and is only acknowledged again.
 */
function onFrame(runnerId: string, msg: RunnerToServer, conn: IConnection | null): void {
    if (msg.type === 'pty.data' || msg.type === 'session.status') {
        if (conn) relayTerminal(runnerId, msg);
        else terminalHooks.message?.(runnerId, msg);
        return;
    }
    if (msg.type !== 'job.event' && msg.type !== 'job.result') return;
    const job = pending.get(msg.job_id);
    if (job && job.runnerId === runnerId) {
        if (msg.type === 'job.result') {
            void onResult(job, msg).catch((err: unknown) => appLog().error({ err }, '[runner] result failed'));
            return;
        }
        job.onEvent?.(msg.stream, msg.lines);
        conn?.liveJobs.add(job.id);
        if (!job.running) {
            job.running = true;
            void setJobStatus(job.id, 'running');
        }
        return;
    }
    if (!conn) {
        // Nobody here waits for it (settled, timed out, or a duplicate): the runner may forget it.
        if (msg.type === 'job.result') sendToRunner(runnerId, { type: 'ack', job_id: msg.job_id });
        return;
    }
    void forward(runnerId, msg).catch((err: unknown) => appLog().error({ err, jobId: msg.job_id }, '[runner] forwarding a job frame failed'));
}

async function forward(runnerId: string, msg: JobFrame): Promise<void> {
    const isResult = msg.type === 'job.result';
    const owner = await ownerOf(runnerId, msg);
    if (owner) {
        // The owner acknowledges once it has settled the job (`runner.to`).
        busSendTo(owner, { t: 'runner.from', runnerId, msg });
        return;
    }
    // Unknown, finished, or its replica is gone: acknowledge even so, the runner may forget it either way.
    if (isResult) sendToRunner(runnerId, { type: 'ack', job_id: msg.job_id });
}

/**
 * The runner's answer to `probe` (the Runner page's Re-check). Stored on the row so other replicas
 * pick it up on their next `refreshRemoteRunners` (ADR 0041); a new tool can start a waiting Task.
 */
async function onCapabilities(conn: IConnection, raw: unknown): Promise<void> {
    const capabilities = normalizeCapabilities(raw);
    if (!capabilities) return;
    conn.capabilities = capabilities;
    await db
        .updateTable('runners')
        .set({ capabilities: JSON.stringify(capabilities) })
        .where('id', '=', conn.runner.id)
        .where('connected_replica', '=', replicaId())
        .execute();
    busBroadcast({ t: 'runners.changed' });
    // Dynamic: the engine imports this module.
    const { kickWorkflowDispatch } = await import('./workflow-engine.js');
    void kickWorkflowDispatch('runner_updated');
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
        } else if (msg.type === 'capabilities') {
            if (connections.get(runner.id) !== conn) return;
            void onCapabilities(conn, msg.capabilities).catch((err: unknown) => appLog().warn({ err, runnerId: runner.id }, '[runner] storing re-checked capabilities failed'));
        } else {
            onFrame(runner.id, msg, conn);
        }
    });
    socket.on('close', () => {
        clearTimeout(helloTimer);
        if (conn) dropConnection(conn);
    });
}

/** Payload keys that never reach `runner_jobs.payload_redacted`. */
// `action`: a step.exec HTTP action carries resolved secrets; `env`: a command's run variables.
const SECRET_KEYS = new Set(['run_token', 'session_token', 'setup', 'redact', 'bundle', 'home_files', 'body', 'prompt', 'body_sh', 'evidence', 'initial_prompt', 'action', 'env']);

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
    if (!isRunnerOnline(runnerId)) {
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
            replica_id: replicaId(),
        })
        .execute();
    return new Promise<T>((resolve, reject) => {
        const job: IPendingJob = {
            id,
            runnerId,
            type,
            payload,
            onEvent: opts.onEvent,
            resolve: resolve as (r: unknown) => void,
            reject,
            timeout: null,
            grace: null,
            running: false,
        };
        if (opts.timeoutMs) {
            job.timeout = setTimeout(() => {
                settle(job);
                void setJobStatus(id, 'failed', { error: 'timeout' });
                sendToRunner(runnerId, { type: 'job.cancel', job_id: id });
                reject(new Error(`The runner did not answer within ${opts.timeoutMs} ms`));
            }, opts.timeoutMs);
        }
        pending.set(id, job);
        // The runner left between the check and the insert: the grace period decides, as for a drop.
        if (!resend(job)) startGrace(runnerId);
    });
}

/** Stop the runner job executing an agent run (Stop on a run page), on whichever replica started it. Its caller settles on the runner's result. */
export async function cancelAgentRunJob(agentRunId: string): Promise<boolean> {
    const row = await db
        .selectFrom('runner_jobs')
        .select(['id', 'runner_id'])
        .where('agent_run_id', '=', agentRunId)
        .where('status', 'in', ['sent', 'running'])
        .orderBy('created_at', 'desc')
        .executeTakeFirst();
    if (!row) return false;
    sendToRunner(row.runner_id, { type: 'job.cancel', job_id: row.id });
    await setJobStatus(row.id, 'cancelled');
    return true;
}

/** Stop a stopped workflow run's in-flight runner jobs (a Script step's command, a checkout); its agents stop through `cancelAgentRunJob`. */
export async function cancelWorkflowRunJobs(workflowRunIds: string[]): Promise<number> {
    if (workflowRunIds.length === 0) return 0;
    const rows = await db
        .selectFrom('runner_jobs')
        .select(['id', 'runner_id'])
        .where('workflow_run_id', 'in', workflowRunIds)
        .where('agent_run_id', 'is', null)
        .where('status', 'in', ['sent', 'running'])
        .execute();
    for (const row of rows) {
        sendToRunner(row.runner_id, { type: 'job.cancel', job_id: row.id });
        await setJobStatus(row.id, 'cancelled');
    }
    return rows.length;
}

/** Test hook: forget every connection and job. */
export function resetRunnerGateway(): void {
    for (const c of connections.values()) c.socket.close();
    connections.clear();
    remote = new Map();
    for (const job of pending.values()) settle(job);
    pending.clear();
    routes.clear();
    onlinePeak = 0;
    if (sweeper) clearInterval(sweeper);
    sweeper = null;
}
