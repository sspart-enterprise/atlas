// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { useState } from 'react';
import Box from '@mui/material/Box';
import type { IOrgSettings, SsoProtocol } from '@atlas/shared';
import { PageHeader } from '../components/PageHeader.js';
import { useSetPageTitle } from '../components/shell/index.js';
import { useCurrentUser } from '../hooks/useAuth.js';
import { useSettings, useUpdateSso } from '../hooks/useSettings.js';
import { SamlForm } from './admin-sso/SamlForm.js';
import { ScimTokens } from './admin-sso/ScimTokens.js';
import { NotFound } from './NotFound.js';
import { SettingsSection } from './settings/SettingsSection.js';
import { SspartButton } from '@sspart/ui/button';
import { SspartAlert, SspartSpinner } from '@sspart/ui/feedback';

import { SspartTextField, SspartSegmented } from '@sspart/ui/inputs';

import { SspartStack } from '@sspart/ui/layout';

function OidcForm({ org }: { org: IOrgSettings }) {
    const save = useUpdateSso();
    const [issuer, setIssuer] = useState(org.oidc_issuer ?? '');
    const [clientId, setClientId] = useState(org.oidc_client_id ?? '');
    // Write-only: the API never returns the secret, only whether one is saved.
    const [secret, setSecret] = useState('');
    const [domains, setDomains] = useState(org.oidc_allowed_domains.join(', '));
    const [adminGroup, setAdminGroup] = useState(org.oidc_admin_group ?? '');
    const [groupsClaim, setGroupsClaim] = useState(org.oidc_groups_claim);
    const [groupsScope, setGroupsScope] = useState(org.oidc_groups_scope);

    const domainList = domains
        .split(',')
        .map((d) => d.trim())
        .filter(Boolean);
    const ready =
        issuer.trim() &&
        clientId.trim() &&
        adminGroup.trim() &&
        groupsClaim.trim() &&
        domainList.length > 0;

    return (
        <SspartStack
            component="form"
            spacing={1.5}
            onSubmit={(e) => {
                e.preventDefault();
                save.mutate(
                    {
                        issuer: issuer.trim(),
                        client_id: clientId.trim(),
                        allowed_domains: domainList,
                        admin_group: adminGroup.trim(),
                        groups_claim: groupsClaim.trim(),
                        groups_scope: groupsScope.trim(),
                        ...(secret ? { client_secret: secret } : {}),
                    },
                    { onSuccess: () => setSecret('') }
                );
            }}
        >
            <SspartTextField
                label="Issuer URL"
                required
                value={issuer}
                hint={"Your identity provider's OIDC issuer, e.g. https://login.example.com"}
                onChange={setIssuer} />
            <SspartTextField label="Client ID" required value={clientId} onChange={setClientId} />
            <SspartTextField
                label="Client secret"
                type="password"
                autoComplete="new-password"
                value={secret}
                hint={org.oidc_client_secret_set
                    ? 'A secret is saved. Leave blank to keep it.'
                    : 'No secret saved yet. Single sign-on needs one.'}
                onChange={setSecret} />
            <SspartTextField
                label="Allowed domains"
                required
                value={domains}
                hint="Comma-separated email domains that may sign in, e.g. example.com"
                onChange={setDomains} />
            <SspartTextField
                label="Admin group"
                required
                value={adminGroup}
                hint="Members of this group sign in as org admins."
                onChange={setAdminGroup} />
            <SspartTextField
                label="Groups claim"
                required
                value={groupsClaim}
                hint={"The claim that lists a person's groups. Okta and Keycloak: groups. Entra ID: groups (it sends group Object IDs)."}
                onChange={setGroupsClaim} />
            <SspartTextField
                label="Extra scope"
                value={groupsScope}
                hint="Requested with openid email profile. Okta needs groups. Leave blank for Entra ID and Google."
                onChange={setGroupsScope} />
            {save.error && <SspartAlert tone="error">{save.error.message}</SspartAlert>}
            {save.isSuccess && !save.isPending && (
                <SspartAlert tone="success">Single sign-on saved.</SspartAlert>
            )}
            <Box
                sx={{
                    alignSelf: 'flex-start'
                }}>
                <SspartButton type="submit" disabled={!ready || save.isPending}>
                    Save
                </SspartButton>
            </Box>
        </SspartStack>
    );
}

function SsoBody({ org }: { org: IOrgSettings }) {
    const [protocol, setProtocol] = useState<SsoProtocol>(org.sso_protocol);
    return (
        <SspartStack spacing={1.5}>
            <Box
                sx={{
                    alignSelf: 'flex-start'
                }}>
                <SspartSegmented
                    label='Protocol'
                    value={protocol}
                    onChange={setProtocol}
                    options={[{
                        value: 'oidc',
                        label: 'OpenID Connect'
                    }, {
                        value: 'saml',
                        label: 'SAML 2.0'
                    }]} />
            </Box>
            {/* Both stay mounted so switching the toggle keeps unsaved input. */}
            <Box hidden={protocol !== 'saml'}>
                <SamlForm org={org} />
            </Box>
            <Box hidden={protocol !== 'oidc'}>
                <OidcForm org={org} />
            </Box>
            <ScimTokens org={org} />
        </SspartStack>
    );
}

/** Admin → SSO: the identity provider people sign in with. */
export function AdminSso() {
    useSetPageTitle('SSO');
    const user = useCurrentUser();
    const { data } = useSettings();

    if (user && user.org_role !== 'admin') return <NotFound />;
    return (
        <Box sx={{ px: { xs: 1.5, md: 4 }, py: 2 }}>
            <PageHeader
                icon="security"
                title="SSO"
                subtitle="The identity provider people sign in with. One protocol is active at a time. Changes are audited."
            />
            {!user || !data ? (
                <Box sx={{ p: 3, display: 'flex', justifyContent: 'center' }}>
                    <SspartSpinner inline />
                </Box>
            ) : (
                <SettingsSection>
                    <SsoBody org={data} />
                </SettingsSection>
            )}
        </Box>
    );
}
