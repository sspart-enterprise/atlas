import type { ReactNode } from 'react';
import Box from '@mui/material/Box';
import Paper from '@mui/material/Paper';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import { ATLAS_PALETTE } from '../theme/tokens.js';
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
                background: ATLAS_PALETTE.pageBg,
                px: 2,
                py: 4,
            }}
        >
            <Paper variant="outlined" sx={{ width: '100%', maxWidth: width, p: { xs: 3, sm: 4 } }}>
                <Stack spacing={1} sx={{ mb: 3 }}>
                    <AtlasLogo size={32} />
                    <Typography variant="h2" component="h1">
                        {title}
                    </Typography>
                    {subtitle && (
                        <Typography
                            variant="body2"
                            sx={{
                                color: 'text.secondary',
                            }}
                        >
                            {subtitle}
                        </Typography>
                    )}
                </Stack>
                {children}
            </Paper>
        </Box>
    );
}
