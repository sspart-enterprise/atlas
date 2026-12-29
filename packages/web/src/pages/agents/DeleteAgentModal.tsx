// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import Box from '@mui/material/Box';
import type { IAgent } from '@atlas/shared';
import { COLOR } from '../../theme/colors.js';
import { SspartIcon } from '@sspart/ui/icon';
import { SspartButton } from '@sspart/ui/button';
import { SspartAlert } from '@sspart/ui/feedback';
import { SspartDialog } from '@sspart/ui/overlays';

import { SspartText } from '@sspart/ui/layout';

interface Props {
    open: boolean;
    agent: IAgent | null;
    busy?: boolean;
    onConfirm: () => void;
    onClose: () => void;
}

export function DeleteAgentModal({ open, agent, busy = false, onConfirm, onClose }: Props) {
    if (!agent) return null;

    return (
        <SspartDialog
            open={open}
            onClose={onClose}
            persistent={busy}
            title={<>
                <Box
                    sx={{
                        width: 32,
                        height: 32,
                        borderRadius: '8px',
                        bgcolor: 'rgba(220,38,38,.10)',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                    }}
                >
                    <SspartIcon
                        name='warning'
                        size={18}
                        style={{
                            color: COLOR.error.fg
                        }} />
                </Box>Delete{' '}{agent.name}?
                            </>}
            size="xs"
            actions={<>
                <SspartButton tone='neutral' variant='ghost' onClick={onClose} disabled={busy}>
                    Cancel
                </SspartButton>
                <SspartButton tone='error' onClick={onConfirm} disabled={busy}>
                    {busy ? 'Deleting…' : 'Delete agent'}
                </SspartButton>
            </>}>
            <SspartText
                variant='body3'
                tone='secondary'
                sx={{
                    mb: 1
                }}>
                Removes this agent from Atlas. Its prompt, checklist, allowed tools, memory, and
                run history are wiped. This cannot be undone.
            </SspartText>
            <SspartAlert tone="warning">Queued runs assigned to{' '}<strong>{agent.name}</strong>{' '}are dropped — they will not re-route to another agent automatically.</SspartAlert>
        </SspartDialog>
    );
}
