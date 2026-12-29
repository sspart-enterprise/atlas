// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import Box from '@mui/material/Box';
import { usePushSubscription } from '../../hooks/usePushSubscription.js';
import { useToast } from '../../hooks/useToast.js';
import { SspartButton } from '@sspart/ui/button';
import { SspartAlert } from '@sspart/ui/feedback';
import { SspartText } from '@sspart/ui/layout';

export function WebPushRow() {
    const toast = useToast();
    const { state, busy, error, enable, disable, sendTest } = usePushSubscription();

    let bodyText: string;
    let primary: React.ReactNode = null;
    let secondary: React.ReactNode = null;

    switch (state) {
        case 'unsupported':
            bodyText = "This browser doesn't support push notifications.";
            break;
        case 'denied':
            bodyText = 'Browser blocked notifications. Re-enable in site settings to opt back in.';
            break;
        case 'granted-subscribed':
            bodyText = 'Enabled on this device — every published notification will pop up here.';
            primary = (
                <SspartButton
                    tone='neutral'
                    variant='outline'
                    onClick={async () => {
                        await disable();
                        toast.show({ message: 'Web push disabled on this device' });
                    }}
                    disabled={busy}
                >
                    Disable
                </SspartButton>
            );
            secondary = (
                <SspartButton
                    tone='neutral'
                    variant='ghost'
                    onClick={async () => {
                        const result = await sendTest();
                        toast.show({
                            message: result.ok
                                ? `Test push sent (${result.delivered}/${result.subscriptions} device${result.subscriptions === 1 ? '' : 's'})`
                                : `Test failed: ${result.error ?? 'no devices reached'}`,
                        });
                    }}
                    disabled={busy}
                >
                    Send test
                </SspartButton>
            );
            break;
        case 'granted-unsubscribed':
        case 'default':
        default:
            bodyText = 'Not enabled on this device yet.';
            primary = (
                <SspartButton
                    icon='bell'
                    onClick={async () => {
                        await enable();
                    }}
                    disabled={busy}>
                    Enable web push
                </SspartButton>
            );
            break;
    }

    return (
        <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
            <SspartText variant='body3' tone='secondary'>{bodyText}</SspartText>
            {(primary || secondary) && (
                <Box sx={{ display: 'flex', gap: 1, alignItems: 'center', flexWrap: 'wrap' }}>
                    {primary}
                    {secondary}
                </Box>
            )}
            {error && (
                <Box
                    sx={{
                        mt: 0.5
                    }}>
                    <SspartAlert tone="warning">
                        {error}
                    </SspartAlert>
                </Box>
            )}
        </Box>
    );
}
