// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { useState } from 'react';
import Box from '@mui/material/Box';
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
import { NotFound } from './NotFound.js';
import { SettingsSection } from './settings/SettingsSection.js';
import { SspartButton } from '@sspart/ui/button';
import { SspartAlert, SspartSpinner } from '@sspart/ui/feedback';

import { SspartSelect, SspartTextField } from '@sspart/ui/inputs';

import { SspartText, SspartStack } from '@sspart/ui/layout';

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
        <SspartStack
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
            <SspartTextField label="SMTP host" required value={host} onChange={setHost} />
            <SspartTextField
                label="Port"
                required
                type="number"
                value={port}
                error={portOk ? null : '1 to 65535'}
                onChange={setPort} />
            <SspartSelect
                label="Security"
                value={security}
                error={securityError ? 'A username and password need STARTTLS or TLS' : null}
                onChange={(v) => pickSecurity(v as SmtpSecurity)}
                options={[{
                    value: "starttls",
                    label: 'STARTTLS (usually port 587)'
                }, {
                    value: "tls",
                    label: 'TLS (usually port 465)'
                }, {
                    value: "none",
                    label: 'None (unencrypted relay, usually port 25)'
                }]} />
            <SspartTextField
                label="Username"
                value={username}
                hint="Leave empty if the server needs no sign-in."
                onChange={setUsername} />
            <SspartTextField
                label="Password"
                type="password"
                autoComplete="new-password"
                value={password}
                onChange={setPassword}
                placeholder={saved.password_set ? 'Stored. Type to replace.' : ''} />
            <SspartTextField
                label="From address"
                required
                type="email"
                value={from}
                hint="Notifications are sent from this address."
                onChange={setFrom} />
            {save.error && <SspartAlert tone="error">{save.error.message}</SspartAlert>}
            <SspartStack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
                <SspartButton type="submit" disabled={!dirty || !valid || save.isPending}>
                    Save
                </SspartButton>
                {saved.configured && (
                    <>
                        <SspartButton
                            tone='neutral'
                            variant='outline'
                            disabled={dirty || test.isPending}
                            onClick={() =>
                                test.mutate(undefined, {
                                    onSuccess: () =>
                                        toast.show({ message: `Test email sent to ${adminEmail}` }),
                                    onError: (err) =>
                                        toast.show({ message: `Test failed: ${err.message}` }),
                                })
                            }>
                            Send test email
                        </SspartButton>
                        {dirty && (
                            <SspartText
                                variant='caption'
                                tone='secondary'
                                as='p'>
                                Save first to test these settings.
                            </SspartText>
                        )}
                    </>
                )}
            </SspartStack>
        </SspartStack>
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
                    <SspartSpinner inline />
                </Box>
            ) : (
                <SettingsSection>
                    <EmailForm saved={data} adminEmail={user.email} />
                </SettingsSection>
            )}
        </Box>
    );
}
