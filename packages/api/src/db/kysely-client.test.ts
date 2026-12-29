// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { sql } from 'kysely';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildKyselyLog, closeDb, db } from './kysely-client.js';
import { testDb } from '../../tests/_pg-db.js';

describe('kysely-client pool', () => {
    // A Postgres restart terminates every idle pooled connection. pg-pool emits
    // that as an 'error' event; with no listener Node throws it and the whole
    // server exits (found by scripts/docker-drill.sh).
    it('survives the server terminating an idle connection', async () => {
        const { rows } = await sql<{ pid: number }>`select pg_backend_pid() as pid`.execute(db);
        const pid = rows[0]?.pid;
        expect(pid).toBeTypeOf('number');
        await sql`select pg_terminate_backend(${pid})`.execute(testDb);
        await new Promise((r) => setTimeout(r, 200));
        const again = await sql<{ one: number }>`select 1 as one`.execute(db);
        expect(again.rows[0]?.one).toBe(1);
    });
    it('turns JIT off on every pooled connection', async () => {
        const { rows } = await sql<{ jit: string }>`show jit`.execute(db);
        expect(rows[0]?.jit).toBe('off');
    });
    it('opens a new pool on the next query after closeDb', async () => {
        await closeDb();
        const { rows } = await sql<{ one: number }>`select 1 as one`.execute(db);
        expect(rows[0]?.one).toBe(1);
    });
});

describe('kysely-client query log', () => {
    const env = { perf: process.env['ATLAS_PERF'], slow: process.env['ATLAS_SLOW_QUERY_MS'] };
    afterEach(() => {
        vi.restoreAllMocks();
        for (const [k, v] of [['ATLAS_PERF', env.perf], ['ATLAS_SLOW_QUERY_MS', env.slow]] as const) {
            if (v === undefined) delete process.env[k];
            else process.env[k] = v;
        }
    });

    const event = (level: 'query' | 'error', ms: number, text = 'select 1') =>
        ({ level, queryDurationMillis: ms, query: { sql: text, parameters: Array.from({ length: 12 }, (_, i) => i) } }) as never;
    const lines = () => {
        const write = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
        return () =>
            write.mock.calls
                .map((c) => String(c[0]))
                .filter((l) => l.includes('atlas:perf:query'))
                .map((l) => JSON.parse(l) as Record<string, unknown>);
    };

    it('stays quiet for a fast query and logs a slow one (default 100 ms), parameters capped at 10', () => {
        delete process.env['ATLAS_PERF'];
        delete process.env['ATLAS_SLOW_QUERY_MS'];
        const logged = lines();
        const log = buildKyselyLog();
        log(event('query', 5));
        log(event('query', 150.456));
        expect(logged()).toEqual([
            { tag: 'atlas:perf:query', level: 'query', duration_ms: 150.46, slow: true, sql: 'select 1', params: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9] },
        ]);
    });

    it('logs every query under ATLAS_PERF=1, every error, and truncates long SQL', () => {
        process.env['ATLAS_PERF'] = '1';
        process.env['ATLAS_SLOW_QUERY_MS'] = '1000';
        const logged = lines();
        const log = buildKyselyLog();
        log(event('query', 5, 'x'.repeat(500)));
        delete process.env['ATLAS_PERF'];
        buildKyselyLog()(event('error', 1));
        const out = logged();
        expect(out[0]).toMatchObject({ level: 'query', slow: false, sql: `${'x'.repeat(400)}…` });
        expect(out[1]).toMatchObject({ level: 'error', slow: false });
    });
});
