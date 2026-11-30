import type { Knex } from 'knex';

// OAuth connections (ADR 0057): a person's own Atlassian (3LO) and GitHub
// (OAuth App) grants, sealed like every other *_enc column, one per provider.
// `meta` holds what the provider adds (Atlassian: the chosen cloud id and site
// URL, and every site the grant reaches). The OAuth apps themselves are org
// settings an org admin registers once.
export async function up(knex: Knex): Promise<void> {
    await knex.raw(`
        CREATE TABLE user_connections (
            user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            provider text NOT NULL CHECK (provider IN ('atlassian', 'github')),
            access_token_enc text NOT NULL,
            refresh_token_enc text,
            expires_at timestamptz,
            account_id text,
            account_name text,
            scopes text,
            meta jsonb NOT NULL DEFAULT '{}'::jsonb,
            created_at timestamptz NOT NULL DEFAULT now(),
            PRIMARY KEY (user_id, provider)
        );
        ALTER TABLE org_settings
            ADD COLUMN oauth_atlassian_client_id text,
            ADD COLUMN oauth_atlassian_secret_enc text,
            ADD COLUMN oauth_github_client_id text,
            ADD COLUMN oauth_github_secret_enc text;
    `);
}

export async function down(knex: Knex): Promise<void> {
    await knex.raw(`
        DROP TABLE user_connections;
        ALTER TABLE org_settings
            DROP COLUMN oauth_atlassian_client_id, DROP COLUMN oauth_atlassian_secret_enc,
            DROP COLUMN oauth_github_client_id, DROP COLUMN oauth_github_secret_enc;
    `);
}
