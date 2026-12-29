// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import Box from '@mui/material/Box';
import { COLOR } from '../../theme/colors.js';
import { SspartIcon } from '@sspart/ui/icon';
import { SspartButton } from '@sspart/ui/button';

import { SspartText, SspartStack } from '@sspart/ui/layout';

import { SspartEmptyState } from '@sspart/ui/feedback';

interface Props {
    onAdd: () => void;
}

const BULLETS = [
    'AES-256-GCM at rest with a per-install workspace key',
    'Decrypted only in memory during a clone — never written to disk',
    'Scoped per project so a leaked token can’t reach unrelated repos',
    'Delete a credential to revoke instantly',
];

export function CredentialsEmptyState({ onAdd }: Props) {
    return (
        <SspartStack sx={{ maxWidth: 720, mx: 'auto' }}>
            <SspartEmptyState
                size='page'
                icon='key'
                title="No credentials yet."
                description={
                    <>
                        Add a git credential and Atlas can clone your repos for you — no shell commands,
                        no tokens floating around in env files.
                    </>
                }
                action={
                    <SspartButton icon='plus' onClick={onAdd}>
                        Add credential
                    </SspartButton>
                } />
            <Box
                sx={{
                    p: 2.5,
                    border: `1px solid ${COLOR.border.base}`,
                    borderRadius: '12px',
                    textAlign: 'left',
                    bgcolor: COLOR.bg.elevated,
                }}
            >
                <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mb: 1.5 }}>
                    <SspartIcon
                        name='lock'
                        size={18}
                        style={{
                            color: COLOR.brand.fg
                        }} />
                    <SspartText variant='body3' weight={600}>
                        How we store credentials
                    </SspartText>
                </Box>
                <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
                    {BULLETS.map((b) => (
                        <Box key={b} sx={{ display: 'flex', alignItems: 'flex-start', gap: 1 }}>
                            <SspartIcon
                                name='check-circle'
                                size={16}
                                style={{
                                    color: COLOR.brand.fg
                                }} />
                            <SspartText variant='body3' tone='secondary'>
                                {b}
                            </SspartText>
                        </Box>
                    ))}
                </Box>
            </Box>
        </SspartStack>
    );
}
