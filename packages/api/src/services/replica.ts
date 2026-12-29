// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { randomUUID } from 'node:crypto';
import { hostname } from 'node:os';
import { sql } from 'kysely';
import { db } from '../db/kysely-client.js';
import { executionMode } from './runner-exec.js';

// One row per API process in `api_replicas`, heartbeated on the database clock.
// A row silent for `deadMs` belongs to a dead replica: a survivor claims it
// (`claimed_by`), runs the dead hooks with its id, then deletes it. A replica
// that finds its own row claimed or gone was declared dead while still alive
// (long GC, a network partition) and exits: its runs are being retried
// elsewhere. A row that merely went stale, because the database itself was
// unreachable, is refreshed: nobody reaped it.

/** Mutable for tests, like `runnerTimings`. */
export const replicaTimings = { beatMs: 10_000, deadMs: 30_000 };

/**
 * Every hook must be safe to run twice at once (two survivors can see the same
 * stale row): claim rows with a conditional `UPDATE … RETURNING` and act only on
 * what came back.
 */
export const replicaHooks: { dead: Array<(deadId: string) => Promise<void>>; beat: Array<() => Promise<void>> } = {
    dead: [],
    beat: [],
};

type ReplicaState = 'starting' | 'ready' | 'draining';

const id = randomUUID().replaceAll('-', '');
let state: ReplicaState = 'starting';
let live: readonly string[] = [];
let timer: NodeJS.Timeout | null = null;
let beating = false;
let sweeping = false;
/** Date.now() before which this replica claims nobody: its own beat lapsed, so peers' likely did too. */
let claimHoldUntil = 0;
let fenced: () => void = defaultOnFenced;

function defaultOnFenced(): void {
    console.error(`[replica] ${id} was declared dead by another replica; exiting so its work is not driven twice`);
    // Its runs were already reaped and retried elsewhere: a CLI left running would edit the same worktree.
    // Dynamic import: agent-runner imports this module.
    void import('./agent-runner.js')
        .then((m) => m.killLiveChildren())
        .catch(() => undefined)
        .finally(() => process.exit(1));
}

export function replicaId(): string {
    return id;
}

export function replicaState(): ReplicaState {
    return state;
}

export function setReplicaState(s: ReplicaState): void {
    state = s;
}

export function liveReplicaIds(): readonly string[] {
    return live;
}

const deadInterval = () => sql<Date>`now() - make_interval(secs => ${replicaTimings.deadMs / 1000})`;

export async function refreshLive(): Promise<void> {
    const rows = await db.selectFrom('api_replicas').select('id').where('heartbeat_at', '>=', deadInterval()).orderBy('id').execute();
    live = rows.map((r) => r.id);
}

/**
 * The claim is a conditional UPDATE on the same row the victim's heartbeat
 * updates, so the two serialize: either the victim beat first (no longer stale,
 * not claimed) or the claim committed first (the victim's beat matches nothing
 * and it fences). A claim that is ours, or whose claimer went quiet for
 * deadMs, can be taken again, so a failed cleanup is retried.
 */
async function claimDead(): Promise<void> {
    if (Date.now() < claimHoldUntil) return;
    const dead = await db
        .updateTable('api_replicas')
        .set({ claimed_by: id, claimed_at: sql<string>`now()` })
        .where('id', '!=', id)
        .where('heartbeat_at', '<', deadInterval())
        .where((eb) => eb.or([eb('claimed_by', 'is', null), eb('claimed_by', '=', id), eb('claimed_at', '<', deadInterval())]))
        .returning('id')
        .execute();
    for (const { id: deadId } of dead) {
        try {
            for (const hook of replicaHooks.dead) await hook(deadId);
        } catch (err) {
            // The row stays claimed (its replica stays fenced); our next beat retries, or a survivor once our claim ages.
            console.warn(`[replica] cleanup of dead replica ${deadId} failed: ${(err as Error).message}`);
            continue;
        }
        await db.deleteFrom('api_replicas').where('id', '=', deadId).where('claimed_by', '=', id).execute();
        console.log(`[replica] claimed dead replica ${deadId}`);
    }
}

/**
 * Refreshes this replica's own heartbeat unless a survivor has claimed the row.
 * After a lapse — any missed beat, since a short outage leaves peers' gaps a
 * beat apart — it holds off claiming peers for deadMs, so they get a beat in
 * before being reaped.
 */
