// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import Box from '@mui/material/Box';
import { COLOR } from '../theme/colors.js';
import { SspartIcon } from '@sspart/ui/icon';
import { SspartTooltip } from '@sspart/ui/tooltip';

import { SspartText } from '@sspart/ui/layout';

interface Props {
    size?: 'sm' | 'md';
    trial?: boolean;
}

export function SimulatedBadge({ size = 'md', trial = false }: Props) {
    const isSmall = size === 'sm';
    const tip = trial
        ? 'This is a trial stack. Agent output is simulated, nothing is pushed anywhere, and it only listens on this machine. For a real install see docs/guide/install.md.'
        : "This output came from simulated mode. Set ATLAS_AI_ENABLED=true in the repo's root .env (or .env.prod for `pnpm run prod`) and restart the API to use the real CLI.";
    return (
        <SspartTooltip title={tip} placement="top">
            <Box
                role="img"
                aria-label={trial ? 'Trial mode' : 'Simulated mode'}
                sx={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 0.25,
                    px: isSmall ? 0.375 : 0.625,
                    py: isSmall ? 0.125 : 0.25,
                    borderRadius: '9999px',
                    bgcolor: 'rgba(243, 182, 90, 0.12)',
                    border: '1px solid rgba(243, 182, 90, 0.4)',

                    // Light mode: a darker amber — the palette orange is 4.1:1
                    // on this tint, under WCAG AA's 4.5:1 for small text.
                    color: (t) => (t.palette.mode === 'dark' ? COLOR.warning.fg : '#7F4F14'),

                    fontSize: isSmall ? 10 : 11,
                    fontWeight: 600,
                    lineHeight: 1,
                    cursor: 'help',
                    whiteSpace: 'nowrap'
                }}
            >
                <SspartIcon name='flask' size={isSmall ? 12 : 14} />
                <SspartText
                    weight={600}
                    as='span'
                    sx={{
                        fontSize: isSmall ? 10 : 11,
                        color: 'inherit'
                    }}>
                    {trial ? 'Trial' : 'Simulated'}
                </SspartText>
            </Box>
        </SspartTooltip>
    );
}
