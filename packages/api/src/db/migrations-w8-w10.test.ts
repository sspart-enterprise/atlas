import { describe, expect, it } from 'vitest';
import Knex, { type Knex as TKnex } from 'knex';
import pg from 'pg';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Migrations 029–032, 034 (Waves 8 and 10), 039 (Asana) and 040 (Azure DevOps), each on a throwaway database.

async function withScratchDb(tag: string, fn: (knex: TKnex) => Promise<void>): Promise<void> {
    const base = new URL(process.env['DATABASE_URL'] as string);
    const name = `${base.pathname.slice(1)}_${tag}_${randomBytes(4).toString('hex')}`;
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
    try {
        await fn(knex);
    } finally {
        await knex.destroy();
        await admin.query(`DROP DATABASE "${name}" WITH (FORCE)`);
        await admin.end();
    }
}

const upTo = async (knex: TKnex, version: string) => {
    // currentVersion() is 'none' on an empty database.
    while (Number(await knex.migrate.currentVersion()) < Number(version) || (await knex.migrate.currentVersion()) === 'none') await knex.migrate.up();
};
const tables = async (knex: TKnex, like: string): Promise<string[]> =>
    (await knex.raw(`SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename LIKE ? ORDER BY tablename`, [like])).rows.map(
        (r: { tablename: string }) => r.tablename,
    );
const hasIndex = async (knex: TKnex, name: string) => (await knex.raw(`SELECT 1 FROM pg_indexes WHERE indexname = ?`, [name])).rows.length === 1;

describe('029_log_sinks', () => {
    it('adds the tables and the audit trigger; down removes them and audit writes still work', async () => {
        await withScratchDb('m029', async (knex) => {
            await upTo(knex, '029');
            expect(await tables(knex, 'log_sink%')).toEqual(['log_sink_outbox', 'log_sinks']);
            await knex.raw(`INSERT INTO log_sinks (id, name, kind, host, port) VALUES ('s1', 's1', 'syslog', 'h', 6514)`);
            await knex.raw(`INSERT INTO audit_log (action, detail) VALUES ('repo.add', '{}')`);
            expect((await knex.raw(`SELECT sink_id FROM log_sink_outbox`)).rows).toEqual([{ sink_id: 's1' }]);
            await knex.migrate.down();
            expect(await tables(knex, 'log_sink%')).toEqual([]);
            await knex.raw(`INSERT INTO audit_log (action, detail) VALUES ('repo.add', '{}')`);
            await knex.migrate.up();
            expect(await tables(knex, 'log_sink%')).toEqual(['log_sink_outbox', 'log_sinks']);
        });
    }, 120_000);
});

describe('030_scim_token_created_by_index', () => {
    it('adds the index on a DB whose 028 ran without it; a no-op on a fresh one; its down leaves the index', async () => {
        await withScratchDb('m030', async (knex) => {
            await upTo(knex, '029');
            // A database that ran 028 before 028 created this index.
            await knex.raw(`DROP INDEX idx_scim_tokens_created_by`);
            await knex.migrate.up();
            expect(await knex.migrate.currentVersion()).toBe('030');
            expect(await hasIndex(knex, 'idx_scim_tokens_created_by')).toBe(true);
            await knex.migrate.down();
            expect(await hasIndex(knex, 'idx_scim_tokens_created_by')).toBe(true);
            // Fresh path: 028 made it, 030 changes nothing.
            await knex.migrate.up();
            expect(await hasIndex(knex, 'idx_scim_tokens_created_by')).toBe(true);
        });
    }, 120_000);
});

