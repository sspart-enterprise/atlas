// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import pg from 'pg';
import { sql } from 'kysely';
import { closeTestDb, testDb, truncateAll } from '../../tests/_pg-db.js';
import { db } from '../db/kysely-client.js';
import { claimTick, tryWithAdvisoryLock, withAdvisoryLock } from './cluster-lock.js';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const clients: pg.Client[] = [];

// A session on another "replica": its own connection, outside every pool.
async function rawClient(): Promise<pg.Client> {
    const c = new pg.Client({ connectionString: process.env['DATABASE_URL'] });
    await c.connect();
    clients.push(c);
    return c;
}

beforeEach(async () => {
    await truncateAll();
});

afterAll(async () => {
    await Promise.all(clients.map((c) => c.end()));
    await closeTestDb();
});

describe('claimTick', () => {
    it('a) the first claim wins and a second inside the gap loses', async () => {
        expect(await claimTick('t', 50_000)).toBe(true);
        expect(await claimTick('t', 50_000)).toBe(false);
    });

    it('b) of five claims at once exactly one wins', async () => {
        const won = await Promise.all([1, 2, 3, 4, 5].map(() => claimTick('t', 50_000)));
        expect(won.filter(Boolean)).toHaveLength(1);
    });

    it('c) a claim wins again after the gap', async () => {
        await claimTick('t', 50_000);
        await testDb
            .updateTable('cluster_ticks')
            .set({ last_run_at: new Date(Date.now() - 51_000).toISOString() })
            .where('name', '=', 't')
            .execute();
        expect(await claimTick('t', 50_000)).toBe(true);
    });
});

describe('withAdvisoryLock', () => {
    it('d) waits for a holder in another session', async () => {
        const other = await rawClient();
        await other.query(`select pg_advisory_lock(hashtext('k'))`);
        let ran = false;
        const p = withAdvisoryLock('k', async () => {
            ran = true;
        });
        await sleep(200);
        expect(ran).toBe(false);
        await other.query(`select pg_advisory_unlock(hashtext('k'))`);
        await p;
        expect(ran).toBe(true);
    });

    it('e) the lock is released when fn throws', async () => {
        await expect(
            withAdvisoryLock('k', async () => {
                throw new Error('x');
            }),
        ).rejects.toThrow('x');
        await expect(withAdvisoryLock('k', async () => 1)).resolves.toBe(1);
    });

    it('tryWithAdvisoryLock skips fn while another session holds the key, and runs it once free', async () => {
        const other = await rawClient();
        await other.query(`select pg_advisory_lock(hashtext('k'))`);
        let ran = 0;
        expect(await tryWithAdvisoryLock('k', async () => void ran++)).toBe(false);
        await other.query(`select pg_advisory_unlock(hashtext('k'))`);
        expect(await tryWithAdvisoryLock('k', async () => void ran++)).toBe(true);
        expect(ran).toBe(1);
        // released again: the other session can take it at once
        const { rows } = await other.query<{ got: boolean }>(`select pg_try_advisory_lock(hashtext('k')) as got`);
        expect(rows[0]?.got).toBe(true);
        await other.query(`select pg_advisory_unlock(hashtext('k'))`);
    });

    it('many held locks whose work uses the main pool do not starve it', async () => {
        const keys = Array.from({ length: 12 }, (_, i) => `starve-${i}`);
        const done = await Promise.all(
            keys.map((k) =>
                withAdvisoryLock(k, async () => {
                    await sleep(50);
                    await sql`select 1`.execute(db);
                    return k;
                }),
            ),
        );
        expect(done).toEqual(keys);
    }, 10_000);

    it('a lock connection killed mid-work is logged, the work still returns, and the next lock gets a fresh session', async () => {
        const writes: string[] = [];
        const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(((chunk: string) => {
            writes.push(String(chunk));
            return true;
        }) as never);
        try {
            // Two sessions in the lock pool: one goes idle, one stays checked out under `fn`.
            let release: (() => void) | null = null;
            const holding = withAdvisoryLock('idle-one', () => new Promise<void>((r) => (release = r)));
            await vi.waitFor(() => expect(release).not.toBeNull());
            const result = withAdvisoryLock('busy-one', async () => {
                release?.();
                await holding;
                await sql`select pg_terminate_backend(pid) from pg_stat_activity where application_name = 'atlas-locks' and datname = current_database()`.execute(db);
                await vi.waitFor(() => expect(writes.join('')).toContain('[cluster-lock] lock connection lost'));
                return 'done';
            });
            await expect(result).resolves.toBe('done');
            await vi.waitFor(() => expect(writes.join('')).toContain('[cluster-lock] idle connection lost'));
            // The killed session's lock went with it. Other idle sessions die too; the pool drops each on its error event.
            await vi.waitFor(async () => expect(await tryWithAdvisoryLock('busy-one', async () => undefined)).toBe(true));
        } finally {
            stderr.mockRestore();
        }
    });
});
