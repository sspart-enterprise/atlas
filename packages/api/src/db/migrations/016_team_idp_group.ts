import type { Knex } from 'knex';

// A team mapped to an IdP group: at each SSO sign-in the person joins it when
// in the group and leaves it when not. One group maps to at most one team.
export async function up(knex: Knex): Promise<void> {
    await knex.raw(`ALTER TABLE teams ADD COLUMN idp_group text UNIQUE`);
}

export async function down(knex: Knex): Promise<void> {
    await knex.raw(`ALTER TABLE teams DROP COLUMN idp_group`);
}
