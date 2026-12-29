// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import Box from '@mui/material/Box';
import { Link as RouterLink } from 'react-router-dom';
import { usePreferences, isExternalChannelConnected, PROVIDER_LABEL } from '../hooks/usePreferences.js';
import { useSidenavCounts } from '../hooks/useSidenavCounts.js';
import { COLOR } from '../theme/colors.js';
import { SspartIcon } from '@sspart/ui/icon';
import { SspartButton } from '@sspart/ui/button';
import { SspartPopover } from '@sspart/ui/overlays';
import { SspartText } from '@sspart/ui/layout';

interface INotificationStatusPopoverProps {
    anchorEl: HTMLElement | null;
    open: boolean;
    onClose: () => void;
}

/** The topbar Notifications pill: which channel sends, how many are unread, and the way to both pages. */
export function NotificationStatusPopover({ anchorEl, open, onClose }: INotificationStatusPopoverProps) {
    const { data: prefs } = usePreferences();
    const unread = useSidenavCounts().notifications;
    const connected = isExternalChannelConnected(prefs);
    const provider = PROVIDER_LABEL[prefs?.notify_provider ?? 'telegram'];
    const endpoint = prefs?.notify_endpoint_label ?? null;

    return (
        <SspartPopover
            label="Notifications status"
            align="right"
            width={300}
            anchorEl={open ? anchorEl : null}
            onClose={onClose}
        >
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                <SspartIcon
                    name='send'
                    size={16}
                    style={{
                        color: COLOR.text.secondary
                    }} />
                <SspartText weight={600}>
                    {connected ? `Sending via ${provider}` : 'No external channel'}
                </SspartText>
            </Box>
            <SspartText
                variant='caption'
                tone='secondary'
                as='p'
                sx={{
                    mt: 0.75
                }}>
                {connected
                    ? endpoint
                        ? `Connected to ${endpoint}.`
                        : 'Set up, not tested yet.'
                    : 'In-app notifications still arrive. Connect Telegram, Teams, Slack or Email to get them outside Atlas too.'}
            </SspartText>
            <SspartText
                variant='body3'
                weight={500}
                sx={{
                    mt: 1.5,
                    pt: 1.5,
                    borderTop: `1px solid ${COLOR.border.base}`
                }}
                data-testid="popover-unread">
                {unread === 0
                    ? 'No unread notifications'
                    : `${unread} unread notification${unread === 1 ? '' : 's'}`}
            </SspartText>
            <Box sx={{ display: 'flex', gap: 1, mt: 1, flexWrap: 'wrap' }}>
                <SspartButton
                    tone='neutral'
                    variant='outline'
                    component={RouterLink}
                    to="/notifications?tab=in-app"
                    onClick={onClose}
                    size="small"
                >
                    Open notifications
                </SspartButton>
                <SspartButton
                    tone='neutral'
                    variant='ghost'
                    component={RouterLink}
                    to="/settings?tab=notifications"
                    onClick={onClose}
                    size="small">
                    Preferences
                </SspartButton>
            </Box>
        </SspartPopover>
    );
}
