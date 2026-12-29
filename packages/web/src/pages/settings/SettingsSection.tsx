// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import Box from '@mui/material/Box';
import { COLOR } from '../../theme/colors.js';
import { SspartText } from '@sspart/ui/layout';

interface Props {
    title?: string;
    subtitle?: React.ReactNode;
    rightAdornment?: React.ReactNode;
    children: React.ReactNode;
    sx?: object;
}

export function SettingsSection({ title, subtitle, rightAdornment, children, sx }: Props) {
    return (
        <Box
            sx={{
                background: COLOR.bg.elevated,
                border: `1px solid ${COLOR.border.base}`,
                borderRadius: '12px',
                p: 2.5,
                mb: 2,
                ...sx,
            }}
        >
            {(title || rightAdornment) && (
                <Box
                    sx={{
                        display: 'flex',
                        alignItems: 'flex-start',
                        justifyContent: 'space-between',
                        gap: 1.5,
                        mb: subtitle ? 0.5 : 2,
                    }}
                >
                    {title && (
                        <SspartText variant='h4' weight={700} as='p'>
                            {title}
                        </SspartText>
                    )}
                    {rightAdornment}
                </Box>
            )}
            {subtitle && (
                <SspartText
                    variant='body3'
                    tone='secondary'
                    sx={{
                        mb: 2.5
                    }}>
                    {subtitle}
                </SspartText>
            )}
            {children}
        </Box>
    );
}
