import Box from '@mui/material/Box';
import Paper from '@mui/material/Paper';
import Typography from '@mui/material/Typography';
import { COLOR } from '../theme/colors.js';

interface IKpiTileProps {
    label: string;
    dotColor: string;
    value: React.ReactNode;
    caption: React.ReactNode;
    /** Optional plain-text version of `caption` for the title tooltip when
     *  the rendered caption is JSX (so the browser tooltip stays readable). */
    captionTitle?: string;
}

// Shared KPI tile used by the dashboard KPI strip and the project Overview
// tab. Label and caption are nowrap+ellipsis so the tile keeps a single-line
// silhouette regardless of column width.
export function KpiTile({ label, dotColor, value, caption, captionTitle }: IKpiTileProps) {
    return (
        <Paper
            elevation={0}
            sx={{
                bgcolor: 'background.paper',
                borderRadius: '8px',
                boxShadow: COLOR.shadow.xs,
                borderTop: `3px solid ${dotColor}`,
                p: { xs: 1.25, sm: 1.75, md: 2.5 },
            }}
        >
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.75, minWidth: 0 }}>
                <Box
                    sx={{
                        width: 8,
                        height: 8,
                        borderRadius: '9999px',
                        bgcolor: dotColor,
                        flexShrink: 0,
                    }}
                />
                <Typography
                    sx={{
                        fontSize: '0.8125rem',
                        color: COLOR.text.secondary,
                        whiteSpace: { xs: 'normal', md: 'nowrap' },
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        minWidth: 0,
                        display: '-webkit-box',
                        WebkitLineClamp: { xs: 2, md: 1 },
                        WebkitBoxOrient: 'vertical',
                        lineHeight: 1.25,
                    }}
                    title={label}
                >
                    {label}
                </Typography>
            </Box>
            <Typography
                sx={{
                    fontFamily: '"Inter", system-ui, sans-serif',
                    fontSize: { xs: 26, md: 32 },
                    fontWeight: 700,
                    color: COLOR.text.primary,
                    lineHeight: 1.1,
                    mt: { xs: 0.75, md: 1 },
                    textAlign: 'center',
                }}
            >
                {value}
            </Typography>
            <Typography
                sx={{
                    fontSize: '0.75rem',
                    color: COLOR.text.secondary,
                    mt: { xs: 0.75, md: 1.5 },
                    whiteSpace: { xs: 'normal', md: 'nowrap' },
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    textAlign: 'center',
                }}
                {...(captionTitle ? { title: captionTitle } : {})}
            >
                {caption}
            </Typography>
        </Paper>
    );
}
