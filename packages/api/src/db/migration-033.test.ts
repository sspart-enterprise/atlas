// Migration 033 (ADR 0049) up, down, up, on a throwaway database so the shared test DB keeps its schema.
import Knex from 'knex';
import pg from 'pg';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

describe('033_runner_environment', () => {
    it('adds projects.required_tools (text[] not null default {}) and workflow_runs.park_hint (jsonb null); down drops both; up again restores them', async () => {
        const base = new URL(process.env['DATABASE_URL'] as string);
        const name = `${base.pathname.slice(1)}_m033_${randomBytes(4).toString('hex')}`;
        const adminUrl = new URL(base);
        adminUrl.pathname = '/postgres';
        const admin = new pg.Client({ connectionString: adminUrl.toString() });
        await admin.connect();
        await admin.query(`CREATE DATABASE "${name}"`);
        const url = new URL(base);
        url.pathname = `/${name}`;
        const knex = Knex({
            client: 'pg',
            connection: url.toString(),
            migrations: {
                directory: path.join(path.dirname(fileURLToPath(import.meta.url)), 'migrations'),
                extension: 'ts',
                loadExtensions: ['.ts'],
                tableName: '_knex_migrations',
            },
            pool: { min: 0, max: 1 },
        });
        const columns = async () =>
            (
                await knex.raw(
                    `SELECT table_name, column_name, data_type, is_nullable, column_default FROM information_schema.columns
                     WHERE (table_name, column_name) IN (('projects', 'required_tools'), ('workflow_runs', 'park_hint')) ORDER BY table_name`,
                )
            ).rows;
        const expected = [
            { table_name: 'projects', column_name: 'required_tools', data_type: 'ARRAY', is_nullable: 'NO', column_default: "'{}'::text[]" },
            { table_name: 'workflow_runs', column_name: 'park_hint', data_type: 'jsonb', is_nullable: 'YES', column_default: null },
        ];
        try {
            await knex.migrate.latest();
            expect(await columns()).toEqual(expected);
            await knex.raw(`INSERT INTO projects (id, name, issue_key_prefix) VALUES ('p1', 'P', 'ATL')`);
            expect((await knex.raw(`SELECT required_tools FROM projects WHERE id = 'p1'`)).rows).toEqual([{ required_tools: [] }]);

            await knex.migrate.down({ name: '033_runner_environment.ts' });
            expect(await columns()).toEqual([]);

            await knex.migrate.up({ name: '033_runner_environment.ts' });
            expect(await columns()).toEqual(expected);
            expect((await knex.raw(`SELECT required_tools FROM projects WHERE id = 'p1'`)).rows).toEqual([{ required_tools: [] }]);
        } finally {
            await knex.destroy();
            await admin.query(`DROP DATABASE "${name}" WITH (FORCE)`);
            await admin.end();
        }
    }, 120_000);
});
