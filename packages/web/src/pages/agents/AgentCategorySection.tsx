import type { ReactNode } from 'react';
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import { COLOR } from '../../theme/colors.js';

interface Props {
    label: string;
    count: number;
    children: ReactNode;
}

export function AgentCategorySection({ label, count, children }: Props) {
    return (
        <Box sx={{ mb: 3 }}>
            <Box sx={{ display: 'flex', alignItems: 'baseline', gap: 0.75, mb: 1.5 }}>
                <Typography
                    sx={{
                        fontSize: 11,
                        fontWeight: 600,
                        color: COLOR.text.secondary
                    }}
                >
                    {label}
                </Typography>
                <Typography sx={{ fontSize: 11.5, color: COLOR.text.secondary }}>
                    {count}
                </Typography>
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
