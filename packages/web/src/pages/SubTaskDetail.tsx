// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { useProjectRole, useUsers } from '../hooks/useTeam.js';
import { Suspense, useMemo, useState } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import Box from '@mui/material/Box';
import { COLOR } from '../theme/colors.js';
import { IssueDetailShell, IssueDetailLoading } from './issues/IssueDetailShell.js';
import {
    AddRelatedMenu,
    DetailsRailCard,
    EditableMarkdownCard,
    ConversationCard,
    ActivityLogCard,
    RelatedItemsCard,
    type ParentLink,
} from '../components/index.js';
import type { SspartMenuItem } from '@sspart/ui/overlays';
import { TestItemTag } from '../components/TestItemTag.js';
import { lazyNamed } from '../utils/lazyNamed.js';
import {
    useSubTaskFull,
    useDeleteSubTask,
    useCreateSubTask,
    useUpdateSubTask,
    useTransitionSubTask,
    useAssignSubTask,
} from '../hooks/useSubTasks.js';
import { useToast } from '../hooks/useToast.js';
import { IssueDeleteAction } from '../components/IssueDeleteAction.js';
import { useProjectLabels } from '../hooks/useProjectLabels.js';
import { useCurrentUser } from '../hooks/useAuth.js';
import { useItemAgentRuns } from '../hooks/useAgents.js';
import { api } from '../api/api.js';
import type { ISubTask } from '@atlas/shared';
import { useSetPageTitle } from '../components/shell/index.js';
import { SspartButton } from '@sspart/ui/button';

import { SspartText } from '@sspart/ui/layout';

// Opens only from Link to…: kept out of the page's first-visit bundle.
const LinkPickerDialog = lazyNamed(() => import('../components/LinkPickerDialog.js'), 'LinkPickerDialog');

