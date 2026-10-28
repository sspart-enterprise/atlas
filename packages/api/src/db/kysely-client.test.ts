import { sql } from 'kysely';
import { describe, expect, it } from 'vitest';
import { db } from './kysely-client.js';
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
});
