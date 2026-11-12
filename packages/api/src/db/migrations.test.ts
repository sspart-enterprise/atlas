import { describe, expect, it, beforeAll } from 'vitest';
import { sql } from 'kysely';
import Knex from 'knex';
import pg from 'pg';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AGENT_CLIS, DEFAULT_MODEL_BY_CLI } from '@atlas/shared';
import { testDb, truncateAll } from '../../tests/_pg-db.js';
import { runSeed } from '../db/seed.js';
import { loadCatalog } from '../marketplace/catalog-loader.js';
import { marketplaceService } from '../services/marketplace.js';

// 2026-06-09 — Migrations rebase. The 17 historical files (001_baseline +
// 16 deltas at 070-086) are collapsed into a single source-of-truth
// migration `001_baseline.{ts,sql}` produced from `pg_dump --schema-only`
// of the live `atlas` DB. Fresh installs run only one migration; future
// schema changes start at 002_*.ts as small real deltas.
//
// The migration test asserts the rebased baseline produces the canonical
// schema (table set, key indexes, FK constraints) in a single step.

describe('migrations (Knex, via globalSetup)', () => {
    it('history shows the rebased baseline + any post-rebase deltas', async () => {
        const rows = await testDb
            .selectFrom('_knex_migrations')
            .select('name')
            .orderBy('name')
            .execute();
        // After the rebase the canonical post-fresh-install state is the
        // baseline plus any small real deltas that landed on top
        // (002_perf_indexes.ts at the time of writing). The baseline must
        // always be first.
        expect(rows.length).toBeGreaterThanOrEqual(1);
        expect(rows[0]?.name).toBe('001_baseline.ts');
    });

    it('seeded the singleton org_settings row', async () => {
        const row = await testDb
            .selectFrom('org_settings')
            .select(['id', 'org_name'])
            .where('id', '=', 1)
            .executeTakeFirst();
        expect(row?.id).toBe(1);
    });

    it('created the items table with the unified `type` discriminator', async () => {
        await testDb.selectFrom('items').select('id').limit(1).execute();
    });

    it('created the agent_templates table (formerly delta 086)', async () => {
        await testDb
            .selectFrom('agent_templates')
            .select(['id', 'filename', 'body_md', 'description'])
            .limit(1)
            .execute();
    });

    it('created the canonical 34 public tables (no orphan retired_prefixes)', async () => {
        const rows = await sql<{ tablename: string }>`
            SELECT tablename FROM pg_tables
            WHERE schemaname = 'public'
              AND tablename NOT LIKE '_knex_migrations%'
            ORDER BY tablename
        `.execute(testDb);
        const names = rows.rows.map((r) => r.tablename);
        // Sanity floor — the live schema has 34 application tables. If
        // this assertion fails after a future migration, update the
        // count + add a one-liner above naming what landed.
        // 010 added `jira_sources` (Jira sources moved off jira_config.sources).
        expect(names.length).toBeGreaterThanOrEqual(34);
        // 074 dropped this orphan; the rebased baseline must NOT carry it.
        expect(names).not.toContain('retired_prefixes');
        // Enterprise P5 (005) dropped auto-fetch: every runner job fetches first.
        expect(names).not.toContain('project_schedules');
        // Critical tables a /commands runtime depends on:
        expect(names).toContain('agent_templates');
        expect(names).toContain('agent_runs');
        expect(names).toContain('agents');
        expect(names).toContain('items');
        expect(names).toContain('comments');
        expect(names).toContain('guardrail_scripts');
        expect(names).toContain('jira_sources');
        // 010_personal_jira moved the connection onto users.
        expect(names).not.toContain('jira_config');
    });

    it('agent_runs.status CHECK allows `cancelled` (formerly delta 073)', async () => {
        // The check constraint was widened from
        // {queued,in_progress,completed,error} to include 'cancelled'
        // for the stop-a-run UI. Verify by introspecting the constraint
        // definition rather than INSERTing (which would require seeding
        // cli_models + agents to satisfy the composite FK first).
        const rows = await sql<{ check_clause: string }>`
            SELECT pg_get_constraintdef(oid) AS check_clause
            FROM pg_constraint
            WHERE conrelid = 'public.agent_runs'::regclass
              AND contype = 'c'
              AND conname LIKE '%status%'
        `.execute(testDb);
        expect(rows.rows).toHaveLength(1);
        expect(rows.rows[0]?.check_clause).toContain("'cancelled'");
    });

    it.each(['agents', 'cli_models', 'marketplace_agents', 'cli_sessions'])(
        '%s.cli CHECK allows `ollama` (migration 029) and `codex` (017_codex_cli)',
        async (table) => {
            // All four constraints have to move together. Miss one and the
            // failure is asymmetric and confusing: the Owner can pick Ollama in
            // a picker, but the INSERT 500s on whichever table was left behind.
            // Match the constraint name exactly. `LIKE '%cli%'` also catches
            // `cli_sessions_status_check` and friends, because two of these
            // table names start with "cli".
            const rows = await sql<{ check_clause: string }>`
            SELECT pg_get_constraintdef(oid) AS check_clause
            FROM pg_constraint
            WHERE conrelid = ${sql.raw(`'public.${table}'`)}::regclass
              AND contype = 'c'
              AND conname = ${`${table}_cli_check`}
        `.execute(testDb);
            expect(rows.rows).toHaveLength(1);
            expect(rows.rows[0]?.check_clause).toContain("'ollama'");
            expect(rows.rows[0]?.check_clause).toContain("'codex'");
        },
    );

    it('cli_models accepts the ollama default model row (migration 029)', async () => {
        // `qwen3.5` is DEFAULT_MODEL_BY_CLI.ollama, and migration 029 seeds it
        // because the composite FK `agents (cli, model) -> cli_models
        // (cli, model_name)` would otherwise reject every agent created with
        // the Ollama default. Upsert rather than asserting the seeded row
        // survives: sibling test files truncate cli_models, and file order in
        // the shared single-fork run is not something this spec should depend
        // on. What's under test is that the widened CHECK accepts the pair.
        await testDb
            .insertInto('cli_models')
            .values({ id: 'seed-ollama-qwen3-5', cli: 'ollama', model_name: 'qwen3.5', note: null, sort_order: 1 })
            .onConflict((oc) => oc.columns(['cli', 'model_name']).doNothing())
            .execute();
        const rows = await testDb
            .selectFrom('cli_models')
            .select(['model_name'])
            .where('cli', '=', 'ollama')
            .where('model_name', '=', 'qwen3.5')
            .execute();
        expect(rows).toHaveLength(1);
    });

    it('notifications are indexed for the (created_at, id) keyset (migration 016)', async () => {
        // The page orders by `created_at DESC, id DESC`. Migration 016
        // replaced the single-column `idx_notifications_created_at` with the
        // two-column index, so the id tie-break needs no sort.
        const rows = await sql<{ indexname: string }>`
            SELECT indexname FROM pg_indexes
            WHERE schemaname = 'public'
              AND tablename = 'notifications'
              AND indexname IN ('idx_notifications_created_at', 'idx_notifications_created_id')
        `.execute(testDb);
        expect(rows.rows.map((r) => r.indexname)).toEqual(['idx_notifications_created_id']);
    });

    it('agent_runs.status CHECK allows `setup_failed` (migration 005)', async () => {
        const rows = await sql<{ check_clause: string }>`
            SELECT pg_get_constraintdef(oid) AS check_clause
            FROM pg_constraint
            WHERE conrelid = 'public.agent_runs'::regclass
              AND contype = 'c'
              AND conname LIKE '%status%'
        `.execute(testDb);
        expect(rows.rows).toHaveLength(1);
        expect(rows.rows[0]?.check_clause).toContain("'setup_failed'");
    });

    it('agent_runs.setup_output_text column exists (migration 005)', async () => {
        const rows = await sql<{ data_type: string; is_nullable: string }>`
            SELECT data_type, is_nullable
            FROM information_schema.columns
            WHERE table_schema = 'public'
              AND table_name = 'agent_runs'
              AND column_name = 'setup_output_text'
        `.execute(testDb);
        expect(rows.rows).toHaveLength(1);
        expect(rows.rows[0]?.data_type).toBe('text');
        expect(rows.rows[0]?.is_nullable).toBe('YES');
    });

    it('environment_secrets table exists with expected shape (migration 005)', async () => {
        const cols = await sql<{ column_name: string; data_type: string; is_nullable: string }>`
            SELECT column_name, data_type, is_nullable
            FROM information_schema.columns
            WHERE table_schema = 'public'
              AND table_name = 'environment_secrets'
            ORDER BY ordinal_position
        `.execute(testDb);
        const names = cols.rows.map((c) => c.column_name).sort();
        expect(names).toEqual(['id', 'key', 'updated_at', 'value_encrypted'].sort());
        // `key` must be UNIQUE (or PK) so the service can rely on
        // `ON CONFLICT (key)` for replace-all PUT semantics.
        const uniq = await sql<{ indexdef: string }>`
            SELECT indexdef FROM pg_indexes
            WHERE schemaname = 'public'
              AND tablename = 'environment_secrets'
              AND indexdef LIKE '%UNIQUE%(key)%'
        `.execute(testDb);
        expect(uniq.rows.length).toBeGreaterThanOrEqual(1);
    });
});

