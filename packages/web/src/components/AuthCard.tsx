// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import type { ReactNode } from 'react';
import Box from '@mui/material/Box';
import { COLOR } from '../theme/colors.js';
import { AtlasLogo } from './AtlasLogo.js';
import { Attribution } from './Attribution.js';
import { LegalNotice } from './LegalNotice.js';
import { SspartText, SspartStack, SspartCard } from '@sspart/ui/layout';

/** The centred card for the pages outside the app shell: /login, /setup and a forced password change. */
export function AuthCard({
    title,
    subtitle,
    width = 420,
    children,
}: {
    title: string;
    subtitle?: string;
    width?: number;
    children: ReactNode;
}) {
    return (
        <Box
            component="main"
            sx={{
                minHeight: '100vh',
                display: 'flex',
                flexDirection: 'column',
                gap: 1,
                alignItems: 'center',
                justifyContent: 'center',
                background: COLOR.bg.surface,
                px: 1,
                py: 2,
            }}
        >
            <SspartCard
                sx={{
                    width: '100%',
                    maxWidth: width
                }}>
                <SspartStack spacing={0.5} sx={{ mb: 1.5 }}>
                    <AtlasLogo size={40} />
                    <SspartText variant='h4' as='h1'>
                        {title}
                    </SspartText>
                    {subtitle && (
                        <SspartText
                            variant='caption'
                            tone='secondary'
                            as='p'>
                            {subtitle}
                        </SspartText>
                    )}
                </SspartStack>
                {children}
            </SspartCard>
            <Attribution prefix='Atlas, by' height={32} />
            <Box sx={{ maxWidth: width }}>
                <LegalNotice align='center' />
            </Box>
        </Box>
    );
}
