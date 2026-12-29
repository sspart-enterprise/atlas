// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import Box from '@mui/material/Box';
import { COLOR } from '../theme/colors.js';
import { AtlasLogo } from './AtlasLogo.js';
import { SspartSpinner } from '@sspart/ui/loading';

// Loading-fallback rule: show the Atlas logo with a spinner. No
// extra wordmark text here — the Atlas mark is the only branding.
export function BrandedFallback() {
    return (
        <Box
            data-testid="route-fallback"
            sx={{
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 1.5,
                width: '100%',
                height: '100%',
                minHeight: 240,
                color: COLOR.text.secondary,
            }}
        >
            <AtlasLogo size={56} sx={{ opacity: 0.92 }} />
            <SspartSpinner size='small' inline />
        </Box>
    );
}
