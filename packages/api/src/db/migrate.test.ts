// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { readdirSync, readFileSync } from 'node:fs';
import pg from 'pg';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { databaseUrl, migrateLatest, migrationList } from './migrate.js';

// An install from before v4 has its history in Knex's table.

const DIR = new URL('./migrations/', import.meta.url);
const files = readdirSync(DIR).filter((f) => f.endsWith('.sql')).sort();
const url = new URL(databaseUrl());
const name = `${url.pathname.slice(1)}_upgrade`;
url.pathname = `/${name}`;
const quiet = () => {};

async function on<T extends pg.QueryResultRow>(connectionString: string, sql: string, params: unknown[] = []): Promise<T[]> {
    const client = new pg.Client({ connectionString });
    await client.connect();
    try {
        return (await client.query<T>(sql, params.length ? params : undefined)).rows;
    } finally {
        await client.end();
    }
}
const v3 = (ran: string[]) => `
    CREATE TABLE _knex_migrations (id serial PRIMARY KEY, name varchar(255), batch integer, migration_time timestamptz);
    ${ran.map((n) => `INSERT INTO _knex_migrations (name, batch, migration_time) VALUES ('${n}', 1, '2026-12-10T08:00:00Z');`).join('\n')}`;

beforeEach(async () => {
    await on(databaseUrl(), `DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
    await on(databaseUrl(), `CREATE DATABASE "${name}"`);
});
afterAll(async () => {
    await on(databaseUrl(), `DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
});

describe('migrateLatest', () => {
    it('upgrades a v3 database: the baseline is not run again and keeps its date; data survives', async () => {
        await on(url.href, readFileSync(new URL('001_baseline.sql', DIR), 'utf8'));
        await on(url.href, v3(['001_baseline.ts']));
        await on(url.href, `UPDATE org_settings SET org_name = 'Acme'`);
        expect(await migrateLatest(url.href, quiet)).toEqual(files.slice(1));
        const rows = await on<{ name: string; applied_at: Date }>(url.href, 'SELECT name, applied_at FROM schema_migrations ORDER BY name');
        expect(rows.map((r) => r.name)).toEqual(files);
        expect(rows[0]!.applied_at.toISOString()).toBe('2026-12-10T08:00:00.000Z');
        expect(await on(url.href, 'SELECT org_name FROM org_settings')).toEqual([{ org_name: 'Acme' }]);
        expect(await migrateLatest(url.href, quiet)).toEqual([]);
        expect((await migrationList(url.href)).every((m) => m.applied)).toBe(true);
    });

    it('sets up an empty database', async () => {
        expect(await migrateLatest(url.href, quiet)).toEqual(files);
    });

    it('refuses a database from a version it does not know, and changes nothing', async () => {
        await on(url.href, v3(['001_baseline.ts', '065_gone.ts']));
        await expect(migrateLatest(url.href, quiet)).rejects.toThrow('does not have: 065_gone.ts');
        expect(await on(url.href, `SELECT to_regclass('schema_migrations')::text AS t`)).toEqual([{ t: null }]);
    });
});

describe('migration files', () => {
    it('are numbered from 001 with no gap or duplicate', () => {
        expect(files.map((f) => Number(f.slice(0, 3)))).toEqual(files.map((_, i) => i + 1));
    });
});
