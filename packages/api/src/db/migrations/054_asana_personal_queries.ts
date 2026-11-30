import type { Knex } from 'knex';

// Personal Asana sources (ADR 0053 amendment), as Azure DevOps' (052): the
// source's Asana project (+ section, tags) is a scope that imports nothing by
// itself; each project member saves a small filter (assignee / tags / section,
// JSON text, matched client-side since Asana has no query language), run with
// their own OAuth token, and owns what it imports. `asana_tasks.owner_user_id`
// is the member who imported a task, so pushes post with that member's token.
export async function up(knex: Knex): Promise<void> {
    await knex.raw(`
        ALTER TABLE asana_sources ADD COLUMN personal boolean NOT NULL DEFAULT false;
        CREATE TABLE asana_user_queries (
            id serial PRIMARY KEY,
            source_id integer NOT NULL REFERENCES asana_sources(id) ON DELETE CASCADE,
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
        CREATE INDEX asana_user_queries_user_idx ON asana_user_queries (user_id);
        CREATE INDEX asana_user_queries_workflow_id_idx ON asana_user_queries (workflow_id);
        ALTER TABLE asana_tasks ADD COLUMN owner_user_id text REFERENCES users(id) ON DELETE SET NULL;
        CREATE INDEX asana_tasks_owner_user_id_idx ON asana_tasks (owner_user_id);
    `);
}

export async function down(knex: Knex): Promise<void> {
    await knex.raw(`
        ALTER TABLE asana_tasks DROP COLUMN owner_user_id;
        DROP TABLE asana_user_queries;
        ALTER TABLE asana_sources DROP COLUMN personal;
    `);
}
