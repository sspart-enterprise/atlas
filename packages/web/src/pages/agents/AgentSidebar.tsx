import { memo } from 'react';
import Box from '@mui/material/Box';
import ButtonBase from '@mui/material/ButtonBase';
import Typography from '@mui/material/Typography';
import type { IAgent } from '@atlas/shared';
import { COLOR } from '../../theme/colors.js';
import { font } from '@sspart/core/tokens';
import { InfoPanel, InfoRow } from '../../components/InfoPanel.js';
import type { AgentRuntimeStats } from './agentViewModel.js';
import { formatCostUsd, formatTokenCount } from '../../utils/formatCost.js';

interface Props {
    agent: IAgent;
    stats: AgentRuntimeStats;
    /** Absent for members (PATCH /api/agents/:id is org_admin): the row is hidden. */
    onReplaceGlyph?: (() => void) | undefined;
    /** Absent for members: the color shows read-only. */
    onEditColor?: (() => void) | undefined;
}

export const AgentSidebar = memo(function AgentSidebar({
    agent,
    stats,
    onReplaceGlyph,
    onEditColor,
}: Props) {
    const swatch = (
        <>
            <Box
                sx={{
                    width: 12,
                    height: 12,
                    borderRadius: '3px',
                    background: agent.accent_color,
                    border: `1px solid ${COLOR.border.base}`,
                }}
            />
            <Typography
                className="accent-edit-affordance"
                sx={{
                    fontSize: 12,
                    fontFamily: font.mono,
                    fontWeight: 500,
                    color: COLOR.text.primary,
                    transition: 'color 120ms ease',
                }}
            >
                {agent.accent_color.toUpperCase()}
            </Typography>
        </>
    );
    return (
        <Box>
            <InfoPanel label="Identity" mb={1.25}>
                <InfoRow label="Role">
                    <Box sx={{ minWidth: 0, maxWidth: '100%' }}>
                        <Typography
                            title={agent.name}
                            sx={{
                                fontSize: 12.5,
                                fontWeight: 600,
                                color: COLOR.text.primary,
                                whiteSpace: 'nowrap',
                                overflow: 'hidden',
                                textOverflow: 'ellipsis',
                            }}
                        >
                            {agent.name}
                        </Typography>
                        {agent.designation && (
                            <Typography
                                title={agent.designation}
                                sx={{
                                    fontSize: 11,
                                    color: COLOR.text.secondary,
                                    whiteSpace: 'nowrap',
                                    overflow: 'hidden',
                                    textOverflow: 'ellipsis',
                                }}
                            >
                                {agent.designation}
                            </Typography>
                        )}
                    </Box>
                </InfoRow>
                <InfoRow label="Color">
                    {onEditColor ? (
                        <ButtonBase
                            onClick={onEditColor}
                            aria-label="Edit accent color"
                            sx={{
                                display: 'flex',
                                alignItems: 'center',
                                gap: 0.375,
                                '&:hover .accent-edit-affordance': {
                                    color: COLOR.brand.fg,
                                },
                            }}
                        >
                            {swatch}
                        </ButtonBase>
                    ) : (
                        <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.375 }}>
                            {swatch}
                        </Box>
                    )}
                </InfoRow>
                {onReplaceGlyph && (
                    <InfoRow label="Glyph">
                        <ButtonBase
                            onClick={onReplaceGlyph}
                            aria-label="Replace glyph"
                            sx={{
                                display: 'flex',
                                alignItems: 'center',
                                gap: 0.25,
                                color: COLOR.brand.fg,
                                cursor: 'pointer',
                                fontFamily: 'inherit',
                                fontSize: 12,
                                fontWeight: 500,
                                '&:hover .icon-link-text': {
                                    textDecoration: 'underline',
                                },
                            }}
                        >
                            <Box
                                component="span"
                                className="material-symbols-rounded"
                                aria-hidden="true"
                                sx={{ fontSize: 14 }}
                            >
                                change_circle
                            </Box>
                            <Box component="span" className="icon-link-text">
                                Replace…
                            </Box>
                        </ButtonBase>
                    </InfoRow>
                )}
            </InfoPanel>

            <InfoPanel
                label={`Telemetry · ${new Date().toLocaleString('default', { month: 'short' })}`}
            >
                <InfoRow label="Total runs">
                    <Typography
                        sx={{
                            fontSize: 12,
                            fontFamily: font.mono,
                            fontWeight: 500,
                            color: COLOR.text.primary,
                        }}
                    >
                        {stats.totalRunsThisMonth}
                    </Typography>
                </InfoRow>
                {stats.totalCostThisMonthUsd != null && (
                    <InfoRow label="AI Cost">
                        <Typography
                            sx={{
                                fontSize: 12,
                                fontFamily: font.mono,
                                fontWeight: 500,
                                color: COLOR.text.primary,
                            }}
                        >
                            {formatCostUsd(stats.totalCostThisMonthUsd)}
                        </Typography>
                    </InfoRow>
                )}
                {stats.totalInputTokens != null && (
                    <InfoRow label="Input tok.">
                        <Typography
                            sx={{
                                fontSize: 12,
                                fontFamily: font.mono,
                                color: COLOR.text.primary,
                            }}
                        >
                            {formatTokenCount(stats.totalInputTokens)}
                        </Typography>
                    </InfoRow>
                )}
                {stats.totalOutputTokens != null && (
                    <InfoRow label="Output tok.">
                        <Typography
                            sx={{
                                fontSize: 12,
                                fontFamily: font.mono,
                                color: COLOR.text.primary,
                            }}
                        >
                            {formatTokenCount(stats.totalOutputTokens)}
                        </Typography>
                    </InfoRow>
                )}
                {stats.totalCacheReadTokens != null && (
                    <InfoRow label="Cached tok.">
                        <Typography
                            sx={{
                                fontSize: 12,
                                fontFamily: font.mono,
                                color: COLOR.text.primary,
                            }}
                        >
                            {formatTokenCount(stats.totalCacheReadTokens)}
                        </Typography>
                    </InfoRow>
                )}
            </InfoPanel>
        </Box>
    );
});
