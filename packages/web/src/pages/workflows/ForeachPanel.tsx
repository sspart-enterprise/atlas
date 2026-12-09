import { useState } from 'react';
import { Link as RouterLink } from 'react-router-dom';
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import Button from '@mui/material/Button';
import Link from '@mui/material/Link';
import Tabs from '@mui/material/Tabs';
import Tab from '@mui/material/Tab';
import { foreachChildState, type ForeachChildState, type IForeachProgress, type IWorkflowGraph, type IWorkflowRunSummary } from '@atlas/shared';
import { useForeachCancelWaiting, useForeachRetryFailed } from '../../hooks/useWorkflows.js';
import { useToast } from '../../hooks/useToast.js';
import { ATLAS_PALETTE, TYPOGRAPHY } from '../../theme/tokens.js';
import { isSafeHref, safeHref } from '../../utils/safeHref.js';

/** The API's own classification, so a badge and a count never disagree. */
type ChildState = ForeachChildState;
const childState = foreachChildState;

/** Later start wins; the id breaks a tie, so the pick never depends on list order. */
function isLater(a: IWorkflowRunSummary, b: IWorkflowRunSummary): boolean {
    if (a.started_at !== b.started_at) return a.started_at > b.started_at;
    return a.id > b.id;
}

const STATE_LABEL: Record<ChildState, string> = {
    pending: 'pending',
    running: 'running',
    needs_attention: 'needs attention',
    completed: 'completed',
    skipped: 'skipped',
    cancelled: 'cancelled',
};

const STATE_COLOR: Record<ChildState, string> = {
    pending: ATLAS_PALETTE.slate60,
    running: ATLAS_PALETTE.brandBlue,
    needs_attention: ATLAS_PALETTE.amber,
    completed: ATLAS_PALETTE.greenDark,
    skipped: ATLAS_PALETTE.slate60,
    cancelled: ATLAS_PALETTE.slate60,
};

type Filter = 'all' | ChildState;
const FILTERS: Array<{ id: Filter; label: string }> = [
    { id: 'all', label: 'All' },
    { id: 'needs_attention', label: 'Needs attention' },
    { id: 'running', label: 'Running' },
    { id: 'skipped', label: 'Skipped' },
    { id: 'completed', label: 'Completed' },
    { id: 'pending', label: 'Pending' },
    { id: 'cancelled', label: 'Cancelled' },
];

interface Row {
    repoId: string;
    repoName: string;
    state: ChildState;
    child: IWorkflowRunSummary | undefined;
}

