import { useMemo, useState } from 'react';
import { Link as RouterLink, useNavigate, useParams } from 'react-router-dom';
import { ReactFlowProvider } from '@xyflow/react';
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import Button from '@mui/material/Button';
import Alert from '@mui/material/Alert';
import Link from '@mui/material/Link';
import CircularProgress from '@mui/material/CircularProgress';
import type {
    IWorkflowGraph,
    IWorkflowRunDetail,
    IWorkflowConditionResult,
    IWorkflowRunStep,
    IWorkflowRunSummary,
} from '@atlas/shared';
import {
    useResumeWorkflowRun,
    useStopWorkflowRun,
    useWorkflowRun,
    useWorkflowRunGateResults,
    useWorkflows,
} from '../../hooks/useWorkflows.js';
import type { GateResultRow } from '../../api/types.js';
import { useAgents } from '../../hooks/useAgents.js';
import { useIssues } from '../../hooks/useIssues.js';
import { useToast } from '../../hooks/useToast.js';
import { useProjectRole } from '../../hooks/useTeam.js';
import { useCurrentUser } from '../../hooks/useAuth.js';
import { useSetPageTitle } from '../../components/shell/index.js';
import { ConfirmActionModal } from '../../components/ConfirmActionModal.js';
import { FixHint } from '../../components/FixHint.js';
import { Breadcrumb } from '../../components/Breadcrumb.js';
import { PAGE_TITLE_SX } from '../../components/PageHeader.js';
import { COLOR } from '../../theme/colors.js';
import { font } from '@sspart/core/tokens';
import { runStatusPaletteEntry } from '../../theme/runStatusPalette.js';
import { formatCostUsd } from '../../utils/formatCost.js';
import { formatAbsolute, relativeTime } from '../../utils/time.js';
import { WorkflowCanvas } from './WorkflowCanvas.js';
import { WorkflowRunStatusChip } from './WorkflowRunStatusChip.js';
import { ForeachPanel } from './ForeachPanel.js';
import { RunChangesSection } from './RunChangesSection.js';
import { nodeRunStates, toFlow } from './graph.js';
import { durationLabel, itemPathIn } from './labels.js';
import { agentRunPath } from '../../utils/itemPath.js';
import { isSafeHref, safeHref } from '../../utils/safeHref.js';

/**
 * How a gate verdict reads at a glance.
 *
 * `skipped` is its own colour on purpose. It exits 0 and takes the pass edge,
 * but it means "I had nothing I could check" — not "I checked and it is fine".
 * Showing both as green is how `gate-visual` reported a pass on the one
 * golden-set fixture built to exercise it, and how a red suite reached the end
 * of a run behind four green rows.
 */
const GATE_VERDICT: Record<GateResultRow['verdict'], { label: string; color: string }> = {
    pass: { label: 'passed', color: COLOR.brand.fg },
    fail: { label: 'failed', color: COLOR.error.fg },
    skipped: { label: 'skipped', color: COLOR.text.secondary },
    unavailable: { label: 'could not run', color: COLOR.text.secondary },
    needs_review: { label: 'needs review', color: COLOR.warning.fg },
};

function GateRow({ gate, stepName }: { gate: GateResultRow; stepName: string }) {
    const v = GATE_VERDICT[gate.verdict];
    return (
        <Box sx={{ px: 2, py: 1, borderTop: `1px solid ${COLOR.border.base}` }}>
            <Box sx={{ display: 'flex', alignItems: 'baseline', gap: 0.75, flexWrap: 'wrap' }}>
                <Typography sx={{ fontSize: 13, fontWeight: 600 }}>{stepName}</Typography>
                <Typography sx={{ fontSize: 12, fontWeight: 700, color: v.color }}>
                    {v.label}
                </Typography>
                {gate.repo_name && (
                    <Typography sx={{ fontSize: 12, color: COLOR.text.secondary }}>
                        {gate.repo_name}
                    </Typography>
                )}
                {gate.exit_code != null && (
                    <Typography sx={{ fontSize: 12, color: COLOR.text.secondary }}>
                        exit {gate.exit_code}
                    </Typography>
                )}
            </Box>
            {/* What Atlas actually ran on the machine, as the Owner typed it on the step. */}
            {gate.command && (
                <Typography
                    sx={{
                        fontSize: 12,
                        fontFamily: 'monospace',
                        color: COLOR.text.secondary,
                        mt: 0.25,
                        overflowWrap: 'anywhere',
                    }}
                >
                    {gate.command}
                </Typography>
            )}
            {/* The tail of the script's own words. For a skip this is the REASON. */}
            {gate.output_tail && (
                <Typography
                    component="pre"
                    sx={{
                        m: 0,
                        mt: 0.25,
                        fontSize: 12,
                        fontFamily: 'monospace',
                        whiteSpace: 'pre-wrap',
                        color: COLOR.text.secondary,
                        maxHeight: 160,
                        overflowY: 'auto',
                    }}
                >
                    {gate.output_tail}
                </Typography>
            )}
            {gate.log_path && (
                <Typography
                    sx={{
                        fontSize: 12,
                        fontFamily: 'monospace',
                        color: COLOR.text.secondary,
                        mt: 0.25,
                    }}
                >
                    Full output: {gate.log_path}
                </Typography>
            )}
        </Box>
    );
}

