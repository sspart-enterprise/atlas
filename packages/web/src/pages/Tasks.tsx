import { Suspense, useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react';
import { Link as RouterLink, useNavigate, useSearchParams } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import Button from '@mui/material/Button';
import Link from '@mui/material/Link';
import Skeleton from '@mui/material/Skeleton';
import { useToast } from '../hooks/useToast.js';
import { useQueueItems, useWorkflows } from '../hooks/useWorkflows.js';
import {
    TaskFiltersBar,
    TaskTable,
    ViewModeToggle,
    WorkItemKanban,
    loadViewMode,
    saveViewMode,
    type TaskFilterKey,
    type ViewMode,
    type KanbanItem,
} from '../components/index.js';
import { useTasks, useTransitionTask } from '../hooks/useTasks.js';
import { useProjects } from '../hooks/useProjects.js';
import { useAgents } from '../hooks/useAgents.js';
import { useCurrentUser } from '../hooks/useAuth.js';
import { useProjectRoles } from '../hooks/useTeam.js';
import { ATLAS_PALETTE } from '../theme/tokens.js';
import type { IssueStatus, ITaskListItem, IWorkflow } from '@atlas/shared';
import { PageFab, useSetPageTitle } from '../components/shell/index.js';
import { useIsMobile } from '../hooks/useIsMobile.js';
import { PageHeader } from '../components/PageHeader.js';
import { RetryAlert } from '../components/ApiErrorAlert.js';
import { EmptyState } from '../components/EmptyState.js';
import { lazyNamed } from '../utils/lazyNamed.js';

const NewProjectModal = lazyNamed(() => import('./projects/NewProjectModal.js'), 'NewProjectModal');

// Where the Done list ends: Tasks done over 7 days ago, or past the 500 most
// recently done (`DONE_LIST_CAP` in the API), never load here.
function OlderDoneHint() {
    return (
        <Typography sx={{ fontSize: 11, color: ATLAS_PALETTE.slate60, textAlign: 'center', mt: 2 }}>
            Older done Tasks are in{' '}
            <Link component={RouterLink} to="/search" underline="always">
                Search
            </Link>
        </Typography>
    );
}

// Search matches the id too, so "ETM-1" finds the Task (as the link picker does).
function matchesSearch(t: ITaskListItem, q: string): boolean {
    const needle = q.toLowerCase();
    return [t.id, t.title, t.description].some((v) => v.toLowerCase().includes(needle));
}

function BulkBar({
    selected,
    projectIds,
    onQueue,
    onClear,
    pending,
}: {
    selected: number;
    projectIds: string[];
    onQueue: (workflowId: string) => void;
    onClear: () => void;
    pending: boolean;
}) {
    const [workflowId, setWorkflowId] = useState('');
    const projectId = projectIds.length === 1 ? (projectIds[0] ?? null) : null;
    const { data: workflows = [] } = useWorkflows(projectId, { enabled: projectId !== null });
    const options = workflows.filter(
        (w) => w.input_kind === 'item' && (!w.project_id || w.project_id === projectId)
    );
    return (
        <Box
            role="region"
            aria-label="Bulk actions"
            sx={{
                display: 'flex',
                alignItems: 'center',
                gap: 3,
                flexWrap: 'wrap',
                mb: 3,
                px: 4,
                py: 2,
                background: ATLAS_PALETTE.white,
                border: `1px solid ${ATLAS_PALETTE.slate10}`,
                borderRadius: '12px',
            }}
        >
            <Typography
                sx={{ fontSize: 13, fontFamily: '"JetBrains Mono", monospace', fontWeight: 600 }}
            >
                {selected} selected
            </Typography>
            {projectId === null ? (
                <Typography sx={{ fontSize: 13, color: ATLAS_PALETTE.slate60 }}>
                    Select Tasks from one project to queue them together.
                </Typography>
            ) : (
                <>
                    <Box
                        component="select"
                        aria-label="Workflow"
                        value={workflowId}
                        onChange={(e: ChangeEvent<HTMLSelectElement>) =>
                            setWorkflowId(e.target.value)
                        }
                        sx={{
                            height: 32,
                            px: 1.5,
                            borderRadius: '8px',
                            border: `1px solid ${ATLAS_PALETTE.slate10}`,
                            background: ATLAS_PALETTE.white,
                            color: ATLAS_PALETTE.slate,
                            fontSize: 13,
                            fontFamily: 'inherit',
                        }}
                    >
                        <option value="">Workflow…</option>
                        {options.map((w) => (
                            <option key={w.id} value={w.id}>
                                {w.name}
                            </option>
                        ))}
                    </Box>
                    <Button
                        variant="contained"
                        size="small"
                        disabled={!workflowId || pending}
                        onClick={() => onQueue(workflowId)}
                    >
                        Queue
                    </Button>
                </>
            )}
            <Button size="small" onClick={onClear}>
                Clear
            </Button>
        </Box>
    );
}

export function Tasks() {
    useSetPageTitle('Tasks');
    const navigate = useNavigate();
    const isMobile = useIsMobile();
    const qc = useQueryClient();
    const [params, setParams] = useSearchParams();
    const [viewMode, setViewMode] = useState<ViewMode>(() => loadViewMode('tasks'));
    const transitionTask = useTransitionTask();
    const queueItems = useQueueItems();
    const toast = useToast();
    const [selectedIds, setSelectedIds] = useState<ReadonlySet<string>>(new Set());

    useEffect(() => {
        saveViewMode('tasks', viewMode);
    }, [viewMode]);

    const projectSlug = params.get('project');
    const statusFilter = params.get('status');
    const filterKey = (params.get('filter') as TaskFilterKey | null) ?? 'all';
    const searchQuery = params.get('q') ?? '';

    const { data: projects = [], error: projectsError, refetch: refetchProjects } = useProjects();
    const { data: agents = [] } = useAgents();
    const currentUser = useCurrentUser();
    const [newProjectOpen, setNewProjectOpen] = useState(false);
    // A viewer of every project creates nothing and moves no card.
    const roleOf = useProjectRoles(projects.map((p) => p.id));
    const canCreate = projects.length === 0 || projects.some((p) => roleOf(p.id).canWrite);

    // `?project=` holds the name (links from Project Detail); an id works too.
    const project = projectSlug
        ? projects.find((p) => p.name === projectSlug || p.id === projectSlug)
        : undefined;
    const projectId = project?.id;

    const {
        data: scopedTasks = [],
        isLoading,
        error: tasksError,
        refetch: refetchTasks,
    } = useTasks(projectId);

    function toggleSelect(id: string) {
        setSelectedIds((prev) => {
            const next = new Set(prev);
            if (!next.delete(id)) next.add(id);
            return next;
        });
    }

    async function queueSelected(workflowId: string) {
        const ids = visibleSelected.map((t) => t.id);
        try {
            const res = await queueItems.mutateAsync({ workflowId, itemIds: ids });
            const first = res.failed[0];
            if (!first) {
                const wfName =
                    qc
                        .getQueriesData<IWorkflow[]>({ queryKey: ['workflows', 'list'] })
                        .flatMap(([, d]) => d ?? [])
                        .find((w) => w.id === workflowId)?.name ?? workflowId;
                toast.show({
                    message: `Queued ${res.queued.length} ${res.queued.length === 1 ? 'Task' : 'Tasks'} for ${wfName}`,
                });
                setSelectedIds(new Set());
            } else {
                toast.show({
                    message: `Queued ${res.queued.length} of ${ids.length}. ${first.id}: ${first.error}`,
                });
                setSelectedIds(new Set(res.failed.map((f) => f.id)));
            }
        } catch (err) {
            toast.show({ message: err instanceof Error ? err.message : 'Could not queue Tasks' });
        }
    }

    const ownerName = currentUser?.display_name ?? '';
    const ownerAccent = currentUser?.accent_color ?? ATLAS_PALETTE.slate;

    const filtered = useMemo(() => {
        return scopedTasks.filter((e) => {
            if (filterKey === 'mine' && e.assignee_agent_id !== null) return false;
            if (filterKey === 'ai' && e.assignee_agent_id === null) return false;
            if (statusFilter && e.status !== statusFilter) return false;
            if (searchQuery && !matchesSearch(e, searchQuery)) return false;
            return true;
        });
    }, [scopedTasks, filterKey, statusFilter, searchQuery]);

    // Selected Tasks a filter or search has hidden are not sent, counted or shown.
    const visibleSelected = useMemo(
        () => filtered.filter((t) => selectedIds.has(t.id)),
        [filtered, selectedIds]
    );
    const selectedProjectIds = useMemo(
        () => [...new Set(visibleSelected.map((t) => t.project_id))],
        [visibleSelected]
    );

    const counts = useMemo<Record<TaskFilterKey, number>>(() => {
        const base = scopedTasks.filter((e) => {
            if (statusFilter && e.status !== statusFilter) return false;
            if (searchQuery && !matchesSearch(e, searchQuery)) return false;
            return true;
        });
        return {
            all: base.length,
            mine: base.filter((e) => e.assignee_agent_id === null).length,
            ai: base.filter((e) => e.assignee_agent_id !== null).length,
        };
    }, [scopedTasks, statusFilter, searchQuery]);

    // The router commits URL changes in a transition, so a click handled before
    // it commits (open the Status menu, pick Ready) still sees the old `params`
    // and would put back a filter just cleared. Build on the last URL we asked for.
    const pendingParams = useRef<URLSearchParams | null>(null);
    useEffect(() => {
        pendingParams.current = null;
    }, [params]);
    function setParam(key: string, value: string | null) {
        const next = new URLSearchParams(pendingParams.current ?? params);
        if (value === null || value === '') next.delete(key);
        else next.set(key, value);
        pendingParams.current = next;
        setParams(next, { replace: true });
    }

    // Counts the rows on screen, so it follows every filter. Done Tasks older
    // than 7 days, or beyond the 500 most recently done, never load here; they
    // are found on the Search page.
    const readyCount = filtered.filter((t) => t.status === 'ready').length;

    return (
        <Box sx={{ px: { xs: 3, md: 8 }, py: 4 }}>
            <PageHeader
                icon="flag"
                title="Tasks"
                subtitle={
                    <>
                        {filtered.length} {filtered.length === 1 ? 'task' : 'tasks'}
                        {project ? ` · ${project.name}` : ''}
                        {readyCount > 0 ? ` · ${readyCount} ready` : ''}
                    </>
                }
                actions={
                    <>
                        {/* Phones: no Kanban, and the FAB creates. */}
                        {!isMobile && <ViewModeToggle value={viewMode} onChange={setViewMode} />}
                        {!isMobile && canCreate && (
                            <Button
                                variant="contained"
                                startIcon={
                                    <Box
                                        component="span"
                                        className="material-symbols-rounded"
                                        aria-hidden="true"
                                        sx={{ fontSize: 18 }}
                                    >
                                        add
                                    </Box>
                                }
                                onClick={() => navigate('/tasks/new')}
                                disabled={projects.length === 0}
                            >
                                New task
                            </Button>
                        )}
                    </>
                }
            />

            <TaskFiltersBar
                filterKey={filterKey}
                onFilterChange={(k) => setParam('filter', k === 'all' ? null : k)}
                counts={counts}
                projects={projects}
                projectFilter={projectId ?? null}
                onProjectChange={(pid) => {
                    if (!pid) return setParam('project', null);
                    const p = projects.find((pr) => pr.id === pid);
                    setParam('project', p?.name ?? null);
                }}
                statusFilter={statusFilter}
                onStatusChange={(s) => setParam('status', s)}
                search={searchQuery}
                onSearchChange={(v) => setParam('q', v)}
            />

            {isLoading ? (
                <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                    {[1, 2, 3, 4, 5].map((i) => (
                        <Skeleton
                            key={i}
                            variant="rectangular"
                            height={60}
                            sx={{ borderRadius: '8px' }}
                        />
                    ))}
                </Box>
            ) : projectsError || (tasksError && scopedTasks.length === 0) ? (
                // A failed load is not an empty list.
                <RetryAlert
                    error={projectsError ?? tasksError}
                    label={projectsError ? 'Could not load projects' : 'Could not load tasks'}
                    onRetry={() => void (projectsError ? refetchProjects() : refetchTasks())}
                />
            ) : projects.length === 0 ? (
                <EmptyState
                    icon="flag"
                    title="No projects yet"
                    description="Tasks belong to a project. Admins add projects; members join one."
                    actions={
                        currentUser?.org_role === 'admin' ? (
                            <Button variant="contained" onClick={() => setNewProjectOpen(true)}>
                                New project
                            </Button>
                        ) : (
                            <Button variant="outlined" onClick={() => navigate('/projects')}>
                                Projects
                            </Button>
                        )
                    }
                />
            ) : viewMode === 'kanban' && !isMobile ? (
                <WorkItemKanban
                    items={
                        filtered.map((e) => ({
                            id: e.id,
                            kind: 'task',
                            shortId: e.id,
                            title: e.title,
                            status: e.status,
                            assignee_agent_id: e.assignee_agent_id,
                            locked: !roleOf(e.project_id).canWrite,
                        })) satisfies KanbanItem[]
                    }
                    agents={agents}
                    ownerName={ownerName}
                    ownerAccent={ownerAccent}
                    onTransition={async (item, nextStatus: IssueStatus, override) => {
                        try {
                            await transitionTask.mutateAsync({
                                id: item.id,
                                status: nextStatus,
                                override,
                            });
                        } catch {
                            // useTransitionTask toasts the refusal (one toast,
                            // with the API's reason); the card snaps back below.
                        }
                        await qc.invalidateQueries({ queryKey: ['tasks'] });
                    }}
                    onOpen={(item) => navigate(`/tasks/${item.id}`)}
                    doneFooter={<OlderDoneHint />}
                />
            ) : (
                <>
                    {!isMobile && visibleSelected.length > 0 && (
                        <BulkBar
                            key={selectedProjectIds.length === 1 ? selectedProjectIds[0] : ''}
                            selected={visibleSelected.length}
                            projectIds={selectedProjectIds}
                            onQueue={(wf) => void queueSelected(wf)}
                            onClear={() => setSelectedIds(new Set())}
                            pending={queueItems.isPending}
                        />
                    )}
                    <TaskTable
                        rows={filtered}
                        selectedIds={selectedIds}
                        onToggleSelect={isMobile ? undefined : toggleSelect}
                        selectable={
                            isMobile
                                ? undefined
                                : (t) =>
                                      (t.status === 'draft' || t.status === 'ready') &&
                                      roleOf(t.project_id).canWrite
                        }
                        projects={projects}
                        agents={agents}
                        ownerName={ownerName}
                        ownerAccent={ownerAccent}
                        onCreate={canCreate ? () => navigate('/tasks/new') : undefined}
                    />
                    {statusFilter === 'done' && <OlderDoneHint />}
                </>
            )}
            {canCreate && <PageFab onClick={() => navigate('/tasks/new')} label="New task" />}
            {newProjectOpen && (
                <Suspense fallback={null}>
                    <NewProjectModal open={newProjectOpen} onClose={() => setNewProjectOpen(false)} />
                </Suspense>
            )}
        </Box>
    );
}
