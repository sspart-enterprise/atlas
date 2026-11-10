import type { Knex } from 'knex';

// Jira becomes personal: each user connects their own account, and each
// source syncs with its owner's connection. The org token is NOT copied to
// anyone — a shared token must not become one person's identity; users
// reconnect in Settings → Jira.
export async function up(knex: Knex): Promise<void> {
    await knex.raw(`
        ALTER TABLE users
            ADD COLUMN jira_site_url text,
            ADD COLUMN jira_email text,
            ADD COLUMN jira_api_token_enc text,
            ADD COLUMN jira_enabled boolean NOT NULL DEFAULT false,
            ADD COLUMN jira_poll_interval_minutes integer NOT NULL DEFAULT 15
                CONSTRAINT users_jira_poll_interval_minutes_check CHECK (jira_poll_interval_minutes >= 5),
            ADD COLUMN jira_extra_fields jsonb NOT NULL DEFAULT '[]'::jsonb,
            ADD COLUMN jira_last_sync_at timestamptz,
            ADD COLUMN jira_last_sync_ok boolean,
            ADD COLUMN jira_last_sync_message text
    `);
    // Whose token imported the issue, and whose token posts its comments.
    await knex.raw(`
        ALTER TABLE jira_issues
            ADD COLUMN owner_user_id text REFERENCES users(id) ON DELETE SET NULL
    `);
    await knex.raw(`
        UPDATE jira_issues j SET owner_user_id = i.owner_user_id
        FROM items i WHERE i.id = j.item_id
    `);
    await knex.raw(`DROP TABLE jira_config`);
}

export async function down(knex: Knex): Promise<void> {
    await knex.raw(`
        CREATE TABLE jira_config (
            id integer DEFAULT 1 NOT NULL PRIMARY KEY CONSTRAINT jira_config_id_check CHECK (id = 1),
            enabled boolean DEFAULT false NOT NULL,
            site_url text,
            email text,
            api_token_encrypted text,
            poll_interval_minutes integer DEFAULT 60 NOT NULL
                CONSTRAINT jira_config_poll_interval_minutes_check CHECK (poll_interval_minutes >= 5),
            extra_fields jsonb DEFAULT '[]'::jsonb NOT NULL,
            last_sync_at timestamp with time zone,
            last_sync_ok boolean,
            last_sync_message text,
            updated_at timestamp with time zone DEFAULT now() NOT NULL
        )
    `);
    await knex.raw(`ALTER TABLE jira_issues DROP COLUMN owner_user_id`);
    await knex.raw(`
        ALTER TABLE users
            DROP COLUMN jira_site_url,
            DROP COLUMN jira_email,
            DROP COLUMN jira_api_token_enc,
            DROP COLUMN jira_enabled,
            DROP COLUMN jira_poll_interval_minutes,
            DROP COLUMN jira_extra_fields,
            DROP COLUMN jira_last_sync_at,
            DROP COLUMN jira_last_sync_ok,
            DROP COLUMN jira_last_sync_message
    `);
}
