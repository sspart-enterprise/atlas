import { useMemo, useState } from 'react';
import { Link as RouterLink } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Link from '@mui/material/Link';
import MenuItem from '@mui/material/MenuItem';
import Select from '@mui/material/Select';
import Skeleton from '@mui/material/Skeleton';
import { useAgents } from '../hooks/useAgents.js';
import { useProjects } from '../hooks/useProjects.js';
import { useToast } from '../hooks/useToast.js';
import { useProjectRoles, useUserNames } from '../hooks/useTeam.js';
import { useCurrentUser } from '../hooks/useAuth.js';
import type { ITask } from '@atlas/shared';
import { useWorkflowQueue } from '../hooks/useWorkflowQueue.js';
import {
    useSetItemWorkflow,
    useStartWorkflowRun,
    useUpdateWorkflow,
} from '../hooks/useWorkflows.js';
import { EmptyState } from '../components/EmptyState.js';
import { FixHint } from '../components/FixHint.js';
import { useSetPageTitle } from '../components/shell/index.js';
import { WorkflowQueueCard } from './queue/WorkflowQueueCard.js';
import { UnassignedTasks } from './queue/UnassignedTasks.js';
import { PageHeader } from '../components/PageHeader.js';

const GRID_SX = {
    display: 'grid',
    gridTemplateColumns: { xs: '1fr', lg: 'repeat(2, minmax(0, 1fr))' },
    gap: 1.5,
} as const;

