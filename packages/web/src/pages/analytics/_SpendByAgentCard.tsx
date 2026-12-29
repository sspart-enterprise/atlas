// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { useMemo } from 'react';
import Box from '@mui/material/Box';
import { SspartChart } from '@sspart/ui/chart';
import { LABEL_COLORS, type LabelColorKey } from '../../theme/tokens.js';
import { formatCostUsd } from '../../utils/formatCost.js';
import { useSspartMode } from '@sspart/ui/theme';
import { ChartEmpty, ChartTitle, CHART_COLORS } from './_chrome.js';
import { SspartText, SspartCard } from '@sspart/ui/layout';

interface AgentRow {
    agent_id: string;
    agent_name: string;
    total_cost_usd: number;
    run_count: number;
}

interface Props {
    byAgent: AgentRow[];
    totalAgentCost: number;
}

// Chart series ramp keys — resolved per-mode below. Mirrors the ladder
// used in Analytics.tsx so the donut keeps its mode-aware palette after
// being lifted out of the page file.
const CHART_RAMP_KEYS = [
    'emerald',
    'sky',
    'rose',
    'amber',
    'indigo',
    'violet',
    'teal',
    'yellow',
] as const;

export function SpendByAgentCard({ byAgent, totalAgentCost }: Props) {
    const { mode } = useSspartMode();
    const AGENT_RING = useMemo(
        () =>
            (CHART_RAMP_KEYS as readonly LabelColorKey[]).map(
                (key) => LABEL_COLORS[key][mode].border
            ),
        [mode]
    );

    if (byAgent.length === 0) {
        return (
            <SspartCard>
                <ChartTitle
                    title="Cost share of the active fleet"
                    sub="Distribution of agent spend across the fleet in this window."
                />
                <ChartEmpty
                    label="No agent spend in this window"
                    sub="Each completed run is attributed back to its agent — the donut fills in as soon as one lands."
                />
            </SspartCard>
        );
    }

    return (
        <SspartCard>
            <ChartTitle
                title="Cost share of the active fleet"
                sub={`${byAgent.length} agent${byAgent.length === 1 ? '' : 's'} ran in this window · ${formatCostUsd(totalAgentCost)} attributed.`}
            />
            <Box
                sx={{
                    display: 'flex',
                    flexDirection: { xs: 'column', sm: 'row' },
                    alignItems: { xs: 'stretch', sm: 'center' },
                    gap: 1.5,
                }}
            >
                <Box
                    sx={{
                        position: 'relative',
                        width: 240,
                        height: 200,
                        flexShrink: 0,
                        alignSelf: { xs: 'center', sm: 'auto' },
                    }}
                >
                    <SspartChart
                        kind="donut"
                        label="Cost share by agent"
                        labels={byAgent.slice(0, 8).map((a) => a.agent_name)}
                        series={[{ label: 'Cost', data: byAgent.slice(0, 8).map((a) => a.total_cost_usd), colors: AGENT_RING }]}
                        legend={false}
                        format={formatCostUsd}
                        height={200}
                    />
                    <Box
                        sx={{
                            position: 'absolute',
                            inset: 0,
                            display: 'flex',
                            flexDirection: 'column',
                            alignItems: 'center',
                            justifyContent: 'center',
                            pointerEvents: 'none',
                        }}
                    >
                        <SspartText variant='caption2' tone='secondary' weight={600} mono as='p'>
                            Total
                        </SspartText>
                        <SspartText
                            variant='h4'
                            weight={700}
                            as='p'
                            sx={{
                                lineHeight: 1.1,
                                mt: 0.125
                            }}>
                            {formatCostUsd(totalAgentCost)}
                        </SspartText>
                        <SspartText
                            variant='caption2'
                            tone='secondary'
                            mono
                            as='p'
                            sx={{
                                mt: 0.125
                            }}>
                            {byAgent.length} agent{byAgent.length === 1 ? '' : 's'}
                        </SspartText>
                    </Box>
                </Box>
                <Box sx={{ flex: 1, minWidth: 0 }}>
                    {byAgent.slice(0, 6).map((a, i) => {
                        const pct =
                            totalAgentCost > 0 ? (a.total_cost_usd / totalAgentCost) * 100 : 0;
                        return (
                            <Box
                                key={a.agent_id}
                                sx={{
                                    display: 'flex',
                                    alignItems: 'center',
                                    gap: 0.75,
                                    py: 0.375,
                                    borderBottom:
                                        i < Math.min(5, byAgent.length - 1)
                                            ? `1px solid ${CHART_COLORS.grid}`
                                            : 'none',
                                }}
                            >
                                <Box
                                    sx={{
                                        width: 10,
                                        height: 10,
                                        borderRadius: '3px',
                                        background: AGENT_RING[i % AGENT_RING.length],
                                        flexShrink: 0,
                                    }}
                                />
                                <SspartText
                                    variant='caption'
                                    truncate
                                    as='p'
                                    sx={{
                                        flex: 1,
                                        minWidth: 0
                                    }}
                                    title={a.agent_name}>
                                    {a.agent_name}
                                </SspartText>
                                <SspartText
                                    variant='caption2'
                                    tone='secondary'
                                    mono
                                    align='right'
                                    as='p'
                                    sx={{
                                        minWidth: 36
                                    }}>
                                    {pct.toFixed(1)}%
                                </SspartText>
                            </Box>
                        );
                    })}
                </Box>
            </Box>
        </SspartCard>
    );
}

export default SpendByAgentCard;
