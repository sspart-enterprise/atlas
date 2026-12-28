import type { ReactNode } from 'react';
import Box from '@mui/material/Box';
import Paper from '@mui/material/Paper';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import { COLOR } from '../theme/colors.js';
import { AtlasLogo } from './AtlasLogo.js';

/** The centred card /login and /setup render in, outside the app shell. */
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
                alignItems: 'center',
                justifyContent: 'center',
                background: COLOR.bg.surface,
                px: 1,
                py: 2,
            }}
        >
            <Paper variant="outlined" sx={{ width: '100%', maxWidth: width, p: { xs: 1.5, sm: 2 } }}>
                <Stack spacing={0.5} sx={{ mb: 1.5 }}>
                    <AtlasLogo size={32} />
                    <Typography variant='h4' component="h1">
                        {title}
                    </Typography>
                    {subtitle && (
                        <Typography
                            variant='caption'
                            sx={{
                                color: 'text.secondary',
                            }}
                            component='p'>
                            {subtitle}
                        </Typography>
                    )}
                </Stack>
                {children}
            </Paper>
        </Box>
    );
}
