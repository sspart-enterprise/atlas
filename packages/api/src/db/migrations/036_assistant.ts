import type { Knex } from 'knex';

// Atlas Assistant (ADR 0050). The first direct LLM API use: one org-wide
// provider key, sealed in org_settings like the Linear key. A conversation is
// a person's own, held here rather than in a LangGraph checkpointer, and is
// replayed into the graph on each turn. `ollama` needs no key: it is the
// local Ollama (ATLAS_OLLAMA_BASE_URL), which also proxies its cloud models. Risky tool calls wait in
// chat_approvals until the person decides.
export async function up(knex: Knex): Promise<void> {
    await knex.raw(`
        ALTER TABLE org_settings
            ADD COLUMN assistant_provider text NOT NULL DEFAULT 'anthropic' CHECK (assistant_provider IN ('anthropic', 'openai', 'ollama')),
            ADD COLUMN assistant_model text,
            ADD COLUMN assistant_api_key_enc text;
        -- The last Telegram update this user's bot handed the assistant; getUpdates resumes after it.
        ALTER TABLE users ADD COLUMN telegram_update_offset bigint;
        CREATE TABLE chat_conversations (
            id text PRIMARY KEY DEFAULT gen_random_uuid()::text,
            user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            title text NOT NULL DEFAULT 'New chat',
            source text NOT NULL DEFAULT 'web' CHECK (source IN ('web', 'telegram')),
            -- A turn's lease: one turn at a time per conversation, on any replica, without holding a lock session.
            busy_until timestamptz,
            created_at timestamptz NOT NULL DEFAULT now(),
            updated_at timestamptz NOT NULL DEFAULT now()
        );
        CREATE INDEX chat_conversations_user_id_idx ON chat_conversations (user_id, updated_at DESC);
        -- One Telegram thread per person.
        CREATE UNIQUE INDEX chat_conversations_telegram_idx ON chat_conversations (user_id) WHERE source = 'telegram';
        CREATE TABLE chat_messages (
            id serial PRIMARY KEY,
            conversation_id text NOT NULL REFERENCES chat_conversations(id) ON DELETE CASCADE,
            role text NOT NULL CHECK (role IN ('user', 'assistant', 'tool')),
            content text NOT NULL,
            tool_calls jsonb,
            tool_call_id text,
            tool_name text,
            created_at timestamptz NOT NULL DEFAULT now()
        );
        CREATE INDEX chat_messages_conversation_id_idx ON chat_messages (conversation_id, id);
        CREATE TABLE chat_approvals (
            id text PRIMARY KEY DEFAULT gen_random_uuid()::text,
            conversation_id text NOT NULL REFERENCES chat_conversations(id) ON DELETE CASCADE,
            tool_name text NOT NULL,
            args jsonb NOT NULL,
            status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'done', 'failed')),
            result text,
            created_at timestamptz NOT NULL DEFAULT now(),
            decided_at timestamptz
        );
        CREATE INDEX chat_approvals_conversation_id_idx ON chat_approvals (conversation_id);
    `);
}

export async function down(knex: Knex): Promise<void> {
    await knex.raw(`
        DROP TABLE chat_approvals;
        DROP TABLE chat_messages;
        DROP TABLE chat_conversations;
        ALTER TABLE users DROP COLUMN telegram_update_offset;
        ALTER TABLE org_settings DROP COLUMN assistant_provider, DROP COLUMN assistant_model, DROP COLUMN assistant_api_key_enc;
    `);
}
