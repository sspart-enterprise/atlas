import { useState } from 'react';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import CircularProgress from '@mui/material/CircularProgress';
import MenuItem from '@mui/material/MenuItem';
import Stack from '@mui/material/Stack';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import type { IEmailSettings, SmtpSecurity } from '@atlas/shared';
import { PageHeader } from '../components/PageHeader.js';
import { useSetPageTitle } from '../components/shell/index.js';
import { useCurrentUser } from '../hooks/useAuth.js';
import {
    useEmailSettings,
    useSendTestEmail,
    useUpdateEmailSettings,
} from '../hooks/useSettings.js';
import { useToast } from '../hooks/useToast.js';
import { COLOR } from '../theme/colors.js';
import { NotFound } from './NotFound.js';
import { SettingsSection } from './settings/SettingsSection.js';

const DEFAULT_PORT: Record<SmtpSecurity, number> = { starttls: 587, tls: 465, none: 25 };
const DEFAULT_PORTS = Object.values(DEFAULT_PORT);

function EmailForm({ saved, adminEmail }: { saved: IEmailSettings; adminEmail: string }) {
    const toast = useToast();
    const save = useUpdateEmailSettings();
    const test = useSendTestEmail();
    const [host, setHost] = useState(saved.host ?? '');
    const [port, setPort] = useState(String(saved.port));
    const [security, setSecurity] = useState<SmtpSecurity>(saved.security);
    const [username, setUsername] = useState(saved.username ?? '');
    // Write-only: the API returns only `password_set`. Untouched = key left out = stored one kept.
    const [password, setPassword] = useState('');
    const [from, setFrom] = useState(saved.from_address ?? '');

    const portNum = Number(port);
    const portOk = Number.isInteger(portNum) && portNum >= 1 && portNum <= 65535;
    const user = username.trim();
    const securityError = security === 'none' && user !== '';
    const valid = host.trim() !== '' && from.trim() !== '' && portOk && !securityError;
    const dirty =
        host.trim() !== (saved.host ?? '') ||
        portNum !== saved.port ||
        security !== saved.security ||
        user !== (saved.username ?? '') ||
        from.trim() !== (saved.from_address ?? '') ||
        password !== '';

    const pickSecurity = (next: SmtpSecurity) => {
        setSecurity(next);
        if (DEFAULT_PORTS.includes(portNum)) setPort(String(DEFAULT_PORT[next]));
    };

    return (
        <Stack
            component="form"
            spacing={1.5}
            onSubmit={(e) => {
                e.preventDefault();
                save.mutate(
                    {
                        host: host.trim(),
                        port: portNum,
                        security,
                        username: user || null,
                        from_address: from.trim(),
                        // No username means no sign-in: clear a stored password rather than keep it unused.
                        ...(user === '' && saved.password_set
                            ? { password: null }
                            : password
                              ? { password }
                              : {}),
                    },
                    {
                        onSuccess: () => {
                            setPassword('');
                            toast.show({ message: 'Mail server saved' });
                        },
                        // A failure shows in the Alert under the form, once.
                    }
                );
            }}
        >
            <TextField
                label="SMTP host"
                required
                value={host}
                onChange={(e) => setHost(e.target.value)}
            />
            <TextField
                label="Port"
                required
                type="number"
                value={port}
                onChange={(e) => setPort(e.target.value)}
                error={!portOk}
            />
            <TextField
                select
                label="Security"
                value={security}
                onChange={(e) => pickSecurity(e.target.value as SmtpSecurity)}
                error={securityError}
                helperText={
                    securityError ? 'A username and password need STARTTLS or TLS' : undefined
                }
            >
                <MenuItem value="starttls">STARTTLS (usually port 587)</MenuItem>
                <MenuItem value="tls">TLS (usually port 465)</MenuItem>
                <MenuItem value="none">None (unencrypted relay, usually port 25)</MenuItem>
            </TextField>
            <TextField
                label="Username"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                helperText="Leave empty if the server needs no sign-in."
            />
            <TextField
                label="Password"
                type="password"
                autoComplete="new-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                slotProps={{
                    htmlInput: {
                        placeholder: saved.password_set ? 'Stored. Type to replace.' : '',
                    },
                }}
            />
            <TextField
                label="From address"
                required
                type="email"
                value={from}
                onChange={(e) => setFrom(e.target.value)}
                helperText="Notifications are sent from this address."
            />
            {save.error && <Alert severity="error">{save.error.message}</Alert>}
            <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
                <Button
                    type="submit"
                    variant="contained"
                    disabled={!dirty || !valid || save.isPending}
                >
                    Save
                </Button>
                {saved.configured && (
                    <>
                        <Button
                            variant="outlined"
                            disabled={dirty || test.isPending}
                            onClick={() =>
                                test.mutate(undefined, {
                                    onSuccess: () =>
                                        toast.show({ message: `Test email sent to ${adminEmail}` }),
                                    onError: (err) =>
                                        toast.show({ message: `Test failed: ${err.message}` }),
                                })
                            }
                        >
                            Send test email
                        </Button>
                        {dirty && (
                            <Typography
                                variant='caption'
                                sx={{
                                    color: 'text.secondary',
                                }}
                                component='p'>
                                Save first to test these settings.
                            </Typography>
                        )}
                    </>
                )}
            </Stack>
        </Stack>
    );
}

/** Admin → Email: the SMTP server behind Email notifications. */
export function AdminEmail() {
    useSetPageTitle('Email');
    const user = useCurrentUser();
    const { data } = useEmailSettings();

    if (user && user.org_role !== 'admin') return <NotFound />;
    return (
        <Box sx={{ px: { xs: 1.5, md: 4 }, py: 2 }}>
            <PageHeader
                icon="email"
                title="Email"
                subtitle="The mail server Atlas uses to send notification emails. Each user chooses Email under Preferences → Notifications."
            />
            {!user || !data ? (
                <Box sx={{ p: 3, display: 'flex', justifyContent: 'center' }}>
                    <CircularProgress size={32} sx={{ color: COLOR.brand.fg }} />
                </Box>
            ) : (
                <SettingsSection>
                    <EmailForm saved={data} adminEmail={user.email} />
                </SettingsSection>
            )}
        </Box>
    );
}
