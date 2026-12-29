// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import Box from '@mui/material/Box';
import { COLOR } from '../../theme/colors.js';
import { SspartIcon } from '@sspart/ui/icon';
import { SspartButton } from '@sspart/ui/button';

import { SspartText } from '@sspart/ui/layout';

interface Props {
    onRetry: () => void;
}

export function AgentsErrorBanner({ onRetry }: Props) {
    return (
        <Box
            sx={{
                display: 'flex',
                alignItems: 'flex-start',
                gap: 1,
                px: 1.5,
                py: 1,
                borderRadius: '10px',
                border: `1px solid color-mix(in srgb, ${COLOR.warning.mark} 25%, transparent)`,
                background: `color-mix(in srgb, ${COLOR.warning.fill} 8%, ${COLOR.bg.elevated})`,
                mb: 2,
            }}
        >
            <Box
                component="span"
                aria-hidden="true"
                sx={{
                    display: 'inline-flex',
                    color: COLOR.warning.fg,
                    mt: '2px'
                }}>
                <SspartIcon name='warning' size={20} />
            </Box>
            <Box sx={{ flex: 1, minWidth: 0 }}>
                <SspartText
                    variant='body3'
                    weight={600}
                    sx={{
                        mb: 0.125
                    }}>
                    Couldn&apos;t load agent statuses
                </SspartText>
                <SspartText variant='caption' tone='secondary' as='p'>
                    The runtime queue is unreachable. Cards below show config from disk, but live
                    status, queue depth, and last-run times are stale.
                </SspartText>
            </Box>
            <SspartButton
                tone='neutral'
                variant='outline'
                onClick={onRetry}
                icon='refresh'
            >
                Retry
            </SspartButton>
        </Box>
    );
}