describe('031_linear', () => {
    it('up/down/up with a linear_issue link, watermark and push_failures', async () => {
        await withScratchDb('m031', async (knex) => {
            await upTo(knex, '031');
            const cols = async () =>
                (
                    await knex.raw(
                        `SELECT table_name || '.' || column_name AS c FROM information_schema.columns
                         WHERE (table_name = 'linear_sources' AND column_name = 'watermark') OR (table_name = 'linear_issues' AND column_name = 'push_failures')
                            OR (table_name = 'org_settings' AND column_name LIKE 'linear_%') ORDER BY 1`,
                    )
                ).rows.map((r: { c: string }) => r.c);
            expect(await cols()).toEqual([
                'linear_issues.push_failures',
                'linear_sources.watermark',
                'org_settings.linear_api_key_enc',
                'org_settings.linear_key_owner',
                'org_settings.linear_workspace',
            ]);
            await knex.raw(`INSERT INTO projects (id, name, issue_key_prefix) VALUES ('p1', 'P', 'PPP')`);
            await knex.raw(`INSERT INTO items (id, project_id, type, title) VALUES ('i1', 'p1', 'task', 't')`);
            await knex.raw(`INSERT INTO item_external_links (item_id, link_kind, url, external_ref) VALUES ('i1', 'linear_issue', 'https://linear.app/x/issue/ENG-12', 'ENG-12')`);
            await knex.raw(`INSERT INTO item_external_links (item_id, link_kind, url) VALUES ('i1', 'branch', 'https://x/b')`);
            await knex.raw(
                `INSERT INTO linear_sources (project_id, team_id, team_key, team_name, labels, repo_ids) VALUES ('p1', 't', 'ENG', 'Eng', '["atlas"]', '[]')`,
            );

            await knex.migrate.down();
            expect(await tables(knex, 'linear%')).toEqual([]);
            expect(await cols()).toEqual([]);
            expect((await knex.raw(`SELECT link_kind FROM item_external_links`)).rows).toEqual([{ link_kind: 'branch' }]);
            await expect(knex.raw(`INSERT INTO item_external_links (item_id, link_kind, url) VALUES ('i1', 'linear_issue', 'u')`)).rejects.toThrow(
                /item_external_links_link_kind_check/,
            );

            await knex.migrate.up();
            expect(await tables(knex, 'linear%')).toEqual(['linear_issues', 'linear_sources']);
        });
    }, 120_000);
});

describe('032_gemini_cli', () => {
    it('seeds two Gemini models; down fails while a Gemini agent exists and works once it is gone', async () => {
        await withScratchDb('m032', async (knex) => {
            await upTo(knex, '032');
            expect((await knex.raw(`SELECT id FROM cli_models WHERE cli = 'gemini' ORDER BY id`)).rows).toEqual([{ id: 'seed-gemini-flash' }, { id: 'seed-gemini-pro' }]);
            await knex.raw(`INSERT INTO agents (id, name, category, cli, model) VALUES ('g1', 'G', 'software-dev', 'gemini', 'gemini-2.5-pro')`);
            await expect(knex.migrate.down()).rejects.toThrow();
            expect(await knex.migrate.currentVersion()).toBe('032');
            await knex.raw(`DELETE FROM agents WHERE id = 'g1'`);
            await knex.migrate.down();
            expect((await knex.raw(`SELECT id FROM cli_models WHERE cli = 'gemini'`)).rows).toEqual([]);
            await expect(knex.raw(`INSERT INTO cli_models (id, cli, model_name) VALUES ('x', 'gemini', 'x')`)).rejects.toThrow(/cli_models_cli_check/);
            await knex.raw(`INSERT INTO cli_models (id, cli, model_name) VALUES ('c', 'codex', 'c')`);
        });
    }, 120_000);
});

describe('034_opencode_cli', () => {
    it('seeds one OpenCode model; down fails while an OpenCode agent exists, then drops only opencode', async () => {
        await withScratchDb('m034', async (knex) => {
            await upTo(knex, '034');
            expect((await knex.raw(`SELECT model_name FROM cli_models WHERE cli = 'opencode'`)).rows).toEqual([{ model_name: 'ollama/qwen2.5:7b' }]);
            await knex.raw(`INSERT INTO agents (id, name, category, cli, model) VALUES ('o1', 'O', 'software-dev', 'opencode', 'ollama/qwen2.5:7b')`);
            await expect(knex.migrate.down()).rejects.toThrow();
            expect(await knex.migrate.currentVersion()).toBe('034');
            await knex.raw(`DELETE FROM agents WHERE id = 'o1'`);
            await knex.migrate.down();
            expect((await knex.raw(`SELECT id FROM cli_models WHERE cli = 'opencode'`)).rows).toEqual([]);
            await expect(knex.raw(`INSERT INTO cli_models (id, cli, model_name) VALUES ('x', 'opencode', 'x')`)).rejects.toThrow(/cli_models_cli_check/);
            await knex.raw(`INSERT INTO cli_models (id, cli, model_name) VALUES ('g', 'gemini', 'g')`);
        });
    }, 120_000);
});

