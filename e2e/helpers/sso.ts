// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { sql } from './db.js';

// The e2e install has no SSO. Specs that configure OIDC or SAML put both back,
// so the login page every other spec sees is unchanged.
export function resetSso(): void {
    sql(
        `UPDATE org_settings SET oidc_issuer = NULL, oidc_client_id = NULL, oidc_client_secret_enc = NULL, oidc_allowed_domains = '{}', oidc_admin_group = NULL, ` +
            `oidc_groups_scope = DEFAULT, oidc_groups_claim = DEFAULT, sso_protocol = DEFAULT, saml_idp_entity_id = NULL, saml_idp_sso_url = NULL, ` +
            `saml_idp_certs = DEFAULT, saml_email_attribute = NULL, saml_name_attribute = NULL, saml_groups_attribute = NULL, saml_idp_initiated = DEFAULT WHERE id = 1`,
    );
}

/**
 * A person with no password, as an earlier SSO sign-in leaves them:
 * SAML and SCIM link this row by email.
 */
export function ssoPerson(email: string, name: string): string {
    return sql(`INSERT INTO users (id, email, display_name, org_role) VALUES ('e2e-sso-' || md5(random()::text), '${email}', '${name}', 'member') RETURNING id`)[0]?.[0] ?? '';
}
