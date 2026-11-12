import type { Knex } from 'knex';

// 028 gained this index after it had already run on some databases (dev, e2e,
// HA). Those never re-run 028, so this adds it there; on a fresh database 028
// already made it and this is a no-op.
export async function up(knex: Knex): Promise<void> {
    await knex.raw(`CREATE INDEX IF NOT EXISTS idx_scim_tokens_created_by ON scim_tokens (created_by) WHERE created_by IS NOT NULL`);
}

// No-op: 028 owns the index on a fresh database, and dropping it here would
// leave a rolled-back-to-029 database without an index 028 says it has.
export async function down(): Promise<void> {}
