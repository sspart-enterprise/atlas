import type { Knex } from 'knex';

// Parallel Tasks per repo (ADR 0040): how many Tasks may hold this repo at once.
export async function up(knex: Knex): Promise<void> {
    await knex.raw(`
        ALTER TABLE project_repos
            ADD COLUMN max_concurrent_tasks integer NOT NULL DEFAULT 1
            CONSTRAINT project_repos_max_concurrent_tasks_check CHECK (max_concurrent_tasks BETWEEN 1 AND 10)
    `);
}

export async function down(knex: Knex): Promise<void> {
    await knex.raw('ALTER TABLE project_repos DROP COLUMN max_concurrent_tasks');
}
