import type { Knex } from 'knex';

// Personal Linear sources (ADR 0046 amendment), as Azure DevOps's (052): the
// source's team + labels are a scope that imports nothing by itself; each project
// member adds a Linear IssueFilter (JSON text) ANDed onto it, run with their own
// OAuth token, and owns what it imports. Each member's filter keeps its own
// watermark and sync status. `linear_issues.owner_user_id` is the member who
// imported an issue, so pushes post with that member's token.
export async function up(knex: Knex): Promise<void> {
    await knex.raw(`
        ALTER TABLE linear_sources ADD COLUMN personal boolean NOT NULL DEFAULT false;
        CREATE TABLE linear_user_queries (
            id serial PRIMARY KEY,
            source_id integer NOT NULL REFERENCES linear_sources(id) ON DELETE CASCADE,
            user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            filter text NOT NULL,
            workflow_id text REFERENCES workflows(id) ON DELETE SET NULL,
            watermark timestamptz,
            last_sync_at timestamptz,
            last_sync_ok boolean,
            last_sync_message text,
            created_at timestamptz NOT NULL DEFAULT now(),
            UNIQUE (source_id, user_id)
        );
        CREATE INDEX linear_user_queries_user_idx ON linear_user_queries (user_id);
        CREATE INDEX linear_user_queries_workflow_id_idx ON linear_user_queries (workflow_id);
        ALTER TABLE linear_issues ADD COLUMN owner_user_id text REFERENCES users(id) ON DELETE SET NULL;
        CREATE INDEX linear_issues_owner_user_id_idx ON linear_issues (owner_user_id);
    `);
}

export async function down(knex: Knex): Promise<void> {
    await knex.raw(`
        ALTER TABLE linear_issues DROP COLUMN owner_user_id;
        DROP TABLE linear_user_queries;
        ALTER TABLE linear_sources DROP COLUMN personal;
    `);
}
