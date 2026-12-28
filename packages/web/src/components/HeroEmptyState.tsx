import { type ReactNode } from 'react';
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import { COLOR } from '../theme/colors.js';

interface HeroEmptyStateProps {
    icon: ReactNode;
    title: string;
    description?: ReactNode | undefined;
    primaryAction?: ReactNode | undefined;
    supplemental?: ReactNode | undefined;
    // A page whose only content is this state (Not found, an empty Dashboard) needs it as its h1.
    titleComponent?: 'h1' | 'h2';
}

export function HeroEmptyState({
    icon,
    title,
    description,
    primaryAction,
    supplemental,
    titleComponent = 'h2',
}: HeroEmptyStateProps) {
    return (
        <Box
            sx={{
                maxWidth: 720,
                mx: 'auto',
                mt: 8,
                pb: 8,
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                textAlign: 'center',
                gap: 2,
                px: 2,
            }}
        >
            <Box
                sx={{
                    width: 56,
                    height: 56,
                    borderRadius: '14px',
                    bgcolor: COLOR.neutral.bg,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                }}
            >
                {icon}
            </Box>

            <Typography
                variant='h4'
                component={titleComponent}
                sx={{
                    fontSize: 28,
                    fontWeight: 700,
                    color: COLOR.text.primary,
                    letterSpacing: '-0.01em',
                }}
            >
                {title}
            </Typography>

            {description && (
                <Typography
                    sx={{
                        fontSize: 14,
                        lineHeight: 1.6,
                        color: COLOR.text.secondary,
                        maxWidth: 540,
                    }}
                >
                    {description}
                </Typography>
            )}

            {primaryAction && <Box sx={{ width: '100%' }}>{primaryAction}</Box>}

            {supplemental && <Box sx={{ width: '100%' }}>{supplemental}</Box>}
        </Box>
    );
}
