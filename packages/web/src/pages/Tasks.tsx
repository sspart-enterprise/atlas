// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { Suspense, useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import Box from '@mui/material/Box';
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
import { useProjectRoles, useUserChips } from '../hooks/useTeam.js';
import { COLOR } from '../theme/colors.js';
import type { IssueStatus, ITaskListItem, IWorkflow } from '@atlas/shared';
import { PageFab, useSetPageTitle } from '../components/shell/index.js';
import { useIsMobile } from '../hooks/useIsMobile.js';
import { PageHeader } from '../components/PageHeader.js';
import { RetryAlert } from '../components/ApiErrorAlert.js';
import { lazyNamed } from '../utils/lazyNamed.js';
import { SspartButton } from '@sspart/ui/button';
import { SspartSkeleton } from '@sspart/ui/loading';
import { SspartText, SspartCard } from '@sspart/ui/layout';

import { TextLink } from '../components/RouterLink.js';

import { SspartEmptyState } from '@sspart/ui/feedback';

const NewProjectModal = lazyNamed(() => import('./projects/NewProjectModal.js'), 'NewProjectModal');

// Where the Done list ends: Tasks done over 7 days ago, or past the 500 most
// recently done (`DONE_LIST_CAP` in the API), never load here.
function OlderDoneHint() {
    return (
        <SspartText
            variant='caption2'
            tone='secondary'
            align='center'
            as='p'
            sx={{
                mt: 1
            }}>Older done Tasks are in{' '}
            <TextLink to="/search" underline="always">
                Search
            </TextLink>
        </SspartText>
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
                gap: 1.5,
                flexWrap: 'wrap',
                mb: 1.5,
                px: 2,
                py: 1,
                background: COLOR.bg.elevated,
                border: `1px solid ${COLOR.border.base}`,
                borderRadius: '12px',
            }}
        >
            <SspartText variant='body3' weight={600} mono>
                {selected} selected
            </SspartText>
            {projectId === null ? (
                <SspartText variant='body3' tone='secondary'>
                    Select Tasks from one project to queue them together.
                </SspartText>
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
                            px: 0.75,
                            borderRadius: '8px',
                            border: `1px solid ${COLOR.border.base}`,
                            background: COLOR.bg.elevated,
                            color: COLOR.text.primary,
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
                    <SspartButton
                        size="small"
                        disabled={!workflowId || pending}
                        onClick={() => onQueue(workflowId)}>
                        Queue
                    </SspartButton>
                </>
            )}
            <SspartButton tone='neutral' variant='ghost' size="small" onClick={onClear}>
                Clear
            </SspartButton>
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
            toast.show({ tone: 'error', message: err instanceof Error ? err.message : 'Could not queue Tasks' });
        }
    }

    const ownerOf = useUserChips();
    const ownerName = currentUser?.display_name ?? '';
    const ownerAccent = currentUser?.accent_color ?? COLOR.text.primary;

    // Admins see other people's Tasks (ADR 0058), so "no agent" alone does not make a Task mine.
    const myId = currentUser?.id;
    const isMine = useCallback(
        (e: { assignee_agent_id: string | null; owner_user_id?: string | null }) =>
            e.assignee_agent_id === null && (e.owner_user_id ?? myId) === myId,
        [myId]
    );

    const filtered = useMemo(() => {
        return scopedTasks.filter((e) => {
            if (filterKey === 'mine' && !isMine(e)) return false;
            if (filterKey === 'ai' && e.assignee_agent_id === null) return false;
            if (statusFilter && e.status !== statusFilter) return false;
            if (searchQuery && !matchesSearch(e, searchQuery)) return false;
            return true;
        });
    }, [scopedTasks, filterKey, isMine, statusFilter, searchQuery]);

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
            mine: base.filter(isMine).length,
            ai: base.filter((e) => e.assignee_agent_id !== null).length,
        };
    }, [scopedTasks, isMine, statusFilter, searchQuery]);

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
        <Box sx={{ px: { xs: 1.5, md: 4 }, py: 2 }}>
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
                            <SspartButton
                                icon='plus'
                                onClick={() => navigate('/tasks/new')}
                                disabled={projects.length === 0}>
                                New task
                            </SspartButton>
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
                <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
                    {[1, 2, 3, 4, 5].map((i) => (
                        <SspartSkeleton key={i} variant='rect' height={60} />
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
                <SspartCard>
                    <SspartEmptyState
                        titleAs='p'
                        icon='flag'
                        title="No projects yet"
                        description="Tasks belong to a project. Admins add projects; members join one."
                        action={
                            currentUser?.org_role === 'admin' ? (
                                <SspartButton onClick={() => setNewProjectOpen(true)}>
                                    New project
                                </SspartButton>
                            ) : (
                                <SspartButton tone='neutral' variant='outline' onClick={() => navigate('/projects')}>
                                    Projects
                                </SspartButton>
                            )
                        } />
                </SspartCard>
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
                            owner: ownerOf(e.owner_user_id),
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
