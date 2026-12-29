// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { afterAll, describe, expect, it } from 'vitest';
import { closeTestDb } from '../../tests/_pg-db.js';
import { db } from '../db/kysely-client.js';
import { readProcessStats } from './process-stats.js';
import { replicaId } from './replica.js';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

afterAll(async () => {
    await closeTestDb();
});

describe('readProcessStats (W9 T1)', () => {
    it("reports this replica's id, memory and zeroed registries, and only the allowlisted fields (F9)", () => {
        const s = readProcessStats();
        expect(Object.keys(s).sort()).toEqual(
            [
                'bus',
                'db',
                'event_loop',
                'heap_used_bytes',
                'locks',
                'pending_jobs',
                'replica_id',
                'rss_bytes',
                'run_output_entries',
                'runner_sockets',
                'sse_streams',
                'terminal_viewers',
            ].sort(),
        );
        expect(s.replica_id).toBe(replicaId());
        expect(s.rss_bytes).toBeGreaterThan(0);
        expect(s.runner_sockets).toBe(0);
        expect(s.pending_jobs).toBe(0);
        expect(s.bus.queue).toBe(0);
        expect(s.event_loop.max_ms).toBeGreaterThanOrEqual(0);
        expect(JSON.stringify(s)).not.toMatch(/"pid"|"hostname"|"version"|"env"/);
    });

    it('counts the main pool after a query', async () => {
        await db.selectFrom('users').select('id').execute();
        const s = readProcessStats();
        expect(s.db.total).toBeGreaterThanOrEqual(1);
        expect(s.db.waiting).toBe(0);
    });

    it('each read resets the event-loop histogram', async () => {
        await sleep(30);
        const until = Date.now() + 120;
        while (Date.now() < until) {
            /* block the loop */
        }
        await sleep(30);
        expect(readProcessStats().event_loop.max_ms).toBeGreaterThanOrEqual(80);
        await sleep(60);
        expect(readProcessStats().event_loop.max_ms).toBeLessThan(80);
        // Read straight after a reset: no samples yet reads as zeros, not NaN.
        const empty = readProcessStats().event_loop;
        expect(Number.isFinite(empty.p50_ms) && Number.isFinite(empty.p99_ms) && Number.isFinite(empty.max_ms)).toBe(true);
    });
});
