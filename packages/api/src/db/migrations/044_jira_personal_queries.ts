import type { Knex } from 'knex';

// Personal Jira sources (ADR 0016): a project admin's source whose JQL is only
// a scope; each project member adds their own query on it, which runs ANDed
// with the scope on that member's own Jira connection and imports Tasks they own.
export async function up(knex: Knex): Promise<void> {
    await knex.raw(`
        ALTER TABLE jira_sources ADD COLUMN personal boolean NOT NULL DEFAULT false;
        CREATE TABLE jira_user_queries (
            id serial PRIMARY KEY,
            source_id integer NOT NULL REFERENCES jira_sources(id) ON DELETE CASCADE,
            user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            jql text NOT NULL,
            created_at timestamptz NOT NULL DEFAULT now(),
            UNIQUE (source_id, user_id)
        );
        CREATE INDEX jira_user_queries_user_idx ON jira_user_queries (user_id);
    `);
}

export async function down(knex: Knex): Promise<void> {
    await knex.raw(`
        DROP TABLE jira_user_queries;
        ALTER TABLE jira_sources DROP COLUMN personal;
    `);
}
