import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sql } from 'kysely';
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

const onFenced = vi.fn();

async function insertReplica(id: string, opts: { heartbeatAgoMs: number }): Promise<void> {
    await testDb
        .insertInto('api_replicas')
        .values({
            id,
            hostname: 'peer-host',
            execution: 'runner',
            heartbeat_at: sql<string>`now() - make_interval(secs => ${opts.heartbeatAgoMs / 1000})`,
        })
        .execute();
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
afterEach(async () => {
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

    it('d2) a replica whose own row went stale is fenced, not revived, and never reaps itself', async () => {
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
        expect(onFenced).toHaveBeenCalledTimes(1);
        expect(seen).toEqual([]);
        expect((await replicaRow(replicaId()))!.heartbeat_at.getTime()).toBeLessThan(Date.now() - replicaTimings.deadMs); // reason: only the heartbeat was changed
    });

    it('d3) a slow dead-replica cleanup does not hold up its own heartbeat', async () => {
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
        await insertReplica('dead3', { heartbeatAgoMs: replicaTimings.deadMs + 1_000 });
        await vi.waitFor(() => expect(calls).toBe(1));
        const before = (await replicaRow(replicaId()))!.heartbeat_at.getTime(); // reason: own row exists
        await vi.waitFor(async () => expect((await replicaRow(replicaId()))!.heartbeat_at.getTime()).toBeGreaterThan(before)); // reason: own row exists
        expect(calls).toBe(1);
        release();
        await vi.waitFor(async () => expect(await replicaRow('dead3')).toBeUndefined());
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
});