// The two pg trigger functions the baseline ships — assert they exist so a
// future refactor can't silently drop one.
describe('migrations — triggers + functions present', () => {
    it('items_check_parent function exists', async () => {
        const rows = await sql<{ proname: string }>`
            SELECT proname FROM pg_proc p
            JOIN pg_namespace n ON n.oid = p.pronamespace
            WHERE n.nspname = 'public' AND proname = 'items_check_parent'
        `.execute(testDb);
        expect(rows.rows).toHaveLength(1);
    });
    it('atlas_set_updated_at function exists', async () => {
        const rows = await sql<{ proname: string }>`
            SELECT proname FROM pg_proc p
            JOIN pg_namespace n ON n.oid = p.pronamespace
            WHERE n.nspname = 'public' AND proname = 'atlas_set_updated_at'
        `.execute(testDb);
        expect(rows.rows).toHaveLength(1);
    });
});

// Workstream #4 — composite FK on `agents (cli, model)` → `cli_models (cli,
// model_name)`. The rebase folds the original deltas (059/060/061) into
// `001_baseline.sql`; the behaviour assertions remain valid.
async function reseedCliModels(): Promise<void> {
    await testDb
        .insertInto('cli_models')
        .values([
            { id: 'seed-claude-opus-4-7', cli: 'claude', model_name: 'claude-opus-4-7', note: 'Strongest reasoning.', sort_order: 1 },
            { id: 'seed-claude-opus-4-7-1m', cli: 'claude', model_name: 'claude-opus-4-7[1m]', note: 'Opus 4.7 with 1M context.', sort_order: 2 },
            { id: 'seed-claude-opus-4-6', cli: 'claude', model_name: 'claude-opus-4-6', note: 'Previous-gen Opus.', sort_order: 3 },
            { id: 'seed-claude-sonnet-4-6', cli: 'claude', model_name: 'claude-sonnet-4-6', note: 'Default Sonnet.', sort_order: 4 },
            { id: 'seed-claude-haiku', cli: 'claude', model_name: 'haiku', note: 'Cheapest and fastest.', sort_order: 5 },
            { id: 'seed-copilot-sonnet-4-6', cli: 'copilot', model_name: 'claude-sonnet-4.6', note: 'Balanced.', sort_order: 1 },
            { id: 'seed-copilot-sonnet-4-5', cli: 'copilot', model_name: 'claude-sonnet-4.5', note: 'Older Sonnet.', sort_order: 2 },
            { id: 'seed-copilot-haiku-4-5', cli: 'copilot', model_name: 'claude-haiku-4.5', note: 'Lightweight Claude.', sort_order: 3 },
            { id: 'seed-copilot-opus-4-6', cli: 'copilot', model_name: 'claude-opus-4.6', note: 'High capability.', sort_order: 4 },
            { id: 'seed-copilot-opus-4-5', cli: 'copilot', model_name: 'claude-opus-4.5', note: 'Older Opus.', sort_order: 5 },
            { id: 'seed-copilot-gpt-5-4', cli: 'copilot', model_name: 'gpt-5.4', note: 'Strong general reasoning.', sort_order: 6 },
            { id: 'seed-copilot-gpt-5-3-codex', cli: 'copilot', model_name: 'gpt-5.3-codex', note: 'Code-tuned.', sort_order: 7 },
            { id: 'seed-copilot-gpt-5-4-mini', cli: 'copilot', model_name: 'gpt-5.4-mini', note: 'Cheap GPT-5.', sort_order: 8 },
            { id: 'seed-copilot-gpt-4-1', cli: 'copilot', model_name: 'gpt-4.1', note: 'Older GPT.', sort_order: 9 },
            { id: 'seed-copilot-opus-4-7', cli: 'copilot', model_name: 'claude-opus-4.7', note: 'Latest-gen Opus.', sort_order: 10 },
            { id: 'seed-copilot-gpt-5-2', cli: 'copilot', model_name: 'gpt-5.2', note: 'GPT-5 mid-tier.', sort_order: 11 },
            { id: 'seed-ollama-qwen3-5', cli: 'ollama', model_name: 'qwen3.5', note: 'Local.', sort_order: 1 },
            { id: 'seed-codex-gpt-5-3-codex', cli: 'codex', model_name: 'gpt-5.3-codex', note: 'Code-tuned. The default for Codex agents.', sort_order: 1 },
            { id: 'seed-codex-gpt-5-4', cli: 'codex', model_name: 'gpt-5.4', note: 'General reasoning.', sort_order: 2 },
        ])
        .onConflict((oc) => oc.columns(['cli', 'model_name']).doNothing())
        .execute();
}

