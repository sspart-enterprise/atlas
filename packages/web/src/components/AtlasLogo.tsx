// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import Box from '@mui/material/Box';
import type { SxProps, Theme } from '@mui/material/styles';

interface AtlasLogoProps {
    /** Pixel size — applied to both width and height. Use this for square renders. */
    size?: number;
    /** Optional sx overrides — merged on top of `width`/`height`/`objectFit`. */
    sx?: SxProps<Theme>;
    /** Alt text override; defaults to "Atlas". */
    alt?: string;
}

/** The Atlas mark in colour. One file: its colours read on light and on dark. */
export function AtlasLogo({ size = 32, sx, alt = 'Atlas' }: AtlasLogoProps) {
    return (
        <Box
            component="img"
            src="/atlas.svg"
            alt={alt}
            sx={{ width: size, height: size, objectFit: 'contain', ...sx }}
        />
    );
}
