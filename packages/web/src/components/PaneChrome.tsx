// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import Box from '@mui/material/Box';
import { cliIcon } from '../utils/cliIcons.js';
import type { ICliSession, CliSessionStatus } from '@atlas/shared';
import { COLOR } from '../theme/colors.js';
import { useSessionActions, useTerminalStopModal } from './TerminalSessionControls.js';
import { useNavigate } from 'react-router-dom';
import { sessionDetailUrl } from '../utils/cliSessionRouting.js';
import { SspartIcon } from '@sspart/ui/icon';
import { SspartMenu } from '@sspart/ui/overlays';

import { SspartText } from '@sspart/ui/layout';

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
    const { stopRequest, stopModalElement } = useTerminalStopModal(session, onStopped);
    const actions = useSessionActions(session, stopRequest);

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
            <SspartText
                variant='caption'
                weight={500}
                truncate
                as='p'
                sx={{
                    flex: 1,
                    minWidth: 0
                }}>
                {session.title}
            </SspartText>
            <SspartMenu
                label="Session actions"
                items={[
                    ...actions,
                    {
                        label: 'Open in single view',
                        icon: 'external',
                        divider: true,
                        onClick: () => navigate(sessionDetailUrl(session)),
                    },
                    { label: 'Detach pane (keep session)', icon: 'unlink', onClick: onDetach },
                ]}
            />
            {stopModalElement}
        </Box>
    );
}
