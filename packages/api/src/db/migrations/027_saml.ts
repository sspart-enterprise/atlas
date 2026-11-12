import type { Knex } from 'knex';

// Wave 7 — SAML 2.0 SSO (ADR 0043). One protocol is active at a time
// (`sso_protocol`); the OIDC columns stay so switching back loses nothing.
// `saml_requests` holds outstanding AuthnRequest IDs and `saml_assertion_ids`
// the replay cache; both are shared by every replica and pruned by the
// minute tick (ADR 0041: no module-level state).
export async function up(knex: Knex): Promise<void> {
    await knex.raw(`
        ALTER TABLE org_settings
            ADD COLUMN sso_protocol text NOT NULL DEFAULT 'oidc' CHECK (sso_protocol IN ('oidc', 'saml')),
            ADD COLUMN saml_idp_entity_id text,
            ADD COLUMN saml_idp_sso_url text,
            ADD COLUMN saml_idp_certs text[] NOT NULL DEFAULT '{}',
            ADD COLUMN saml_email_attribute text,
            ADD COLUMN saml_name_attribute text,
            ADD COLUMN saml_groups_attribute text,
            ADD COLUMN saml_idp_initiated boolean NOT NULL DEFAULT false;
        ALTER TABLE users ADD COLUMN saml_subject text UNIQUE;
        CREATE TABLE saml_requests (id text PRIMARY KEY, value text NOT NULL, created_at timestamptz NOT NULL DEFAULT now());
        CREATE TABLE saml_assertion_ids (key text PRIMARY KEY, expires_at timestamptz NOT NULL);
        CREATE INDEX idx_saml_assertion_ids_expires ON saml_assertion_ids (expires_at);
    `);
}

// People linked only by SAML keep their rows; they sign in again by OIDC
// (linked by verified email) or a password.
export async function down(knex: Knex): Promise<void> {
    await knex.raw(`
        DROP TABLE saml_assertion_ids;
        DROP TABLE saml_requests;
        ALTER TABLE users DROP COLUMN saml_subject;
        ALTER TABLE org_settings
            DROP COLUMN saml_idp_initiated,
            DROP COLUMN saml_groups_attribute,
            DROP COLUMN saml_name_attribute,
            DROP COLUMN saml_email_attribute,
            DROP COLUMN saml_idp_certs,
            DROP COLUMN saml_idp_sso_url,
            DROP COLUMN saml_idp_entity_id,
            DROP COLUMN sso_protocol;
    `);
}
