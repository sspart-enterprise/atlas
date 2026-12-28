import Popover from '@mui/material/Popover';
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import { Link as RouterLink } from 'react-router-dom';
import { usePreferences, isExternalChannelConnected, PROVIDER_LABEL } from '../hooks/usePreferences.js';
import { useSidenavCounts } from '../hooks/useSidenavCounts.js';
import { COLOR } from '../theme/colors.js';
import { SspartIcon } from '@sspart/ui/icon';
import { SspartButton } from '@sspart/ui/button';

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
        <Popover
            open={open}
            anchorEl={anchorEl}
            onClose={onClose}
            anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }}
            transformOrigin={{ vertical: 'top', horizontal: 'right' }}
            disableRestoreFocus
            slotProps={{
                paper: {
                    role: 'dialog',
                    'aria-label': 'Notifications status',
                    sx: {
                        mt: 0.5,
                        bgcolor: 'background.paper',
                        borderRadius: '8px',
                        boxShadow: COLOR.shadow.xl,
                        width: 300,
                        maxWidth: 'calc(100vw - 32px)',
                        p: 2,
                    },
                },
            }}
        >
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                <SspartIcon
                    name='send'
                    size={16}
                    style={{
                        color: COLOR.text.secondary
                    }} />
                <Typography sx={{ fontSize: 14, fontWeight: 600, color: COLOR.text.primary }}>
                    {connected ? `Sending via ${provider}` : 'No external channel'}
                </Typography>
            </Box>
            <Typography sx={{ fontSize: 12, color: COLOR.text.secondary, mt: 0.75 }}>
                {connected
                    ? endpoint
                        ? `Connected to ${endpoint}.`
                        : 'Set up, not tested yet.'
                    : 'In-app notifications still arrive. Connect Telegram, Teams, Slack or Email to get them outside Atlas too.'}
            </Typography>
            <Typography
                data-testid="popover-unread"
                sx={{
                    fontSize: 13,
                    fontWeight: 500,
                    color: COLOR.text.primary,
                    mt: 1.5,
                    pt: 1.5,
                    borderTop: `1px solid ${COLOR.border.base}`,
                }}
            >
                {unread === 0
                    ? 'No unread notifications'
                    : `${unread} unread notification${unread === 1 ? '' : 's'}`}
            </Typography>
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
        </Popover>
    );
}
