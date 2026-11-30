import { useSearchParams } from 'react-router-dom';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import MenuItem from '@mui/material/MenuItem';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import type { IUserConnection, OAuthProvider } from '@atlas/shared';
import { api } from '../../api/api.js';
import { useConnections, useDisconnect } from '../../hooks/useConnections.js';
import { useToast } from '../../hooks/useToast.js';
import { ATLAS_PALETTE } from '../../theme/tokens.js';
import { SettingsSection } from './SettingsSection.js';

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
};

// The callback lands here with ?connected= or ?error=; the reason itself stays in the server log.
const ERRORS: Record<string, string> = {
    not_configured: 'An org admin has not set up that OAuth app yet (Admin → OAuth apps).',
    oauth_failed: 'The connection did not complete. Try again, or ask an org admin to check the server log.',
};

/** Settings → Connections (ADR 0057): one-click OAuth for Atlassian and GitHub. */
export function ConnectionsTab() {
    const { data, error } = useConnections();
    const [params] = useSearchParams();
    const err = params.get('error');
    const done = params.get('connected');
    return (
        <Box>
            {err && (
                <Alert severity="error" sx={{ mb: 4 }}>
                    {ERRORS[err] ?? ERRORS['oauth_failed']}
                </Alert>
            )}
            {done && !err && (
                <Alert severity="success" sx={{ mb: 4 }}>
                    {done === 'github' ? 'GitHub' : 'Atlassian'} connected.
                </Alert>
            )}
            {error && <Alert severity="error">{error.message}</Alert>}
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
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 2, flexWrap: 'wrap' }}>
                <Typography sx={{ flex: '1 1 240px', fontSize: 13, color: ATLAS_PALETTE.slate60 }}>
                    {c.connected
                        ? `Connected as ${c.account_name ?? c.account_id ?? 'your account'}${c.site_url ? ` · ${c.site_url}` : ''}`
                        : c.configured
                          ? 'Not connected'
                          : 'Not available yet: an org admin sets up the OAuth app in Admin → OAuth apps.'}
                </Typography>
                {c.connected && c.sites.length > 1 && (
                    <TextField
                        select
                        size="small"
                        label="Jira site"
                        value={c.sites.find((s) => s.url === c.site_url)?.id ?? ''}
                        // Switching sites is a reconnect for that site: the grant is the same.
                        onChange={(e) => window.location.assign(api.connections.startUrl(c.provider, e.target.value))}
                        sx={{ minWidth: 220 }}
                    >
                        {c.sites.map((s) => (
                            <MenuItem key={s.id} value={s.id}>
                                {s.name} · {s.url}
                            </MenuItem>
                        ))}
                    </TextField>
                )}
                {c.connected ? (
                    <Button
                        variant="outlined"
                        color="error"
                        size="small"
                        disabled={disconnect.isPending}
                        onClick={() =>
                            disconnect.mutate(c.provider, {
                                onSuccess: () =>
                                    toast.show({
                                        // Atlassian has no revoke API: the grant stays listed on their side.
                                        message:
                                            c.provider === 'atlassian'
                                                ? 'Atlassian disconnected. To remove Atlas there too, open your Atlassian account → Connected apps.'
                                                : `${copy.title} disconnected`,
                                    }),
                                onError: (e) => toast.show({ message: e.message }),
                            })
                        }
                    >
                        Disconnect
                    </Button>
                ) : (
                    c.configured && (
                        <Button variant="contained" size="small" href={api.connections.startUrl(c.provider)}>
                            Connect {copy.title}
                        </Button>
                    )
                )}
            </Box>
        </SettingsSection>
    );
}
