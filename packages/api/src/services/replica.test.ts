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
