import Box from '@mui/material/Box';
import { SspartText, SspartCard } from '@sspart/ui/layout';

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
        <SspartCard
            sx={{
                borderTop: `3px solid ${dotColor}`
            }}
            padding={3}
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
                <SspartText
                    variant='body3'
                    tone='secondary'
                    sx={{
                        whiteSpace: { xs: 'normal', md: 'nowrap' },
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        minWidth: 0,
                        display: '-webkit-box',
                        WebkitLineClamp: { xs: 2, md: 1 },
                        WebkitBoxOrient: 'vertical'
                    }}
                    title={label}>
                    {label}
                </SspartText>
            </Box>
            <SspartText
                weight={700}
                align='center'
                sx={{
                    fontSize: { xs: 26, md: 32 },
                    lineHeight: 1.1,
                    mt: { xs: 0.75, md: 1 }
                }}>
                {value}
            </SspartText>
            <SspartText
                variant='caption'
                tone='secondary'
                align='center'
                as='p'
                sx={{
                    mt: { xs: 0.75, md: 1.5 },
                    whiteSpace: { xs: 'normal', md: 'nowrap' },
                    overflow: 'hidden',
                    textOverflow: 'ellipsis'
                }}
                {...(captionTitle ? { title: captionTitle } : {})}>
                {caption}
            </SspartText>
        </SspartCard>
    );
}
