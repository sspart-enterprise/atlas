import { type ReactNode } from 'react';
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import { COLOR } from '../theme/colors.js';

interface EmptyStateProps {
    /** A node, or a Material Symbols name. */
    icon: ReactNode;
    title: string;
    description?: ReactNode | undefined;
    actions?: ReactNode | undefined;
    supplemental?: ReactNode | undefined;
    variant?: 'solid' | 'dashed' | undefined;
}

export function EmptyState({
    icon,
    title,
    description,
    actions,
    supplemental,
    variant = 'solid',
}: EmptyStateProps) {
    const border =
        variant === 'dashed'
            ? `1.5px dashed ${COLOR.border.base}`
            : `1px solid ${COLOR.border.base}`;
    return (
        <Box
            sx={{
                background: COLOR.bg.elevated,
                border,
                borderRadius: '16px',
                px: 3,
                py: 4,
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                textAlign: 'center',
                gap: 1.5,
            }}
        >
            <Box
                sx={{
                    width: 56,
                    height: 56,
                    borderRadius: '50%',
                    background: COLOR.neutral.bg,
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    color: COLOR.text.secondary,
                }}
            >
                {typeof icon === 'string' ? (
                    <Box component="span" className="material-symbols-rounded" aria-hidden="true" sx={{ fontSize: 28 }}>
                        {icon}
                    </Box>
                ) : (
                    icon
                )}
            </Box>
            <Box>
                <Typography
                    sx={{
                        fontSize: 18,
                        fontWeight: 600,
                        color: COLOR.text.primary,
                        mb: 0.5,
                    }}
                >
                    {title}
                </Typography>
                {description && (
                    <Typography
                        sx={{
                            fontSize: 13.5,
                            color: COLOR.text.secondary,
                            maxWidth: 480,
                            mx: 'auto',
                            lineHeight: 1.6,
                        }}
                    >
                        {description}
                    </Typography>
                )}
            </Box>
            {actions && (
                <Box sx={{ display: 'flex', gap: 0.75, flexWrap: 'wrap', justifyContent: 'center' }}>
                    {actions}
                </Box>
            )}
            {supplemental && <Box sx={{ width: '100%', maxWidth: 520 }}>{supplemental}</Box>}
        </Box>
    );
}
