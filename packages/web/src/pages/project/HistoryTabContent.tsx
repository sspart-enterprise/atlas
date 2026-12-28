import { useMemo } from 'react';
import { Link as RouterLink } from 'react-router-dom';
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import Skeleton from '@mui/material/Skeleton';
import IconButton from '@mui/material/IconButton';
import Tooltip from '@mui/material/Tooltip';
import ArrowForwardRounded from '@mui/icons-material/ArrowForwardRounded';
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

const MONO = '"JetBrains Mono", monospace';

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
                    <Typography
                        sx={{
                            fontSize: 12,
                            color: COLOR.text.secondary,
                            fontStyle: 'italic',
                        }}
                    >
                        unknown agent
                    </Typography>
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
                <Typography
                    sx={{
                        fontFamily: MONO,
                        fontSize: 12.5,
                        fontWeight: 500,
                        flexShrink: 0,
                    }}
                >
                    {run.issue_id}
                </Typography>
                <Typography
                    sx={{
                        fontSize: 12.5,
                        color: COLOR.text.secondary,
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                        minWidth: 0,
                    }}
                    title={run.item_title ?? ''}
                >
                    {run.item_title ?? ''}
                </Typography>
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
                <Tooltip title="View run" arrow placement="top">
                    <IconButton
                        component={RouterLink}
                        to={agentRunPath(run.agent_id, run.id)}
                        size="small"
                        aria-label="View run"
                        sx={{
                            color: COLOR.text.secondary,
                            '&:hover': {
                                color: COLOR.brand.fg,
                                background: COLOR.neutral.bg,
                            },
                        }}
                    >
                        <ArrowForwardRounded sx={{ fontSize: 16 }} />
                    </IconButton>
                </Tooltip>
            </Box>

            {/* Cost */}
            <Typography
                sx={{
                    fontFamily: MONO,
                    fontSize: 11.5,
                    color: run.total_cost_usd != null ? COLOR.text.primary : COLOR.text.tertiary,
                    display: { xs: 'none', lg: 'block' },
                }}
            >
                {formatCostUsd(run.total_cost_usd)}
            </Typography>

            {/* Timestamp */}
            <Typography
                sx={{
                    fontFamily: MONO,
                    fontSize: 11.5,
                    color: COLOR.text.secondary,
                    textAlign: { xs: 'left', lg: 'right' },
                }}
            >
                {relativeTime(run.completed_at ?? run.started_at ?? run.created_at)}
            </Typography>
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
                <Skeleton variant="rectangular" height={200} sx={{ borderRadius: '10px' }} />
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
                <Typography
                    sx={{
                        fontSize: 11,
                        fontWeight: 600,
                        color: COLOR.text.secondary
                    }}
                >
                    Agent activity
                </Typography>
                <Typography
                    sx={{
                        fontSize: 11.5,
                        color: COLOR.text.secondary,
                        fontFamily: MONO,
                    }}
                >
                    · {rows.length}
                </Typography>
                {totalCostUsd != null && (
                    <Typography
                        sx={{
                            fontSize: 11.5,
                            color: COLOR.text.secondary,
                            fontFamily: MONO,
                        }}
                    >
                        · {formatCostUsd(totalCostUsd)} total
                    </Typography>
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
                        className="material-symbols-rounded"
                        aria-hidden="true"
                        sx={{
                            fontSize: 40,
                            color: COLOR.text.secondary,
                            display: 'block',
                            mb: 1,
                        }}
                    >
                        history
                    </Box>
                    <Typography
                        sx={{
                            fontSize: 14,
                            fontWeight: 500,
                            color: COLOR.text.secondary,
                            mb: 0.5,
                        }}
                    >
                        No agent activity yet for this project.
                    </Typography>
                    <Typography
                        sx={{
                            fontSize: 12.5,
                            color: COLOR.text.secondary,
                            maxWidth: 480,
                            mx: 'auto',
                        }}
                    >
                        Every time an agent runs against a task or sub-task in this project, the run
                        lands here with a link straight to the item and the full run log.
                    </Typography>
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
