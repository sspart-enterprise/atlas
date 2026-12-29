// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import type { ReactNode } from 'react';
import Box from '@mui/material/Box';
import { SspartText } from '@sspart/ui/layout';

interface Props {
    label: string;
    count: number;
    children: ReactNode;
}

export function AgentCategorySection({ label, count, children }: Props) {
    return (
        <Box sx={{ mb: 3 }}>
            <Box sx={{ display: 'flex', alignItems: 'baseline', gap: 0.75, mb: 1.5 }}>
                <SspartText variant='caption2' tone='secondary' weight={600} as='p'>
                    {label}
                </SspartText>
                <SspartText variant='caption2' tone='secondary' as='p'>
                    {count}
                </SspartText>
            </Box>
            <Box
                sx={{
                    display: 'grid',
                    gridTemplateColumns: {
                        xs: '1fr',
                        sm: 'repeat(2, minmax(0, 1fr))',
                        md: 'repeat(3, minmax(0, 1fr))',
                        xl: 'repeat(4, minmax(0, 1fr))',
                    },
                    gap: 1.5,
                }}
            >
                {children}
            </Box>
        </Box>
    );
}
