// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import type { IssueType } from '@atlas/shared';
import Box from '@mui/material/Box';
import { Link as RouterLink } from 'react-router-dom';
import { COLOR } from '../../theme/colors.js';
import { formatCostUsd, formatTokenCount } from '../../utils/formatCost.js';
import { formatAbsolute } from '../../utils/time.js';
import { ChartEmpty, ChartTitle, CHART_COLORS, ITEM_TYPE_LABEL } from './_chrome.js';
import { agentRunPath } from '../../utils/itemPath.js';
import { SspartText, SspartCard } from '@sspart/ui/layout';

interface TopRun {
    run_id: string;
    agent_id: string;
    agent_name: string;
    issue_id: string | null;
    issue_type: string;
    total_cost_usd: number;
    input_tokens: number;
    output_tokens: number;
    cache_read_tokens: number;
    created_at: string;
}

export function TopRunsTable({
    topRuns,
    topRunsMaxCost,
}: {
    topRuns: TopRun[];
    topRunsMaxCost: number;
}) {
    const grid = '36px 1fr 120px 90px 90px 90px 110px';
    if (topRuns.length === 0) {
        return (
            <SspartCard>
                <ChartTitle
                    title="Top runs by cost"
                    sub="Top 10 completed runs in this window, by spend."
                />
                <ChartEmpty
                    label="No completed runs in this window"
                    sub="Top runs are picked from agents whose runs completed within this window."
                />
            </SspartCard>
        );
    }
    return (
        <SspartCard>
            <ChartTitle
                title="Top runs by cost"
                sub={`Top ${topRuns.length} run${topRuns.length === 1 ? '' : 's'} by spend in this window · click an agent to open the run.`}
            />
            <Box sx={{ overflowX: 'auto' }}>
                <Box sx={{ minWidth: 700 }}>
                    <Box
                        sx={{
                            display: 'grid',
                            gridTemplateColumns: grid,
                            gap: 1,
                            pb: 0.75,
                            mb: 0.5,
                            borderBottom: `1px solid ${COLOR.border.base}`,
                        }}
                    >
                        {['#', 'Agent / Item', 'Cost', 'Input', 'Output', 'Cached', 'Time'].map(
                            (h) => (
                                <SspartText key={h} variant='caption2' tone='secondary' weight={600} mono as='p'>
                                    {h}
                                </SspartText>
                            )
                        )}
                    </Box>
                    {topRuns.map((run, idx) => {
                        const intensity =
                            topRunsMaxCost > 0 ? run.total_cost_usd / topRunsMaxCost : 0;
                        const rank = idx + 1;
                        const isPodium = rank <= 3;
                        return (
                            <Box
                                key={run.run_id}
                                sx={{
                                    position: 'relative',
                                    display: 'grid',
                                    gridTemplateColumns: grid,
                                    gap: 1,
                                    py: 0.75,
                                    borderBottom: `1px solid ${COLOR.border.base}`,
                                    '&:last-of-type': { borderBottom: 'none' },
                                    '&::before': {
                                        content: '""',
                                        position: 'absolute',
                                        left: 0,
                                        right: 0,
                                        bottom: 0,
                                        height: 2,
                                        background: `linear-gradient(90deg, ${CHART_COLORS.cost} 0%, ${CHART_COLORS.output} 100%)`,
                                        transform: `scaleX(${intensity})`,
                                        transformOrigin: 'left center',
                                        opacity: 0.18,
                                        transition: 'opacity 200ms ease',
                                    },
                                    '&:hover': {
                                        background: COLOR.neutral.bg,
                                        '&::before': { opacity: 0.5 },
                                    },
                                    transition: 'background 120ms ease',
                                }}
                            >
                                <SspartText
                                    variant='caption'
                                    weight={700}
                                    mono
                                    as='p'
                                    sx={{
                                        color: isPodium ? CHART_COLORS.cost : COLOR.text.secondary
                                    }}>
                                    {String(rank).padStart(2, '0')}
                                </SspartText>
                                <Box sx={{ minWidth: 0 }}>
                                    <SspartText variant='body3' weight={600} truncate>
                                        <RouterLink to={agentRunPath(run.agent_id, run.run_id)}>{run.agent_name}</RouterLink>
                                    </SspartText>
                                    {run.issue_id && (
                                        <SspartText
                                            variant='caption2'
                                            tone='secondary'
                                            mono
                                            as='p'
                                            sx={{
                                                mt: 0.125
                                            }}>
                                            {ITEM_TYPE_LABEL[run.issue_type as IssueType] ??
                                                run.issue_type}{' '}
                                            · {run.issue_id}
                                        </SspartText>
                                    )}
                                </Box>
                                <SspartText variant='body3' weight={700} mono>
                                    {formatCostUsd(run.total_cost_usd)}
                                </SspartText>
                                <SspartText variant='caption' tone='secondary' mono as='p'>
                                    {formatTokenCount(run.input_tokens)}
                                </SspartText>
                                <SspartText variant='caption' tone='secondary' mono as='p'>
                                    {formatTokenCount(run.output_tokens)}
                                </SspartText>
                                <SspartText variant='caption' tone='secondary' mono as='p'>
                                    {formatTokenCount(run.cache_read_tokens)}
                                </SspartText>
                                <SspartText variant='caption2' tone='secondary' mono as='p'>
                                    {formatAbsolute(run.created_at)}
                                </SspartText>
                            </Box>
                        );
                    })}
                </Box>
            </Box>
        </SspartCard>
    );
}

export default TopRunsTable;