describe('039_asana', () => {
    it('up/down/up with an asana_task link, watermark and push_failures; the Linear kind survives', async () => {
        await withScratchDb('m039', async (knex) => {
            await upTo(knex, '039');
            const cols = async () =>
                (
                    await knex.raw(
                        `SELECT table_name || '.' || column_name AS c FROM information_schema.columns
                         WHERE (table_name = 'asana_sources' AND column_name = 'watermark') OR (table_name = 'asana_tasks' AND column_name = 'push_failures')
                            OR (table_name = 'org_settings' AND column_name LIKE 'asana_%') ORDER BY 1`,
                    )
                ).rows.map((r: { c: string }) => r.c);
            expect(await cols()).toEqual([
                'asana_sources.watermark',
                'asana_tasks.push_failures',
                'org_settings.asana_key_owner',
                'org_settings.asana_token_enc',
                'org_settings.asana_workspace_gid',
                'org_settings.asana_workspace_name',
            ]);
            await knex.raw(`INSERT INTO projects (id, name, issue_key_prefix) VALUES ('p1', 'P', 'PPP')`);
            await knex.raw(`INSERT INTO items (id, project_id, type, title) VALUES ('i1', 'p1', 'task', 't')`);
            await knex.raw(`INSERT INTO item_external_links (item_id, link_kind, url, external_ref) VALUES ('i1', 'asana_task', 'https://app.asana.com/0/1/2', '2')`);
            await knex.raw(`INSERT INTO item_external_links (item_id, link_kind, url) VALUES ('i1', 'linear_issue', 'https://linear.app/x/issue/ENG-1')`);
            await knex.raw(
                `INSERT INTO asana_sources (project_id, asana_project_gid, asana_project_name, tags, repo_ids) VALUES ('p1', '1', 'Roadmap', '[]', '[]')`,
            );

            await knex.migrate.down();
            expect(await tables(knex, 'asana%')).toEqual([]);
            expect(await cols()).toEqual([]);
            expect((await knex.raw(`SELECT link_kind FROM item_external_links`)).rows).toEqual([{ link_kind: 'linear_issue' }]);
            await expect(knex.raw(`INSERT INTO item_external_links (item_id, link_kind, url) VALUES ('i1', 'asana_task', 'u')`)).rejects.toThrow(
                /item_external_links_link_kind_check/,
            );

            await knex.migrate.up();
            expect(await tables(knex, 'asana%')).toEqual(['asana_sources', 'asana_tasks']);
        });
    }, 120_000);
});

describe('040_azure_boards', () => {
    it('up/down/up with an azdo_work_item link, keeping linear_issue', async () => {
        await withScratchDb('m040', async (knex) => {
            await upTo(knex, '040');
            const cols = async () =>
                (await knex.raw(`SELECT column_name AS c FROM information_schema.columns WHERE table_name = 'org_settings' AND column_name LIKE 'azdo_%' ORDER BY 1`)).rows.map(
                    (r: { c: string }) => r.c,
                );
            expect(await cols()).toEqual(['azdo_key_owner', 'azdo_org_url', 'azdo_token_enc']);
            expect(await hasIndex(knex, 'azdo_issues_source_id_idx')).toBe(true);
            await knex.raw(`INSERT INTO projects (id, name, issue_key_prefix) VALUES ('p1', 'P', 'PPP')`);
            await knex.raw(`INSERT INTO items (id, project_id, type, title) VALUES ('i1', 'p1', 'task', 't')`);
            await knex.raw(`INSERT INTO item_external_links (item_id, link_kind, url, external_ref) VALUES ('i1', 'azdo_work_item', 'https://dev.azure.com/x/P/_workitems/edit/1', 'AB#1')`);
            await knex.raw(`INSERT INTO item_external_links (item_id, link_kind, url) VALUES ('i1', 'linear_issue', 'https://linear.app/x')`);
            await knex.raw(
                `INSERT INTO azdo_sources (project_id, azdo_project_id, azdo_project_name, area_path, work_item_types, done_state, repo_ids) VALUES ('p1', 'x', 'P', 'P', '["Task"]', 'Closed', '[]')`,
            );
            await knex.raw(`INSERT INTO azdo_issues (work_item_id, team_project, item_id, url, state, synced_title, synced_description) VALUES (1, 'P', 'i1', 'u', 'New', 't', 'd')`);

            await knex.migrate.down();
            expect(await tables(knex, 'azdo%')).toEqual([]);
            expect(await cols()).toEqual([]);
            expect((await knex.raw(`SELECT link_kind FROM item_external_links`)).rows).toEqual([{ link_kind: 'linear_issue' }]);
            await expect(knex.raw(`INSERT INTO item_external_links (item_id, link_kind, url) VALUES ('i1', 'azdo_work_item', 'u')`)).rejects.toThrow(
                /item_external_links_link_kind_check/,
            );

            await knex.migrate.up();
            expect(await tables(knex, 'azdo%')).toEqual(['azdo_issues', 'azdo_sources']);
        });
    }, 120_000);
});
