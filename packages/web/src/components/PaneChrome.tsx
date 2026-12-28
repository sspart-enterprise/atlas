import { useState } from 'react';
import Box from '@mui/material/Box';
import Menu from '@mui/material/Menu';
import MenuItem from '@mui/material/MenuItem';
import ListItemIcon from '@mui/material/ListItemIcon';
import ListItemText from '@mui/material/ListItemText';
import Divider from '@mui/material/Divider';
import Typography from '@mui/material/Typography';
import { cliIcon } from '../utils/cliIcons.js';
import type { ICliSession, CliSessionStatus } from '@atlas/shared';
import { COLOR } from '../theme/colors.js';
import { TerminalSessionControls, useTerminalStopModal } from './TerminalSessionControls.js';
import { useNavigate } from 'react-router-dom';
import { sessionDetailUrl } from '../utils/cliSessionRouting.js';
import { SspartIcon } from '@sspart/ui/icon';

import { SspartIconButton } from '@sspart/ui/button';

const STATUS_DOT_COLOR: Record<CliSessionStatus, string> = {
    active: COLOR.success.fg,
    paused: COLOR.warning.fg,
    closed: COLOR.text.tertiary,
    errored: COLOR.error.fg,
};

interface PaneChromeProps {
    session: ICliSession;
    onDetach: () => void;
    onStopped?: () => void;
}

export function PaneChrome({ session, onDetach, onStopped }: PaneChromeProps) {
    const navigate = useNavigate();
    const [anchor, setAnchor] = useState<HTMLElement | null>(null);
    const close = () => setAnchor(null);
    // The stop modal lives at PaneChrome scope so it survives the kebab Menu
    // closing — otherwise the Menu's ~225ms exit would unmount the modal
    // mid-preflight and Stop-from-kebab would silently fail.
    const { stopRequest, stopModalElement } = useTerminalStopModal(session, onStopped);

    const cliGlyph = cliIcon(session.cli);

    return (
        <Box
            sx={{
                height: 32,
                px: 0.625,
                display: 'flex',
                alignItems: 'center',
                gap: 0.5,
                borderBottom: `1px solid ${COLOR.border.base}`,
                background: COLOR.bg.elevated,
                flexShrink: 0,
                minWidth: 0,
            }}
        >
            <Box
                sx={{
                    width: 8,
                    height: 8,
                    borderRadius: '50%',
                    background: STATUS_DOT_COLOR[session.status],
                    flexShrink: 0,
                }}
                title={session.status}
            />
            <SspartIcon name={cliGlyph} size={14} color={COLOR.text.secondary} />
            <Typography
                noWrap
                sx={{
                    fontSize: 12,
                    fontWeight: 500,
                    color: COLOR.text.primary,
                    flex: 1,
                    minWidth: 0,
                }}
            >
                {session.title}
            </Typography>
            <SspartIconButton
                icon='more'
                label="Session actions"
                size="small"
                onClick={(e) => setAnchor(e.currentTarget)} />
            <Menu anchorEl={anchor} open={Boolean(anchor)} onClose={close}>
                <TerminalSessionControls
                    session={session}
                    compact
                    onMenuItemClick={close}
                    onStopRequest={stopRequest}
                />
                <Divider />
                <MenuItem
                    onClick={() => {
                        close();
                        navigate(sessionDetailUrl(session));
                    }}
                >
                    <ListItemIcon>
                        <SspartIcon name='external' size={20} />
                    </ListItemIcon>
                    <ListItemText>Open in single view</ListItemText>
                </MenuItem>
                <MenuItem
                    onClick={() => {
                        close();
                        onDetach();
                    }}
                >
                    <ListItemIcon>
                        <SspartIcon name='unlink' size={20} />
                    </ListItemIcon>
                    <ListItemText>Detach pane (keep session)</ListItemText>
                </MenuItem>
            </Menu>
            {stopModalElement}
        </Box>
    );
}