function GatesSection({ runId, graph }: { runId: string; graph: IWorkflowGraph }) {
    const { data: gates } = useWorkflowRunGateResults(runId);
    if (!gates || gates.length === 0) return null;
    const nameOf = (nodeId: string | null) => {
        const node = graph.nodes.find((n) => n.id === nodeId);
        return node?.label?.trim() || nodeId || 'Script';
    };
    const skipped = gates.filter((g) => g.verdict === 'skipped').length;
    return (
        <>
            <Typography
                variant='caption'
                sx={{ display: 'block', px: 2, pt: 1.5, color: COLOR.text.secondary }}
            >
                Checks · {gates.length}
                {skipped > 0 ? ` · ${skipped} skipped` : ''}
            </Typography>
            {gates.map((g) => (
                <GateRow key={g.id} gate={g} stepName={nameOf(g.node_id)} />
            ))}
        </>
    );
}

/** Each Condition evaluation: which way it went and the value it read. */
function ConditionsSection({ conditions }: { conditions: IWorkflowConditionResult[] }) {
    if (conditions.length === 0) return null;
    return (
        <>
            <Typography
                variant='caption'
                sx={{ display: 'block', px: 2, pt: 1.5, color: COLOR.text.secondary }}
            >
                Conditions · {conditions.length}
            </Typography>
            {conditions.map((c, i) => (
                <Box
                    key={`${c.node_id}-${c.at}-${i}`}
                    data-testid={`wf-condition-${c.node_id}`}
                    sx={{ px: 2, py: 1, borderTop: `1px solid ${COLOR.border.base}` }}
                >
                    <Typography sx={{ fontSize: 13, fontWeight: 600, color: COLOR.text.primary }}>
                        {c.result ? 'true' : 'false'}
                        <Box component="span" sx={{ fontWeight: 400, color: COLOR.text.secondary }}>
                            {' '}— took the {c.result ? 'true (pass)' : 'false (fail)'} connection
                        </Box>
                    </Typography>
                    <Typography
                        sx={{ fontSize: 12, fontFamily: 'monospace', color: COLOR.text.secondary, overflowWrap: 'anywhere' }}
                    >
                        {c.detail}
                    </Typography>
                </Box>
            ))}
        </>
    );
}