describe('Workstream #4 — model registry alignment', () => {
    beforeAll(async () => {
        await truncateAll();
        await reseedCliModels();
    });

    it('cli_models contains the two docs-surfaced Copilot models', async () => {
        const rows = await testDb
            .selectFrom('cli_models')
            .select(['cli', 'model_name'])
            .where('cli', '=', 'copilot')
            .where((eb) =>
                eb.or([
                    eb('model_name', '=', 'claude-opus-4.7'),
                    eb('model_name', '=', 'gpt-5.2'),
                ]),
            )
            .execute();
        const names = rows.map((r) => r.model_name).sort();
        expect(names).toEqual(['claude-opus-4.7', 'gpt-5.2']);
    });

    it('no agent row references a (cli, model) pair that is not in cli_models', async () => {
        const orphans = await testDb
            .selectFrom('agents as a')
            .leftJoin('cli_models as m', (join) =>
                join.onRef('m.cli', '=', 'a.cli').onRef('m.model_name', '=', 'a.model'),
            )
            .select(['a.id', 'a.cli', 'a.model'])
            .where('m.id', 'is', null)
            .execute();
        expect(orphans).toEqual([]);
    });

    it('refuses to insert an agent whose (cli, model) is not in cli_models (FK)', async () => {
        await expect(
            testDb
                .insertInto('agents')
                .values({
                    id: 'agent-test-fk-violation',
                    name: 'FK violation',
                    category: 'software-dev',
                    cli: 'copilot',
                    model: 'definitely-not-in-the-registry',
                    framework: '',
                    prompt_md: '',
                    prompt_version: 1,
                    status: 'active',
                    accent_color: '#000000',
                    sort_order: 999,
                    description: '',
                    glyph: '',
                })
                .execute(),
        ).rejects.toThrow(/agents_cli_model_fk|foreign key/i);
    });

    describe('after marketplace install of the SDLC engineering agents', () => {
        // These four shipped on `cli: copilot` with the dot-form model name
        // until the fleet moved to `claude`. The dot-vs-hyphen split is still
        // real — `cli-model-naming.ts` passes the stored string to the CLI
        // verbatim, so the same model is spelled `claude-sonnet-4.6` for
        // copilot and `claude-sonnet-5` for claude — but no catalog agent
        // exercises the copilot side any more. What matters here is unchanged:
        // whatever a manifest declares has to satisfy the composite FK, and the
        // `agents_cli_model_fk` case above proves an unregistered pair is
        // rejected.
        const ENGINEERING_AGENTS = [
            'agent-coder',
            'agent-automation',
            'agent-code-reviewer',
            'agent-automation-reviewer',
        ];

        beforeAll(async () => {
            await truncateAll();
            await reseedCliModels();
            await runSeed();
            for (const id of ENGINEERING_AGENTS) {
                await marketplaceService.install(id);
            }
        });

        it('installs each one on the (cli, model, effort) its manifest declares', async () => {
            const rows = await testDb
                .selectFrom('agents')
                .select(['id', 'cli', 'model', 'effort'])
                .where('id', 'in', ENGINEERING_AGENTS)
                .execute();
            expect(rows).toHaveLength(ENGINEERING_AGENTS.length);

            const manifests = new Map(loadCatalog().map((e) => [e.manifest.id, e.manifest]));
            for (const row of rows) {
                const manifest = manifests.get(row.id);
                expect(manifest, `${row.id} is not in the catalog`).toBeDefined();
                expect(row.cli).toBe(manifest!.cli);
                expect(row.model).toBe(manifest!.model);
                // The install path copies `marketplace_agents.effort`, which is
                // only correct if `runSeed` wrote the manifest's value there.
                // It did not until PR2, so this read the column default and the
                // whole fleet silently ran at 'medium'.
                expect(row.effort).toBe(manifest!.effort);
            }
        });

        it('puts every installed (cli, model) in the registry the FK checks', async () => {
            const rows = await testDb
                .selectFrom('agents')
                .innerJoin('cli_models', (join) =>
                    join
                        .onRef('cli_models.cli', '=', 'agents.cli')
                        .onRef('cli_models.model_name', '=', 'agents.model'),
                )
                .select('agents.id')
                .where('agents.id', 'in', ENGINEERING_AGENTS)
                .execute();
            expect(rows).toHaveLength(ENGINEERING_AGENTS.length);
        });
    });
});

