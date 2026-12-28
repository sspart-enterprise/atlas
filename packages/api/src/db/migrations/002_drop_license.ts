import type { Knex } from 'knex';

// Atlas is free software: no licence keys, seats or portal check-in.
// `install_id` stays, the first-boot setup token is derived from it.
export async function up(knex: Knex): Promise<void> {
    await knex.raw('ALTER TABLE org_settings DROP COLUMN IF EXISTS license, DROP COLUMN IF EXISTS license_status');
}

export async function down(knex: Knex): Promise<void> {
    await knex.raw('ALTER TABLE org_settings ADD COLUMN license text, ADD COLUMN license_status text');
}
