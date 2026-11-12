import type { Knex } from 'knex';

// Linear bridge (Wave 10, ADR 0046). One org-wide API key, sealed in
// org_settings. A source is one team + labels + repos; `linear_issues` keeps
// one row per imported issue, keyed by Linear's issue UUID because the
// ENG-123 identifier changes when an issue moves to another team.
const KINDS_BEFORE = `'pull_request'::text, 'jira_issue'::text, 'github_issue'::text, 'branch'::text, 'gitlab_issue'::text`;

export async function up(knex: Knex): Promise<void> {
    await knex.raw(`
        ALTER TABLE org_settings
            ADD COLUMN linear_api_key_enc text,
            ADD COLUMN linear_workspace text,
            ADD COLUMN linear_key_owner text
    `);
    await knex.raw(`
        CREATE TABLE linear_sources (
            id serial PRIMARY KEY,
            project_id text NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
            team_id text NOT NULL,
            team_key text NOT NULL,
            team_name text NOT NULL,
            labels jsonb NOT NULL,
            workflow_id text REFERENCES workflows(id) ON DELETE SET NULL,
            repo_ids jsonb NOT NULL,
            owner_user_id text REFERENCES users(id) ON DELETE SET NULL,
            last_sync_at timestamptz,
            last_sync_ok boolean,
            last_sync_message text,
            -- The start of the last pass that read everything since the one before; failed, skipped and capped passes leave it.
            watermark timestamptz,
            created_at timestamptz NOT NULL DEFAULT now()
        )
    `);
    await knex.raw(`
        CREATE TABLE linear_issues (
            id serial PRIMARY KEY,
            linear_id text NOT NULL UNIQUE,
            identifier text NOT NULL,
            item_id text UNIQUE REFERENCES items(id) ON DELETE SET NULL,
            source_id integer REFERENCES linear_sources(id) ON DELETE SET NULL,
            url text NOT NULL,
            state_type text NOT NULL,
            author_trusted boolean NOT NULL,
            synced_title text NOT NULL,
            synced_description text NOT NULL,
            posted_comment_ids jsonb NOT NULL DEFAULT '[]'::jsonb,
            pushed_status text,
            done_synced_at timestamptz,
            -- Passes in a row Linear refused this row's comment; capped in linear-sync.ts.
            push_failures integer NOT NULL DEFAULT 0,
            created_at timestamptz NOT NULL DEFAULT now()
        )
    `);
    // Every FK gets a leading index (hot-path-indexes.test.ts); item_id has its UNIQUE one.
    await knex.raw(`CREATE INDEX linear_sources_project_id_idx ON linear_sources (project_id)`);
    await knex.raw(`CREATE INDEX linear_sources_workflow_id_idx ON linear_sources (workflow_id)`);
    await knex.raw(`CREATE INDEX linear_sources_owner_user_id_idx ON linear_sources (owner_user_id)`);
    await knex.raw(`CREATE INDEX linear_issues_source_id_idx ON linear_issues (source_id)`);
    await knex.raw(`ALTER TABLE item_external_links DROP CONSTRAINT item_external_links_link_kind_check`);
    await knex.raw(
        `ALTER TABLE item_external_links ADD CONSTRAINT item_external_links_link_kind_check CHECK (link_kind = ANY (ARRAY[${KINDS_BEFORE}, 'linear_issue'::text]))`,
    );
}

export async function down(knex: Knex): Promise<void> {
    await knex.raw(`DELETE FROM item_external_links WHERE link_kind = 'linear_issue'`);
    await knex.raw(`ALTER TABLE item_external_links DROP CONSTRAINT item_external_links_link_kind_check`);
    await knex.raw(`ALTER TABLE item_external_links ADD CONSTRAINT item_external_links_link_kind_check CHECK (link_kind = ANY (ARRAY[${KINDS_BEFORE}]))`);
    await knex.raw(`DROP TABLE linear_issues`);
    await knex.raw(`DROP TABLE linear_sources`);
    await knex.raw(`ALTER TABLE org_settings DROP COLUMN linear_api_key_enc, DROP COLUMN linear_workspace, DROP COLUMN linear_key_owner`);
}