async function heartbeat(): Promise<boolean> {
    const { rows } = await sql<{ lapsed: boolean }>`
        UPDATE api_replicas r SET heartbeat_at = now()
        FROM (SELECT heartbeat_at FROM api_replicas WHERE id = ${id}) prev
        WHERE r.id = ${id} AND r.claimed_by IS NULL
        RETURNING prev.heartbeat_at < now() - make_interval(secs => ${(replicaTimings.beatMs * 1.5) / 1000}) AS lapsed`.execute(db);
    if (rows[0]) {
        if (rows[0].lapsed) claimHoldUntil = Date.now() + replicaTimings.deadMs;
        return true;
    }
    stopTimer();
    fenced();
    return false;
}

async function sweep(): Promise<void> {
    await refreshLive();
    await claimDead();
    for (const hook of replicaHooks.beat) {
        await hook().catch((err: unknown) => {
            console.warn(`[replica] beat hook failed: ${(err as Error).message}`);
        });
    }
}

export async function beatOnce(): Promise<void> {
    if (await heartbeat()) await sweep();
}

function stopTimer(): void {
    if (timer) clearInterval(timer);
    timer = null;
}

const LOCAL_POLL_MS = 2_000;
const LOCAL_SINGLE_REPLICA =
    'ATLAS_EXECUTION=local runs as a single API replica. Stop the other replica, or run every replica in runner mode.';

async function register(): Promise<void> {
    await db
        .insertInto('api_replicas')
        .values({ id, hostname: hostname(), execution: executionMode() })
        .onConflict((oc) => oc.column('id').doUpdateSet({ heartbeat_at: sql<string>`now()` }))
        .execute();
}

/**
 * True while a live peer makes this start a local-mode cluster. A lone live
 * peer on this host is this install's previous process after a hard kill
 * (a dev restart, a container restart): it is not waited for.
 */
async function localConflict(): Promise<boolean> {
    const peers = await db
        .selectFrom('api_replicas')
        .select(['hostname', 'execution'])
        .where('id', '!=', id)
        .where('heartbeat_at', '>=', deadInterval())
        .execute();
    if (peers.length === 0) return false;
    if (peers.length === 1 && peers[0]!.hostname === hostname()) return false; // reason: length checked
    return executionMode() === 'local' || peers.some((p) => p.execution === 'local');
}

/**
 * Local mode keeps child processes, PTYs and run state in this process only,
 * so it never runs beside another replica. A crashed predecessor's row goes
 * stale within deadMs, hence the default wait just above it.
 */
async function refuseLocalCluster(waitMs: number): Promise<void> {
    const deadline = Date.now() + waitMs;
    while (await localConflict()) {
        if (Date.now() >= deadline) {
            await db.deleteFrom('api_replicas').where('id', '=', id).execute();
            throw new Error(LOCAL_SINGLE_REPLICA);
        }
        await new Promise((r) => setTimeout(r, Math.min(LOCAL_POLL_MS, Math.max(0, deadline - Date.now()))));
        // Our own row must not go stale while we wait, or the first beat fences us.
        await register();
    }
}

export async function startReplica(opts: { onFenced?: () => void; localWaitMs?: number } = {}): Promise<void> {
    fenced = opts.onFenced ?? defaultOnFenced;
    claimHoldUntil = 0;
    await register();
    await refuseLocalCluster(opts.localWaitMs ?? 35_000);
    // This first beat may already claim a dead replica (this install's previous
    // process included) and run its dead hooks, before the bus is up or the
    // boot orphan pass runs.
    await beatOnce();
    stopTimer();
    // The heartbeat never waits behind a sweep: reaping a dead replica's runs
    // can outlast deadMs, and a replica stuck there would be declared dead.
    timer = setInterval(() => {
        if (beating) return;
        beating = true;
        heartbeat()
            .then((ok) => {
                if (!ok || sweeping) return;
                sweeping = true;
                sweep()
                    .catch((err: unknown) => {
                        console.warn(`[replica] sweep failed: ${(err as Error).message}`);
                    })
                    .finally(() => {
                        sweeping = false;
                    });
            })
            .catch((err: unknown) => {
                console.warn(`[replica] heartbeat failed: ${(err as Error).message}`);
            })
            .finally(() => {
                beating = false;
            });
    }, replicaTimings.beatMs);
    timer.unref();
}

/** The row stays with an epoch heartbeat, so a survivor (or this install's next boot) claims it at once. */
export async function stopReplica(): Promise<void> {
    stopTimer();
    await db.updateTable('api_replicas').set({ heartbeat_at: sql<string>`'epoch'` }).where('id', '=', id).execute();
}
