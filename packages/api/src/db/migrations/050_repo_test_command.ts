import type { Knex } from 'knex';

// ADR 0028 amendment: the repo's declared test suite. A Script step with no
// command runs it, and agents read it from .atlas/current-task.md.
export async function up(knex: Knex): Promise<void> {
    await knex.raw(`ALTER TABLE project_repos ADD COLUMN test_command text NULL`);
}

export async function down(knex: Knex): Promise<void> {
    await knex.raw(`ALTER TABLE project_repos DROP COLUMN test_command`);
}
