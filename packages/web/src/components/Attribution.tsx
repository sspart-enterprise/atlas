// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import Box from '@mui/material/Box';
import { useSspartMode } from '@sspart/ui/theme';
import { COLOR } from '../theme/colors.js';

/** "Made with love in India", with the two nouns as icons. Drawn, because Windows has no flag emoji. */
function MadeInIndia() {
    return (
        <Box sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.625, typography: 'caption', color: COLOR.text.secondary }}>
            <span>Made with</span>
            <svg role="img" aria-label="love" viewBox="0 0 24 24" width={14} height={14}>
                <path fill="#e11d48" d="M12 21S2.5 14.6 2.5 8.4A5.2 5.2 0 0 1 12 5.5a5.2 5.2 0 0 1 9.5 2.9C21.5 14.6 12 21 12 21Z" />
            </svg>
            <span>in</span>
            {/* The Indian flag, 3:2, with the 24-spoke Ashoka Chakra. The edge keeps its white band visible on white. */}
            <Box component="svg" role="img" aria-label="India" viewBox="0 0 90 60" width={21} height={14} sx={{ outline: `1px solid ${COLOR.border.base}`, borderRadius: '1px' }}>
                <path fill="#ff9933" d="M0 0h90v20H0z" />
                <path fill="#fff" d="M0 20h90v20H0z" />
                <path fill="#138808" d="M0 40h90v20H0z" />
                <g fill="none" stroke="#000080">
                    <circle cx={45} cy={30} r={8.5} strokeWidth={1.5} />
                    {Array.from({ length: 12 }, (_, i) => (
                        <path key={i} strokeWidth={0.5} d="M45 21.5v17" transform={`rotate(${i * 15} 45 30)`} />
                    ))}
                </g>
            </Box>
        </Box>
    );
}

/**
 * "from", the linked SSPART logo, "Made with love in India": under the sign-in card and at the end of Help & About.
 * This is the attribution the licence asks to keep (NOTICE).
 *
 * The artwork is SSPART's own, unchanged: never redraw or recolour it, and keep it at least 120px wide (brand rules).
 */
export function Signature() {
    const { mode } = useSspartMode();
    return (
        <Box sx={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 1 }}>
            <Box
                component="a"
                href="https://sspart-enterprise.com"
                target="_blank"
                rel="noopener"
                sx={{
                    display: 'inline-flex',
                    flexDirection: 'column',
                    alignItems: 'center',
                    gap: 0.25,
                    typography: 'caption',
                    lineHeight: 1.2,
                    color: COLOR.text.secondary,
                    textDecoration: 'none',
                    '&:hover': { color: COLOR.text.primary },
                }}
            >
                <span>from </span>
                <Box
                    component="img"
                    src={mode === 'dark' ? '/sspart-dark.svg' : '/sspart.svg'}
                    alt="SSPART"
                    width={132}
                    height={52}
                    sx={{ display: 'block', objectFit: 'contain' }}
                />
            </Box>
            <MadeInIndia />
        </Box>
    );
}
