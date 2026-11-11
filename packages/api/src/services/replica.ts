import { randomUUID } from 'node:crypto';
import { hostname } from 'node:os';
import { sql } from 'kysely';
import { db } from '../db/kysely-client.js';
import { executionMode } from './runner-exec.js';

// One row per API process in `api_replicas`, heartbeated on the database clock.
// A row silent for `deadMs` belongs to a dead replica: a survivor runs the dead
// hooks with its id, then deletes it. A replica that finds its own row gone or
// stale was declared dead while still alive (long GC, Postgres outage) and exits:
// its runs were already retried elsewhere.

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

async function claimDead(): Promise<void> {
    const dead = await db.selectFrom('api_replicas').select('id').where('id', '!=', id).where('heartbeat_at', '<', deadInterval()).execute();
    for (const { id: deadId } of dead) {
        try {
            for (const hook of replicaHooks.dead) await hook(deadId);
        } catch (err) {
            // The row stays, so the next beat (here or on another survivor) retries.
            console.warn(`[replica] cleanup of dead replica ${deadId} failed: ${(err as Error).message}`);
            continue;
        }
        await db.deleteFrom('api_replicas').where('id', '=', deadId).where('heartbeat_at', '<', deadInterval()).execute();
        console.log(`[replica] claimed dead replica ${deadId}`);
    }
}

/**
 * Refreshes this replica's own heartbeat, under the same staleness test a
 * survivor uses to claim it: once a row is stale it can never be refreshed,
 * so a survivor reaping it and the replica itself always agree it is dead.
 */
async function heartbeat(): Promise<boolean> {
    const res = await db
        .updateTable('api_replicas')
        .set({ heartbeat_at: sql<string>`now()` })
        .where('id', '=', id)
        .where('heartbeat_at', '>=', deadInterval())
        .executeTakeFirst();
    if (res.numUpdatedRows > 0n) return true;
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

export async function startReplica(opts: { onFenced?: () => void } = {}): Promise<void> {
    fenced = opts.onFenced ?? defaultOnFenced;
    await db
        .insertInto('api_replicas')
        .values({ id, hostname: hostname(), execution: executionMode() })
        .onConflict((oc) => oc.column('id').doUpdateSet({ heartbeat_at: sql<string>`now()` }))
        .execute();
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
