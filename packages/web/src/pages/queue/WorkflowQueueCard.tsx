import type { ReactNode } from 'react';
import { Link as RouterLink } from 'react-router-dom';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import LinearProgress from '@mui/material/LinearProgress';
import Link from '@mui/material/Link';
import Switch from '@mui/material/Switch';
import Typography from '@mui/material/Typography';
import type { IFailureHint, ITask, IWorkflowQueueEntry, IWorkflowRunSummary } from '@atlas/shared';
import { FixHint } from '../../components/FixHint.js';
import { COLOR } from '../../theme/colors.js';
import { font } from '@sspart/core/tokens';
import { itemPath } from '../../utils/itemPath.js';
import { formatAbsolute } from '../../utils/time.js';
import { TRIGGER_LABEL, agentLabel } from '../workflows/labels.js';
import { PriorityChip } from '../../components/PriorityChip.js';
import { WorkflowRunStatusChip } from '../workflows/WorkflowRunStatusChip.js';
import type { AgentSummary } from '../../api/types.js';

interface Props {
    entry: IWorkflowQueueEntry;
    projectName: string;
    agentsById: Map<string, AgentSummary>;
    /** Omit when the viewer may not edit this workflow. */
    onToggleActive?: ((active: boolean) => void) | undefined;
    onStart: (taskId: string) => void;
    /** Own-Task rule: who may start this queued Task. */
    mayStart: (task: ITask) => boolean;
    starting: boolean;
    /** Why dispatch skips a queued Task right now, by Task id. */
    waitReasons: Record<string, string>;
    /** The fix for each wait reason, same keys (worked out for the viewer by the server). */
    waitHints?: Record<string, IFailureHint> | undefined;
}

const NODE_LABEL = {
    start: 'Starting',
    owner: 'Task owner',
    subtasks: 'Sub-tasks',
    // A Script step runs a command, not an agent, so the queue shows that a
    // command is running rather than who is working.
    script: 'Running script',
    foreach: 'Looping over repos',
    condition: 'Checking a condition',
    http: 'Sending a request',
    extract: 'Reading a file',
    end: 'Delivering',
} as const;

function stepName(run: IWorkflowRunSummary, agentsById: Map<string, AgentSummary>): string {
    const node = run.graph_snapshot.nodes.find((n) => n.id === run.current_node_id);
    if (!node) return NODE_LABEL.start;
    if (node.type === 'agent')
        return node.agent_id ? agentLabel(node.agent_id, agentsById) : 'Agent';
    return NODE_LABEL[node.type];
}

function TaskRef({ id, title }: { id: string | null; title: string | null }) {
    if (!id) {
        return (
            <Typography sx={{ flex: 1, fontSize: 13, color: COLOR.text.secondary }}>Project run
                            </Typography>
        );
    }
    return (
        <Link
            component={RouterLink}
            to={itemPath('task', id)}
            underline="hover"
            sx={{ display: 'flex', gap: 0.75, minWidth: 0, flex: 1, color: COLOR.text.primary }}
        >
            <Box
                component="span"
                sx={{
                    fontFamily: font.mono,
                    fontSize: 12,
                    color: COLOR.text.secondary,
                    flexShrink: 0,
                }}
            >
                {id}
            </Box>
            <Box
                component="span"
                sx={{
                    fontSize: 13,
                    whiteSpace: 'nowrap',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                }}
            >
                {title}
            </Box>
        </Link>
    );
}

function RunLink({ run }: { run: IWorkflowRunSummary }) {
    return (
        <Link
            component={RouterLink}
            to={`/workflows/${run.workflow_id}/runs/${run.id}`}
            underline="hover"
            sx={{ fontSize: 12, flexShrink: 0 }}
        >
            Open run
        </Link>
    );
}

function Row({ children }: { children: ReactNode }) {
    return (
        <Box
            component="li"
            sx={{
                display: 'flex',
                alignItems: 'center',
                flexWrap: 'wrap',
                gap: 1,
                py: 0.75,
                borderTop: `1px solid ${COLOR.border.base}`,
            }}
        >
            {children}
        </Box>
    );
}

function Section({
    label,
    count,
    children,
}: {
    label: string;
    count: number;
    children: ReactNode;
}) {
    if (count === 0) return null;
    return (
        <Box>
            <Typography variant='caption' sx={{ color: COLOR.text.secondary }}>
                {label}{' '}
                <Box component="span" sx={{ fontFamily: font.mono }}>
                    {count}
                </Box>
            </Typography>
            <Box component="ul" sx={{ listStyle: 'none', m: 0, p: 0 }}>
                {children}
            </Box>
        </Box>
    );
}

