// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { fileURLToPath } from 'node:url';
import { migrate, migrationStatus, readMigrations } from '@sspart/server/pg';
import pg from 'pg';
import '../load-env.js';

const DIR = fileURLToPath(new URL('./migrations', import.meta.url));

export function databaseUrl(): string {
    const url = process.env['DATABASE_URL'];
    if (!url) throw new Error('DATABASE_URL is required (see .env.example)');
    return url;
}

/**
 * Installs from before v4 kept their history in Knex's table. Copy it once, so
 * a migration that already ran is never run again. The dates go along:
 * the fleet scorecard counts from the day the baseline was applied.
 */
async function adoptKnexHistory(pool: pg.Pool): Promise<void> {
    const { rows } = await pool.query<{ knex: string | null; current: string | null }>(
        `SELECT to_regclass('public._knex_migrations') AS knex, to_regclass('public.schema_migrations') AS current`,
    );
    if (!rows[0]?.knex || rows[0].current) return;
    const ran = (await pool.query<{ name: string; migration_time: Date }>('SELECT name, migration_time FROM public._knex_migrations ORDER BY id')).rows;
    const files = new Map((await readMigrations(DIR)).map((m) => [m.name.replace(/\.sql$/, '.ts'), m]));
    const unknown = ran.filter((r) => !files.has(r.name)).map((r) => r.name);
    if (unknown.length) throw new Error(`this database ran migrations this version of Atlas does not have: ${unknown.join(', ')}`);
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        await client.query('CREATE TABLE public.schema_migrations (name text PRIMARY KEY, checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())');
        for (const r of ran) {
            const m = files.get(r.name)!;
            await client.query('INSERT INTO public.schema_migrations (name, checksum, applied_at) VALUES ($1, $2, $3)', [m.name, m.checksum, r.migration_time]);
        }
        await client.query('COMMIT');
    } catch (err) {
        await client.query('ROLLBACK');
        throw err;
    } finally {
        client.release();
    }
}

/** Applies what is pending; returns the names. Callers hold the boot lock (`boot-lock.ts`). */
export async function migrateLatest(url = databaseUrl(), log?: (line: string) => void): Promise<string[]> {
    const pool = new pg.Pool({ connectionString: url, max: 2 });
    try {
        await adoptKnexHistory(pool);
        return await migrate(pool, DIR, log ? { log } : {});
    } finally {
        await pool.end();
    }
}

export async function migrationList(url = databaseUrl()): Promise<Array<{ name: string; applied: boolean }>> {
    const pool = new pg.Pool({ connectionString: url, max: 1 });
    try {
        await adoptKnexHistory(pool);
        return await migrationStatus(pool, DIR);
    } finally {
        await pool.end();
    }
}
