// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
// Postgres test fixture. The whole api test suite shares ONE PG database
// (`atlas_test` by default) — migrations are applied once in the
// vitest `globalSetup`, and each test calls `truncateAll()` in `beforeEach`
// to wipe data without paying schema-rebuild cost.
//
// Test files import `testDb` from here when they need direct Kysely access
// (factories, ad-hoc assertions, etc.). Services under test transparently
// pick up the same connection because `kysely-client.ts` reads
// `DATABASE_URL` from env, and vitest is configured to point that env at
// the test DB before any module loads.

import pg from 'pg';
import { Kysely, PostgresDialect, sql } from 'kysely';
import type { DB } from '../src/db/types.js';

const { Pool } = pg;

let pool: pg.Pool | null = null;
let kysely: Kysely<DB> | null = null;

function url(): string {
    const u = process.env['DATABASE_URL'];
    if (!u) throw new Error('test DATABASE_URL not set — vitest.config should have provided it');
    return u;
}

function testPool(): pg.Pool {
    if (!pool) pool = new Pool({ connectionString: url(), max: 4 });
    return pool;
}

function getTestDb(): Kysely<DB> {
    if (!kysely) kysely = new Kysely<DB>({ dialect: new PostgresDialect({ pool: testPool() }) });
    return kysely;
}

export const testDb: Kysely<DB> = new Proxy({} as Kysely<DB>, {
    get(_t, prop) {
        const inst = getTestDb() as unknown as Record<string | symbol, unknown>;
        const v = inst[prop];
        return typeof v === 'function' ? (v as (...args: unknown[]) => unknown).bind(inst) : v;
    },
});

export async function closeTestDb(): Promise<void> {
    // Kysely.destroy() calls pool.end() internally, so just destroy and
    // forget — calling pool.end() afterward throws "Called end on pool
    // more than once".
    if (kysely) {
        await kysely.destroy();
        kysely = null;
    }
    pool = null;
}

// Order matters: child tables first so FK CASCADE doesn't surprise. The
// list is intentionally explicit (not "every table") so adding new tables
// makes you think about whether they need test cleanup.
const TRUNCATE_TABLES = [
    // Enterprise P0 — identity. `audit_log` is append-only (UPDATE/DELETE
    // trigger), which TRUNCATE does not fire.
    // Migration 029 — log sinks queue audit rows (FK to audit_log), so they go first.
    'log_sink_outbox',
    'log_sinks',
    'audit_log',
    'sessions',
    'project_members',
    // Migration 008 — teams.
    'team_members',
    'teams',
    // Enterprise P3 — runner_jobs references workflow/agent runs and terminals.
    'runner_jobs',
    'user_git_identities',
    'runner_checkouts',
    'runners',
    // ADR 0014 — listed explicitly for the same reason as cli_sessions.
    'workflow_runs',
    // Migration 041 — Marketplace entries published from workflows.
    'published_workflows',
    'workflows',
    // 2026-06-22 — Terminal v1. FK → projects.id with ON DELETE CASCADE,
    // but listed explicitly so tests that only touch cli_sessions still
    // clear it (CASCADE only fires when projects is truncated).
    'cli_sessions',
    'agent_runs',
    'issue_events',
    'item_links',
    'comments',
    'notifications',
    'push_subscriptions',
    'project_env_vars',
    'environment_secrets',
    'project_guardrails',
    'project_issue_counters',
    // Migration 042 — Jira bridge.
    'jira_issues',
    'jira_attachments',
    // Migration 010 — cascades from projects, but truncate runs before them.
    // Migration 044 — members' own queries on personal sources.
    'jira_user_queries',
    'jira_sources',
    // Migration 019 — GitHub Issues bridge.
    'github_issues',
    'github_issue_sources',
    // Migration 025 — GitLab Issues bridge.
    'gitlab_issues',
    'gitlab_issue_sources',
    'items',
    // Migration 043 — a project's extra repos (ADR 0017).
    'project_repos',
    'projects',
    'credentials',
    'agent_checklists',
    'agent_memory',
    'agent_prompt_versions',
    'agents',
    // Workstream #4 (2026-06-02) — `cli_models` is intentionally NOT
    // truncated. It's a registry table seeded by migrations 001 / 059
    // and stays static across the test session, matching production
    // behavior. The composite FK `agents (cli, model) →
    // cli_models (cli, model_name)` from migration 061 makes every
    // `insertAgent` call depend on this registry being populated.
    // The one test that needs an empty registry (`cli-models.test.ts`)
    // truncates it explicitly in its own setup.
    'tool_catalog',
    'guardrail_rules',
    // Phase 1.5b — scripts split. Truncated to keep tests deterministic;
    // migration 079 seeds these from prior scriptable rules, so re-inserts
    // in test bodies aren't drowned by leftover seed rows.
    'guardrail_scripts',
    'project_guardrail_scripts',
    // Theme 08 — memory regenerations audit.
    'memory_regenerations',
    // Theme 11 — SDLC commit discipline audit.
    'commit_verifications',
    // P12 — Scratch Pad tiles.
    'scratch_pad',
    // Marketplace catalog + cascades.
    'marketplace_agent_checklists',
    'marketplace_agents',
    // Migration 021 — golden-set scorecards; no FK, so CASCADE never reaches it.
    'eval_scorecards',
    // Migration 023 — multi-replica state; no FKs.
    'api_replicas',
    'cluster_ticks',
    'runner_device_codes',
    // Migration 035 — break-glass login failures; no FKs.
    'login_failures',
    // Migrations 027/028 — SAML request IDs and replay cache (no FKs); SCIM
    // tokens reference users (created_by), so before them.
    'saml_requests',
    'saml_assertion_ids',
    'scim_tokens',
    'chat_attachments',
    'chat_approvals',
    'chat_messages',
    'chat_conversations',
    'user_memory',
    // Last: every personal/attribution column references it.
    // Migration 043 — OAuth connections (ADR 0057).
    'user_connections',
    'users',
] as const;

