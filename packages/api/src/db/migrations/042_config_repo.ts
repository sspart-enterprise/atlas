import type { Knex } from 'knex';

// Config repo (ADR 0056): the git repo the server's configuration is backed
// up to, secrets sealed, so a move to another host is a restore. One per org,
// on the org singleton, with the outcome of the last backup or restore.
// `last_hash` is the hash of the last pushed export, so an unchanged config
// pushes nothing. The credential id is no foreign key: a TRUNCATE of credentials
// would cascade to the org singleton; a deleted one is caught at backup time.
export async function up(knex: Knex): Promise<void> {
    await knex.raw(`
        ALTER TABLE org_settings
            ADD COLUMN config_repo_url text,
            ADD COLUMN config_repo_credential_id text,
            ADD COLUMN config_repo_branch text NOT NULL DEFAULT 'main',
            ADD COLUMN config_repo_interval_minutes integer NOT NULL DEFAULT 60 CHECK (config_repo_interval_minutes >= 5),
            ADD COLUMN config_repo_last_sync_at timestamptz,
            ADD COLUMN config_repo_last_ok boolean,
            ADD COLUMN config_repo_last_message text,
            ADD COLUMN config_repo_last_commit text,
            ADD COLUMN config_repo_last_hash text;
    `);
}

export async function down(knex: Knex): Promise<void> {
    await knex.raw(`
        ALTER TABLE org_settings
            DROP COLUMN config_repo_url, DROP COLUMN config_repo_credential_id, DROP COLUMN config_repo_branch,
            DROP COLUMN config_repo_interval_minutes, DROP COLUMN config_repo_last_sync_at, DROP COLUMN config_repo_last_ok,
            DROP COLUMN config_repo_last_message, DROP COLUMN config_repo_last_commit, DROP COLUMN config_repo_last_hash;
    `);
}
