// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import Box from '@mui/material/Box';
import { useSspartMode } from '@sspart/ui/theme';
import { COLOR } from '../theme/colors.js';

const RATIO = 689.25 / 277.5;

/** "by SSPART", linked. Part of the attribution the licence asks to keep (NOTICE). */
export function Attribution({ prefix = 'by', height = 26 }: { prefix?: string | null; height?: number }) {
    const { mode } = useSspartMode();
    return (
        <Box
            component="a"
            href="https://sspart-enterprise.com"
            target="_blank"
            rel="noopener"
            sx={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 0.75,
                flexShrink: 0,
                typography: 'caption',
                color: COLOR.text.secondary,
                textDecoration: 'none',
                '&:hover': { color: COLOR.text.primary },
                '@media (pointer: coarse)': { minHeight: 44 },
            }}
        >
            {prefix}
            {/* The full-colour shark, drawn for each background. @sspart/ui has only an all-white one for dark. */}
            <Box
                component="img"
                src={mode === 'dark' ? '/sspart-dark.svg' : '/sspart.svg'}
                alt="SSPART"
                width={Math.round(height * RATIO)}
                height={height}
                sx={{ display: 'block' }}
            />
        </Box>
    );
}
