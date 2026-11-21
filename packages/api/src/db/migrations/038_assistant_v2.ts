import type { Knex } from 'knex';

// Assistant v2 (ADR 0052).
// - A reminder can ask the assistant instead of only notifying (`action`); the
//   morning digest is such a reminder, found again by `system_kind`.
// - Each reply records the model, so the usage page can price it.
// - A person's memory: their own notes the assistant keeps across chats.
// - Files and images attached to a chat, kept on disk under the data dir.
// - Slack as a chat channel: one org app (bot + Socket Mode tokens), and the
//   Slack member each person is.
export async function up(knex: Knex): Promise<void> {
    await knex.raw(`
        ALTER TABLE reminders
            ADD COLUMN action text NOT NULL DEFAULT 'notify' CHECK (action IN ('notify', 'assistant')),
            ADD COLUMN system_kind text CHECK (system_kind IN ('digest'));
        -- One digest per person.
        CREATE UNIQUE INDEX reminders_digest_idx ON reminders (user_id) WHERE system_kind = 'digest' AND status IN ('active', 'paused');
        ALTER TABLE chat_messages ADD COLUMN model text;
        CREATE TABLE user_memory (
            user_id text PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
            body_md text NOT NULL DEFAULT '' CHECK (length(body_md) <= 4000),
            updated_at timestamptz NOT NULL DEFAULT now()
        );
        CREATE TABLE chat_attachments (
            id text PRIMARY KEY DEFAULT gen_random_uuid()::text,
            conversation_id text NOT NULL REFERENCES chat_conversations(id) ON DELETE CASCADE,
            message_id integer REFERENCES chat_messages(id) ON DELETE CASCADE,
            filename text NOT NULL,
            mime_type text NOT NULL,
            size integer NOT NULL,
            path text NOT NULL,
            created_at timestamptz NOT NULL DEFAULT now()
        );
        CREATE INDEX chat_attachments_conversation_id_idx ON chat_attachments (conversation_id);
        CREATE INDEX chat_attachments_message_id_idx ON chat_attachments (message_id);
        ALTER TABLE org_settings ADD COLUMN slack_bot_token_enc text, ADD COLUMN slack_app_token_enc text, ADD COLUMN slack_team_name text;
        ALTER TABLE users ADD COLUMN slack_user_id text UNIQUE;
        ALTER TABLE chat_conversations DROP CONSTRAINT chat_conversations_source_check;
        ALTER TABLE chat_conversations ADD CONSTRAINT chat_conversations_source_check CHECK (source IN ('web', 'telegram', 'slack'));
        -- One Slack thread per person.
        CREATE UNIQUE INDEX chat_conversations_slack_idx ON chat_conversations (user_id) WHERE source = 'slack';
    `);
}

export async function down(knex: Knex): Promise<void> {
    await knex.raw(`
        DROP INDEX chat_conversations_slack_idx;
        DELETE FROM chat_conversations WHERE source = 'slack';
        ALTER TABLE chat_conversations DROP CONSTRAINT chat_conversations_source_check;
        ALTER TABLE chat_conversations ADD CONSTRAINT chat_conversations_source_check CHECK (source IN ('web', 'telegram'));
        ALTER TABLE users DROP COLUMN slack_user_id;
        ALTER TABLE org_settings DROP COLUMN slack_bot_token_enc, DROP COLUMN slack_app_token_enc, DROP COLUMN slack_team_name;
        DROP TABLE chat_attachments;
        DROP TABLE user_memory;
        ALTER TABLE chat_messages DROP COLUMN model;
        DROP INDEX reminders_digest_idx;
        ALTER TABLE reminders DROP COLUMN action, DROP COLUMN system_kind;
    `);
}