export function SubTaskDetail() {
    const { id } = useParams<{ id: string }>();
    const navigate = useNavigate();
    const toast = useToast();
    const subTaskId = id ?? '';
    useSetPageTitle(subTaskId, 'Sub-task');

    const { data: full, isLoading } = useSubTaskFull(subTaskId);
    const currentUser = useCurrentUser();
    const deleteSubTask = useDeleteSubTask();
    const createSubTask = useCreateSubTask();
    const updateSubTask = useUpdateSubTask();
    const transitionSubTask = useTransitionSubTask();
    const assignSubTask = useAssignSubTask();

    const [pickerMode, setPickerMode] = useState<'relates_to' | 'depends_on' | 'tested_by' | null>(
        null
    );

    const subTask = full?.sub_task;
    const parentTask = full?.task ?? null;
    const project = full?.project ?? null;
    // Viewers read; controls they cannot use are hidden.
    const { canWrite, canAdmin } = useProjectRole(project?.id ?? undefined);
    const agents = full?.agents ?? [];
    const { data: projectLabels } = useProjectLabels(project?.id);
    const { data: people } = useUsers();

    const assignee = useMemo(
        () =>
            subTask?.assignee_agent_id
                ? (agents.find((w) => w.id === subTask.assignee_agent_id) ?? null)
                : null,
        [agents, subTask]
    );
    const reporter = useMemo(
        () =>
            subTask?.reporter_agent_id
                ? (agents.find((w) => w.id === subTask.reporter_agent_id) ?? null)
                : null,
        [agents, subTask]
    );

    const { data: itemRuns } = useItemAgentRuns(subTaskId);
    const totalCostUsd = useMemo(() => {
        if (!itemRuns?.length) return null;
        let sum = 0;
        let hasAny = false;
        for (const r of itemRuns) {
            if (r.total_cost_usd != null) {
                sum += r.total_cost_usd;
                hasAny = true;
            }
        }
        return hasAny ? sum : null;
    }, [itemRuns]);

    // The hooks toast a failure; awaiting callers (title, markdown, labels)
    // see the rejection and stay in edit mode.
    function patchSubTask(data: Partial<ISubTask>) {
        return updateSubTask.mutateAsync({ id: subTaskId, data });
    }

    if (isLoading) {
        return <IssueDetailLoading withBreadcrumb />;
    }
    if (!subTask) {
        return (
            <Box sx={{ px: { xs: 1.5, md: 4 }, py: 2, textAlign: 'center' }}>
                <SspartText tone='secondary'>Sub-task not found</SspartText>
                <Box
                    sx={{
                        mt: 2
                    }}>
                    <SspartButton tone='neutral' variant='ghost' onClick={() => navigate('/tasks')}>
                        Back to Tasks
                    </SspartButton>
                </Box>
            </Box>
        );
    }

    // The sub-task's owner, else its Task's (ADR 0058), never the viewer.
    const ownerId = subTask.owner_user_id ?? parentTask?.owner_user_id;
    const owner = people?.find((u) => u.id === ownerId);
    const ownerName = owner?.display_name ?? currentUser?.display_name ?? '';
    const ownerAccent = owner?.accent_color ?? currentUser?.accent_color ?? COLOR.text.primary;

    const parents: ParentLink[] = parentTask
        ? [{ label: 'Task', text: parentTask.id, href: `/tasks/${parentTask.id}` }]
        : [];

    // Clone lands next to the source under the same task and links back to
    // it; the Owner edits the copy on its own page. Priority and assignee
    // carry over: the assignee is informational (ADR 0014), nothing starts
    // from it.
    async function handleClone() {
        if (!subTask) return;
        let created: ISubTask;
        try {
            created = await createSubTask.mutateAsync({
                taskId: subTask.task_id,
                data: {
                    title: `Copy of ${subTask.title}`.slice(0, 500),
                    description: subTask.description,
                    acceptance_criteria: subTask.acceptance_criteria,
                    priority: subTask.priority,
                    assignee_agent_id: subTask.assignee_agent_id,
                    labels: subTask.labels,
                },
            });
        } catch (err) {
            toast.show({ message: `Couldn't clone ${subTask.id}`, detail: (err as Error).message });
            return;
        }
        try {
            await api.issueLinks.create(
                'sub_task',
                created.id,
                'sub_task',
                subTask.id,
                'relates_to'
            );
        } catch (err) {
            toast.show({
                message: `Cloned as ${created.id}, but couldn't link it to ${subTask.id}`,
                detail: (err as Error).message,
            });
        }
        navigate(`/sub-tasks/${created.id}`);
    }

    const addOptions: SspartMenuItem[] = [
        {
            label: 'Link an item',
            icon: 'link',
            onClick: () => setPickerMode('relates_to'),
        },
        {
            label: 'Add dependency',
            icon: 'block',
            onClick: () => setPickerMode('depends_on'),
        },
    ];

    return (
        <>
            <IssueDetailShell
                breadcrumbs={[
                    { label: 'Tasks', href: '/tasks' },
                    {
                        label: parentTask?.id ?? '—',
                        href: parentTask ? `/tasks/${parentTask.id}` : undefined,
                        mono: true,
                    },
                    { label: subTask.id, mono: true },
                ]}
                title={subTask.title}
                onTitleSave={canWrite ? (next) => patchSubTask({ title: next }) : undefined}
                titleSaving={updateSubTask.isPending}
                issueType="sub_task"
                headerExtras={
                    <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}>
                        {subTask.is_test && <TestItemTag />}
                        {canWrite && (
                            <AddRelatedMenu options={addOptions} label="Add related item" />
                        )}
                    </Box>
                }
                actions={
                    canWrite && (
                        <IssueDeleteAction
                            entityKind="sub_task"
                            entityTitle={subTask.title}
                            onDelete={async () => {
                                await deleteSubTask.mutateAsync(subTask.id);
                            }}
                            redirectTo={parentTask ? `/tasks/${parentTask.id}` : '/tasks'}
                            onClone={() => void handleClone()}
                        />
                    )
                }
                rightRail={
                    <>
                        <DetailsRailCard
                            issueType="sub_task"
                            issueId={subTask.id}
                            externalLinks={full?.external_links}
                            status={subTask.status}
                            onStatusPick={
                                canWrite
                                    ? (next, override) =>
                                          transitionSubTask.mutate({
                                              id: subTask.id,
                                              status: next,
                                              override,
                                          })
                                    : undefined
                            }
                            assigneeAgentId={subTask.assignee_agent_id}
                            onAssign={
                                canWrite
                                    ? (agentId) => assignSubTask.mutate({ id: subTask.id, agentId })
                                    : undefined
                            }
                            assignee={assignee}
                            project={project}
                            parents={parents}
                            reporter={reporter}
                            ownerName={ownerName}
                            ownerAccent={ownerAccent}
                            priority={subTask.priority}
                            onPriorityPick={
                                canWrite
                                    ? (next) =>
                                          updateSubTask.mutate({
                                              id: subTask.id,
                                              data: { priority: next },
                                          })
                                    : undefined
                            }
                            labels={subTask.labels ?? []}
                            labelSuggestions={projectLabels?.labels ?? []}
                            onLabelsChange={
                                canWrite ? (next) => patchSubTask({ labels: next }) : undefined
                            }
                            createdAt={subTask.created_at}
                            updatedAt={subTask.updated_at}
                            totalCostUsd={totalCostUsd}
                        />
                        <ActivityLogCard
                            issueType="sub_task"
                            issueId={subTask.id}
                            activity={full?.activity}
                            agents={agents}
                        />
                    </>
                }
            >
                <EditableMarkdownCard
                    title="Description"
                    value={subTask.description}
                    placeholder="Describe what this sub-task does…"
                    emptyHint="Click to add a description…"
                    saving={updateSubTask.isPending}
                    onSave={canWrite ? (next) => patchSubTask({ description: next }) : undefined}
                />

                <EditableMarkdownCard
                    title="Acceptance criteria"
                    value={subTask.acceptance_criteria}
                    placeholder={'- User can…\n- System ensures…'}
                    emptyHint="Click to add acceptance criteria, one per line…"
                    saving={updateSubTask.isPending}
                    onSave={
                        canWrite ? (next) => patchSubTask({ acceptance_criteria: next }) : undefined
                    }
                />

                <RelatedItemsCard
                    issueType="sub_task"
                    issueId={subTask.id}
                    relatedLinks={full?.related_links}
                    externalLinks={full?.external_links}
                    agents={agents}
                    onOpenPicker={canWrite ? setPickerMode : undefined}
                    allowAddTestLink
                    ownerName={ownerName}
                    ownerAccent={ownerAccent}
                />

                <ConversationCard
                    issueType="sub_task"
                    issueId={subTask.id}
                    activity={full?.activity}
                    agents={agents}
                    status={subTask.status}
                    assigneeAgentId={subTask.assignee_agent_id}
                    runs={itemRuns}
                    canComment={canWrite}
                    canModerate={canAdmin}
                />
            </IssueDetailShell>

            {pickerMode !== null && (
                <Suspense fallback={null}>
                    <LinkPickerDialog
                        open
                        mode={pickerMode}
                        fromIssueType="sub_task"
                        fromIssueId={subTask.id}
                        links={full?.related_links}
                        restrictToTaskId={pickerMode === 'tested_by' ? subTask.task_id : undefined}
                        onClose={() => setPickerMode(null)}
                    />
                </Suspense>
            )}
        </>
    );
}
