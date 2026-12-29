// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sql } from 'kysely';
import { hostname } from 'node:os';
import { closeTestDb, testDb, truncateAll } from '../../tests/_pg-db.js';
import {
    beatOnce,
    liveReplicaIds,
    replicaHooks,
    replicaId,
    replicaTimings,
    startReplica,
    stopReplica,
} from './replica.js';

// defaultOnFenced loads agent-runner lazily; a double keeps the test off real children.
const killLiveChildren = vi.hoisted(() => vi.fn());
vi.mock('./agent-runner.js', () => ({ killLiveChildren }));

const onFenced = vi.fn();

const beaters: NodeJS.Timeout[] = [];

async function insertReplica(
    id: string,
    opts: { heartbeatAgoMs: number; keepBeating?: boolean; execution?: string; hostname?: string },
): Promise<void> {
    await testDb
        .insertInto('api_replicas')
        .values({
            id,
            hostname: opts.hostname ?? 'peer-host',
            execution: opts.execution ?? 'runner',
            heartbeat_at: sql<string>`now() - make_interval(secs => ${opts.heartbeatAgoMs / 1000})`,
        })
        .execute();
    if (opts.keepBeating) {
        beaters.push(
            setInterval(() => {
                void testDb.updateTable('api_replicas').set({ heartbeat_at: sql<string>`now()` }).where('id', '=', id).execute();
            }, 100),
        );
    }
}

const replicaRow = (id: string) => testDb.selectFrom('api_replicas').selectAll().where('id', '=', id).executeTakeFirst();

beforeEach(async () => {
    await truncateAll();
    // The timer never fires inside a test; each beat is driven by hand.
    replicaTimings.beatMs = 3_600_000;
    onFenced.mockClear();
    replicaHooks.dead.length = 0;
    replicaHooks.beat.length = 0;
    await startReplica({ onFenced });
});
const savedExecution = process.env['ATLAS_EXECUTION'];
afterEach(async () => {
    for (const t of beaters.splice(0)) clearInterval(t);
    process.env['ATLAS_EXECUTION'] = savedExecution;
    await stopReplica();
});
afterAll(async () => {
    await closeTestDb();
});