function StepRow({ step, onOpen }: { step: IWorkflowRunStep; onOpen: () => void }) {
    const tone = runStatusPaletteEntry(step.status);
    const note = [step.outcome_summary, step.outcome_reason].filter(Boolean).join(' — ');
    return (
        <Box
            role="button"
            tabIndex={0}
            onClick={onOpen}
            onKeyDown={(e) => {
                if (e.key === 'Enter') onOpen();
            }}
            data-testid={`wf-step-${step.id}`}
            sx={{
                display: 'grid',
                gridTemplateColumns: '12px minmax(0, 1fr) auto',
                gap: 1.5,
                px: 2,
                py: 1.5,
                cursor: 'pointer',
                borderTop: `1px solid ${COLOR.border.base}`,
                '&:first-of-type': { borderTop: 0 },
                '&:hover': { background: COLOR.neutral.bg },
            }}
        >
            <Box sx={{ width: 10, height: 10, mt: 0.5, borderRadius: '50%', background: tone.dot }} />
            <Box sx={{ minWidth: 0 }}>
                <Box sx={{ display: 'flex', alignItems: 'baseline', gap: 1, flexWrap: 'wrap' }}>
                    <Typography
                        sx={{ fontSize: 13.5, fontWeight: 600, color: COLOR.text.primary }}
                    >
                        {step.agent_name ?? step.agent_id}
                    </Typography>
                    {/* Body text: the pastel pill's fg fails contrast on the dark canvas; the dot carries the hue. */}
                    <Typography sx={{ fontSize: 11, fontWeight: 600, color: COLOR.text.secondary }}>
                        {step.status.replace('_', ' ')}
                    </Typography>
                    {step.outcome_kind && (
                        <Typography
                            sx={{
                                fontSize: 11,
                                fontFamily: font.mono,
                                color: COLOR.text.secondary,
                            }}
                        >
                            outcome: {step.outcome_kind}
                        </Typography>
                    )}
                </Box>
                {note && (
                    <Typography sx={{ fontSize: 12.5, color: COLOR.text.secondary, mt: 0.5 }}>
                        {note}
                    </Typography>
                )}
                <Typography
                    sx={{
                        fontSize: 11,
                        fontFamily: font.mono,
                        color: COLOR.text.secondary,
                        mt: 0.5,
                    }}
                >
                    {[step.cli, step.model, step.effort && `${step.effort} effort`]
                        .filter(Boolean)
                        .join(' · ')}
                </Typography>
            </Box>
            <Box sx={{ textAlign: 'right' }}>
                <Typography
                    sx={{
                        fontSize: 12,
                        fontFamily: font.mono,
                        color: COLOR.text.primary,
                    }}
                >
                    {durationLabel(step.started_at, step.completed_at)}
                </Typography>
                <Typography
                    sx={{
                        fontSize: 11,
                        fontFamily: font.mono,
                        color: COLOR.text.secondary,
                    }}
                >
                    {formatCostUsd(step.total_cost_usd)}
                </Typography>
            </Box>
        </Box>
    );
}

/** One sub-task's run inside a Task run; opens that run's own view. */
function ChildRow({ child, onOpen }: { child: IWorkflowRunSummary; onOpen: () => void }) {
    return (
        <Box
            role="button"
            tabIndex={0}
            onClick={onOpen}
            onKeyDown={(e) => {
                if (e.key === 'Enter') onOpen();
            }}
            data-testid={`wf-child-${child.id}`}
            sx={{
                display: 'grid',
                gridTemplateColumns: 'minmax(0, 1fr) auto',
                gap: 1.5,
                px: 2,
                py: 1.25,
                cursor: 'pointer',
                borderTop: `1px solid ${COLOR.border.base}`,
                '&:hover': { background: COLOR.neutral.bg },
            }}
        >
            <Box sx={{ minWidth: 0 }}>
                <Typography
                    sx={{
                        fontSize: 11,
                        fontFamily: font.mono,
                        color: COLOR.text.secondary,
                    }}
                >
                    {child.item_id}
                </Typography>
                <Typography
                    sx={{
                        fontSize: 13,
                        fontWeight: 600,
                        color: COLOR.text.primary,
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                    }}
                >
                    {child.item_title ?? 'Sub-task'}
                </Typography>
            </Box>
            <WorkflowRunStatusChip status={child.status} />
        </Box>
    );
}

/**
 * The run payload names no runner, so this reads the steps: a simulated
 * agent step (runner started with ATLAS_AI_ENABLED=false, or AI off on the
 * server) always reports the summary "Simulated run.".
 */
function SimulatedBanner({ run }: { run: IWorkflowRunDetail }) {
    if (!run.steps.some((s) => s.outcome_summary?.startsWith('Simulated run'))) return null;
    return (
        <Alert severity="warning" sx={{ mb: 1.5 }}>Simulated run: its agent steps did not call a real AI CLI. The runner was started with{' '}
            <Box component="code">ATLAS_AI_ENABLED=false</Box>; restart it without that to do real work.
                    </Alert>
    );
}