export function Queue() {
    useSetPageTitle('Queue');
    const toast = useToast();
    const queryClient = useQueryClient();
    const [projectId, setProjectId] = useState('');
    const { data, isLoading, error } = useWorkflowQueue(projectId || null);
    const { data: projects = [] } = useProjects();
    const { data: agents = [] } = useAgents();
    const updateWorkflow = useUpdateWorkflow();
    const startRun = useStartWorkflowRun();
    const setItemWorkflow = useSetItemWorkflow();
    const me = useCurrentUser();
    const roleOf = useProjectRoles(projects.map((p) => p.id));
    // Mirrors the API (authz-routes ownTask): admins start any Task, members their own or an unowned one.
    const mayStart = (t: ITask) => {
        const r = roleOf(t.project_id);
        const owner = t.owner_user_id ?? null;
        return r.canAdmin || (r.canWrite && (owner === null || !me || owner === me.id));
    };

    const agentsById = useMemo(() => new Map(agents.map((a) => [a.id, a])), [agents]);
    const projectName = useMemo(() => {
        const byId = new Map(projects.map((p) => [p.id, p.name]));
        return (id: string | null) => (id ? (byId.get(id) ?? 'Unknown project') : 'No project');
    }, [projects]);

    const entries = data?.workflows ?? [];
    const unassigned = data?.unassigned ?? [];
    const nameOf = useUserNames();
    // A queued Task runs on its owner's runner, or a shared one its project allows; with none free it waits.
    const waitingOwners = (data?.owners_without_runner ?? []).map((id) => {
        const reason = data?.runner_wait_reasons?.[id];
        return {
            id,
            text: `Waiting for a runner for ${nameOf(id) ?? 'someone'}${reason ? `: ${reason}` : ''}`,
            hint: data?.runner_wait_hints?.[id],
        };
    });
    const total = (k: 'running' | 'queued' | 'waiting') =>
        entries.reduce((n, e) => n + e[k].length, 0);
    const stats = [
        ['running', total('running')],
        ['queued', total('queued')],
        ['waiting on you', total('waiting')],
        ['need a workflow', unassigned.length],
    ] as const;

    // SSE refreshes the queue as well; this keeps the page right without it.
    const mutateOpts = (failure: string) => ({
        onSuccess: () => void queryClient.invalidateQueries({ queryKey: ['workflow-queue'] }),
        onError: (err: Error) => toast.show({ message: failure, detail: err.message }),
    });

    return (
        <Box sx={{ px: { xs: 1.5, md: 4 }, py: 2 }}>
            <PageHeader
                icon="schedule"
                title="Queue"
                subtitle={<>{stats.map(([label, n]) => `${n} ${label}`).join(' · ')}</>}
                actions={
                    <>
                        <Select
                            size="small"
                            value={projectId}
                            displayEmpty
                            onChange={(e) => setProjectId(e.target.value)}
                            inputProps={{ 'aria-label': 'Project' }}
                            sx={{ fontSize: 13, minWidth: 180 }}
                        >
                            <MenuItem value="">All projects</MenuItem>
                            {projects.map((p) => (
                                <MenuItem key={p.id} value={p.id}>
                                    {p.name}
                                </MenuItem>
                            ))}
                        </Select>
                    </>
                }
            />

            {waitingOwners.length > 0 && (
                <Alert severity="info" sx={{ mb: 1.5 }}>
                    {waitingOwners.map((w) => (
                        <Box key={w.id} sx={{ mb: 0.5 }}>
                            {w.text}
                            <FixHint hint={w.hint} />
                        </Box>
                    ))}
                    Their queued Tasks start when one of their runners, or a shared runner the project allows, is
                    online and free (
                    <Link component={RouterLink} to="/runners">
                        My runners
                    </Link>
                    ).
                </Alert>
            )}
            {error ? (
                <Alert severity="error">Couldn&apos;t load the queue: {error.message}</Alert>
            ) : isLoading ? (
                <Box sx={GRID_SX}>
                    {Array.from({ length: 2 }).map((_, i) => (
                        <Skeleton
                            key={i}
                            variant="rounded"
                            height={220}
                            sx={{ borderRadius: '12px' }}
                        />
                    ))}
                </Box>
            ) : entries.length === 0 ? (
                <EmptyState
                    variant="dashed"
                    icon={
                        <Box
                            component="span"
                            className="material-symbols-rounded"
                            aria-hidden="true"
                            sx={{ fontSize: 32 }}
                        >
                            account_tree
                        </Box>
                    }
                    title="No workflows yet"
                    description="A workflow runs the ready Tasks you queue for it, a few at a time. Create one and your queue shows up here."
                    actions={
                        <Button variant="outlined" component={RouterLink} to="/workflows">
                            Go to workflows
                        </Button>
                    }
                />
            ) : (
                <Box sx={GRID_SX}>
                    {entries.map((entry) => (
                        <WorkflowQueueCard
                            key={entry.workflow.id}
                            entry={entry}
                            projectName={projectName(entry.workflow.project_id)}
                            agentsById={agentsById}
                            starting={startRun.isPending}
                            mayStart={mayStart}
                            waitReasons={data?.task_wait_reasons ?? {}}
                            waitHints={data?.task_wait_hints}
                            onToggleActive={
                                roleOf(entry.workflow.project_id).canAdmin
                                    ? (active) =>
                                          updateWorkflow.mutate(
                                              {
                                                  id: entry.workflow.id,
                                                  input: { status: active ? 'active' : 'inactive' },
                                              },
                                              mutateOpts('Could not change the workflow')
                                          )
                                    : undefined
                            }
                            onStart={(taskId) =>
                                startRun.mutate(
                                    { workflowId: entry.workflow.id, itemId: taskId },
                                    mutateOpts('Could not start the workflow')
                                )
                            }
                        />
                    ))}
                </Box>
            )}

            <UnassignedTasks
                tasks={unassigned}
                workflows={entries.map((e) => e.workflow).filter((w) => w.input_kind === 'item')}
                projectName={projectName}
                mayPick={(t) => roleOf(t.project_id).canWrite}
                onPick={(itemId, workflowId) =>
                    setItemWorkflow.mutate(
                        { itemId, workflowId },
                        mutateOpts('Could not queue the Task')
                    )
                }
            />
        </Box>
    );
}
