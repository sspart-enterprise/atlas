// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { useMemo } from 'react';
import { Link as RouterLink } from 'react-router-dom';
import Box from '@mui/material/Box';
import { COLOR } from '../../theme/colors.js';
import { runStatusPaletteEntry } from '../../theme/runStatusPalette.js';
import { useProjectAgentRuns } from '../../hooks/useAgents.js';
import { RetryAlert } from '../../components/ApiErrorAlert.js';
import { useAgents } from '../../hooks/useAgents.js';
import { AgentChip } from '../../components/AgentChip.js';
import { KindIcon } from '../../components/KindIcon.js';
import { relativeTime } from '../../utils/time.js';
import { formatCostUsd } from '../../utils/formatCost.js';
import type { IAgentRun, RunStatus } from '@atlas/shared';
import { ShowMoreButton, usePaged } from '../../components/ShowMore.js';
import { itemPath, agentRunPath } from '../../utils/itemPath.js';
import { SspartIcon } from '@sspart/ui/icon';
import { SspartIconButton } from '@sspart/ui/button';
import { SspartSkeleton } from '@sspart/ui/loading';

import { SspartText } from '@sspart/ui/layout';

const RUN_STATUS_LABEL: Record<RunStatus, string> = {
    queued: 'Queued',
    in_progress: 'In progress',
    completed: 'Completed',
    error: 'Error',
    cancelled: 'Cancelled',
    setup_failed: 'Setup failed',
};

function RunRow({
    run,
    agent,
}: {
    run: IAgentRun;
    agent: { name: string; accent_color: string } | undefined;
}) {
    const palette = runStatusPaletteEntry(run.status);
    return (
        <Box
            sx={{
                display: 'grid',
                // The 5-column table needs ~700px of fixed width (columns +
                // gaps). On an iPad that doesn't fit once the sidebar + page
                // padding are subtracted, so the `1fr` issue cell collapses to
                // 0 — the MON-N id (flexShrink: 0) survives but the title
                // (minWidth: 0) shrinks to nothing. Hold the table back to
                // `lg`; below that, stack one-per-row so the full code + title
                // always render. `minmax` also floors the title track so it can
                // never collapse to 0 even in the table.
                gridTemplateColumns: {
                    xs: '1fr',
                    lg: '200px minmax(160px, 1fr) 220px 80px 110px',
                },
                gap: 1.5,
                alignItems: 'center',
                py: 1.25,
                px: 1.5,
                borderBottom: `1px solid ${COLOR.border.base}`,
                '&:last-of-type': { borderBottom: 'none' },
                '&:hover': { background: COLOR.neutral.bg },
                transition: 'background 120ms ease',
            }}
        >
            {/* Agent */}
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.75, minWidth: 0 }}>
                {agent ? (
                    <AgentChip agent={agent} size="sm" layout="stacked" />
                ) : (
                    <SspartText
                        variant='caption'
                        tone='secondary'
                        as='p'
                        sx={{
                            fontStyle: 'italic'
                        }}>
                        unknown agent
                    </SspartText>
                )}
            </Box>

            {/* Issue link: MON-N · title */}
            <Box
                component={RouterLink}
                to={itemPath(run.issue_type, run.issue_id)}
                sx={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 0.75,
                    minWidth: 0,
                    color: COLOR.text.primary,
                    textDecoration: 'none',
                    '&:hover': { color: COLOR.brand.fg },
                }}
            >
                <KindIcon kind={run.issue_type} size={14} />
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

            {/* Run-status pill + arrow icon → run detail */}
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
                        fontWeight: 600,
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

            {/* Cost */}
            <SspartText
                variant='caption2'
                tone={run.total_cost_usd != null ? 'primary' : 'tertiary'}
                mono
                as='p'
                sx={{
                    display: { xs: 'none', lg: 'block' }
                }}>
                {formatCostUsd(run.total_cost_usd)}
            </SspartText>

            {/* Timestamp */}
            <SspartText
                variant='caption2'
                tone='secondary'
                mono
                as='p'
                sx={{
                    textAlign: { xs: 'left', lg: 'right' }
                }}>
                {relativeTime(run.completed_at ?? run.started_at ?? run.created_at)}
            </SspartText>
        </Box>
    );
}

