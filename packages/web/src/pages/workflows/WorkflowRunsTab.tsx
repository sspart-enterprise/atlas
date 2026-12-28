import type { ReactNode } from 'react';
import { Link as RouterLink, useNavigate } from 'react-router-dom';
import type { WorkflowInputKind } from '@atlas/shared';
import Box from '@mui/material/Box';
import Table from '@mui/material/Table';
import TableHead from '@mui/material/TableHead';
import TableBody from '@mui/material/TableBody';
import TableRow from '@mui/material/TableRow';
import TableCell from '@mui/material/TableCell';
import Typography from '@mui/material/Typography';
import Link from '@mui/material/Link';
import { useWorkflowRuns } from '../../hooks/useWorkflows.js';
import { EmptyState } from '../../components/EmptyState.js';
import { COLOR } from '../../theme/colors.js';
import { font } from '@sspart/core/tokens';
import { formatAbsolute, relativeTime } from '../../utils/time.js';
import { WorkflowRunStatusChip } from './WorkflowRunStatusChip.js';
import { durationLabel } from './labels.js';
import { safeHref } from '../../utils/safeHref.js';
import { SspartButton } from '@sspart/ui/button';
import { SspartAlert } from '@sspart/ui/feedback';
import { SspartSkeleton } from '@sspart/ui/loading';

const HEAD_SX = {
    fontSize: 11,
    fontWeight: 600,
    color: COLOR.text.secondary
} as const;
const MONO_SX = {
    fontFamily: font.mono,
    fontSize: 12,
    color: COLOR.text.secondary,
} as const;

/** The empty state offers only what fits the workflow's kind (review M8). */
function emptyCopy(workflowId: string, inputKind: WorkflowInputKind, canRun: boolean): { description: string; action: ReactNode } {
    if (inputKind === 'sub_task') return { description: "Runs appear when a Task's workflow starts this one for a sub-task.", action: null };
    if (inputKind === 'none') {
        return { description: canRun ? 'Use Run now at the top of this page to start one, or give the workflow a schedule.' : 'Runs appear when this workflow is run or its schedule fires.', action: null };
    }
    return {
        description: canRun ? 'Runs appear when a Task is submitted to this workflow. Use Run now, or create a Task for it.' : 'Runs appear when a Task is submitted to this workflow.',
        action: (
            <SspartButton
                tone='neutral'
                variant='outline'
                component={RouterLink}
                to={`/tasks/new?workflow=${encodeURIComponent(workflowId)}`}>
                New Task
            </SspartButton>
        ),
    };
}

export function WorkflowRunsTab({ workflowId, inputKind = 'item', canRun = false }: { workflowId: string; inputKind?: WorkflowInputKind; canRun?: boolean }) {
    const navigate = useNavigate();
    const { data: runs, isLoading, error } = useWorkflowRuns(workflowId);

    if (error) return <SspartAlert tone="error">Couldn't load runs:{' '}{error.message}</SspartAlert>;
    if (isLoading) return <SspartSkeleton variant='rect' height={160} />;
    if (!runs || runs.length === 0) {
        const { description, action } = emptyCopy(workflowId, inputKind, canRun);
        return <EmptyState icon="history" variant="dashed" title="No runs yet" description={description} actions={action} />;
    }

    return (
        <Box
            sx={{
                overflowX: 'auto',
                border: `1px solid ${COLOR.border.base}`,
                borderRadius: '12px',
                background: COLOR.bg.elevated,
            }}
        >
            <Table size="small" sx={{ minWidth: 640 }}>
                <TableHead>
                    <TableRow>
                        <TableCell sx={HEAD_SX}>Item</TableCell>
                        <TableCell sx={HEAD_SX}>Status</TableCell>
                        <TableCell sx={HEAD_SX}>Started</TableCell>
                        <TableCell sx={HEAD_SX}>Duration</TableCell>
                        <TableCell sx={HEAD_SX}>Pull requests</TableCell>
                    </TableRow>
                </TableHead>
                <TableBody>
                    {runs.map((run) => (
                        <TableRow
                            key={run.id}
                            hover
                            onClick={() => navigate(`/workflows/${workflowId}/runs/${run.id}`)}
                            sx={{ cursor: 'pointer' }}
                        >
                            <TableCell>
                                <Typography
                                    sx={{
                                        fontSize: 13,
                                        color: COLOR.text.primary,
                                        fontWeight: 500,
                                    }}
                                >
                                    {run.item_title ?? 'Project run'}
                                </Typography>
                                <Typography sx={MONO_SX}>
                                    {run.item_id ?? run.id.slice(0, 8)}
                                </Typography>
                            </TableCell>
                            <TableCell>
                                <WorkflowRunStatusChip status={run.status} />
                            </TableCell>
                            <TableCell title={formatAbsolute(run.started_at)} sx={MONO_SX}>
                                {relativeTime(run.started_at)}
                            </TableCell>
                            <TableCell sx={MONO_SX}>
                                {durationLabel(run.started_at, run.finished_at)}
                            </TableCell>
                            <TableCell>
                                {/* F-018 — a multi-repo run opens one PR per repo it
                                    changed (ADR 0017/0018). `pr_url` is only the
                                    first; rendering it alone silently dropped the
                                    rest. Fall back to `pr_url` so runs recorded
                                    before `pr_urls` existed still link. */}
                                {(run.pr_urls?.length
                                    ? run.pr_urls
                                    : run.pr_url
                                      ? [run.pr_url]
                                      : []
                                ).map((url, i, all) => (
                                    <Link
                                        key={url}
                                        href={safeHref(url)}
                                        target="_blank"
                                        rel="noreferrer"
                                        onClick={(e) => e.stopPropagation()}
                                        sx={{ fontSize: 12.5, display: 'block' }}
                                    >
                                        {all.length > 1
                                            ? `PR ${i + 1} of ${all.length}`
                                            : 'Open PR'}
                                    </Link>
                                ))}
                                {!run.pr_urls?.length && !run.pr_url && (
                                    <Typography sx={MONO_SX}>—</Typography>
                                )}
                            </TableCell>
                        </TableRow>
                    ))}
                </TableBody>
            </Table>
        </Box>
    );
}
