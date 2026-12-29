// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { useSearchParams } from 'react-router-dom';
import Box from '@mui/material/Box';
import type { IUserConnection, OAuthProvider } from '@atlas/shared';
import { api } from '../../api/api.js';
import { useConnections, useDisconnect } from '../../hooks/useConnections.js';
import { useToast } from '../../hooks/useToast.js';
import { SettingsSection } from './SettingsSection.js';
import { SspartButton } from '@sspart/ui/button';
import { SspartAlert } from '@sspart/ui/feedback';
import { SspartSelect } from '@sspart/ui/inputs';

import { SspartText } from '@sspart/ui/layout';

const COPY: Record<OAuthProvider, { title: string; subtitle: string }> = {
    atlassian: {
        title: 'Atlassian',
        subtitle:
            'Jira reads your issues and posts progress as you. Connecting replaces the API token in Settings → Jira.',
    },
    github: {
        title: 'GitHub',
        subtitle: 'Lets Atlas browse the repos you can see, and lets your runner sign the gh CLI in as you.',
    },
    azure_devops: {
        title: 'Azure DevOps',
        subtitle: 'Sign in with your work Microsoft account so Atlas can read Azure Boards work items as you.',
    },
    linear: {
        title: 'Linear',
        subtitle: 'Lets Atlas read your Linear issues as you.',
    },
    asana: {
        title: 'Asana',
        subtitle: 'Lets Atlas read your Asana tasks, including the ones assigned to you, and comment on and complete the ones it imports for you.',
    },
};

// The callback lands here with ?connected= or ?error=; the reason itself stays in the server log.
const ERRORS: Record<string, string> = {
    not_configured: 'An org admin has not set up that OAuth app yet (Admin → OAuth apps).',
    oauth_failed: 'The connection did not complete. Try again, or ask an org admin to check the server log.',
};

/** Settings → Connections (ADR 0057): one-click OAuth for Atlassian, GitHub, Azure DevOps, Linear and Asana. */
export function ConnectionsTab() {
    const { data, error } = useConnections();
    const [params] = useSearchParams();
    const err = params.get('error');
    const done = params.get('connected');
    return (
        <Box>
            {err && (
                <Box
                    sx={{
                        mb: 2
                    }}>
                    <SspartAlert tone="error">
                        {ERRORS[err] ?? ERRORS['oauth_failed']}
                    </SspartAlert>
                </Box>
            )}
            {done && !err && (
                <Box
                    sx={{
                        mb: 2
                    }}>
                    <SspartAlert tone="success">
                        {COPY[done as OAuthProvider]?.title ?? 'Account'}{' '}connected.</SspartAlert>
                </Box>
            )}
            {error && <SspartAlert tone="error">{error.message}</SspartAlert>}
            {data?.map((c) => <ConnectionCard key={c.provider} c={c} />)}
        </Box>
    );
}

function ConnectionCard({ c }: { c: IUserConnection }) {
    const disconnect = useDisconnect();
    const toast = useToast();
    const copy = COPY[c.provider];
    return (
        <SettingsSection title={copy.title} subtitle={copy.subtitle}>
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'wrap' }}>
                <SspartText
                    variant='body3'
                    tone='secondary'
                    sx={{
                        flex: '1 1 240px'
                    }}>
                    {c.connected
                        ? `Connected as ${c.account_name ?? c.account_id ?? 'your account'}${c.site_url ? ` · ${c.site_url}` : ''}`
                        : c.configured
                          ? 'Not connected'
                          : 'Not available yet: an org admin sets up the OAuth app in Admin → OAuth apps.'}
                </SspartText>
                {c.connected && c.sites.length > 1 && (
                    <Box sx={{ minWidth: 220 }}>
                        <SspartSelect
                            label="Jira site"
                            value={c.sites.find((s) => s.url === c.site_url)?.id ?? ''}
                            onChange={(v) => window.location.assign(api.connections.startUrl(c.provider, v))}
                            options={c.sites.map((s) => (
                                ({
                                    value: s.id,
                                    label: `${s.name} · ${s.url}`
                                })
                            ))} />
                    </Box>
                )}
                {c.connected ? (
                    <SspartButton
                        tone='error'
                        variant='outline'
                        size="small"
                        disabled={disconnect.isPending}
                        onClick={() =>
                            disconnect.mutate(c.provider, {
                                onSuccess: () =>
                                    toast.show({
                                        // Atlassian and Entra ID have no revoke API: the grant stays listed on their side.
                                        message:
                                            c.provider === 'atlassian'
                                                ? 'Atlassian disconnected. To remove Atlas there too, open your Atlassian account → Connected apps.'
                                                : c.provider === 'azure_devops'
                                                  ? 'Azure DevOps disconnected. To remove Atlas there too, open myapps.microsoft.com.'
                                                  : `${copy.title} disconnected`,
                                    }),
                                onError: (e) => toast.show({ tone: 'error', message: e.message }),
                            })
                        }
                    >
                        Disconnect
                    </SspartButton>
                ) : (
                    c.configured && (
                        <SspartButton size="small" href={api.connections.startUrl(c.provider)}>
                            Connect {copy.title}
                        </SspartButton>
                    )
                )}
            </Box>
        </SettingsSection>
    );
}
