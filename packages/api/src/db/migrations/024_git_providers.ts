import type { Knex } from 'knex';

// Wave 6a — git providers (ADR 0042). `credentials.host` is already the
// provider name (ADR 0036), so it is widened rather than joined by a second
// column. A GitHub App exists only on GitHub. Generic-git repos may carry a
// branch page template, and delivery records the pushed branch as a link.
export async function up(knex: Knex): Promise<void> {
    await knex.raw(`
        ALTER TABLE credentials DROP CONSTRAINT credentials_host_check;
        ALTER TABLE credentials ADD CONSTRAINT credentials_host_check CHECK (host = ANY (ARRAY['github'::text, 'gitlab'::text, 'generic'::text]));
        ALTER TABLE credentials ADD CONSTRAINT credentials_app_host_check CHECK (kind <> 'github_app' OR host = 'github');
        ALTER TABLE project_repos ADD COLUMN branch_url_template text;
        ALTER TABLE item_external_links DROP CONSTRAINT item_external_links_link_kind_check;
        ALTER TABLE item_external_links ADD CONSTRAINT item_external_links_link_kind_check CHECK (link_kind = ANY (ARRAY['pull_request'::text, 'jira_issue'::text, 'github_issue'::text, 'branch'::text]));
    `);
}

// Repos and CLI sessions that used a non-GitHub credential keep their rows:
// both FKs are ON DELETE SET NULL.
export async function down(knex: Knex): Promise<void> {
    await knex.raw(`
        DELETE FROM item_external_links WHERE link_kind = 'branch';
        ALTER TABLE item_external_links DROP CONSTRAINT item_external_links_link_kind_check;
        ALTER TABLE item_external_links ADD CONSTRAINT item_external_links_link_kind_check CHECK (link_kind = ANY (ARRAY['pull_request'::text, 'jira_issue'::text, 'github_issue'::text]));
        ALTER TABLE project_repos DROP COLUMN branch_url_template;
        DELETE FROM credentials WHERE host <> 'github';
        ALTER TABLE credentials DROP CONSTRAINT credentials_app_host_check;
        ALTER TABLE credentials DROP CONSTRAINT credentials_host_check;
        ALTER TABLE credentials ADD CONSTRAINT credentials_host_check CHECK (host = 'github'::text);
    `);
}
