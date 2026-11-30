import type { Knex } from 'knex';

// A password an admin typed (new local user, or a reset) is one the person
// changes at their next sign-in: until then the API only lets them do that.
export async function up(knex: Knex): Promise<void> {
    await knex.raw(`ALTER TABLE users ADD COLUMN must_change_password boolean NOT NULL DEFAULT false`);
}

export async function down(knex: Knex): Promise<void> {
    await knex.raw(`ALTER TABLE users DROP COLUMN must_change_password`);
}
