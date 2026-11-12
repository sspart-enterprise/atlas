import type { IOrgSettings } from '@atlas/shared';
import { db } from '../db/kysely-client.js';
import { githubHost } from './github-host.js';
import { bitbucketDcHost, gitlabHost } from './git-providers/provider-id.js';
import { publicOrigin } from './principal.js';
import { isTrial } from '../config.js';

// The org singleton (`org_settings`). Secrets never leave as
// plaintext: the OIDC client secret surfaces only as `oidc_client_secret_set`.

export async function getOrgSettings(): Promise<IOrgSettings> {
    const row = await db.selectFrom('org_settings').selectAll().where('id', '=', 1).executeTakeFirstOrThrow();
    return {
        org_name: row.org_name,
        public_url: row.public_url,
        scheduling_timezone: row.scheduling_timezone,
        local_login_enabled: row.local_login_enabled,
        oidc_issuer: row.oidc_issuer,
        oidc_client_id: row.oidc_client_id,
        oidc_client_secret_set: !!row.oidc_client_secret_enc,
        oidc_allowed_domains: row.oidc_allowed_domains,
        oidc_admin_group: row.oidc_admin_group,
        oidc_groups_scope: row.oidc_groups_scope,
        oidc_groups_claim: row.oidc_groups_claim,
        sso_protocol: row.sso_protocol,
        saml_idp_entity_id: row.saml_idp_entity_id,
        saml_idp_sso_url: row.saml_idp_sso_url,
        // Placeholder until Task 4's samlCertInfo(pem) describes each stored cert.
        saml_idp_certs: [],
        saml_email_attribute: row.saml_email_attribute,
        saml_name_attribute: row.saml_name_attribute,
        saml_groups_attribute: row.saml_groups_attribute,
        saml_idp_initiated: row.saml_idp_initiated,
        // Placeholders until Task 4's spEntityId() / acsUrl().
        saml_sp_entity_id: `${publicOrigin()}/api/auth/saml/metadata`,
        saml_acs_url: `${publicOrigin()}/api/auth/saml/acs`,
        scim_base_url: `${publicOrigin()}/api/scim/v2`,
        guardrails_published_at: row.guardrails_published_at ? new Date(row.guardrails_published_at).toISOString() : null,
        ai_enabled: process.env['ATLAS_AI_ENABLED'] === 'true',
        github_host: githubHost(),
        gitlab_host: gitlabHost(),
        bitbucket_dc_host: bitbucketDcHost(),
        trial: isTrial(),
    };
}

export async function updateOrgSettings(patch: {
    org_name?: string | undefined;
    scheduling_timezone?: string | undefined;
}): Promise<IOrgSettings> {
    const set: { org_name?: string; scheduling_timezone?: string } = {};
    if (patch.org_name !== undefined) set.org_name = patch.org_name;
    if (patch.scheduling_timezone !== undefined) set.scheduling_timezone = patch.scheduling_timezone;
    if (Object.keys(set).length > 0) {
        await db
            .updateTable('org_settings')
            .set({ ...set, updated_at: new Date().toISOString() })
            .where('id', '=', 1)
            .execute();
    }
    return getOrgSettings();
}