/**
 * Wipes every test-mutable table in dependency order. org_settings is kept
 * (single-row, schema-managed) and reset. Call from `beforeEach` to isolate tests.
 */
// `cli_models` is reference data inserted by `001_baseline.sql`, NOT part of
// TRUNCATE_TABLES — so nothing restores it once a test wipes it. Two files
// (`routes/cli-models.test.ts`, `services/cli-models.test.ts`) TRUNCATE it in
// their own beforeEach to assert on an empty registry, and every file that ran
// after them inherited the hole. That made the suite order-dependent: `agents`
// carries a composite FK on `(cli, model)` -> `cli_models`, so any later test
// installing a catalog agent whose model had been wiped failed with an FK
// violation (and, since the 2026-09-12 install guard, a ModelNotInRegistryError
// instead — same cause, clearer message).
//
// truncateAll() restores the registry so every file starts from the same
// reference state. The two files that WANT it empty truncate after calling
// truncateAll(), so they are unaffected.
async function reseedCliModels(): Promise<void> {
    const db = getTestDb();
    await db
        .insertInto('cli_models')
        .values([
            // Migration 004 rows. This list is a hand-maintained mirror of the
            // registry, and it silently drifted: 004 added the Claude 5 models
            // and nothing updated here, so every test file that ran after one
            // of the two `cli_models` truncations saw a registry stuck on the
            // 2026-06-02 generation. Nothing caught it until a catalog agent
            // moved to `claude-sonnet-5` and install failed with
            // ModelNotInRegistryError — the exact order-dependent failure the
            // comment above was written about. Adding a migration that touches
            // `cli_models` means adding its rows here too.
            // Migration 005: the 5.5 generation. It also retires the 4.x rows
            // below, which stay here only because test fixtures still name them.
            { id: 'seed-claude-opus-5-5', cli: 'claude', model_name: 'claude-opus-5-5', note: 'Strongest general model.', sort_order: 1 },
            { id: 'seed-claude-opus-5-5-1m', cli: 'claude', model_name: 'claude-opus-5-5[1m]', note: 'Opus 5.5 with 1M context.', sort_order: 2 },
            { id: 'seed-claude-sonnet-5-5', cli: 'claude', model_name: 'claude-sonnet-5-5', note: 'Faster and cheaper than Opus.', sort_order: 3 },
            { id: 'seed-claude-haiku-5-5', cli: 'claude', model_name: 'claude-haiku-5-5', note: 'Cheapest and fastest.', sort_order: 4 },
            { id: 'seed-claude-opus-5', cli: 'claude', model_name: 'claude-opus-5', note: 'Strongest general model.', sort_order: 1 },
            { id: 'seed-claude-opus-5[1m]', cli: 'claude', model_name: 'claude-opus-5[1m]', note: 'Opus 5 with 1M context.', sort_order: 2 },
            { id: 'seed-claude-sonnet-5', cli: 'claude', model_name: 'claude-sonnet-5', note: 'Faster and cheaper than Opus 5.', sort_order: 3 },
            { id: 'seed-claude-fable-5-1', cli: 'claude', model_name: 'claude-fable-5-1', note: 'Most capable, most expensive.', sort_order: 4 },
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
            // Migration 017.
            { id: 'seed-codex-gpt-5-3-codex', cli: 'codex', model_name: 'gpt-5.3-codex', note: 'Code-tuned. The default for Codex agents.', sort_order: 1 },
            { id: 'seed-codex-gpt-5-4', cli: 'codex', model_name: 'gpt-5.4', note: 'General reasoning.', sort_order: 2 },
        ])
        .onConflict((oc) => oc.columns(['cli', 'model_name']).doNothing())
        .execute();
}