export function ForeachPanel({
    runId,
    progress,
    repoChildren,
    graph,
    mayAct,
    atStep,
    ended = false,
}: {
    runId: string;
    progress: IForeachProgress;
    repoChildren: IWorkflowRunSummary[];
    graph: IWorkflowGraph;
    mayAct: boolean;
    /** The run is live and still on this For-each step: only then do the bulk actions apply. */
    atStep: boolean;
    /** The run has finished (stopped, completed or errored): a repo still pending will never start. */
    ended?: boolean;
}) {
    const toast = useToast();
    const cancelWaiting = useForeachCancelWaiting();
    const retryFailed = useForeachRetryFailed();
    const [filter, setFilter] = useState<Filter>('all');

    // The latest non-superseded child per repo.
    const latest = new Map<string, IWorkflowRunSummary>();
    for (const c of repoChildren) {
        if (c.superseded_at || !c.repo_id) continue;
        const seen = latest.get(c.repo_id);
        if (!seen || isLater(c, seen)) latest.set(c.repo_id, c);
    }
    const rows: Row[] = progress.targets.map((t) => {
        const child = latest.get(t.repo_id);
        return { repoId: t.repo_id, repoName: t.repo_name, child, state: childState(child) };
    });
    const count = (f: Filter) => (f === 'all' ? rows.length : rows.filter((r) => r.state === f).length);
    const shown = filter === 'all' ? rows : rows.filter((r) => r.state === filter);
    const waiting = rows.filter((r) => r.child?.status === 'waiting_for_owner').length;
    const failed = progress.needs_attention + progress.cancelled;
    const label = graph.nodes.find((n) => n.id === progress.node_id)?.label?.trim() || 'For each repo';
    // Pending on a finished run means "never started", not "about to".
    const neverStarted = ended && progress.pending > 0;
    const pendingWord = neverStarted ? 'not started' : 'pending';
    const stateLabel = (state: ChildState) => (state === 'pending' ? pendingWord : STATE_LABEL[state]);
    // Cancelled repos get a count and a tab only when there are some, so the usual line stays short.
    const filters = FILTERS.filter((f) => f.id !== 'cancelled' || progress.cancelled > 0).map((f) =>
        f.id === 'pending' && neverStarted ? { ...f, label: 'Not started' } : f
    );

    const run = (
        m: typeof cancelWaiting | typeof retryFailed,
        verb: string
    ) =>
        m.mutate(runId, {
            onError: (err: Error) => toast.show({ message: `Could not ${verb}`, detail: err.message }),
        });

    return (
        <Box
            component="section"
            aria-label={`For each: ${label}`}
            sx={{
                mt: 3,
                border: `1px solid ${ATLAS_PALETTE.slate10}`,
                borderRadius: '12px',
                background: ATLAS_PALETTE.white,
            }}
        >
            <Box
                sx={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 3,
                    flexWrap: 'wrap',
                    px: 4,
                    pt: 3,
                }}
            >
                <Box>
                    <Typography variant="overline" sx={{ color: ATLAS_PALETTE.slate60 }}>
                        {label} · {progress.total} {progress.total === 1 ? 'repo' : 'repos'}
                    </Typography>
                    <Typography sx={{ fontSize: 12, color: ATLAS_PALETTE.slate60 }}>
                        {progress.completed} completed · {progress.skipped} skipped · {progress.running}{' '}
                        running · {progress.needs_attention}{' '}
                        {progress.needs_attention === 1 ? 'needs' : 'need'} attention · {progress.pending} {pendingWord}
                        {progress.cancelled > 0 ? ` · ${progress.cancelled} cancelled` : ''}
                    </Typography>
                    {progress.waiting_reason && (
                        <Typography sx={{ fontSize: 12, color: ATLAS_PALETTE.amber }}>
                            {`Waiting: ${progress.waiting_reason}`}
                        </Typography>
                    )}
                </Box>
                {mayAct && atStep && (
                    <Box sx={{ display: 'flex', gap: 2 }}>
                        {waiting > 0 && (
                            <Button
                                variant="outlined"
                                color="error"
                                disabled={cancelWaiting.isPending}
                                onClick={() => run(cancelWaiting, 'cancel waiting runs')}
                                sx={{ textTransform: 'none', fontWeight: 600 }}
                            >
                                {`Cancel all waiting (${waiting})`}
                            </Button>
                        )}
                        {failed > 0 && (
                            <Button
                                variant="outlined"
                                disabled={retryFailed.isPending}
                                onClick={() => run(retryFailed, 'retry failed')}
                                sx={{ textTransform: 'none', fontWeight: 600 }}
                            >
                                {`Retry failed (${failed})`}
                            </Button>
                        )}
                    </Box>
                )}
            </Box>
            <Tabs
                value={filter}
                onChange={(_e, v: Filter) => setFilter(v)}
                variant="scrollable"
                scrollButtons={false}
                sx={{ px: 2, minHeight: 36 }}
            >
                {filters.map((f) => (
                    <Tab
                        key={f.id}
                        value={f.id}
                        label={`${f.label} · ${count(f.id)}`}
                        sx={{ textTransform: 'none', minHeight: 36, fontSize: 13 }}
                    />
                ))}
            </Tabs>
            {shown.map((r) => {
                const pr = r.child?.pr_url;
                return (
                    <Box
                        key={r.repoId}
                        data-testid={`foreach-row-${r.repoId}`}
                        sx={{
                            display: 'grid',
                            gridTemplateColumns: 'minmax(0, 1fr) auto auto auto',
                            alignItems: 'center',
                            gap: 3,
                            px: 4,
                            py: 2,
                            borderTop: `1px solid ${ATLAS_PALETTE.slate06}`,
                        }}
                    >
                        <Typography sx={{ fontSize: 13, fontWeight: 600, fontFamily: TYPOGRAPHY.fontFamilyMono }}>
                            {r.repoName}
                        </Typography>
                        <Typography sx={{ fontSize: 12, fontWeight: 700, color: STATE_COLOR[r.state] }}>
                            {stateLabel(r.state)}
                        </Typography>
                        {pr && isSafeHref(pr) ? (
                            <Link href={safeHref(pr)} target="_blank" rel="noreferrer" sx={{ fontSize: 12 }}>
                                PR
                            </Link>
                        ) : (
                            <span />
                        )}
                        {r.child ? (
                            <Link
                                component={RouterLink}
                                to={`/workflows/${r.child.workflow_id}/runs/${r.child.id}`}
                                sx={{ fontSize: 12 }}
                            >
                                Open run
                            </Link>
                        ) : (
                            <span />
                        )}
                    </Box>
                );
            })}
        </Box>
    );
}
