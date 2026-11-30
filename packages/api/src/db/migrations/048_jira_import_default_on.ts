import type { Knex } from 'knex';

// Import is on for new people: nothing syncs until they connect Atlassian
// anyway, so off-by-default only added a hidden step after connecting.
export async function up(knex: Knex): Promise<void> {
    await knex.raw(`ALTER TABLE users ALTER COLUMN jira_enabled SET DEFAULT true`);
}

export async function down(knex: Knex): Promise<void> {
    await knex.raw(`ALTER TABLE users ALTER COLUMN jira_enabled SET DEFAULT false`);
}
