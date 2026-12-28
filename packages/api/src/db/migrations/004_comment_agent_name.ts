import type { Knex } from 'knex';

// Deleting an agent nulls `comments.agent_id`, and its comments then read as
// "Workflow". Keep the name on the row, stamped by the trigger function
// `agent_runs` already uses.
export async function up(knex: Knex): Promise<void> {
    await knex.raw(`
        ALTER TABLE comments ADD COLUMN agent_name text;
        UPDATE comments c SET agent_name = a.name FROM agents a WHERE a.id = c.agent_id;
        CREATE TRIGGER comments_stamp_agent_name BEFORE INSERT ON comments
            FOR EACH ROW EXECUTE FUNCTION agent_runs_stamp_agent_name();
    `);
}

export async function down(knex: Knex): Promise<void> {
    await knex.raw('DROP TRIGGER comments_stamp_agent_name ON comments; ALTER TABLE comments DROP COLUMN agent_name;');
}