// Atlas Enterprise P0 — the squashed baseline carries the
// multi-user tables and drops the single-Owner ones.
describe('enterprise P0 baseline', () => {
    async function tables(): Promise<string[]> {
        const r = await sql<{ tablename: string }>`
            SELECT tablename FROM pg_tables WHERE schemaname = 'public'
        `.execute(testDb);
        return r.rows.map((x) => x.tablename);
    }
    async function nullable(table: string, column: string): Promise<string | undefined> {
        const r = await sql<{ is_nullable: string }>`
            SELECT is_nullable FROM information_schema.columns
            WHERE table_schema = 'public' AND table_name = ${table} AND column_name = ${column}
        `.execute(testDb);
        return r.rows[0]?.is_nullable;
    }

    it('baseline creates the enterprise P0 tables and drops single-user ones', async () => {
        const names = await tables();
        for (const t of ['users', 'sessions', 'project_members', 'org_settings', 'audit_log']) {
            expect(names).toContain(t);
        }
        expect(names).not.toContain('settings');
        expect(names).not.toContain('team_config');
        const banned = await sql<{ table_name: string; column_name: string }>`
            SELECT table_name, column_name FROM information_schema.columns
            WHERE table_schema = 'public' AND column_name IN ('team_managed', 'org_id')
        `.execute(testDb);
        expect(banned.rows).toEqual([]);
        expect(await nullable('scratch_pad', 'user_id')).toBe('NO');
        expect(await nullable('reminders', 'user_id')).toBe('NO');
        expect(await nullable('push_subscriptions', 'user_id')).toBe('NO');
        // Migration 002 (P2): one row per recipient.
        expect(await nullable('notifications', 'user_id')).toBe('NO');
        for (const [t, c] of [
            ['items', 'owner_user_id'],
            ['items', 'reporter_user_id'],
            ['comments', 'author_user_id'],
            ['issue_events', 'actor_user_id'],
            ['cli_sessions', 'user_id'],
            ['workflows', 'run_as_user_id'],
            ['workflow_runs', 'started_by_user_id'],
            ['agent_runs', 'triggered_by_user_id'],
            ['agent_prompt_versions', 'edited_by_user_id'],
            ['jira_sources', 'owner_user_id'],
            ['published_workflows', 'published_by_user_id'],
        ] as const) {
            expect(await nullable(t, c), `${t}.${c}`).toBe('YES');
        }
        expect(await nullable('agent_prompt_versions', 'edited_by')).toBeUndefined();
        // items_live is a view; Postgres freezes its column list at CREATE.
        expect(await nullable('items_live', 'owner_user_id')).toBe('YES');
        expect(await nullable('items_live', 'reporter_user_id')).toBe('YES');
        const count = await sql<{ n: string }>`SELECT count(*)::text AS n FROM org_settings`.execute(testDb);
        expect(count.rows[0]?.n).toBe('1');
    });

    it('a user with audit history cannot be deleted (deactivate instead) — a plain FK refusal', async () => {
        await sql`INSERT INTO users (id, email, display_name, org_role) VALUES ('aud-u', 'aud@x.co', 'A', 'member')`.execute(testDb);
        await sql`INSERT INTO audit_log (user_id, action) VALUES ('aud-u', 'auth.login')`.execute(testDb);
        await expect(sql`DELETE FROM users WHERE id = 'aud-u'`.execute(testDb)).rejects.toMatchObject({ code: '23503' });
    });

    it('audit_log rejects UPDATE and DELETE', async () => {
        await sql`INSERT INTO audit_log (action) VALUES ('auth.login')`.execute(testDb);
        await expect(sql`UPDATE audit_log SET action = 'x'`.execute(testDb)).rejects.toThrow(/append-only/);
        await expect(sql`DELETE FROM audit_log`.execute(testDb)).rejects.toThrow(/append-only/);
    });
});

