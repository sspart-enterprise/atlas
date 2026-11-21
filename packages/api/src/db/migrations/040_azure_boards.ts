import type { Knex } from 'knex';

// Azure DevOps Boards bridge (ADR 0054). One org-wide PAT, sealed in
// org_settings with the org URL. A source is one Azure project + area path +
// work item types + repos; `azdo_issues` keeps one row per imported work item,
// keyed by its id (unique in the organization, kept when it moves project).
const KINDS_BEFORE = `'pull_request'::text, 'jira_issue'::text, 'github_issue'::text, 'branch'::text, 'gitlab_issue'::text, 'linear_issue'::text, 'asana_task'::text`;

export async function up(knex: Knex): Promise<void> {
    await knex.raw(`
        ALTER TABLE org_settings
            ADD COLUMN azdo_token_enc text,
            ADD COLUMN azdo_org_url text,
            ADD COLUMN azdo_key_owner text
    `);
    await knex.raw(`
        CREATE TABLE azdo_sources (
            id serial PRIMARY KEY,
            project_id text NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
            azdo_project_id text NOT NULL,
            azdo_project_name text NOT NULL,
            area_path text NOT NULL,
            work_item_types jsonb NOT NULL,
            done_state text NOT NULL,
            workflow_id text REFERENCES workflows(id) ON DELETE SET NULL,
            repo_ids jsonb NOT NULL,
            owner_user_id text REFERENCES users(id) ON DELETE SET NULL,
            last_sync_at timestamptz,
            last_sync_ok boolean,
            last_sync_message text,
            -- The start of the last pass that read everything since the one before; failed and skipped passes leave it.
            watermark timestamptz,
            created_at timestamptz NOT NULL DEFAULT now()
        )
    `);
    await knex.raw(`
        CREATE TABLE azdo_issues (
            id serial PRIMARY KEY,
            work_item_id integer NOT NULL UNIQUE,
            -- System.TeamProject: comments are posted under it, and it follows a move.
            team_project text NOT NULL,
            item_id text UNIQUE REFERENCES items(id) ON DELETE SET NULL,
            source_id integer REFERENCES azdo_sources(id) ON DELETE SET NULL,
            url text NOT NULL,
            state text NOT NULL,
            synced_title text NOT NULL,
            synced_description text NOT NULL,
            pushed_status text,
            done_synced_at timestamptz,
            -- Passes in a row Azure DevOps refused this row's comment; capped in azdo-sync.ts.
            push_failures integer NOT NULL DEFAULT 0,
            created_at timestamptz NOT NULL DEFAULT now()
        )
    `);
    // Every FK gets a leading index (hot-path-indexes.test.ts); item_id has its UNIQUE one.
    await knex.raw(`CREATE INDEX azdo_sources_project_id_idx ON azdo_sources (project_id)`);
    await knex.raw(`CREATE INDEX azdo_sources_workflow_id_idx ON azdo_sources (workflow_id)`);
    await knex.raw(`CREATE INDEX azdo_sources_owner_user_id_idx ON azdo_sources (owner_user_id)`);
    await knex.raw(`CREATE INDEX azdo_issues_source_id_idx ON azdo_issues (source_id)`);
    await knex.raw(`ALTER TABLE item_external_links DROP CONSTRAINT item_external_links_link_kind_check`);
    await knex.raw(
        `ALTER TABLE item_external_links ADD CONSTRAINT item_external_links_link_kind_check CHECK (link_kind = ANY (ARRAY[${KINDS_BEFORE}, 'azdo_work_item'::text]))`,
    );
}

export async function down(knex: Knex): Promise<void> {
    await knex.raw(`DELETE FROM item_external_links WHERE link_kind = 'azdo_work_item'`);
    await knex.raw(`ALTER TABLE item_external_links DROP CONSTRAINT item_external_links_link_kind_check`);
    await knex.raw(`ALTER TABLE item_external_links ADD CONSTRAINT item_external_links_link_kind_check CHECK (link_kind = ANY (ARRAY[${KINDS_BEFORE}]))`);
    await knex.raw(`DROP TABLE azdo_issues`);
    await knex.raw(`DROP TABLE azdo_sources`);
    await knex.raw(`ALTER TABLE org_settings DROP COLUMN azdo_token_enc, DROP COLUMN azdo_org_url, DROP COLUMN azdo_key_owner`);
}
