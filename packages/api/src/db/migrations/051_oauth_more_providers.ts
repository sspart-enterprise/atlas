import type { Knex } from 'knex';

// ADR 0057 amendment: per-user OAuth for Azure DevOps (Microsoft Entra ID),
// Linear and Asana, beside Atlassian and GitHub. Azure's app may pin one
// tenant; null means any work or school account (`organizations`).
export async function up(knex: Knex): Promise<void> {
    await knex.raw(`
        ALTER TABLE user_connections DROP CONSTRAINT user_connections_provider_check;
        ALTER TABLE user_connections ADD CONSTRAINT user_connections_provider_check
            CHECK (provider IN ('atlassian', 'github', 'azure_devops', 'linear', 'asana'));
        ALTER TABLE org_settings
            ADD COLUMN oauth_azure_devops_client_id text,
            ADD COLUMN oauth_azure_devops_secret_enc text,
            ADD COLUMN oauth_azure_devops_tenant text,
            ADD COLUMN oauth_linear_client_id text,
            ADD COLUMN oauth_linear_secret_enc text,
            ADD COLUMN oauth_asana_client_id text,
            ADD COLUMN oauth_asana_secret_enc text;
    `);
}

export async function down(knex: Knex): Promise<void> {
    await knex.raw(`
        DELETE FROM user_connections WHERE provider NOT IN ('atlassian', 'github');
        ALTER TABLE user_connections DROP CONSTRAINT user_connections_provider_check;
        ALTER TABLE user_connections ADD CONSTRAINT user_connections_provider_check
            CHECK (provider IN ('atlassian', 'github'));
        ALTER TABLE org_settings
            DROP COLUMN oauth_azure_devops_client_id, DROP COLUMN oauth_azure_devops_secret_enc,
            DROP COLUMN oauth_azure_devops_tenant,
            DROP COLUMN oauth_linear_client_id, DROP COLUMN oauth_linear_secret_enc,
            DROP COLUMN oauth_asana_client_id, DROP COLUMN oauth_asana_secret_enc;
    `);
}