interface Props {
    projectId: string;
}

export function HistoryTabContent({ projectId }: Props) {
    const { data: runs, isPending, error, refetch } = useProjectAgentRuns(projectId);
    // Agents are session-stable (staleTime: Infinity in useAgents) so this
    // is a cache read in the common case — no extra network for the rail.
    const { data: agents = [] } = useAgents();

    const agentsById = useMemo(() => {
        const m = new Map(agents.map((a) => [a.id, a] as const));
        return m;
    }, [agents]);

    const totalCostUsd = useMemo(() => {
        if (!runs || runs.length === 0) return null;
        let sum = 0;
        let hasAny = false;
        for (const r of runs) {
            if (r.total_cost_usd != null) {
                sum += r.total_cost_usd;
                hasAny = true;
            }
        }
        return hasAny ? sum : null;
    }, [runs]);
    const paged = usePaged(runs ?? []);

    if (runs === undefined && error) {
        return (
            <RetryAlert
                error={error}
                label="Could not load agent activity"
                onRetry={() => void refetch()}
            />
        );
    }

    if (isPending) {
        return (
            <Box
                sx={{
                    background: COLOR.bg.elevated,
                    border: `1px solid ${COLOR.border.base}`,
                    borderRadius: '12px',
                    p: 2.5,
                }}
            >
                <SspartSkeleton variant='rect' height={200} />
            </Box>
        );
    }

    const rows = runs ?? [];

    return (
        <Box
            sx={{
                background: COLOR.bg.elevated,
                border: `1px solid ${COLOR.border.base}`,
                borderRadius: '12px',
                overflow: 'hidden',
            }}
        >
            <Box
                sx={{
                    display: 'flex',
                    alignItems: 'baseline',
                    gap: 0.75,
                    px: 2.5,
                    py: 2,
                    borderBottom: `1px solid ${COLOR.border.base}`,
                }}
            >
                <SspartText variant='caption2' tone='secondary' weight={600} as='p'>
                    Agent activity
                </SspartText>
                <SspartText variant='caption2' tone='secondary' mono as='p'>
                    · {rows.length}
                </SspartText>
                {totalCostUsd != null && (
                    <SspartText variant='caption2' tone='secondary' mono as='p'>
                        · {formatCostUsd(totalCostUsd)} total
                    </SspartText>
                )}
            </Box>

            {rows.length === 0 ? (
                <Box
                    sx={{
                        py: 6,
                        textAlign: 'center',
                    }}
                >
                    <Box
                        component="span"
                        aria-hidden="true"
                        sx={{
                            display: 'block',
                            color: COLOR.text.secondary,
                            mb: 1
                        }}>
                        <SspartIcon name='history' size={40} />
                    </Box>
                    <SspartText
                        tone='secondary'
                        weight={500}
                        sx={{
                            mb: 0.5
                        }}>
                        No agent activity yet for this project.
                    </SspartText>
                    <SspartText
                        variant='caption'
                        tone='secondary'
                        as='p'
                        sx={{
                            maxWidth: 480,
                            mx: 'auto'
                        }}>
                        Every time an agent runs against a task or sub-task in this project, the run
                        lands here with a link straight to the item and the full run log.
                    </SspartText>
                </Box>
            ) : (
                <Box>
                    {paged.visible.map((run) => (
                        <RunRow key={run.id} run={run} agent={agentsById.get(run.agent_id)} />
                    ))}
                    <ShowMoreButton remaining={paged.remaining} onMore={paged.more} />
                </Box>
            )}
        </Box>
    );
}
