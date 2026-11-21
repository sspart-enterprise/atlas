import type { Knex } from 'knex';

// Teams as an assistant chat channel (ADR 0055). One org Azure Bot (app id,
// client secret sealed, tenant), and per person the Teams user and the
// personal conversation the bot last heard them in, so it can answer there
// later (a scheduled request). Teams reaches Atlas at /api/teams/messages,
// so this needs Atlas on a public HTTPS URL.
export async function up(knex: Knex): Promise<void> {
    await knex.raw(`
        ALTER TABLE org_settings ADD COLUMN teams_app_id text, ADD COLUMN teams_app_password_enc text, ADD COLUMN teams_tenant_id text;
        ALTER TABLE users ADD COLUMN teams_user_id text UNIQUE, ADD COLUMN teams_conversation_id text, ADD COLUMN teams_service_url text;
        ALTER TABLE chat_conversations DROP CONSTRAINT chat_conversations_source_check;
        ALTER TABLE chat_conversations ADD CONSTRAINT chat_conversations_source_check CHECK (source IN ('web', 'telegram', 'slack', 'teams'));
        CREATE UNIQUE INDEX chat_conversations_teams_idx ON chat_conversations (user_id) WHERE source = 'teams';
    `);
}

export async function down(knex: Knex): Promise<void> {
    await knex.raw(`
        DROP INDEX chat_conversations_teams_idx;
        DELETE FROM chat_conversations WHERE source = 'teams';
        ALTER TABLE chat_conversations DROP CONSTRAINT chat_conversations_source_check;
        ALTER TABLE chat_conversations ADD CONSTRAINT chat_conversations_source_check CHECK (source IN ('web', 'telegram', 'slack'));
        ALTER TABLE users DROP COLUMN teams_user_id, DROP COLUMN teams_conversation_id, DROP COLUMN teams_service_url;
        ALTER TABLE org_settings DROP COLUMN teams_app_id, DROP COLUMN teams_app_password_enc, DROP COLUMN teams_tenant_id;
    `);
}
