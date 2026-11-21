import type { Knex } from 'knex';

// Asana bridge (ADR 0053), copied from the Linear bridge (031). One org-wide
// personal access token, sealed in org_settings with the workspace it reads. A
// source is one Asana project (+ optional section and tags) + repos;
// `asana_tasks` keeps one row per imported task, keyed by Asana's task gid.
const KINDS_BEFORE = `'pull_request'::text, 'jira_issue'::text, 'github_issue'::text, 'branch'::text, 'gitlab_issue'::text, 'linear_issue'::text`;

export async function up(knex: Knex): Promise<void> {
    await knex.raw(`
        ALTER TABLE org_settings
            ADD COLUMN asana_token_enc text,
            ADD COLUMN asana_workspace_gid text,
            ADD COLUMN asana_workspace_name text,
            ADD COLUMN asana_key_owner text
    `);
    await knex.raw(`
        CREATE TABLE asana_sources (
            id serial PRIMARY KEY,
            project_id text NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
            asana_project_gid text NOT NULL,
            asana_project_name text NOT NULL,
            section_gid text,
            section_name text,
            tags jsonb NOT NULL,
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
        CREATE TABLE asana_tasks (
            id serial PRIMARY KEY,
            task_gid text NOT NULL UNIQUE,
            item_id text UNIQUE REFERENCES items(id) ON DELETE SET NULL,
            source_id integer REFERENCES asana_sources(id) ON DELETE SET NULL,
            url text NOT NULL,
            completed boolean NOT NULL,
            synced_title text NOT NULL,
            synced_description text NOT NULL,
            pushed_status text,
            done_synced_at timestamptz,
            -- Passes in a row Asana refused this row's comment; capped in asana-sync.ts.
            push_failures integer NOT NULL DEFAULT 0,
            created_at timestamptz NOT NULL DEFAULT now()
        )
    `);
    // Every FK gets a leading index (hot-path-indexes.test.ts); item_id has its UNIQUE one.
    await knex.raw(`CREATE INDEX asana_sources_project_id_idx ON asana_sources (project_id)`);
    await knex.raw(`CREATE INDEX asana_sources_workflow_id_idx ON asana_sources (workflow_id)`);
    await knex.raw(`CREATE INDEX asana_sources_owner_user_id_idx ON asana_sources (owner_user_id)`);
    await knex.raw(`CREATE INDEX asana_tasks_source_id_idx ON asana_tasks (source_id)`);
    await knex.raw(`ALTER TABLE item_external_links DROP CONSTRAINT item_external_links_link_kind_check`);
    await knex.raw(
        `ALTER TABLE item_external_links ADD CONSTRAINT item_external_links_link_kind_check CHECK (link_kind = ANY (ARRAY[${KINDS_BEFORE}, 'asana_task'::text]))`,
    );
}

export async function down(knex: Knex): Promise<void> {
    await knex.raw(`DELETE FROM item_external_links WHERE link_kind = 'asana_task'`);
    await knex.raw(`ALTER TABLE item_external_links DROP CONSTRAINT item_external_links_link_kind_check`);
    await knex.raw(`ALTER TABLE item_external_links ADD CONSTRAINT item_external_links_link_kind_check CHECK (link_kind = ANY (ARRAY[${KINDS_BEFORE}]))`);
    await knex.raw(`DROP TABLE asana_tasks`);
    await knex.raw(`DROP TABLE asana_sources`);
    await knex.raw(
        `ALTER TABLE org_settings DROP COLUMN asana_token_enc, DROP COLUMN asana_workspace_gid, DROP COLUMN asana_workspace_name, DROP COLUMN asana_key_owner`,
    );
}
