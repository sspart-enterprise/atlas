import type { Knex } from 'knex';

// Per-repo secrets: the third tier under org (`environment_secrets`) and
// project (`project_env_vars`). A repo's setup script sees repo > project >
// org. UNIQUE(repo_id, key) also serves the by-repo lookups.
export async function up(knex: Knex): Promise<void> {
    await knex.raw(`
        CREATE TABLE repo_env_vars (
            id text PRIMARY KEY,
            repo_id text NOT NULL REFERENCES project_repos(id) ON DELETE CASCADE,
            key text NOT NULL,
            value_encrypted text NOT NULL,
            updated_at timestamp with time zone DEFAULT now() NOT NULL,
            UNIQUE (repo_id, key)
        )
    `);
}

export async function down(knex: Knex): Promise<void> {
    await knex.raw(`DROP TABLE repo_env_vars`);
}
