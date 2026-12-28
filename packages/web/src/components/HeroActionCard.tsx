import { type ReactNode } from 'react';
import Box from '@mui/material/Box';
import { COLOR } from '../theme/colors.js';
import type { SspartIconSlot } from '@sspart/ui/icon';
import { SspartButton } from '@sspart/ui/button';
import { SspartText } from '@sspart/ui/layout';

interface HeroActionCardProps {
    icon: ReactNode;
    title: string;
    description: ReactNode;
    cta: { label: string; icon?: SspartIconSlot; onClick: () => void };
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
                <SspartText
                    weight={600}
                    sx={{
                        mb: 0.25
                    }}>
                    {title}
                </SspartText>
                <SspartText variant='body3' tone='secondary'>
                    {description}
                </SspartText>
            </Box>
            <SspartButton {...(cta.icon ? { icon: cta.icon } : {})} onClick={cta.onClick}>
                {cta.label}
            </SspartButton>
        </Box>
    );
}