function RunBanner({ run, itemPath }: { run: IWorkflowRunDetail; itemPath: string | null }) {
    if (run.status === 'waiting_for_owner') {
        return (
            <Alert severity="warning" sx={{ mb: 1.5 }}>
                {run.park_reason && (
                    <Box component="span" sx={{ display: 'block', fontWeight: 600, mb: 0.25 }}>
                        {run.park_reason}
                    </Box>
                )}
                {run.park_hint && (
                    <Box sx={{ mb: 0.5 }}>
                        <FixHint hint={run.park_hint} />
                    </Box>
                )}The run is waiting for you.{' '}
                {run.item_id ? (
                    <>
                        Reply on the item to continue
                        {itemPath && (
                            <>
                                {' — '}
                                <Link component={RouterLink} to={itemPath}>
                                    open {run.item_id}
                                </Link>
                            </>
                        )}
                        .
                    </>
                ) : (
                    'Resume it when you are ready.'
                )}
            </Alert>
        );
    }
    if (run.status === 'completed' && run.pr_url) {
        return (
            <Alert severity="success" sx={{ mb: 1.5 }}>Delivered —{' '}
                <Link href={safeHref(run.pr_url)} target="_blank" rel="noreferrer">
                    open the pull request
                </Link>
            </Alert>
        );
    }
    if (run.status === 'error') {
        return (
            <Alert severity="error" sx={{ mb: 1.5 }}>The run stopped on an error. Check the failed step's log.
                            </Alert>
        );
    }
    return null;
}

function VariablesSection({ vars }: { vars: Record<string, string> }) {
    const [open, setOpen] = useState(false);
    const entries = Object.entries(vars);
    if (entries.length === 0) return null;
    return (
        <Box sx={{ mt: 1.5 }}>
            <Button
                onClick={() => setOpen((o) => !o)}
                aria-expanded={open}
                endIcon={
                    <Box component="span" className="material-symbols-rounded" aria-hidden>
                        {open ? 'expand_more' : 'chevron_right'}
                    </Box>
                }
                sx={{ textTransform: 'none', fontWeight: 600 }}
            >
                Variables · {entries.length}
            </Button>
            {open && (
                <Box component="dl" sx={{ m: 0, px: 1, display: 'grid', gridTemplateColumns: 'auto 1fr', columnGap: 2, rowGap: 0.5 }}>
                    {entries.map(([k, v]) => (
                        <Box key={k} sx={{ display: 'contents' }}>
                            <Typography component="dt" sx={{ fontSize: 12, fontFamily: font.mono, color: COLOR.text.secondary }}>
                                {k}
                            </Typography>
                            <Typography component="dd" sx={{ m: 0, fontSize: 12, fontFamily: font.mono, overflowWrap: 'anywhere' }}>
                                {v}
                            </Typography>
                        </Box>
                    ))}
                </Box>
            )}
        </Box>
    );
}

