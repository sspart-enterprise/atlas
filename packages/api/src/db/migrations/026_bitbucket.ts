import type { Knex } from 'knex';

// Wave 6b — Bitbucket Cloud and Data Center as git providers (ADR 0042).
// `credentials.host` widens again; `credentials_app_host_check` (024) stays: a
// GitHub App is still GitHub only.
export async function up(knex: Knex): Promise<void> {
    await knex.raw(`
        ALTER TABLE credentials DROP CONSTRAINT credentials_host_check;
        ALTER TABLE credentials ADD CONSTRAINT credentials_host_check CHECK (host = ANY (ARRAY['github'::text, 'gitlab'::text, 'bitbucket'::text, 'bitbucket_dc'::text, 'generic'::text]));
    `);
}

// Repos and CLI sessions that used a Bitbucket credential keep their rows:
// both FKs are ON DELETE SET NULL.
export async function down(knex: Knex): Promise<void> {
    await knex.raw(`
        DELETE FROM credentials WHERE host IN ('bitbucket', 'bitbucket_dc');
        ALTER TABLE credentials DROP CONSTRAINT credentials_host_check;
        ALTER TABLE credentials ADD CONSTRAINT credentials_host_check CHECK (host = ANY (ARRAY['github'::text, 'gitlab'::text, 'generic'::text]));
    `);
}
