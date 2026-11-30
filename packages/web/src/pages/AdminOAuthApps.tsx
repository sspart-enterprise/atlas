import { useState } from 'react';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import CircularProgress from '@mui/material/CircularProgress';
import Stack from '@mui/material/Stack';
import TextField from '@mui/material/TextField';
import type { IOAuthApps, OAuthProvider } from '@atlas/shared';
import { PageHeader } from '../components/PageHeader.js';
import { useSetPageTitle } from '../components/shell/index.js';
import { useCurrentUser } from '../hooks/useAuth.js';
import { useOAuthApps, useUpdateOAuthApps } from '../hooks/useConnections.js';
import { useToast } from '../hooks/useToast.js';
import { ATLAS_PALETTE } from '../theme/tokens.js';
import { NotFound } from './NotFound.js';
import { SettingsSection } from './settings/SettingsSection.js';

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
};

function AppForm({ provider, saved }: { provider: OAuthProvider; saved: IOAuthApps }) {
    const save = useUpdateOAuthApps();
    const toast = useToast();
    const savedId = saved[`${provider}_client_id`] ?? '';
    const secretSet = saved[`${provider}_secret_set`];
    const [clientId, setClientId] = useState(savedId);
    const [secret, setSecret] = useState('');
    const dirty = clientId.trim() !== savedId || secret.trim() !== '';
    // A new app needs both halves; a saved one keeps its secret when the box is empty.
    const valid = clientId.trim() === '' || secret.trim() !== '' || secretSet;
    const copy = APPS[provider];

    return (
        <SettingsSection title={copy.title} subtitle={copy.subtitle}>
            <Stack
                component="form"
                spacing={3}
                onSubmit={(e) => {
                    e.preventDefault();
                    save.mutate(
                        {
                            [`${provider}_client_id`]: clientId.trim() || null,
                            ...(secret.trim() ? { [`${provider}_secret`]: secret.trim() } : {}),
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
                <TextField
                    label="Callback URL"
                    value={saved[`${provider}_callback_url`]}
                    slotProps={{ input: { readOnly: true }, htmlInput: { 'aria-label': `${copy.title} callback URL` } }}
                    onFocus={(e) => e.target.select()}
                    helperText="Read-only: copy it into the app's settings."
                />
                <TextField label="Client ID" value={clientId} onChange={(e) => setClientId(e.target.value)} />
                <TextField
                    label="Client secret"
                    type="password"
                    autoComplete="off"
                    value={secret}
                    onChange={(e) => setSecret(e.target.value)}
                    placeholder={secretSet ? 'Stored. Type to replace.' : ''}
                    helperText="Stored encrypted and never shown again. Clear the client ID to remove the app."
                />
                {save.error && <Alert severity="error">{save.error.message}</Alert>}
                <Box>
                    <Button type="submit" variant="contained" disabled={!dirty || !valid || save.isPending}>
                        Save
                    </Button>
                </Box>
            </Stack>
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
        <Box sx={{ px: { xs: 3, md: 8 }, py: 4 }}>
            <PageHeader
                icon="link"
                title="OAuth apps"
                subtitle="Register these once, and everyone connects their own Atlassian and GitHub account in Preferences → Connections, without pasting tokens."
            />
            {!user || !data ? (
                <Box sx={{ p: 6, display: 'flex', justifyContent: 'center' }}>
                    <CircularProgress size={32} sx={{ color: ATLAS_PALETTE.green }} />
                </Box>
            ) : (
                <>
                    <AppForm provider="atlassian" saved={data} />
                    <AppForm provider="github" saved={data} />
                </>
            )}
        </Box>
    );
}
