import type { Knex } from 'knex';

// Personal Azure DevOps sources (ADR 0054 amendment), as Jira's (044/046): the
// source's area + types are a scope that imports nothing by itself; each project
// member adds a WIQL clause ANDed onto it, run with their own OAuth token, and
// owns what it imports. Each member's query keeps its own watermark and sync
// status. `azdo_issues.owner_user_id` is the member who imported a work item, so
// pushes post with that member's token.
export async function up(knex: Knex): Promise<void> {
    await knex.raw(`
        ALTER TABLE azdo_sources ADD COLUMN personal boolean NOT NULL DEFAULT false;
        CREATE TABLE azdo_user_queries (
            id serial PRIMARY KEY,
            source_id integer NOT NULL REFERENCES azdo_sources(id) ON DELETE CASCADE,
            user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            wiql text NOT NULL,
            workflow_id text REFERENCES workflows(id) ON DELETE SET NULL,
            watermark timestamptz,
            last_sync_at timestamptz,
            last_sync_ok boolean,
            last_sync_message text,
            created_at timestamptz NOT NULL DEFAULT now(),
            UNIQUE (source_id, user_id)
        );
        CREATE INDEX azdo_user_queries_user_idx ON azdo_user_queries (user_id);
        CREATE INDEX azdo_user_queries_workflow_id_idx ON azdo_user_queries (workflow_id);
        ALTER TABLE azdo_issues ADD COLUMN owner_user_id text REFERENCES users(id) ON DELETE SET NULL;
        CREATE INDEX azdo_issues_owner_user_id_idx ON azdo_issues (owner_user_id);
    `);
}

export async function down(knex: Knex): Promise<void> {
    await knex.raw(`
        ALTER TABLE azdo_issues DROP COLUMN owner_user_id;
        DROP TABLE azdo_user_queries;
        ALTER TABLE azdo_sources DROP COLUMN personal;
    `);
}
