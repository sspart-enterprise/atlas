// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';

const engine = vi.hoisted(() => ({ onStepFinished: vi.fn(async (_id: string) => {}) }));
vi.mock('./workflow-engine.js', () => engine);

import { closeTestDb, testDb, truncateAll } from '../../tests/_pg-db.js';
import { insertAgent } from '../../tests/_items.js';
import { createPeer, type Peer } from '../../tests/_peer.js';
import { completeRun, errorRun, runOutputRegistry } from './agent-runner.js';
import { refreshLive, replicaId, replicaTimings, startReplica, stopReplica } from './replica.js';
import { reapOwnZombies, reapRunsOf, reapUnownedRuns } from './orphan-runs.js';

const secondsAgo = (s: number) => new Date(Date.now() - s * 1000).toISOString();
const minutesAgo = (m: number) => secondsAgo(m * 60);

async function insertRun(row: { status: 'queued' | 'in_progress'; replica_id: string | null; started_at: string; output_text?: string }): Promise<string> {
    const id = randomUUID();
    await testDb.insertInto('agent_runs').values({ id, agent_id: 'agent-coder', ...row }).execute();
    return id;
}
const runRow = (id: string) => testDb.selectFrom('agent_runs').selectAll().where('id', '=', id).executeTakeFirstOrThrow();
const indexed = (id: string) => testDb.selectFrom('transcript_search').select('body').where('run_id', '=', id).executeTakeFirst();

const peers: Peer[] = [];
beforeEach(async () => {
    await truncateAll();
    replicaTimings.beatMs = 3_600_000;
    await startReplica({ onFenced: () => {} });
    await insertAgent({ id: 'agent-coder' });
    engine.onStepFinished.mockClear();
    runOutputRegistry.clear();
});
afterEach(async () => {
    for (const p of peers.splice(0)) await p.close();
    await stopReplica();
});
afterAll(async () => {
    await closeTestDb();
});

describe('orphan run reaper across replicas', () => {
    it('a) reaps a dead replica’s runs and reports each step once, even when two survivors do it together', async () => {
        const r1 = await insertRun({ status: 'in_progress', replica_id: 'dead1', started_at: secondsAgo(5), output_text: 'partial transcript' });
        const counts = await Promise.all([reapRunsOf('dead1'), reapRunsOf('dead1')]);
        expect(counts[0] + counts[1]).toBe(1);
        const row = await runRow(r1);
        expect(row.status).toBe('error');
        expect(row.output_text).toBe('partial transcript\n[ERROR] API restarted before run completed');
        expect(engine.onStepFinished).toHaveBeenCalledTimes(1);
        // D13: the reaped transcript is searchable now, not after the next boot's backfill.
        expect((await indexed(r1))?.body).toContain('partial transcript');
    });

    it('a2) a reaped run stays reaped when its frozen replica wakes and finishes it', async () => {
        const r = await insertRun({ status: 'in_progress', replica_id: 'dead1', started_at: secondsAgo(5), output_text: 'partial' });
        await reapRunsOf('dead1');
        engine.onStepFinished.mockClear();
        await completeRun(r, 'agent-coder', null, null, 'late output');
        await errorRun(r, 'agent-coder', null, null, 'late crash');
        const row = await runRow(r);
        expect(row.status).toBe('error');
        expect(row.output_text).toBe('partial\n[ERROR] API restarted before run completed');
        expect(engine.onStepFinished).not.toHaveBeenCalled();
    });

    it('b) never touches a run a live neighbour is driving', async () => {
        const peer = await createPeer();
        peers.push(peer);
        const r = await insertRun({ status: 'in_progress', replica_id: peer.id, started_at: minutesAgo(45) });
        await reapOwnZombies(30 * 60_000);
        await reapUnownedRuns(60_000);
        expect((await runRow(r)).status).toBe('in_progress');
    });

    it('c) reaps its own zombie but not a run still in its registry', async () => {
        const zombie = await insertRun({ status: 'in_progress', replica_id: replicaId(), started_at: minutesAgo(45) });
        const live = await insertRun({ status: 'in_progress', replica_id: replicaId(), started_at: minutesAgo(45) });
        const young = await insertRun({ status: 'in_progress', replica_id: replicaId(), started_at: minutesAgo(5) });
        runOutputRegistry.set(live, '');
        expect(await reapOwnZombies(30 * 60_000)).toBe(1);
        expect((await runRow(zombie)).status).toBe('error');
        expect((await runRow(live)).status).toBe('in_progress');
        expect((await runRow(young)).status).toBe('in_progress');
    });

    it('d) reaps unowned runs only when alone', async () => {
        const r = await insertRun({ status: 'in_progress', replica_id: null, started_at: minutesAgo(5) });
        const peer = await createPeer();
        expect(await reapUnownedRuns(60_000)).toBe(0);
        await peer.close();
        await testDb.deleteFrom('api_replicas').where('id', '=', peer.id).execute();
        await refreshLive();
        expect(await reapUnownedRuns(60_000)).toBe(1);
        expect((await runRow(r)).status).toBe('error');
    });
});
