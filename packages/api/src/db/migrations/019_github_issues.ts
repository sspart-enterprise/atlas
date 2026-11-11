import type { Knex } from 'knex';

// GitHub Issues bridge (ADR 0039). A source is one project repo + the labels
// an issue must all carry; `github_issues` keeps one row per imported issue.
// UNIQUE (github_repo, number) is global: a repo linked to two projects
// imports an issue into the first source that sees it only.
export async function up(knex: Knex): Promise<void> {
    await knex.raw(`
        CREATE TABLE github_issue_sources (
            id serial PRIMARY KEY,
            project_id text NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
            repo_id text NOT NULL REFERENCES project_repos(id) ON DELETE CASCADE,
            labels jsonb NOT NULL,
            workflow_id text REFERENCES workflows(id) ON DELETE SET NULL,
            owner_user_id text REFERENCES users(id) ON DELETE SET NULL,
            last_sync_at timestamptz,
            last_sync_ok boolean,
            last_sync_message text,
            created_at timestamptz NOT NULL DEFAULT now()
        )
    `);
    await knex.raw(`
        CREATE TABLE github_issues (
            id serial PRIMARY KEY,
            github_repo text NOT NULL,
            number integer NOT NULL,
            item_id text UNIQUE REFERENCES items(id) ON DELETE SET NULL,
            repo_id text REFERENCES project_repos(id) ON DELETE SET NULL,
            url text NOT NULL,
            state text NOT NULL CHECK (state IN ('open', 'closed')),
            author_trusted boolean NOT NULL,
            synced_title text NOT NULL,
            synced_description text NOT NULL,
            posted_comment_ids jsonb NOT NULL DEFAULT '[]'::jsonb,
            pushed_status text,
            done_synced_at timestamptz,
            created_at timestamptz NOT NULL DEFAULT now(),
            UNIQUE (github_repo, number)
        )
    `);
    // Every FK gets a leading index (hot-path-indexes.test.ts).
    await knex.raw(`CREATE INDEX github_issue_sources_project_id_idx ON github_issue_sources (project_id)`);
    await knex.raw(`CREATE INDEX github_issue_sources_repo_id_idx ON github_issue_sources (repo_id)`);
    await knex.raw(`CREATE INDEX github_issue_sources_workflow_id_idx ON github_issue_sources (workflow_id)`);
    await knex.raw(`CREATE INDEX github_issue_sources_owner_user_id_idx ON github_issue_sources (owner_user_id)`);
    await knex.raw(`CREATE INDEX github_issues_repo_id_idx ON github_issues (repo_id)`);
    await knex.raw(`ALTER TABLE item_external_links DROP CONSTRAINT item_external_links_link_kind_check`);
    await knex.raw(
        `ALTER TABLE item_external_links ADD CONSTRAINT item_external_links_link_kind_check CHECK (link_kind = ANY (ARRAY['pull_request'::text, 'jira_issue'::text, 'github_issue'::text]))`,
    );
}

export async function down(knex: Knex): Promise<void> {
    await knex.raw(`DELETE FROM item_external_links WHERE link_kind = 'github_issue'`);
    await knex.raw(`ALTER TABLE item_external_links DROP CONSTRAINT item_external_links_link_kind_check`);
    await knex.raw(
        `ALTER TABLE item_external_links ADD CONSTRAINT item_external_links_link_kind_check CHECK (link_kind = ANY (ARRAY['pull_request'::text, 'jira_issue'::text]))`,
    );
    await knex.raw(`DROP TABLE github_issues`);
    await knex.raw(`DROP TABLE github_issue_sources`);
}
