import { type ReactNode } from 'react';
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import { COLOR } from '../theme/colors.js';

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
            <Typography
                sx={{
                    fontSize: 11,
                    fontWeight: 600,
                    color: COLOR.text.secondary,
                    mb: 1
                }}
            >
                {label}
            </Typography>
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
            <Typography sx={{ fontSize: 12.5, color: COLOR.text.secondary, fontWeight: 500 }}>
                {label}
            </Typography>
            <Box>{children}</Box>
        </Box>
    );
}
