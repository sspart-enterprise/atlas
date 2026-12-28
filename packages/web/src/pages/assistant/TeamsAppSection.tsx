import { useState } from 'react';
import Stack from '@mui/material/Stack';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import { useClearTeamsApp, useSaveTeamsApp, useTeamsApp } from '../../hooks/useChat.js';
import { useToast } from '../../hooks/useToast.js';
import { SettingsSection } from '../settings/SettingsSection.js';
import { SspartButton } from '@sspart/ui/button';
import { SspartAlert } from '@sspart/ui/feedback';

// ADR 0055 — the org's Azure Bot: people chat with the assistant in Teams.
// Teams posts to Atlas, so Atlas must be reachable at a public HTTPS URL.

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function TeamsAppSection() {
    const toast = useToast();
    const { data } = useTeamsApp();
    const save = useSaveTeamsApp();
    const clear = useClearTeamsApp();
    const [appId, setAppId] = useState('');
    const [secret, setSecret] = useState('');
    const [tenant, setTenant] = useState('');
    const valid = GUID.test(appId.trim()) && GUID.test(tenant.trim()) && secret.trim() !== '';
    const https = data?.messaging_endpoint.startsWith('https://') ?? true;

    return (
        <SettingsSection
            title="Microsoft Teams"
            subtitle={
                data?.configured
                    ? `Connected (app ${data.app_id ?? ''}). People chat with the bot in Teams; Atlas matches them by email.`
                    : 'Let people chat with the assistant in Teams. Create an Azure Bot (single tenant), turn on its Microsoft Teams channel, set its messaging endpoint to the URL below, then paste its app ID, a client secret and the tenant ID.'
            }
        >
            <Stack
                component="form"
                spacing={1.5}
                onSubmit={(e) => {
                    e.preventDefault();
                    save.mutate(
                        {
                            app_id: appId.trim(),
                            app_password: secret.trim(),
                            tenant_id: tenant.trim(),
                        },
                        {
                            onSuccess: () => {
                                setSecret('');
                                toast.show({ message: 'Teams bot saved' });
                            },
                        }
                    );
                }}
            >
                <TextField
                    label="Messaging endpoint"
                    value={data?.messaging_endpoint ?? ''}
                    helperText="Paste this into the Azure Bot's Configuration → Messaging endpoint."
                    slotProps={{ htmlInput: { readOnly: true } }}
                />
                {!https && (
                    <SspartAlert tone="warning">Teams can only reach Atlas over public HTTPS. Set ATLAS_PUBLIC_URL to the
                                                address people use.
                                            </SspartAlert>
                )}
                <TextField
                    label="Microsoft App ID"
                    value={appId}
                    onChange={(e) => setAppId(e.target.value)}
                    slotProps={{ htmlInput: { placeholder: data?.app_id ?? '' } }}
                />
                <TextField
                    label="Client secret"
                    type="password"
                    autoComplete="off"
                    value={secret}
                    onChange={(e) => setSecret(e.target.value)}
                    helperText="From the bot's app registration → Certificates & secrets. Stored encrypted; never shown again."
                />
                <TextField
                    label="Tenant ID"
                    value={tenant}
                    onChange={(e) => setTenant(e.target.value)}
                    slotProps={{ htmlInput: { placeholder: data?.tenant_id ?? '' } }}
                />
                {save.error && <SspartAlert tone="error">{save.error.message}</SspartAlert>}
                <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
                    <SspartButton type="submit" disabled={!valid || save.isPending}>
                        {save.isPending ? 'Checking…' : 'Save Teams bot'}
                    </SspartButton>
                    {data?.configured && (
                        <SspartButton
                            tone='error'
                            variant='ghost'
                            disabled={clear.isPending}
                            onClick={() =>
                                clear.mutate(undefined, {
                                    onSuccess: () => toast.show({ message: 'Teams disconnected' }),
                                })
                            }>
                            Disconnect
                        </SspartButton>
                    )}
                    <Typography
                        variant='caption'
                        sx={{
                            color: 'text.secondary',
                        }}
                        component='p'>
                        Save checks the secret with Microsoft.
                    </Typography>
                </Stack>
            </Stack>
        </SettingsSection>
    );
}