interface TruncateOptions {
    lockTimeoutMs?: number;
    attempts?: number;
}

// TRUNCATE needs ACCESS EXCLUSIVE on every table, so one straggler (an
// un-awaited background query from the previous test, or another vitest
// process on the same DB) used to park it silently until the 60s hook
// timeout. Bound the wait, retry, and name the blocker when it never clears.
// What `TRUNCATE <TRUNCATE_TABLES> RESTART IDENTITY CASCADE` did, as DELETEs:
// the listed tables plus every table that references one (the CASCADE
// closure), then their sequences restarted. TRUNCATE swaps every table's
// files and syncs them to disk: ~170 ms a call, run before ~6000 tests, so it
// was most of the suite's time, and parallel workers queued on the disk.
// DELETE on these near-empty tables is ~2 ms. Built once per worker from the
// catalog, so a new FK or serial column is picked up without editing it.
let resetSql: Promise<string> | null = null;
function resetStatements(): Promise<string> {
    resetSql ??= sql<{ tables: string[]; seqs: string[] }>`
        WITH RECURSIVE t(oid) AS (
            SELECT c.oid FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
            WHERE n.nspname = 'public' AND c.relname = ANY(${TRUNCATE_TABLES}::text[])
            UNION
            SELECT con.conrelid FROM pg_constraint con JOIN t ON con.confrelid = t.oid WHERE con.contype = 'f'
        )
        SELECT
            ARRAY(SELECT format('%I', c.relname) FROM t JOIN pg_class c ON c.oid = t.oid ORDER BY 1) AS tables,
            ARRAY(
                SELECT DISTINCT format('%I', s.relname) FROM pg_depend d JOIN pg_class s ON s.oid = d.objid AND s.relkind = 'S'
                WHERE d.refobjid IN (SELECT oid FROM t) AND d.deptype IN ('a', 'i')
            ) AS seqs
    `
        .execute(getTestDb())
        .then(({ rows: [r] }) => [...r!.tables.map((x) => `DELETE FROM ${x}`), ...r!.seqs.map((x) => `ALTER SEQUENCE ${x} RESTART`)].join('; '))
        .catch((err: unknown) => {
            resetSql = null;
            throw err;
        });
    return resetSql;
}

