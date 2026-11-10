import type { Knex } from 'knex';

// Where OIDC groups come from: an extra scope requested at sign-in and the
// claim that lists them. A fresh install asks for `groups`; an install that
// already has SSO configured gets no extra scope, because Entra ID and
// Keycloak refuse a scope they do not know and an upgrade must not break a
// working login. The admin opts in on Admin → SSO.
export async function up(knex: Knex): Promise<void> {
    await knex.raw(`
        ALTER TABLE org_settings
            ADD COLUMN oidc_groups_scope text NOT NULL DEFAULT 'groups',
            ADD COLUMN oidc_groups_claim text NOT NULL DEFAULT 'groups'
    `);
    await knex.raw(`UPDATE org_settings SET oidc_groups_scope = '' WHERE oidc_issuer IS NOT NULL`);
}

export async function down(knex: Knex): Promise<void> {
    await knex.raw(`ALTER TABLE org_settings DROP COLUMN oidc_groups_claim, DROP COLUMN oidc_groups_scope`);
}
