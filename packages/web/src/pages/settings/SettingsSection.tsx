import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import { COLOR } from '../../theme/colors.js';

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
                        <Typography
                            sx={{
                                fontSize: 20,
                                fontWeight: 700,
                                color: COLOR.text.primary,
                                lineHeight: 1.3,
                                letterSpacing: '-0.005em',
                            }}
                        >
                            {title}
                        </Typography>
                    )}
                    {rightAdornment}
                </Box>
            )}
            {subtitle && (
                <Typography
                    sx={{ fontSize: 13, color: COLOR.text.secondary, mb: 2.5, lineHeight: 1.5 }}
                >
                    {subtitle}
                </Typography>
            )}
            {children}
        </Box>
    );
}