// Migration 015 decides an upgrade's scope from whether SSO is already set
// up. The shared test DB is never migrated down: this builds a throwaway
// database, walks it to 014, and drops it afterwards.
describe('015_oidc_groups on an upgrade', () => {
    it('an install with SSO configured keeps requesting no extra scope; a fresh one gets groups', async () => {
        const base = new URL(process.env['DATABASE_URL'] as string);
        const name = `${base.pathname.slice(1)}_m015_${randomBytes(4).toString('hex')}`;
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
        const row = async () =>
            (await knex.raw(`SELECT oidc_groups_scope, oidc_groups_claim FROM org_settings WHERE id = 1`)).rows[0] as {
                oidc_groups_scope: string;
                oidc_groups_claim: string;
            };
        try {
            while ((await knex.migrate.currentVersion()) !== '014') await knex.migrate.up();
            await knex.raw(`UPDATE org_settings SET oidc_issuer = 'https://idp.example.com' WHERE id = 1`);
            await knex.migrate.up();
            expect(await row()).toEqual({ oidc_groups_scope: '', oidc_groups_claim: 'groups' });

            await knex.migrate.down();
            await knex.raw(`UPDATE org_settings SET oidc_issuer = NULL WHERE id = 1`);
            await knex.migrate.up();
            expect(await row()).toEqual({ oidc_groups_scope: 'groups', oidc_groups_claim: 'groups' });
        } finally {
            await knex.destroy();
            await admin.query(`DROP DATABASE "${name}" WITH (FORCE)`);
            await admin.end();
        }
    }, 120_000);
});