describe('replica registry', () => {
    it('a) registers itself and lists itself as live', async () => {
        expect(replicaId()).toMatch(/^[0-9a-f]{32}$/);
        expect(liveReplicaIds()).toEqual([replicaId()]);
        expect(await replicaRow(replicaId())).toMatchObject({ execution: 'local' });
    });

    it('b) claims a replica whose heartbeat stopped: hooks run with its id, then its row goes', async () => {
        await insertReplica('dead1', { heartbeatAgoMs: replicaTimings.deadMs + 1_000 });
        const seen: string[] = [];
        replicaHooks.dead.push(async (id) => {
            seen.push(id);
        });
        await beatOnce();
        expect(seen).toEqual(['dead1']);
        expect(await replicaRow('dead1')).toBeUndefined();
        expect(liveReplicaIds()).toEqual([replicaId()]);
    });

    it('b2) a failing dead hook keeps the row so the next beat retries it', async () => {
        await insertReplica('dead2', { heartbeatAgoMs: replicaTimings.deadMs + 1_000 });
        let calls = 0;
        replicaHooks.dead.push(async () => {
            calls += 1;
            if (calls === 1) throw new Error('db blip');
        });
        await beatOnce();
        expect(await replicaRow('dead2')).toBeDefined();
        await beatOnce();
        expect(calls).toBe(2);
        expect(await replicaRow('dead2')).toBeUndefined();
    });

    it('c) leaves a replica that is still beating and lists it', async () => {
        await insertReplica('peer1', { heartbeatAgoMs: 5_000 });
        const seen: string[] = [];
        replicaHooks.dead.push(async (id) => {
            seen.push(id);
        });
        await beatOnce();
        expect(seen).toEqual([]);
        expect(liveReplicaIds()).toContain('peer1');
        expect(await replicaRow('peer1')).toBeDefined();
    });

    it('d) a replica whose own row is gone fences itself', async () => {
        await testDb.deleteFrom('api_replicas').where('id', '=', replicaId()).execute();
        const beat = vi.fn(async () => {});
        replicaHooks.beat.push(beat);
        await beatOnce();
        expect(onFenced).toHaveBeenCalledTimes(1);
        expect(beat).not.toHaveBeenCalled();
    });

    it('d1) by default a fenced replica kills its CLI children and exits 1, even when the kill throws', async () => {
        await startReplica();
        const exit = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
        const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        killLiveChildren.mockImplementationOnce(() => {
            throw new Error('no such process');
        });
        try {
            await testDb.deleteFrom('api_replicas').where('id', '=', replicaId()).execute();
            await beatOnce();
            await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(1));
            expect(killLiveChildren).toHaveBeenCalledTimes(1);
            expect(String(error.mock.calls[0]?.[0])).toContain(`${replicaId()} was declared dead by another replica`);
        } finally {
            exit.mockRestore();
            error.mockRestore();
            await startReplica({ onFenced });
        }
    });

    it('a failing beat hook is logged and does not stop the next one', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const next = vi.fn(async () => {});
        replicaHooks.beat.push(async () => {
            throw new Error('hook broke');
        }, next);
        try {
            await expect(beatOnce()).resolves.toBeUndefined();
            expect(next).toHaveBeenCalledTimes(1);
            expect(warn).toHaveBeenCalledWith('[replica] beat hook failed: hook broke');
        } finally {
            warn.mockRestore();
        }
    });

    it('d2) a replica whose own row went stale but was never claimed (a database outage) resumes beating', async () => {
        await testDb
            .updateTable('api_replicas')
            .set({ heartbeat_at: sql<string>`now() - make_interval(secs => ${(replicaTimings.deadMs + 1_000) / 1000})` })
            .where('id', '=', replicaId())
            .execute();
        const seen: string[] = [];
        replicaHooks.dead.push(async (id) => {
            seen.push(id);
        });
        await beatOnce();
        expect(onFenced).not.toHaveBeenCalled();
        expect(seen).toEqual([]);
        expect((await replicaRow(replicaId()))!.heartbeat_at.getTime()).toBeGreaterThan(Date.now() - 5_000); // reason: own row exists
    });

    it('d2b) a replica whose own row a survivor claimed is fenced, not revived', async () => {
        await testDb
            .updateTable('api_replicas')
            .set({ claimed_by: 'peer1', claimed_at: sql<string>`now()` })
            .where('id', '=', replicaId())
            .execute();
        await beatOnce();
        expect(onFenced).toHaveBeenCalledTimes(1);
    });

    it('d2c) after its own heartbeat lapsed, a replica waits deadMs before claiming peers that lapsed in the same outage', async () => {
        replicaTimings.beatMs = 10_000; // the lapse test reads beatMs; the suite's 1 h value only parks the timer
        await testDb
            .updateTable('api_replicas')
            .set({ heartbeat_at: sql<string>`now() - make_interval(secs => ${(replicaTimings.deadMs + 1_000) / 1000})` })
            .where('id', '=', replicaId())
            .execute();
        await insertReplica('peer2', { heartbeatAgoMs: replicaTimings.deadMs + 1_000 });
        const seen: string[] = [];
        replicaHooks.dead.push(async (id) => {
            seen.push(id);
        });
        await beatOnce();
        await beatOnce();
        expect(seen).toEqual([]);
        expect(await replicaRow('peer2')).toMatchObject({ claimed_by: null });
    });

    it('d2d) a missed beat shorter than deadMs still holds claims (peers came out of the outage a beat behind)', async () => {
        replicaTimings.beatMs = 10_000; // the lapse test reads beatMs; the suite's 1 h value only parks the timer
        await testDb
            .updateTable('api_replicas')
            .set({ heartbeat_at: sql<string>`now() - make_interval(secs => ${(replicaTimings.deadMs - 1_000) / 1000})` })
            .where('id', '=', replicaId())
            .execute();
        await insertReplica('peer3', { heartbeatAgoMs: replicaTimings.deadMs + 9_000 });
        const seen: string[] = [];
        replicaHooks.dead.push(async (id) => {
            seen.push(id);
        });
        await beatOnce();
        expect(seen).toEqual([]);
        expect(await replicaRow('peer3')).toMatchObject({ claimed_by: null });
    });

    it('d3) a slow dead-replica cleanup does not hold up its own heartbeat', async () => {
        // Any beat more than 1.5 beats after the last one counts as a lapse and holds
        // claims off for deadMs (d2d). At 30 ms a beat, a busy machine lapses now and
        // then, and a 30 s hold outlasted every wait here: deadMs is short in this
        // test, so a lapse only delays the claim, and the waits allow for it.
        const deadMs = replicaTimings.deadMs;
        replicaTimings.deadMs = 500;
        try {
            replicaTimings.beatMs = 30;
            await startReplica({ onFenced });
            let release = () => {};
            const gate = new Promise<void>((r) => {
                release = r;
            });
            let calls = 0;
            replicaHooks.dead.push(async () => {
                calls += 1;
                await gate;
            });
            await insertReplica('dead3', { heartbeatAgoMs: 60_000 });
            await vi.waitFor(() => expect(calls).toBe(1), { timeout: 10_000 });
            const before = (await replicaRow(replicaId()))!.heartbeat_at.getTime(); // reason: own row exists
            await vi.waitFor(async () => expect((await replicaRow(replicaId()))!.heartbeat_at.getTime()).toBeGreaterThan(before), { timeout: 10_000 }); // reason: own row exists
            expect(calls).toBe(1);
            release();
            await vi.waitFor(async () => expect(await replicaRow('dead3')).toBeUndefined(), { timeout: 10_000 });
        } finally {
            replicaTimings.deadMs = deadMs;
        }
    });

    it('runs every beat hook on a healthy beat', async () => {
        const beat = vi.fn(async () => {});
        replicaHooks.beat.push(beat);
        await beatOnce();
        expect(beat).toHaveBeenCalledTimes(1);
    });

    it('e) stopReplica leaves a row any survivor claims on its next beat', async () => {
        await stopReplica();
        const row = await replicaRow(replicaId());
        expect(row?.heartbeat_at.getTime()).toBe(0);
    });

    it('i) local mode refuses to start beside a live replica', async () => {
        process.env['ATLAS_EXECUTION'] = 'local';
        await insertReplica('peer1', { heartbeatAgoMs: 0, keepBeating: true });
        await expect(startReplica({ localWaitMs: 300 })).rejects.toThrow('ATLAS_EXECUTION=local runs as a single API replica');
        expect(await replicaRow(replicaId())).toBeUndefined();
    });

    it('j) local mode starts once a crashed predecessor’s row goes stale', async () => {
        process.env['ATLAS_EXECUTION'] = 'local';
        await insertReplica('old', { heartbeatAgoMs: replicaTimings.deadMs - 200 });
        await expect(startReplica({ localWaitMs: 2_000 })).resolves.toBeUndefined();
    });

    it('k) a runner-mode replica refuses to start beside a live local-mode one', async () => {
        process.env['ATLAS_EXECUTION'] = 'runner';
        await insertReplica('peer1', { heartbeatAgoMs: 0, keepBeating: true, execution: 'local' });
        await expect(startReplica({ localWaitMs: 300 })).rejects.toThrow('ATLAS_EXECUTION=local runs as a single API replica');
    });

    it('l) local mode starts at once when the only live peer is on this host (a restart after a hard kill)', async () => {
        process.env['ATLAS_EXECUTION'] = 'local';
        await insertReplica('prev', { heartbeatAgoMs: 0, keepBeating: true, hostname: hostname() });
        await expect(startReplica({ localWaitMs: 60_000 })).resolves.toBeUndefined();
    });

    it('m) runner-mode replicas start beside each other', async () => {
        process.env['ATLAS_EXECUTION'] = 'runner';
        await insertReplica('peer1', { heartbeatAgoMs: 0, keepBeating: true });
        await expect(startReplica({ localWaitMs: 60_000 })).resolves.toBeUndefined();
    });
});