function RunView({ run }: { run: IWorkflowRunDetail }) {
    const navigate = useNavigate();
    const toast = useToast();
    const stop = useStopWorkflowRun();
    const resume = useResumeWorkflowRun();
    const [confirmStop, setConfirmStop] = useState(false);
    const { data: agents = [] } = useAgents();
    const { data: workflows = [] } = useWorkflows(run.project_id);
    const { data: tree } = useIssues({ projectId: run.project_id ?? undefined });

    const { data: gates = [] } = useWorkflowRunGateResults(run.id);

    const flow = useMemo(() => toFlow(run.graph_snapshot), [run.graph_snapshot]);
    const context = useMemo(
        () => ({
            agentsById: new Map(agents.map((a) => [a.id, a])),
            workflowsById: new Map(workflows.map((w) => [w.id, w])),
            errorNodeIds: new Set<string>(),
            runStates: nodeRunStates(run, gates),
            delivery: workflows.find((w) => w.id === run.workflow_id) ?? null,
        }),
        [agents, run, workflows, gates]
    );
    // Steps here are agent steps; a run of only Scripts, actions, Conditions or
    // repo runs has other things to show, so it is not "nothing started".
    const nothingElse =
        run.children.length === 0 && run.repo_children.length === 0 && run.conditions.length === 0 && gates.length === 0;
    // A For-each run with nothing else to list here would leave this panel blank.
    const onlyRepoRuns =
        run.repo_children.length > 0 && run.children.length === 0 && run.conditions.length === 0 && gates.length === 0;
    const itemPath = run.item_id ? itemPathIn(tree, run.item_id) : null;
    const live = run.status === 'running' || run.status === 'waiting_for_owner';
    // (authz-routes ownTask): viewers only read; a member stops or
    // resumes runs on Tasks they own or nobody owns; project admins on any.
    const { canWrite, canAdmin } = useProjectRole(run.project_id ?? undefined);
    const me = useCurrentUser();
    const owner = run.item_owner_user_id;
    const mayAct = canAdmin || (canWrite && (owner === null || !me || owner === me.id));

    const act = (m: typeof stop, verb: string) =>
        m.mutate(run.id, {
            onError: (err) => toast.show({ message: `Could not ${verb} run`, detail: err.message }),
        });

    return (
        <Box sx={{ px: { xs: 1.5, md: 4 }, py: 2 }}>
            <Box
                sx={{
                    display: 'flex',
                    alignItems: 'flex-end',
                    justifyContent: 'space-between',
                    gap: 1.5,
                    flexWrap: 'wrap',
                    mb: 1.5,
                }}
            >
                <Box sx={{ minWidth: 0 }}>
                    <Breadcrumb
                        items={[
                            { label: 'Workflows', to: '/workflows' },
                            {
                                label: run.workflow_name,
                                to: `/workflows/${run.workflow_id}?tab=runs`,
                            },
                            { label: 'Run' },
                        ]}
                        after={
                            run.parent_workflow_run_id && (
                                // The run page reads only :runId, so any workflow id in the path resolves.
                                <Link
                                    component={RouterLink}
                                    to={`/workflows/${run.workflow_id}/runs/${run.parent_workflow_run_id}`}
                                    underline="hover"
                                    sx={{ fontSize: 13 }}
                                >
                                    {run.repo_id ? 'part of the For-each run' : 'part of the Task run'}
                                </Link>
                            )
                        }
                    />
                    <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                        <Typography variant='h3' sx={PAGE_TITLE_SX} component='h1'>
                            {run.item_title ?? run.repo_name ?? 'Project run'}
                        </Typography>
                        <WorkflowRunStatusChip status={run.status} />
                    </Box>
                    <Typography sx={{ fontSize: 13, color: COLOR.text.secondary, mt: 0.5 }}>
                        {run.item_id && itemPath ? (
                            <Link
                                component={RouterLink}
                                to={itemPath}
                                sx={{ fontFamily: font.mono }}
                            >
                                {run.item_id}
                            </Link>
                        ) : (
                            <Box component="span" sx={{ fontFamily: font.mono }}>
                                {run.item_id ?? run.id.slice(0, 8)}
                            </Box>
                        )}
                        {' · started '}
                        <Box component="span" title={formatAbsolute(run.started_at)}>
                            {relativeTime(run.started_at)}
                        </Box>
                        {' · '}
                        <Box component="span" sx={{ fontFamily: font.mono }}>
                            {durationLabel(run.started_at, run.finished_at)} ·{' '}
                            {formatCostUsd(run.total_cost_usd)}
                            {run.loop_count > 0
                                ? ` · ${run.loop_count} loop${run.loop_count === 1 ? '' : 's'}`
                                : ''}
                        </Box>
                        {run.branch && (
                            <>
                                {' · '}
                                <Box
                                    component="span"
                                    sx={{ fontFamily: font.mono }}
                                >
                                    {run.branch}
                                </Box>
                            </>
                        )}
                    </Typography>
                </Box>
                <Box sx={{ display: 'flex', gap: 1 }}>
                    {mayAct && run.status === 'waiting_for_owner' && (
                        <Button
                            variant="contained"
                            onClick={() => act(resume, 'resume')}
                            disabled={resume.isPending}
                            sx={{
                                textTransform: 'none',
                                fontWeight: 600,
                                bgcolor: COLOR.brand.fill,
                                boxShadow: 'none',
                                '&:hover': { bgcolor: COLOR.brand.fillHover, boxShadow: 'none' },
                            }}
                        >
                            Resume
                        </Button>
                    )}
                    {mayAct && live && (
                        <Button
                            variant="outlined"
                            color="error"
                            onClick={() => setConfirmStop(true)}
                            disabled={stop.isPending}
                            sx={{ textTransform: 'none', fontWeight: 600 }}
                        >
                            Stop
                        </Button>
                    )}
                    <ConfirmActionModal
                        open={confirmStop}
                        title="Stop this run?"
                        body="The run is cancelled and any step still working is killed. Commits already on the branch stay. Starting again begins a new run."
                        confirmLabel="Stop run"
                        tone="destructive"
                        busy={stop.isPending}
                        onCancel={() => setConfirmStop(false)}
                        onConfirm={() => {
                            setConfirmStop(false);
                            act(stop, 'stop');
                        }}
                    />
                    {run.pr_url && isSafeHref(run.pr_url) && (
                        <Button
                            variant="outlined"
                            href={run.pr_url}
                            target="_blank"
                            rel="noreferrer"
                            sx={{ textTransform: 'none', fontWeight: 600 }}
                        >
                            Pull request
                        </Button>
                    )}
                </Box>
            </Box>

            <SimulatedBanner run={run} />
            <RunBanner run={run} itemPath={itemPath} />

            <Box
                sx={{
                    display: 'grid',
                    gap: 1.5,
                    gridTemplateColumns: { xs: 'minmax(0, 1fr)', lg: 'minmax(0, 1fr) 380px' },
                }}
            >
                <Box sx={{ height: { xs: 360, md: 'calc(100vh - 280px)' }, minHeight: 360 }}>
                    <ReactFlowProvider>
                        <WorkflowCanvas
                            nodes={flow.nodes}
                            edges={flow.edges}
                            context={context}
                            readOnly
                        />
                    </ReactFlowProvider>
                </Box>
                <Box
                    component="section"
                    aria-label="Steps"
                    sx={{
                        border: `1px solid ${COLOR.border.base}`,
                        borderRadius: '12px',
                        background: COLOR.bg.elevated,
                        overflowY: 'auto',
                        maxHeight: { lg: 'calc(100vh - 280px)' },
                    }}
                >
                    {/* A run whose work so far is all elsewhere (sub-tasks, repo runs, checks) has no steps of its own to list. */}
                    {(run.steps.length > 0 || nothingElse) && (
                        <Typography
                            variant='caption'
                            sx={{ display: 'block', px: 2, pt: 1.5, color: COLOR.text.secondary }}
                        >
                            Steps · {run.steps.length}
                        </Typography>
                    )}
                    {run.steps.length === 0
                        ? nothingElse
                            ? (
                                  <Typography
                                      sx={{ px: 2, py: 1.5, fontSize: 13, color: COLOR.text.secondary }}
                                  >
                                      No steps have started yet.
                                  </Typography>
                              )
                            : onlyRepoRuns && (
                                  <Typography
                                      sx={{ px: 2, py: 1.5, fontSize: 13, color: COLOR.text.secondary }}
                                  >
                                      This run's work is its repo runs, listed below. Open one for its steps.
                                  </Typography>
                              )
                        : run.steps.map((s) => (
                              <StepRow
                                  key={s.id}
                                  step={s}
                                  onOpen={() => navigate(agentRunPath(s.agent_id, s.id))}
                              />
                          ))}
                    {/* A check's checker step appears above; this section shows
                        the command Atlas actually ran, its exit code, and skips. */}
                    <GatesSection runId={run.id} graph={run.graph_snapshot} />
                    <ConditionsSection conditions={run.conditions} />
                    {run.children.length > 0 && (
                        <>
                            <Typography
                                variant='caption'
                                sx={{
                                    display: 'block',
                                    px: 2,
                                    pt: 1.5,
                                    color: COLOR.text.secondary,
                                }}
                            >
                                Sub-tasks ·{' '}
                                {run.children.filter((c) => c.status === 'completed').length} of{' '}
                                {run.children.length} done
                            </Typography>
                            {run.children.map((c) => (
                                <ChildRow
                                    key={c.id}
                                    child={c}
                                    onOpen={() =>
                                        navigate(`/workflows/${c.workflow_id}/runs/${c.id}`)
                                    }
                                />
                            ))}
                        </>
                    )}
                </Box>
            </Box>
            {run.foreach.map((p) => (
                <ForeachPanel
                    key={p.node_id}
                    runId={run.id}
                    progress={p}
                    repoChildren={run.repo_children}
                    graph={run.graph_snapshot}
                    mayAct={mayAct}
                    atStep={live && run.current_node_id === p.node_id}
                    ended={!live}
                />
            ))}
            <VariablesSection vars={run.vars} />
            <RunChangesSection runId={run.id} />
        </Box>
    );
}

export function WorkflowRunDetail() {
    const { runId = '' } = useParams<{ id: string; runId: string }>();
    const { data: run, isLoading } = useWorkflowRun(runId);
    useSetPageTitle(run?.workflow_name ?? 'Workflow run', 'Workflow run');

    if (isLoading) {
        return (
            <Box sx={{ p: 4, display: 'flex', justifyContent: 'center' }}>
                <CircularProgress size={32} sx={{ color: COLOR.brand.fg }} />
            </Box>
        );
    }
    if (!run) {
        return (
            <Box sx={{ px: { xs: 1.5, md: 4 }, py: 2 }}>
                <Typography sx={{ fontSize: 16, color: COLOR.text.secondary }}>
                    Workflow run not found.
                </Typography>
            </Box>
        );
    }
    return <RunView run={run} />;
}