// The shared test DB's cli_models is truncated by sibling files, so the
// registry the migrations seed is checked on a throwaway database.
describe('017_codex_cli', () => {
    it('every CLI default model is in the registry after migrations; down removes codex and keeps gemini', async () => {
        const base = new URL(process.env['DATABASE_URL'] as string);
        const name = `${base.pathname.slice(1)}_m017_${randomBytes(4).toString('hex')}`;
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
            await knex.migrate.latest();
            for (const cli of AGENT_CLIS) {
                const { rows } = await knex.raw(`SELECT id FROM cli_models WHERE cli = ? AND model_name = ?`, [cli, DEFAULT_MODEL_BY_CLI[cli]]);
                expect(rows, cli).toHaveLength(1);
            }

            await knex.migrate.down({ name: '017_codex_cli.ts' });
            expect((await knex.raw(`SELECT id FROM cli_models WHERE cli = 'codex'`)).rows).toEqual([]);
            await expect(knex.raw(`INSERT INTO cli_models (id, cli, model_name) VALUES ('x', 'codex', 'x')`)).rejects.toThrow(/cli_models_cli_check/);
            // 017's down drops only codex: the gemini rows 032 seeded still pass, and gemini stays a valid value.
            expect((await knex.raw(`SELECT id FROM cli_models WHERE cli = 'gemini' ORDER BY id`)).rows.map((r: { id: string }) => r.id)).toEqual([
                'seed-gemini-flash',
                'seed-gemini-pro',
            ]);
            await knex.raw(`INSERT INTO cli_models (id, cli, model_name) VALUES ('g', 'gemini', 'g')`);
        } finally {
            await knex.destroy();
            await admin.query(`DROP DATABASE "${name}" WITH (FORCE)`);
            await admin.end();
        }
    }, 120_000);
});

describe('019_github_issues', () => {
    it('allows github_issue links and the two tables; down deletes github_issue links and restores the CHECK', async () => {
        const base = new URL(process.env['DATABASE_URL'] as string);
        const name = `${base.pathname.slice(1)}_m019_${randomBytes(4).toString('hex')}`;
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
        const linkKindCheck = async (): Promise<string> =>
            (
                await knex.raw(
                    `SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conname = 'item_external_links_link_kind_check'`,
                )
            ).rows[0].def;
        const tables = async (): Promise<string[]> =>
            (await knex.raw(`SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename LIKE 'github_issue%'`)).rows
                .map((r: { tablename: string }) => r.tablename)
                .sort();
        try {
            await knex.migrate.latest();
            expect(await linkKindCheck()).toContain('github_issue');
            expect(await tables()).toEqual(['github_issue_sources', 'github_issues']);

            await knex.migrate.down({ name: '019_github_issues.ts' });
            expect(await linkKindCheck()).not.toContain('github_issue');
            expect(await tables()).toEqual([]);
        } finally {
            await knex.destroy();
            await admin.query(`DROP DATABASE "${name}" WITH (FORCE)`);
            await admin.end();
        }
    }, 120_000);
});

