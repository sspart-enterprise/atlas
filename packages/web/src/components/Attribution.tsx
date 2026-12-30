// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import Box from '@mui/material/Box';
import { useSspartMode } from '@sspart/ui/theme';
import { COLOR } from '../theme/colors.js';

const LINK_SX = {
    display: 'inline-flex',
    alignItems: 'center',
    flexShrink: 0,
    typography: 'caption',
    color: COLOR.text.secondary,
    textDecoration: 'none',
    '&:hover': { color: COLOR.text.primary },
    '@media (pointer: coarse)': { minHeight: 44 },
} as const;

/**
 * "Built by SSPART", linked. Part of the attribution the licence asks to keep (NOTICE).
 *
 * The artwork is SSPART's own, unchanged: never redraw or recolour it. Its brand rules set the sizes: the full
 * logo is at least 120px wide, so tight places (`compact`) show the shark icon with the name beside it.
 */
export function Attribution({ compact = false, prefix = 'Built by' }: { compact?: boolean; prefix?: string | null }) {
    const { mode } = useSspartMode();
    const suffix = mode === 'dark' ? '-dark.svg' : '.svg';
    return (
        <Box
            component="a"
            href="https://sspart-enterprise.com"
            target="_blank"
            rel="noopener"
            sx={{ ...LINK_SX, gap: compact ? 1 : 2 }}
        >
            {compact ? (
                <>
                    <Box component="img" src={`/sspart-icon${suffix}`} alt="" sx={{ display: 'block', width: { xs: 28, sm: 36 }, height: 'auto', aspectRatio: '295.5 / 277.5' }} />
                    <Box component="span" sx={{ lineHeight: 1.25 }}>
                        {prefix}{' '}
                        <Box component="span" sx={{ display: 'block', typography: 'body2', lineHeight: 1.25, fontWeight: 700, color: COLOR.text.primary }}>
                            SSPART
                        </Box>
                    </Box>
                </>
            ) : (
                <>
                    {prefix}
                    <Box component="img" src={`/sspart${suffix}`} alt="SSPART" width={132} height={52} sx={{ display: 'block', objectFit: 'contain' }} />
                </>
            )}
        </Box>
    );
}
