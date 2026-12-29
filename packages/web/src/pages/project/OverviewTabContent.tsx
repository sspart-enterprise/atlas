// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import React, { useMemo } from 'react';
import { Link as RouterLink } from 'react-router-dom';
import Box from '@mui/material/Box';
import type { ProjectCounts } from '../../api/types.js';
import { SspartStatCard } from '@sspart/ui/data';
import { COLOR } from '../../theme/colors.js';
import { runStatusPaletteEntry } from '../../theme/runStatusPalette.js';
import { formatCostUsd, formatTokenCount } from '../../utils/formatCost.js';
import { useProjectAgentRuns, useAgents } from '../../hooks/useAgents.js';
import { useLabelColor } from '../../hooks/useLabelColor.js';
import { AgentChip } from '../../components/AgentChip.js';
import { KindIcon } from '../../components/KindIcon.js';
import { relativeTime } from '../../utils/time.js';
import type { IAgentRun, RunStatus } from '@atlas/shared';
import { RetryAlert } from '../../components/ApiErrorAlert.js';
import { itemPath, agentRunPath } from '../../utils/itemPath.js';
import { SspartIcon } from '@sspart/ui/icon';
import { SspartIconButton } from '@sspart/ui/button';
import { SspartSkeleton } from '@sspart/ui/loading';

import { SspartText } from '@sspart/ui/layout';

interface Props {
    counts: ProjectCounts;
    projectId: string;
    onJumpToHistory: () => void;
}

const RECENT_LIMIT = 5;

const RUN_STATUS_LABEL: Record<RunStatus, string> = {
    queued: 'Queued',
    in_progress: 'In progress',
    completed: 'Completed',
    error: 'Error',
    cancelled: 'Cancelled',
    setup_failed: 'Setup failed',
};

function RecentRunRow({
    run,
    agent,
}: {
    run: IAgentRun;
    agent: { name: string; accent_color: string } | undefined;
}) {
    // Run-status palette (queued/in_progress/...) is separate from the
    // item-status palette (draft/ready/...) — different value sets, same
    // pastel-bg + tonal-fg visual family. Local pill rendering rather than
    // StatusChip (which is hard-coded to item statuses).
    const palette = runStatusPaletteEntry(run.status);
    return (
        <Box
            sx={{
                display: 'grid',
                gridTemplateColumns: {
                    xs: '1fr',
                    md: '200px 1fr 200px 90px',
                },
                gap: 1.25,
                alignItems: 'center',
                py: 0.875,
                px: 1,
                borderBottom: `1px solid ${COLOR.border.base}`,
                '&:last-of-type': { borderBottom: 'none' },
                '&:hover': { background: COLOR.neutral.bg },
                transition: 'background 120ms ease',
            }}
        >
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.625, minWidth: 0 }}>
                {agent ? (
                    <AgentChip agent={agent} size="sm" layout="stacked" />
                ) : (
                    <SspartText
                        variant='caption2'
                        tone='secondary'
                        as='p'
                        sx={{
                            fontStyle: 'italic'
                        }}>
                        unknown
                    </SspartText>
                )}
            </Box>
            <Box
                component={RouterLink}
                to={itemPath(run.issue_type, run.issue_id)}
                sx={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 0.625,
                    minWidth: 0,
                    color: COLOR.text.primary,
                    textDecoration: 'none',
                    '&:hover': { color: COLOR.brand.fg },
                }}
            >
                <KindIcon kind={run.issue_type} size={13} />
                <SspartText
                    variant='caption'
                    weight={500}
                    mono
                    as='p'
                    sx={{
                        flexShrink: 0
                    }}>
                    {run.issue_id}
                </SspartText>
                <SspartText
                    variant='caption'
                    tone='secondary'
                    truncate
                    as='p'
                    sx={{
                        minWidth: 0
                    }}
                    title={run.item_title ?? ''}>
                    {run.item_title ?? ''}
                </SspartText>
            </Box>
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}>
                <Box
                    component="span"
                    aria-label={RUN_STATUS_LABEL[run.status]}
                    sx={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        height: 22,
                        px: '9px',
                        borderRadius: '9999px',
                        background: palette.bg,
                        color: palette.fg,
                        fontSize: 11,
                        fontWeight: 500,
                        whiteSpace: 'nowrap',
                        flexShrink: 0,
                    }}
                >
                    {RUN_STATUS_LABEL[run.status]}
                </Box>
                <SspartIconButton
                    icon='arrow-right'
                    label="View run"
                    {...{ component: RouterLink, to: agentRunPath(run.agent_id, run.id) }}
                    size="small" />
            </Box>
            <SspartText
                variant='caption2'
                tone='secondary'
                mono
                as='p'
                sx={{
                    textAlign: { xs: 'left', md: 'right' }
                }}>
                {relativeTime(run.completed_at ?? run.started_at ?? run.created_at)}
            </SspartText>
        </Box>
    );
}