describe('024_git_providers', () => {
    it('024 allows gitlab and generic PATs, refuses a gitlab App, adds branch links and the template column; down restores GitHub-only', async () => {
        const base = new URL(process.env['DATABASE_URL'] as string);
        const name = `${base.pathname.slice(1)}_m024_${randomBytes(4).toString('hex')}`;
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
        const pat = (id: string, host: string) =>
            knex.raw(`INSERT INTO credentials (id, label, host, kind, token_encrypted, token_fingerprint) VALUES (?, ?, ?, 'pat', 'enc', 'fp')`, [id, id, host]);
        const app = (id: string, host: string) =>
            knex.raw(
                `INSERT INTO credentials (id, label, host, kind, app_id, app_private_key_encrypted, app_installation_owner) VALUES (?, ?, ?, 'github_app', 1, 'enc', 'o')`,
                [id, id, host],
            );
        const linkKindCheck = async (): Promise<string> =>
            (await knex.raw(`SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conname = 'item_external_links_link_kind_check'`)).rows[0].def;
        const templateColumn = async (): Promise<number> =>
            (await knex.raw(`SELECT 1 FROM information_schema.columns WHERE table_name = 'project_repos' AND column_name = 'branch_url_template'`)).rows.length;
        try {
            await knex.migrate.latest();
            await pat('gh', 'github');
            await pat('gl', 'gitlab');
            await pat('gen', 'generic');
            await app('app', 'github');
            await expect(pat('bb', 'svn')).rejects.toThrow(/credentials_host_check/);
            await expect(app('glapp', 'gitlab')).rejects.toThrow(/credentials_app_host_check/);
            expect(await linkKindCheck()).toContain("'branch'");
            expect(await linkKindCheck()).toContain('github_issue');
            expect(await templateColumn()).toBe(1);

            await knex.migrate.down({ name: '024_git_providers.ts' });
            const ids = (await knex.raw(`SELECT id FROM credentials ORDER BY id`)).rows.map((r: { id: string }) => r.id);
            expect(ids).toEqual(['app', 'gh']);
            await expect(pat('gl2', 'gitlab')).rejects.toThrow(/credentials_host_check/);
            expect(await linkKindCheck()).not.toContain("'branch'");
            expect(await linkKindCheck()).toContain('github_issue');
            expect(await templateColumn()).toBe(0);
        } finally {
            await knex.destroy();
            await admin.query(`DROP DATABASE "${name}" WITH (FORCE)`);
            await admin.end();
        }
    }, 120_000);
});

describe('026_bitbucket', () => {
    it('026 allows bitbucket and bitbucket_dc PATs and still refuses a bitbucket App; down deletes them and restores the 6a check', async () => {
        const base = new URL(process.env['DATABASE_URL'] as string);
        const name = `${base.pathname.slice(1)}_m026_${randomBytes(4).toString('hex')}`;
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
        const pat = (id: string, host: string) =>
            knex.raw(`INSERT INTO credentials (id, label, host, kind, token_encrypted, token_fingerprint) VALUES (?, ?, ?, 'pat', 'enc', 'fp')`, [id, id, host]);
        try {
            await knex.migrate.latest();
            for (const host of ['github', 'gitlab', 'bitbucket', 'bitbucket_dc', 'generic']) await pat(`c-${host}`, host);
            await expect(
                knex.raw(
                    `INSERT INTO credentials (id, label, host, kind, app_id, app_private_key_encrypted, app_installation_owner) VALUES ('bbapp', 'bbapp', 'bitbucket', 'github_app', 1, 'enc', 'o')`,
                ),
            ).rejects.toThrow(/credentials_app_host_check/);

            await knex.migrate.down({ name: '026_bitbucket.ts' });
            const ids = (await knex.raw(`SELECT id FROM credentials ORDER BY id`)).rows.map((r: { id: string }) => r.id);
            expect(ids).toEqual(['c-generic', 'c-github', 'c-gitlab']);
            await expect(pat('bb2', 'bitbucket')).rejects.toThrow(/credentials_host_check/);
            await pat('gl2', 'gitlab');
        } finally {
            await knex.destroy();
            await admin.query(`DROP DATABASE "${name}" WITH (FORCE)`);
            await admin.end();
        }
    }, 120_000);
});

