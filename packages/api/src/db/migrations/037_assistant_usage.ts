import type { Knex } from 'knex';

// ADR 0050 — what each assistant reply cost, as the provider reports it, and
// an org-wide cap on tokens one person may spend in 24 hours (null = none).
export async function up(knex: Knex): Promise<void> {
    await knex.raw(`
        ALTER TABLE chat_messages ADD COLUMN input_tokens integer, ADD COLUMN output_tokens integer;
        ALTER TABLE org_settings ADD COLUMN assistant_daily_token_limit integer CHECK (assistant_daily_token_limit > 0);
        CREATE INDEX chat_messages_usage_idx ON chat_messages (created_at) WHERE output_tokens IS NOT NULL;
    `);
}

export async function down(knex: Knex): Promise<void> {
    await knex.raw(`
        DROP INDEX chat_messages_usage_idx;
        ALTER TABLE org_settings DROP COLUMN assistant_daily_token_limit;
        ALTER TABLE chat_messages DROP COLUMN input_tokens, DROP COLUMN output_tokens;
    `);
}
