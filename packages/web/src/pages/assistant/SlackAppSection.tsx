import { useState } from 'react';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import { useClearSlackApp, useSaveSlackApp, useSlackApp } from '../../hooks/useChat.js';
import { useToast } from '../../hooks/useToast.js';
import { SettingsSection } from '../settings/SettingsSection.js';
import { SspartButton } from '@sspart/ui/button';

import Box from '@mui/material/Box';
import { SspartAlert } from '@sspart/ui/feedback';

import { SspartTextField } from '@sspart/ui/inputs';

// ADR 0052 — the org's Slack app: people DM it to talk to the assistant.
// Socket Mode, so Atlas needs no public URL.

/** Paste into api.slack.com/apps → Create New App → From a manifest. */
const SLACK_MANIFEST = JSON.stringify(
    {
        display_information: { name: 'Atlas Assistant' },
        features: {
            app_home: { messages_tab_enabled: true, messages_tab_read_only_enabled: false },
            bot_user: { display_name: 'Atlas Assistant', always_online: true },
        },
        oauth_config: {
            scopes: { bot: ['chat:write', 'im:history', 'im:read', 'users:read', 'users:read.email', 'files:read'] },
        },
        settings: {
            event_subscriptions: { bot_events: ['message.im'] },
            interactivity: { is_enabled: true },
            socket_mode_enabled: true,
        },
    },
    null,
    2
);

export function SlackAppSection() {
    const toast = useToast();
    const { data } = useSlackApp();
    const save = useSaveSlackApp();
    const clear = useClearSlackApp();
    const [bot, setBot] = useState('');
    const [app, setApp] = useState('');
    const valid = bot.trim().startsWith('xoxb-') && app.trim().startsWith('xapp-');

    return (
        <SettingsSection
            title="Slack"
            subtitle={
                data?.configured
                    ? `Connected to ${data.team_name ?? 'Slack'}. People DM the app; Atlas matches them by email.`
                    : 'Let people DM the assistant in Slack. Create a Slack app from the manifest below, install it, then paste its two tokens.'
            }
        >
            <Stack
                component="form"
                spacing={1.5}
                onSubmit={(e) => {
                    e.preventDefault();
                    save.mutate(
                        { bot_token: bot.trim(), app_token: app.trim() },
                        {
                            onSuccess: () => {
                                setBot('');
                                setApp('');
                                toast.show({ message: 'Slack app saved' });
                            },
                        }
                    );
                }}
            >
                <SspartTextField
                    label="Bot token"
                    type="password"
                    autoComplete="off"
                    value={bot}
                    hint="OAuth & Permissions → Bot User OAuth Token (xoxb-…)."
                    onChange={setBot}
                    placeholder={data?.configured ? 'Stored. Type to replace.' : ''} />
                <SspartTextField
                    label="App-level token"
                    type="password"
                    autoComplete="off"
                    value={app}
                    hint="Basic Information → App-Level Tokens, with the connections:write scope (xapp-…)."
                    onChange={setApp}
                    placeholder={data?.configured ? 'Stored. Type to replace.' : ''} />
                {save.error && <SspartAlert tone="error">{save.error.message}</SspartAlert>}
                <Stack direction="row" spacing={1}>
                    <SspartButton type="submit" disabled={!valid || save.isPending}>
                        {save.isPending ? 'Checking…' : 'Save Slack app'}
                    </SspartButton>
                    {data?.configured && (
                        <SspartButton
                            tone='error'
                            variant='ghost'
                            disabled={clear.isPending}
                            onClick={() =>
                                clear.mutate(undefined, {
                                    onSuccess: () => toast.show({ message: 'Slack disconnected' }),
                                })
                            }>
                            Disconnect
                        </SspartButton>
                    )}
                </Stack>
                <Typography variant='subtitle2' component='h6'>App manifest</Typography>
                <SspartTextField
                    multiline
                    minRows={4}
                    maxRows={12}
                    value={SLACK_MANIFEST}
                    readOnly
                    aria-label='Slack app manifest'
                    mono />
                <Box
                    sx={{
                        alignSelf: 'flex-start'
                    }}>
                    <SspartButton
                        tone='neutral'
                        variant='outline'
                        onClick={() =>
                            void navigator.clipboard
                                ?.writeText(SLACK_MANIFEST)
                                .then(() => toast.show({ message: 'Manifest copied' }))
                        }
                    >
                        Copy manifest
                    </SspartButton>
                </Box>
            </Stack>
        </SettingsSection>
    );
}
