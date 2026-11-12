import type { Knex } from 'knex';

// Wave 7 — SCIM 2.0 provisioning (ADR 0044). A SCIM token is stored as its
// sha256 only; several may be active so an admin can rotate without a gap.
// `scim_user_name` / `scim_external_id` are what the IdP calls the person.
export async function up(knex: Knex): Promise<void> {
    await knex.raw(`
        CREATE TABLE scim_tokens (
            id text PRIMARY KEY,
            label text NOT NULL,
            token_hash text NOT NULL UNIQUE,
            created_by text REFERENCES users(id) ON DELETE SET NULL,
            created_at timestamptz NOT NULL DEFAULT now(),
            last_used_at timestamptz,
            revoked_at timestamptz
        );
        CREATE INDEX IF NOT EXISTS idx_scim_tokens_created_by ON scim_tokens (created_by) WHERE created_by IS NOT NULL;
        ALTER TABLE users ADD COLUMN scim_user_name text, ADD COLUMN scim_external_id text;
        CREATE UNIQUE INDEX users_scim_user_name_key ON users (lower(scim_user_name));
    `);
}

export async function down(knex: Knex): Promise<void> {
    await knex.raw(`
        DROP INDEX users_scim_user_name_key;
        ALTER TABLE users DROP COLUMN scim_external_id, DROP COLUMN scim_user_name;
        DROP TABLE scim_tokens;
    `);
}
