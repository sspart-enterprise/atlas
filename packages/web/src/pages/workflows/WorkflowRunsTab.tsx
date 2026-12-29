// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import type { ReactNode } from 'react';
import { Link as RouterLink, useNavigate } from 'react-router-dom';
import type { WorkflowInputKind } from '@atlas/shared';
import Box from '@mui/material/Box';
import { useWorkflowRuns } from '../../hooks/useWorkflows.js';
import { COLOR } from '../../theme/colors.js';
import { font } from '@sspart/core/tokens';
import { formatAbsolute, relativeTime } from '../../utils/time.js';
import { WorkflowRunStatusChip } from './WorkflowRunStatusChip.js';
import { durationLabel } from './labels.js';
import { safeHref } from '../../utils/safeHref.js';
import { RowLink } from '../../components/RouterLink.js';
import { SspartButton } from '@sspart/ui/button';
import { SspartAlert, SspartEmptyState } from '@sspart/ui/feedback';
import { SspartSkeleton } from '@sspart/ui/loading';
import { SspartSimpleTable } from '@sspart/ui/simple-table';
import { SspartText, SspartCard } from '@sspart/ui/layout';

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
        return (
            <SspartCard>
                <SspartEmptyState
                    titleAs='p'
                    icon='history'
                    title="No runs yet"
                    description={description}
                    action={action} />
            </SspartCard>
        );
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
            <SspartSimpleTable
                label="Workflow runs"
                minWidth={640}
                rows={runs}
                onRowClick={(run) => navigate(`/workflows/${workflowId}/runs/${run.id}`)}
                columns={[
                    {
                        field: 'item_title',
                        header: 'Item',
                        render: (run) => (
                            <>
                                <RowLink href={`/workflows/${workflowId}/runs/${run.id}`}>
                                    {run.item_title ?? 'Project run'}
                                </RowLink>
                                <SspartText sx={MONO_SX}>{run.item_id ?? run.id.slice(0, 8)}</SspartText>
                            </>
                        ),
                    },
                    { field: 'status', header: 'Status', render: (run) => <WorkflowRunStatusChip status={run.status} /> },
                    {
                        field: 'started_at',
                        header: 'Started',
                        render: (run) => <span title={formatAbsolute(run.started_at)}>{relativeTime(run.started_at)}</span>,
                    },
                    { field: 'duration', header: 'Duration', render: (run) => durationLabel(run.started_at, run.finished_at) },
                    {
                        field: 'pr_urls',
                        header: 'Pull requests',
                        // A multi-repo run opens one PR per repo it changed (ADR 0017/0018); `pr_url` is only the first,
                        // kept for runs recorded before `pr_urls` existed.
                        render: (run) => {
                            const urls = run.pr_urls?.length ? run.pr_urls : run.pr_url ? [run.pr_url] : [];
                            if (!urls.length) return '—';
                            return urls.map((url, i) => (
                                <Box
                                    key={url}
                                    component="a"
                                    href={safeHref(url)}
                                    target="_blank"
                                    rel="noreferrer"
                                    onClick={(e) => e.stopPropagation()}
                                    sx={{ display: 'block' }}
                                >
                                    {urls.length > 1 ? `PR ${i + 1} of ${urls.length}` : 'Open PR'}
                                </Box>
                            ));
                        },
                    },
                ]}
            />
        </Box>
    );
}