describe('025_gitlab_issues', () => {
    it('025 allows gitlab_issue links and the two tables; down removes them', async () => {
        const base = new URL(process.env['DATABASE_URL'] as string);
        const name = `${base.pathname.slice(1)}_m025_${randomBytes(4).toString('hex')}`;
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
        const linkKindCheck = async (): Promise<string> =>
            (await knex.raw(`SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conname = 'item_external_links_link_kind_check'`)).rows[0].def;
        const tables = async (): Promise<string[]> =>
            (await knex.raw(`SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename LIKE 'gitlab_issue%'`)).rows
                .map((r: { tablename: string }) => r.tablename)
                .sort();
        const link = (kind: string) => knex.raw(`INSERT INTO item_external_links (item_id, link_kind, url) VALUES ('i1', ?, ?)`, [kind, `https://x.test/${kind}`]);
        try {
            await knex.migrate.latest();
            await knex.raw(`INSERT INTO projects (id, name, issue_key_prefix) VALUES ('p1', 'P', 'PPP')`);
            await knex.raw(`INSERT INTO items (id, project_id, type, title) VALUES ('i1', 'p1', 'task', 't')`);
            expect(await linkKindCheck()).toContain("'gitlab_issue'");
            expect(await tables()).toEqual(['gitlab_issue_sources', 'gitlab_issues']);
            await link('gitlab_issue');
            await link('branch');
            await knex.raw(`INSERT INTO gitlab_issues (gitlab_project, iid, url, state, author_trusted, synced_title, synced_description) VALUES ('acme/core', 1, 'u', 'open', true, 't', 'd')`);
            await expect(
                knex.raw(`INSERT INTO gitlab_issues (gitlab_project, iid, url, state, author_trusted, synced_title, synced_description) VALUES ('acme/core', 1, 'u', 'open', true, 't', 'd')`),
            ).rejects.toThrow(/gitlab_issues_gitlab_project_iid_key/);

            await knex.migrate.down({ name: '025_gitlab_issues.ts' });
            expect(await linkKindCheck()).not.toContain('gitlab_issue');
            expect(await linkKindCheck()).toContain("'branch'");
            expect(await tables()).toEqual([]);
            const kinds = (await knex.raw(`SELECT link_kind FROM item_external_links`)).rows.map((r: { link_kind: string }) => r.link_kind);
            expect(kinds).toEqual(['branch']);
        } finally {
            await knex.destroy();
            await admin.query(`DROP DATABASE "${name}" WITH (FORCE)`);
            await admin.end();
        }
    }, 120_000);
});

describe('027_saml / 028_scim (Wave 7)', () => {
    it('sso_protocol defaults to oidc and is checked; scim_user_name is unique on lower(); both round-trip down and up', async () => {
        const base = new URL(process.env['DATABASE_URL'] as string);
        const name = `${base.pathname.slice(1)}_m027_${randomBytes(4).toString('hex')}`;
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
        const columns = async (table: string) =>
            (await knex.raw(`SELECT column_name FROM information_schema.columns WHERE table_name = ? ORDER BY column_name`, [table])).rows.map((r: { column_name: string }) => r.column_name);
        const tableExists = async (t: string) => (await knex.raw(`SELECT to_regclass(?) AS r`, [t])).rows[0].r !== null;
        try {
            await knex.migrate.latest();
            expect((await knex.raw(`SELECT sso_protocol, saml_idp_certs, saml_idp_initiated FROM org_settings WHERE id = 1`)).rows[0]).toEqual({ sso_protocol: 'oidc', saml_idp_certs: [], saml_idp_initiated: false });
            await expect(knex.raw(`UPDATE org_settings SET sso_protocol = 'ldap'`)).rejects.toThrow(/sso_protocol_check/);
            await knex.raw(`INSERT INTO users (id, email, display_name, org_role, scim_user_name) VALUES ('u1', 'a@x.io', 'A', 'member', 'Ada@X.io')`);
            await expect(knex.raw(`INSERT INTO users (id, email, display_name, org_role, scim_user_name) VALUES ('u2', 'b@x.io', 'B', 'member', 'ada@x.IO')`)).rejects.toThrow(/users_scim_user_name_key/);

            await knex.migrate.down({ name: '028_scim.ts' });
            expect(await tableExists('scim_tokens')).toBe(false);
            expect(await columns('users')).not.toContain('scim_user_name');
            await knex.migrate.down({ name: '027_saml.ts' });
            expect(await tableExists('saml_requests')).toBe(false);
            expect(await tableExists('saml_assertion_ids')).toBe(false);
            expect(await columns('org_settings')).not.toContain('sso_protocol');
            expect(await columns('users')).not.toContain('saml_subject');
            await knex.migrate.latest();
            expect(await tableExists('scim_tokens')).toBe(true);
            expect(await tableExists('saml_requests')).toBe(true);
            expect(await columns('users')).toEqual(expect.arrayContaining(['saml_subject', 'scim_user_name', 'scim_external_id']));
        } finally {
            await knex.destroy();
            await admin.query(`DROP DATABASE "${name}" WITH (FORCE)`);
            await admin.end();
        }
    }, 120_000);
});