export async function truncateAll({ lockTimeoutMs = 10_000, attempts = 3 }: TruncateOptions = {}): Promise<void> {
    const db = getTestDb();
    const reset = sql.raw(await resetStatements());
    for (let attempt = 1; ; attempt++) {
        try {
            await db.transaction().execute(async (trx) => {
                await sql.raw(`SET LOCAL lock_timeout = ${Math.max(1, Math.floor(lockTimeoutMs))}`).execute(trx);
                // Triggers and FK checks off for the wipe, as TRUNCATE skips them.
                await sql`SET LOCAL session_replication_role = replica`.execute(trx);
                await reset.execute(trx);
            });
            break;
        } catch (err) {
            // 55P03 lock timeout; 40P01 Postgres picked the TRUNCATE as a
            // deadlock victim against a straggler — both clear on a retry.
            const code = (err as { code?: string }).code;
            if (code !== '55P03' && code !== '40P01') throw err;
            if (attempt >= attempts) {
                const blockers = await sql<{ pid: number; state: string | null; query: string }>`
                    SELECT pid, state, left(query, 200) AS query
                    FROM pg_stat_activity
                    WHERE datname = current_database() AND pid <> pg_backend_pid() AND state <> 'idle'
                `.execute(db);
                const detail = blockers.rows.map((b) => `pid ${b.pid} (${b.state}): ${b.query}`).join('; ');
                throw new Error(`truncateAll: TRUNCATE blocked by ${detail || 'an unknown lock holder'}`);
            }
        }
    }
    // Reset the org_settings singleton so each test starts from a fresh
    // install's defaults.
    await sql`
        UPDATE org_settings SET
            org_name='', public_url=NULL, scheduling_timezone='UTC',
            install_id=NULL,
            oidc_issuer=NULL, oidc_client_id=NULL, oidc_client_secret_enc=NULL,
            oidc_allowed_domains='{}', oidc_admin_group=NULL, local_login_enabled=true,
            oidc_groups_scope=DEFAULT, oidc_groups_claim=DEFAULT,
            sso_protocol=DEFAULT, saml_idp_entity_id=NULL, saml_idp_sso_url=NULL, saml_idp_certs=DEFAULT,
            saml_email_attribute=NULL, saml_name_attribute=NULL, saml_groups_attribute=NULL, saml_idp_initiated=DEFAULT,
            vapid_public_key=NULL, vapid_private_key_enc=NULL,
            smtp_host=NULL, smtp_port=DEFAULT, smtp_security=DEFAULT, smtp_username=NULL, smtp_password_enc=NULL, smtp_from=NULL,
            guardrails_published_at=NULL,
            linear_api_key_enc=NULL, linear_workspace=NULL, linear_key_owner=NULL,
            asana_token_enc=NULL, asana_workspace_gid=NULL, asana_workspace_name=NULL, asana_key_owner=NULL,
            azdo_token_enc=NULL, azdo_org_url=NULL, azdo_key_owner=NULL,
            assistant_provider=DEFAULT, assistant_model=NULL, assistant_api_key_enc=NULL, assistant_daily_token_limit=NULL,
            slack_bot_token_enc=NULL, slack_app_token_enc=NULL, slack_team_name=NULL, slack_team_id=NULL,
            teams_app_id=NULL, teams_app_password_enc=NULL, teams_tenant_id=NULL,
            config_repo_url=NULL, config_repo_credential_id=NULL, config_repo_branch=DEFAULT, config_repo_interval_minutes=DEFAULT,
            config_repo_last_sync_at=NULL, config_repo_last_ok=NULL, config_repo_last_message=NULL, config_repo_last_commit=NULL, config_repo_last_hash=NULL,
            oauth_atlassian_client_id=NULL, oauth_atlassian_secret_enc=NULL, oauth_github_client_id=NULL, oauth_github_secret_enc=NULL,
            oauth_azure_devops_client_id=NULL, oauth_azure_devops_secret_enc=NULL, oauth_azure_devops_tenant=NULL,
            oauth_linear_client_id=NULL, oauth_linear_secret_enc=NULL, oauth_asana_client_id=NULL, oauth_asana_secret_enc=NULL
        WHERE id=1
    `.execute(db);
    // Reference data, not test data — see reseedCliModels above.
    await reseedCliModels();
}
