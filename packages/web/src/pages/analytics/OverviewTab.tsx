// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { useMemo } from 'react';
import Box from '@mui/material/Box';
import type { AnalyticsWindow } from '@atlas/shared';
import { useAnalyticsDelivery, useAnalyticsSpend, useAnalyticsWorkflows } from '../../hooks/useAnalytics.js';
import { formatCostUsd } from '../../utils/formatCost.js';
import { formatSpan } from '../../utils/time.js';
import { bucketLabel, ChartTitle, FORMAT, formatRate, Hero, mondayOf, StatTile, TabSkeleton, TileGrid, trendFor } from './_chrome.js';
import { BucketBars, wholeTick } from './_charts.js';
import { pickInsight, totalSpend } from './_insight.js';
import { SspartAlert } from '@sspart/ui/feedback';
import { SspartText, SspartCard } from '@sspart/ui/layout';

export function OverviewTab({ window }: { window: AnalyticsWindow }) {
    const spend = useAnalyticsSpend(window);
    const delivery = useAnalyticsDelivery(window);
    const workflows = useAnalyticsWorkflows(window);

    const s = spend.data;
    const d = delivery.data;
    const w = workflows.data;

    // Spend comes back per day; on a weekly window it is rolled into the same
    // Monday buckets the delivery series uses, so the two charts line up.
    const series = useMemo(() => {
        if (!s || !d) return [];
        const spendBy = new Map<string, { agentic: number; terminal: number }>();
        for (const row of s.daily) {
            const key = d.period.bucket === 'week' ? mondayOf(row.date) : row.date;
            const e = spendBy.get(key) ?? { agentic: 0, terminal: 0 };
            e.agentic += row.total_cost_usd;
            e.terminal += row.terminal_total_cost_usd ?? 0;
            spendBy.set(key, e);
        }
        return d.throughput.map((b) => ({
            label: bucketLabel(b.bucket),
            tasks: b.tasks,
            agentic: Number((spendBy.get(b.bucket)?.agentic ?? 0).toFixed(4)),
            terminal: Number((spendBy.get(b.bucket)?.terminal ?? 0).toFixed(4)),
        }));
    }, [s, d]);

    const error = spend.error ?? delivery.error ?? workflows.error;
    if (error) return <SspartAlert tone="error">Could not load analytics:{' '}{(error as Error).message}</SspartAlert>;
    if (!s || !d || !w) return <TabSkeleton />;

    const insight = pickInsight(s, d, w);
    const cur = totalSpend(s);
    const perTask = d.shipped.tasks > 0 ? cur / d.shipped.tasks : null;
    const finished = w.runs.completed + w.runs.cancelled + w.runs.error;
    const unit = d.period.bucket === 'week' ? 'week' : 'day';

    return (
        <Box sx={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: { xs: 1, md: 1.5 } }}>
            <Hero
                titleComponent="h2"
                breadcrumb={
                    <SspartText variant='caption' tone='brand' weight={600} as='p'>
                        {insight.label}
                    </SspartText>
                }
                title={insight.sentence}
            />

            <TileGrid cols={3}>
                <StatTile
                    label="Tasks shipped"
                    value={d.shipped.tasks.toLocaleString()}
                    definition="Tasks whose first move into Done falls in this window. Sub-tasks are counted on the Delivery tab; agent-test Tasks are left out."
                    trend={trendFor(d.trends.tasks_shipped, 'up', window, unit, FORMAT.count)}
                />
                <StatTile
                    label="Median cycle time"
                    value={formatSpan(d.cycle_time.p50_s)}
                    definition="Cycle time = a Task's first move into In progress → its first move into Done. The median over the Tasks shipped in this window."
                    trend={trendFor(d.trends.cycle_p50_s, 'down', window, unit, FORMAT.span)}
                />
                <StatTile
                    label="PRs merged"
                    value={d.prs.merged.toLocaleString()}
                    definition="PRs opened by workflow runs that started in this window, merged as last checked on GitHub. Agent tests are left out."
                    caption={`of ${d.prs.opened.toLocaleString()} opened`}
                    trend={trendFor(d.trends.prs_merged, 'up', window, unit, FORMAT.count)}
                />
                <StatTile
                    label="Workflow success rate"
                    value={formatRate(w.runs.success_rate)}
                    definition="Completed ÷ finished workflow runs (completed, cancelled or error) started in this window. Runs still going or waiting for you are left out."
                    caption={`${w.runs.completed} of ${finished} finished`}
                    trend={trendFor(w.trends.success_rate, 'up', window, unit, FORMAT.rate, true)}
                />
                <StatTile
                    label="Spend"
                    value={formatCostUsd(cur)}
                    definition="Completed agent runs plus closed terminal sessions in this window."
                    trend={trendFor(s.trends.spend, 'down', window, unit, FORMAT.usd)}
                />
                <StatTile
                    label="Cost per shipped Task"
                    value={perTask === null ? '—' : formatCostUsd(perTask)}
                    definition="All spend in the window ÷ Tasks shipped in the window. It includes work still in flight, so it is an all-in unit cost rather than one Task's bill."
                    trend={trendFor(s.trends.cost_per_task, 'down', window, unit, FORMAT.usd)}
                />
            </TileGrid>

            <SspartCard>
                <ChartTitle
                    title={`Shipped and spent, per ${unit}`}
                    sub={`Two charts on one time axis, each on its own scale: Tasks first moved into Done, then what agent runs and terminal sessions cost in the same ${unit}.`}
                />
                <Box>
                    <SspartText
                        variant='caption'
                        tone='secondary'
                        weight={600}
                        as='p'
                        sx={{
                            mb: 0.25
                        }}>Tasks shipped</SspartText>
                    <BucketBars
                        label={`Tasks shipped per ${unit}`}
                        rows={series}
                        series={[{ key: 'tasks', name: 'Tasks shipped', color: 'task' }]}
                        format={wholeTick}
                        height={150}
                    />
                </Box>
                <Box sx={{ mt: 1 }}>
                    <SspartText
                        variant='caption'
                        tone='secondary'
                        weight={600}
                        as='p'
                        sx={{
                            mb: 0.25
                        }}>Spend</SspartText>
                    <BucketBars
                        label={`Spend per ${unit}`}
                        rows={series}
                        series={[
                            { key: 'agentic', name: 'Agent runs', color: 'cost' },
                            { key: 'terminal', name: 'Terminal sessions', color: 'terminal' },
                        ]}
                        format={formatCostUsd}
                        height={190}
                    />
                </Box>
            </SspartCard>
        </Box>
    );
}
