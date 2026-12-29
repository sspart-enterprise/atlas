// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { memo } from 'react';
import Box from '@mui/material/Box';
import type { IAgent } from '@atlas/shared';
import { COLOR } from '../../theme/colors.js';
import { InfoPanel, InfoRow } from '../../components/InfoPanel.js';
import type { AgentRuntimeStats } from './agentViewModel.js';
import { formatCostUsd, formatTokenCount } from '../../utils/formatCost.js';
import { SspartIcon } from '@sspart/ui/icon';

import { SspartText, SspartPressable } from '@sspart/ui/layout';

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
            <SspartText
                variant='caption'
                weight={500}
                mono
                as='p'
                sx={{
                    transition: 'color 120ms ease'
                }}
                className="accent-edit-affordance">
                {agent.accent_color.toUpperCase()}
            </SspartText>
        </>
    );
    return (
        <Box>
            <InfoPanel label="Identity" mb={1.25}>
                <InfoRow label="Role">
                    <Box sx={{ minWidth: 0, maxWidth: '100%' }}>
                        <SspartText variant='caption' weight={600} truncate as='p' title={agent.name}>
                            {agent.name}
                        </SspartText>
                        {agent.designation && (
                            <SspartText
                                variant='caption2'
                                tone='secondary'
                                truncate
                                as='p'
                                title={agent.designation}>
                                {agent.designation}
                            </SspartText>
                        )}
                    </Box>
                </InfoRow>
                <InfoRow label="Color">
                    {onEditColor ? (
                        <SspartPressable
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
                        </SspartPressable>
                    ) : (
                        <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.375 }}>
                            {swatch}
                        </Box>
                    )}
                </InfoRow>
                {onReplaceGlyph && (
                    <InfoRow label="Glyph">
                        <SspartPressable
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
                            <SspartIcon name='refresh' size={14} />
                            <Box component="span" className="icon-link-text">
                                Replace…
                            </Box>
                        </SspartPressable>
                    </InfoRow>
                )}
            </InfoPanel>

            <InfoPanel
                label={`Telemetry · ${new Date().toLocaleString('default', { month: 'short' })}`}
            >
                <InfoRow label="Total runs">
                    <SspartText variant='caption' weight={500} mono as='p'>
                        {stats.totalRunsThisMonth}
                    </SspartText>
                </InfoRow>
                {stats.totalCostThisMonthUsd != null && (
                    <InfoRow label="AI Cost">
                        <SspartText variant='caption' weight={500} mono as='p'>
                            {formatCostUsd(stats.totalCostThisMonthUsd)}
                        </SspartText>
                    </InfoRow>
                )}
                {stats.totalInputTokens != null && (
                    <InfoRow label="Input tok.">
                        <SspartText variant='caption' mono as='p'>
                            {formatTokenCount(stats.totalInputTokens)}
                        </SspartText>
                    </InfoRow>
                )}
                {stats.totalOutputTokens != null && (
                    <InfoRow label="Output tok.">
                        <SspartText variant='caption' mono as='p'>
                            {formatTokenCount(stats.totalOutputTokens)}
                        </SspartText>
                    </InfoRow>
                )}
                {stats.totalCacheReadTokens != null && (
                    <InfoRow label="Cached tok.">
                        <SspartText variant='caption' mono as='p'>
                            {formatTokenCount(stats.totalCacheReadTokens)}
                        </SspartText>
                    </InfoRow>
                )}
            </InfoPanel>
        </Box>
    );
});