export function WorkflowQueueCard({
    entry,
    projectName,
    agentsById,
    onToggleActive,
    onStart,
    mayStart,
    starting,
    waitReasons,
    waitHints = {},
}: Props) {
    const { workflow: wf, running, waiting, queued } = entry;
    const active = wf.status === 'active';
    const free = wf.max_parallel_runs - running.length;
    const trigger =
        wf.trigger === 'schedule' && wf.next_run_at
            ? `${TRIGGER_LABEL.schedule} · next ${formatAbsolute(wf.next_run_at)}`
            : TRIGGER_LABEL[wf.trigger];
    // Dispatch only picks up Tasks for active, non-manual workflows.
    const waitsOnYou = !active
        ? 'Paused: these wait until you turn it back on.'
        : wf.trigger === 'manual'
          ? 'Manual: these wait until you start them.'
          : null;

    return (
        <Box
            component="section"
            aria-label={wf.name}
            sx={{
                p: 2,
                borderRadius: '12px',
                background: COLOR.bg.elevated,
                border: `1px solid ${COLOR.border.base}`,
                display: 'flex',
                flexDirection: 'column',
                gap: 1.5,
                minWidth: 0,
            }}
        >
            <Box sx={{ display: 'flex', alignItems: 'flex-start', gap: 1.25 }}>
                <Box sx={{ flex: 1, minWidth: 0 }}>
                    <Link
                        component={RouterLink}
                        to={`/workflows/${wf.id}`}
                        underline="hover"
                        sx={{ fontSize: 15, fontWeight: 600, color: COLOR.text.primary }}
                    >
                        {wf.name}
                    </Link>
                    <Typography sx={{ fontSize: 12, color: COLOR.text.secondary }}>
                        {projectName} · {trigger}
                    </Typography>
                </Box>
                <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.25, flexShrink: 0 }}>
                    <Typography
                        sx={{
                            fontSize: 12,
                            color: active ? COLOR.success.text : COLOR.text.secondary,
                        }}
                    >
                        {active ? 'Active' : 'Paused'}
                    </Typography>
                    {onToggleActive && (
                        <Switch
                            size="small"
                            checked={active}
                            onChange={(e) => onToggleActive(e.target.checked)}
                            slotProps={{ input: { 'aria-label': `${wf.name} active` } }}
                        />
                    )}
                </Box>
            </Box>

            <Box>
                <Box sx={{ display: 'flex', justifyContent: 'space-between', mb: 0.5 }}>
                    <Typography sx={{ fontSize: 12, color: COLOR.text.secondary }}>
                        Running
                    </Typography>
                    <Typography
                        sx={{
                            fontSize: 12,
                            fontFamily: font.mono,
                            color: COLOR.text.primary,
                        }}
                    >
                        {running.length} / {wf.max_parallel_runs}
                    </Typography>
                </Box>
                <LinearProgress
                    variant="determinate"
                    value={Math.min(100, (running.length / wf.max_parallel_runs) * 100)}
                    aria-label={`${wf.name} running slots`}
                    sx={{ height: 6, borderRadius: 3, bgcolor: COLOR.neutral.bg }}
                />
            </Box>

            <Section label="Running" count={running.length}>
                {running.map((r) => (
                    <Row key={r.id}>
                        <TaskRef id={r.item_id} title={r.item_title} />
                        <Box
                            component="span"
                            sx={{
                                fontSize: 11.5,
                                px: 0.75,
                                py: 0.125,
                                borderRadius: '6px',
                                background: COLOR.brand.bg,
                                color: COLOR.brand.text,
                                flexShrink: 0,
                            }}
                        >
                            {stepName(r, agentsById)}
                        </Box>
                        <RunLink run={r} />
                    </Row>
                ))}
            </Section>

            <Section label="Waiting on you" count={waiting.length}>
                {waiting.map((r) => (
                    <Row key={r.id}>
                        <TaskRef id={r.item_id} title={r.item_title} />
                        <WorkflowRunStatusChip status={r.status} />
                        <RunLink run={r} />
                        {r.park_reason && (
                            <Typography
                                sx={{
                                    flexBasis: '100%',
                                    fontSize: 12,
                                    color: COLOR.text.secondary,
                                }}
                            >
                                {r.park_reason}
                            </Typography>
                        )}
                        <FixHint hint={r.park_hint} />
                    </Row>
                ))}
            </Section>

            <Section label="Queued" count={queued.length}>
                {waitsOnYou && (
                    <Typography
                        component="li"
                        sx={{ fontSize: 12, color: COLOR.text.secondary, pb: 0.5 }}
                    >
                        {waitsOnYou}
                    </Typography>
                )}
                {queued.map((t, i) => (
                    <Row key={t.id}>
                        <Box
                            component="span"
                            sx={{
                                fontFamily: font.mono,
                                fontSize: 12,
                                color: COLOR.text.tertiary,
                            }}
                        >
                            {i + 1}
                        </Box>
                        <TaskRef id={t.id} title={t.title} />
                        {(t.priority === 'urgent' || t.priority === 'high') && (
                            <PriorityChip priority={t.priority} />
                        )}
                        {free > 0 && mayStart(t) && (
                            <Button
                                size="small"
                                variant="outlined"
                                disabled={starting}
                                onClick={() => onStart(t.id)}
                                sx={{
                                    textTransform: 'none',
                                    fontSize: 12,
                                    py: 0,
                                    minWidth: 0,
                                    flexShrink: 0,
                                }}
                            >
                                Start now
                            </Button>
                        )}
                        {waitReasons[t.id] && (
                            <Typography
                                sx={{
                                    flexBasis: '100%',
                                    fontSize: 12,
                                    color: COLOR.text.secondary,
                                }}
                            >
                                {waitReasons[t.id]}
                            </Typography>
                        )}
                        <FixHint hint={waitHints[t.id]} />
                    </Row>
                ))}
            </Section>

            {running.length + waiting.length + queued.length === 0 && (
                <Typography sx={{ fontSize: 13, color: COLOR.text.secondary }}>
                    Nothing running or queued. Set a ready Task’s workflow to this one to queue it.
                </Typography>
            )}
        </Box>
    );
}
