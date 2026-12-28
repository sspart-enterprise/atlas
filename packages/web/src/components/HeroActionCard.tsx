import { type ReactNode } from 'react';
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import Button from '@mui/material/Button';
import { COLOR } from '../theme/colors.js';

interface HeroActionCardProps {
    icon: ReactNode;
    title: string;
    description: ReactNode;
    cta: { label: string; icon?: ReactNode; onClick: () => void };
}

// Shared "icon + title + description + button" inline card used as a
// HeroEmptyState `primaryAction`. Consolidates the identical wrapper Box and
// Typography pair that Dashboard/Projects empty states each re-implemented.
export function HeroActionCard({ icon, title, description, cta }: HeroActionCardProps) {
    return (
        <Box
            sx={{
                p: 2.5,
                border: `1px solid ${COLOR.border.base}`,
                borderRadius: '12px',
                display: 'flex',
                alignItems: 'center',
                gap: 2,
                textAlign: 'left',
                bgcolor: COLOR.bg.elevated,
            }}
        >
            <Box
                sx={{
                    width: 36,
                    height: 36,
                    borderRadius: '10px',
                    bgcolor: COLOR.neutral.bg,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    flexShrink: 0,
                }}
            >
                {icon}
            </Box>
            <Box sx={{ flex: 1, minWidth: 0 }}>
                <Typography
                    sx={{
                        fontSize: 14,
                        fontWeight: 600,
                        color: COLOR.text.primary,
                        mb: 0.25,
                    }}
                >
                    {title}
                </Typography>
                <Typography sx={{ fontSize: 13, color: COLOR.text.secondary }}>
                    {description}
                </Typography>
            </Box>
            <Button
                variant="contained"
                color="success"
                startIcon={cta.icon}
                onClick={cta.onClick}
                sx={{ textTransform: 'none', fontWeight: 600 }}
            >
                {cta.label}
            </Button>
        </Box>
    );
}
