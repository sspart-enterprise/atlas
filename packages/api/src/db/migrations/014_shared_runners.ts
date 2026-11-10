import type { Knex } from 'knex';

// Shared runners belong to the org, not a user: runners.user_id becomes
// nullable. `down` deletes those rows first because an owner-less runner
// cannot exist under the old NOT NULL schema.
export async function up(knex: Knex): Promise<void> {
    await knex.raw(`ALTER TABLE runners ALTER COLUMN user_id DROP NOT NULL`);
    await knex.raw(`ALTER TABLE runners ADD COLUMN labels text[] NOT NULL DEFAULT '{}'`);
    await knex.raw(`CREATE UNIQUE INDEX runners_shared_name_unique ON runners (name) WHERE user_id IS NULL`);
    await knex.raw(`ALTER TABLE workflows ADD COLUMN runner_labels text[] NOT NULL DEFAULT '{}'`);
    await knex.raw(`ALTER TABLE projects ADD COLUMN shared_runners boolean NOT NULL DEFAULT false`);
}

export async function down(knex: Knex): Promise<void> {
    await knex.raw(`DELETE FROM runners WHERE user_id IS NULL`);
    await knex.raw(`ALTER TABLE projects DROP COLUMN shared_runners`);
    await knex.raw(`ALTER TABLE workflows DROP COLUMN runner_labels`);
    await knex.raw(`DROP INDEX runners_shared_name_unique`);
    await knex.raw(`ALTER TABLE runners DROP COLUMN labels`);
    await knex.raw(`ALTER TABLE runners ALTER COLUMN user_id SET NOT NULL`);
}
