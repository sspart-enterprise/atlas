import type { Knex } from 'knex';

// A member's own Jira query may queue its Tasks on a workflow they pick; null
// keeps the personal source's team workflow.
export async function up(knex: Knex): Promise<void> {
    await knex.raw(
        `ALTER TABLE jira_user_queries ADD COLUMN workflow_id text REFERENCES workflows(id) ON DELETE SET NULL`
    );
}

export async function down(knex: Knex): Promise<void> {
    await knex.raw(`ALTER TABLE jira_user_queries DROP COLUMN workflow_id`);
}
