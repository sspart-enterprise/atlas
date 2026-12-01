import type { Knex } from 'knex';

// The Slack workspace the bot token belongs to (auth.test's team_id): inbound
// events from any other workspace are dropped. Null for an app saved before
// this, until an org admin saves it again.
export async function up(knex: Knex): Promise<void> {
    await knex.raw(`ALTER TABLE org_settings ADD COLUMN slack_team_id text`);
}

export async function down(knex: Knex): Promise<void> {
    await knex.raw(`ALTER TABLE org_settings DROP COLUMN slack_team_id`);
}
