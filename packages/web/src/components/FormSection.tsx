// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { type ReactNode } from 'react';
import Box from '@mui/material/Box';
import { COLOR } from '../theme/colors.js';
import { SspartText } from '@sspart/ui/layout';

interface FormSectionProps {
    label: string;
    children: ReactNode;
    mb?: number | string | undefined;
}

export function FormSection({ label, children, mb = 1.5 }: FormSectionProps) {
    return (
        <Box
            sx={{
                background: COLOR.bg.elevated,
                border: `1px solid ${COLOR.border.base}`,
                borderRadius: '12px',
                p: 1.5,
                mb,
            }}
        >
            <SspartText
                variant='caption2'
                tone='secondary'
                weight={600}
                as='p'
                sx={{
                    mb: 1
                }}>
                {label}
            </SspartText>
            {children}
        </Box>
    );
}

interface FormRowProps {
    label: string;
    children: ReactNode;
}

export function FormRow({ label, children }: FormRowProps) {
    return (
        <Box
            sx={{
                display: 'grid',
                gridTemplateColumns: { xs: '1fr', md: '120px 1fr' },
                alignItems: { xs: 'flex-start', md: 'center' },
                gap: { xs: 0.25, md: 1 },
                py: 0.75,
            }}
        >
            <SspartText variant='caption' tone='secondary' weight={500} as='p'>
                {label}
            </SspartText>
            <Box sx={{ minWidth: 0 }}>{children}</Box>
        </Box>
    );
}