function BoldKpi({ children }: { children: React.ReactNode }) {
    return (
        <Box component="span" sx={{ fontWeight: 600, color: COLOR.text.primary }}>
            {children}
        </Box>
    );
}

interface Kpi {
    label: string;
    value: number | string;
    caption: React.ReactNode;
    captionTitle?: string;
    dotColor: string;
}

export function OverviewTabContent({ counts, projectId, onJumpToHistory }: Props) {
    const {
        data: runs,
        isPending: runsPending,
        error: runsError,
        refetch: refetchRuns,
    } = useProjectAgentRuns(projectId);
    const { data: agents = [] } = useAgents();
    const agentsById = useMemo(() => new Map(agents.map((a) => [a.id, a] as const)), [agents]);
    const recentRuns = useMemo(() => (runs ?? []).slice(0, RECENT_LIMIT), [runs]);
    const openTasks = counts.open_tasks;
    const tasksReady = counts.tasks_ready;
    const tasksInFlight = counts.tasks_in_flight;
    const tasksWaitingInfo = counts.tasks_waiting_info;

    // Combined (agent + terminal) cost + token totals. Like Analytics → Spend,
    // only completed runs and closed sessions count; tokens are every kind the
    // run reports (input, output, cache read and cache write).
    const agentTokens = counts.costSummary
        ? (counts.costSummary.input_tokens ?? 0) +
          (counts.costSummary.output_tokens ?? 0) +
          (counts.costSummary.cache_read_tokens ?? 0) +
          (counts.costSummary.cache_creation_tokens ?? 0)
        : 0;
    const terminalTokens = counts.terminalCostSummary
        ? (counts.terminalCostSummary.input_tokens ?? 0) +
          (counts.terminalCostSummary.output_tokens ?? 0) +
          (counts.terminalCostSummary.cache_read_tokens ?? 0) +
          (counts.terminalCostSummary.cache_creation_tokens ?? 0)
        : 0;
    const costTotalTokens = agentTokens + terminalTokens;
    const combinedCost =
        (counts.costSummary?.total_cost_usd ?? 0) +
        (counts.terminalCostSummary?.total_cost_usd ?? 0);
    const runCount = counts.costSummary?.run_count ?? 0;
    const sessionCount = counts.terminalCostSummary?.session_count ?? 0;
    const hasAnyActivity = runCount > 0 || sessionCount > 0;

    const taskCaption = tasksReady > 0 ? `${tasksReady} awaiting pickup` : 'all picked up';
    // In flight = in_progress + in_review; waiting-for-info is counted apart.
    const inFlightCaption =
        tasksWaitingInfo > 0
            ? `${tasksWaitingInfo} waiting info`
            : tasksInFlight === 0
              ? 'queue is empty'
              : 'none waiting on you';

    // Per-category accents matching the dashboard so the same kind of slot
    // reads as the same colour across views.
    const taskColor = useLabelColor('indigo');
    const inFlightColor = useLabelColor('emerald');
    const costColor = useLabelColor('sky');

    const kpis: Kpi[] = [
        {
            label: 'Open tasks',
            value: openTasks,
            caption: taskCaption,
            captionTitle: taskCaption,
            dotColor: taskColor.border,
        },
        {
            label: 'Tasks in flight',
            value: tasksInFlight,
            caption: inFlightCaption,
            captionTitle: inFlightCaption,
            dotColor: inFlightColor.border,
        },
        {
            label: `AI Cost (${new Date().toLocaleString('default', { month: 'long' })})`,
            value: formatCostUsd(combinedCost),
            caption: hasAnyActivity ? (
                <>
                    <BoldKpi>{runCount}</BoldKpi> run{runCount === 1 ? '' : 's'}
                    {' · '}
                    <BoldKpi>{sessionCount}</BoldKpi> session{sessionCount === 1 ? '' : 's'}
                    {' · '}
                    <BoldKpi>{formatTokenCount(costTotalTokens)}</BoldKpi> tokens
                </>
            ) : (
                'No activity this month'
            ),
            captionTitle: `Completed agent runs and closed terminal sessions this month: ${runCount} run${runCount === 1 ? '' : 's'} · ${sessionCount} session${sessionCount === 1 ? '' : 's'} · ${formatTokenCount(costTotalTokens)} tokens (input, output, cache read and write)`,
            dotColor: costColor.border,
        },
    ];

    return (
        <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
            <Box
                sx={{
                    display: 'grid',
                    gridTemplateColumns: {
                        xs: 'minmax(0, 1fr) minmax(0, 1fr)',
                        sm: 'minmax(0, 1fr) minmax(0, 1fr)',
                        lg: 'repeat(3, minmax(0, 1fr))',
                    },
                    gap: 1.5,
                }}
            >
                {kpis.map((k) => (
                    <SspartStatCard
                        key={k.label}
                        label={k.label}
                        value={k.value}
                        hint={<span title={k.captionTitle}>{k.caption}</span>}
                    />
                ))}
            </Box>

            <Box
                sx={{
                    background: COLOR.bg.elevated,
                    border: `1px solid ${COLOR.border.base}`,
                    borderRadius: '12px',
                    p: 2.5,
                }}
            >
                <Box
                    sx={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        mb: 2,
                    }}
                >
                    <Box sx={{ display: 'flex', alignItems: 'baseline', gap: 1 }}>
                        <SspartText
                            weight={600}
                        >
                            Recent activity
                        </SspartText>
                        <SspartText variant='caption2' tone='secondary' mono as='p'>
                            last {RECENT_LIMIT}
                        </SspartText>
                    </Box>
                    <Box
                        component="button"
                        type="button"
                        onClick={onJumpToHistory}
                        sx={{
                            fontSize: 12.5,
                            color: COLOR.brand.fg,
                            cursor: 'pointer',
                            fontWeight: 600,
                            fontFamily: 'inherit',
                            background: 'none',
                            border: 'none',
                            padding: 0,
                            '&:hover': { textDecoration: 'underline' },
                            '&:focus-visible': {
                                outline: `2px solid ${COLOR.brand.mark}`,
                                outlineOffset: 2,
                            },
                        }}
                    >
                        Full history →
                    </Box>
                </Box>

                {runs === undefined && runsError ? (
                    <RetryAlert
                        error={runsError}
                        label="Could not load recent activity"
                        onRetry={() => void refetchRuns()}
                    />
                ) : runsPending ? (
                    <SspartSkeleton variant='rect' height={180} />
                ) : recentRuns.length === 0 ? (
                    <Box
                        sx={{
                            border: `1px dashed ${COLOR.border.base}`,
                            borderRadius: '10px',
                            background: COLOR.neutral.bg,
                            py: 5,
                            textAlign: 'center',
                        }}
                    >
                        <Box
                            component="span"
                            aria-hidden="true"
                            sx={{
                                display: 'block',
                                color: COLOR.text.secondary,
                                mb: 0.75
                            }}>
                            <SspartIcon name='trend' size={32} />
                        </Box>
                        <SspartText
                            variant='body3'
                            tone='secondary'
                            weight={500}
                            sx={{
                                mb: 0.25
                            }}>
                            No recent activity yet
                        </SspartText>
                        <SspartText variant='caption' tone='secondary' as='p'>
                            Agent actions and status changes will appear here.
                        </SspartText>
                    </Box>
                ) : (
                    <Box
                        sx={{
                            border: `1px solid ${COLOR.border.base}`,
                            borderRadius: '10px',
                            overflow: 'hidden',
                        }}
                    >
                        {recentRuns.map((run) => (
                            <RecentRunRow
                                key={run.id}
                                run={run}
                                agent={agentsById.get(run.agent_id)}
                            />
                        ))}
                    </Box>
                )}
            </Box>
        </Box>
    );
}
