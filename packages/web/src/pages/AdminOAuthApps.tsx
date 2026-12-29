// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { useState } from 'react';
import Box from '@mui/material/Box';
import type { IOAuthApps, OAuthProvider } from '@atlas/shared';
import { PageHeader } from '../components/PageHeader.js';
import { useSetPageTitle } from '../components/shell/index.js';
import { useCurrentUser } from '../hooks/useAuth.js';
import { useOAuthApps, useUpdateOAuthApps } from '../hooks/useConnections.js';
import { useToast } from '../hooks/useToast.js';
import { NotFound } from './NotFound.js';
import { SettingsSection } from './settings/SettingsSection.js';
import { SspartButton } from '@sspart/ui/button';
import { SspartAlert, SspartSpinner } from '@sspart/ui/feedback';

import { SspartTextField } from '@sspart/ui/inputs';

import { SspartStack } from '@sspart/ui/layout';

const APPS: Record<OAuthProvider, { title: string; subtitle: string }> = {
    atlassian: {
        title: 'Atlassian (Jira)',
        subtitle:
            'An OAuth 2.0 (3LO) app at developer.atlassian.com with the Jira API scopes read:jira-work, write:jira-work and read:jira-user. Paste this callback URL into its Authorization settings.',
    },
    github: {
        title: 'GitHub',
        subtitle: 'A GitHub OAuth App (Settings → Developer settings → OAuth Apps). Use this callback URL as its authorization callback URL.',
    },
    azure_devops: {
        title: 'Azure DevOps (Microsoft Entra ID)',
        subtitle:
            'An app registration in the Entra admin center (Web platform) with the Azure DevOps user_impersonation delegated permission and a client secret. Add this callback URL as a Web redirect URI.',
    },
    linear: {
        title: 'Linear',
        subtitle: 'An OAuth application in Linear (Settings → API → OAuth applications). Add this callback URL as a redirect URI.',
    },
    asana: {
        title: 'Asana',
        subtitle:
            'An app in the Asana developer console with the users:read, workspaces:read, projects:read and tasks:read scopes. Add this callback URL as a redirect URL.',
    },
};

function AppForm({ provider, saved }: { provider: OAuthProvider; saved: IOAuthApps }) {
    const save = useUpdateOAuthApps();
    const toast = useToast();
    const savedId = saved[`${provider}_client_id`] ?? '';
    const secretSet = saved[`${provider}_secret_set`];
    const [clientId, setClientId] = useState(savedId);
    const [secret, setSecret] = useState('');
    const savedTenant = saved.azure_devops_tenant ?? '';
    const [tenant, setTenant] = useState(savedTenant);
    const dirty = clientId.trim() !== savedId || secret.trim() !== '' || (provider === 'azure_devops' && tenant.trim() !== savedTenant);
    // A new app needs both halves; a saved one keeps its secret when the box is empty.
    const valid = clientId.trim() === '' || secret.trim() !== '' || secretSet;
    const copy = APPS[provider];

    return (
        <SettingsSection title={copy.title} subtitle={copy.subtitle}>
            <SspartStack
                component="form"
                spacing={1.5}
                onSubmit={(e) => {
                    e.preventDefault();
                    save.mutate(
                        {
                            [`${provider}_client_id`]: clientId.trim() || null,
                            ...(secret.trim() ? { [`${provider}_secret`]: secret.trim() } : {}),
                            ...(provider === 'azure_devops' ? { azure_devops_tenant: tenant.trim() || null } : {}),
                        },
                        {
                            onSuccess: () => {
                                setSecret('');
                                toast.show({ message: `${copy.title} app saved` });
                            },
                        }
                    );
                }}
            >
                <SspartTextField
                    label="Callback URL"
                    value={saved[`${provider}_callback_url`]}
                    onFocus={(e) => e.target.select()}
                    hint={"Read-only: copy it into the app's settings."}
                    readOnly
                    aria-label={`${copy.title} callback URL`} />
                <SspartTextField label="Client ID" value={clientId} onChange={setClientId} />
                <SspartTextField
                    label="Client secret"
                    type="password"
                    autoComplete="off"
                    value={secret}
                    placeholder={secretSet ? 'Stored. Type to replace.' : ''}
                    hint="Stored encrypted and never shown again. Clear the client ID to remove the app."
                    onChange={setSecret} />
                {provider === 'azure_devops' && (
                    <SspartTextField
                        label="Tenant (optional)"
                        value={tenant}
                        placeholder="contoso.onmicrosoft.com"
                        hint="Leave empty to let anyone with a work or school account sign in. Set your tenant ID or domain to allow only your organisation."
                        onChange={setTenant} />
                )}
                {save.error && <SspartAlert tone="error">{save.error.message}</SspartAlert>}
                <Box>
                    <SspartButton type="submit" disabled={!dirty || !valid || save.isPending}>
                        Save
                    </SspartButton>
                </Box>
            </SspartStack>
        </SettingsSection>
    );
}

/** Admin → OAuth apps (ADR 0057): the apps behind everyone's Connect buttons. */
export function AdminOAuthApps() {
    useSetPageTitle('OAuth apps');
    const user = useCurrentUser();
    const { data } = useOAuthApps();

    if (user && user.org_role !== 'admin') return <NotFound />;
    return (
        <Box sx={{ px: { xs: 1.5, md: 4 }, py: 2 }}>
            <PageHeader
                icon="link"
                title="OAuth apps"
                subtitle="Register these once, and everyone connects their own Atlassian, GitHub, Azure DevOps, Linear and Asana account in Preferences → Connections, without pasting tokens."
            />
            {!user || !data ? (
                <Box sx={{ p: 3, display: 'flex', justifyContent: 'center' }}>
                    <SspartSpinner inline />
                </Box>
            ) : (
                <>
                    {(Object.keys(APPS) as OAuthProvider[]).map((p) => (
                        <AppForm key={p} provider={p} saved={data} />
                    ))}
                </>
            )}
        </Box>
    );
}
