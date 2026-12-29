// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import Box from '@mui/material/Box';
import type { IssuePriority } from '@atlas/shared';
import { AgentSelect } from '../components/AgentSelect.js';
import { RepoSelect } from '../components/RepoSelect.js';
import { useCreateTask, useTransitionTask } from '../hooks/useTasks.js';
import { useProjects } from '../hooks/useProjects.js';
import { useProjectRoles } from '../hooks/useTeam.js';
import { useProjectRepos } from '../hooks/useProjectRepos.js';
import { useWorkflows } from '../hooks/useWorkflows.js';
import { useAgents } from '../hooks/useAgents.js';
import { useCurrentUser } from '../hooks/useAuth.js';
import { useToast } from '../hooks/useToast.js';
import { useDraftGuard } from '../hooks/useDraftGuard.js';
import { MOBILE_SHELL } from '../theme/tokens.js';
import { COLOR } from '../theme/colors.js';
import { useSetPageTitle } from '../components/shell/index.js';
import { useIsMobile } from '../hooks/useIsMobile.js';
import { PageHeader } from '../components/PageHeader.js';
import { SspartIcon } from '@sspart/ui/icon';
import { SspartButton } from '@sspart/ui/button';
import { SspartAlert } from '@sspart/ui/feedback';

import { SspartTextField, SspartSelect } from '@sspart/ui/inputs';

import { SspartText } from '@sspart/ui/layout';

const PRIORITY_OPTIONS: Array<{ value: IssuePriority; label: string }> = [
    { value: 'low', label: 'Low' },
    { value: 'normal', label: 'Normal' },
    { value: 'high', label: 'High' },
    { value: 'urgent', label: 'Urgent' },
];

/**
 * Copy for the tips banner above the New Task form. It names the workflow
 * because the workflow is what runs: agents never pick items up on their own
 * (ADR 0014), so the old "<assignee> will pick this up" promised something
 * that did not happen. Pure function so the test asserts the strings directly.
 */
export function taskNewBannerCopy(workflowName: string | null): string {
    if (workflowName) {
        return (
            `Write a rough goal — even one line is fine. ${workflowName} starts as soon as you ` +
            `submit, and you'll see comments as each agent finishes its run.`
        );
    }
    return (
        `Write a rough goal — even one line is fine. With no workflow picked, nothing runs ` +
        `until you queue the Task for one from its page.`
    );
}

export function TaskNew() {
    useSetPageTitle('New task');
    const navigate = useNavigate();
    const isMobile = useIsMobile();
    const [params] = useSearchParams();
    const defaultProjectName = params.get('project');

    const { data: allProjects = [] } = useProjects();
    // Only projects the caller may create Tasks in (members and admins).
    const roleOf = useProjectRoles(allProjects.map((p) => p.id));
    const projects = allProjects.filter((p) => roleOf(p.id).canWrite);
    const { data: agents = [] } = useAgents();
    const currentUser = useCurrentUser();
    const { data: workflows = [] } = useWorkflows();
    const createTask = useCreateTask();
    const transitionTask = useTransitionTask();
    const toast = useToast();

    // `?project=` takes an id or a name. Derived rather than seeded into state:
    // on a fresh load the projects arrive after the first render, and a value
    // copied into useState then stayed '' for good.
    // `?workflow=<id>` (the Get started checklist's Quick change) preselects that workflow and,
    // without `?project=`, the project it belongs to.
    const workflowParam = params.get('workflow');
    const workflowParamProject = workflows.find((w) => w.id === workflowParam)?.project_id ?? '';
    const defaultProjectId = defaultProjectName
        ? (projects.find((p) => p.id === defaultProjectName || p.name === defaultProjectName)?.id ??
          '')
        : (projects.find((p) => p.id === workflowParamProject)?.id ?? '');

    const activeAgents = useMemo(() => agents.filter((w) => w.status === 'active'), [agents]);

    const [title, setTitle] = useState(params.get('title') ?? '');
    const [description, setDescription] = useState('');
    // null = untouched: the `?project=` project, once projects have loaded.
    const [projectChoice, setProjectId] = useState<string | null>(null);
    const projectId = projectChoice ?? defaultProjectId;
    // Low by design (AGENTS.md, .agents/pages/06-task-new.md), unlike the API's normal.
    const [priority, setPriority] = useState<IssuePriority>('low');
    const { data: repos = [] } = useProjectRepos(projectId);
    // ADR 0018 — null = untouched: the project's first repo, preselected.
    const [repoChoice, setRepoChoice] = useState<string[] | null>(null);
    const repoIds = repoChoice ?? repos.slice(0, 1).map((r) => r.id);
    // Workflows that can take this project's Tasks — the rule the API enforces.
    const taskWorkflows = workflows.filter(
        (w) => w.input_kind === 'item' && (!w.project_id || w.project_id === projectId)
    );
    // null = untouched: the project's default workflow (migration 022), when
    // it is still one of the options. Applied here and only here — the server
    // never falls back to it, so Jira imports keep their source's workflow.
    const [workflowChoice, setWorkflowChoice] = useState<string | null>(workflowParam);
    const projectDefault = projects.find((p) => p.id === projectId)?.default_workflow_id;
    const workflowId =
        workflowChoice ?? taskWorkflows.find((w) => w.id === projectDefault)?.id ?? '';
    const workflow = taskWorkflows.find((w) => w.id === workflowId) ?? null;
    const [reporterId, setReporterId] = useState<string>('OWNER');
    // The PO Writer is the agent that breaks an task down, so it is the default
    // when installed and active; otherwise the Owner routes it. Derived rather
    // than seeded into state because agents load after the first render.
    const [assigneeChoice, setAssigneeChoice] = useState<string | null>(null);
    const assigneeId =
        assigneeChoice ??
        (activeAgents.some((w) => w.id === 'agent-po-writer') ? 'agent-po-writer' : 'OWNER');
    const [submitAttempted, setSubmitAttempted] = useState(false);
    type FieldKey = 'title' | 'description' | 'project';
    const [touched, setTouched] = useState<Record<FieldKey, boolean>>({
        title: false,
        description: false,
        project: false,
    });
    const touch = (k: FieldKey) => setTouched((prev) => ({ ...prev, [k]: true }));

    useDraftGuard(Boolean(title.trim() || description.trim()));

    // AgentSelect drops its Owner option (and becomes clearable) for an empty
    // name; flipping that mid-mount while /auth/me loads broke the picker.
    const ownerName = currentUser?.display_name || 'Owner';
    const projectMissing = projects.length === 0;
    // Every visible project's role has loaded and none lets you write (a viewer).
    const readOnlyEverywhere =
        projectMissing && allProjects.length > 0 && allProjects.every((p) => roleOf(p.id).role !== null);
    // ADR 0018 — a Task always names at least one repo. Only gate once a
    // project is chosen: before that the form's own "X is required" validation
    // is what should fire.
    const reposMissing = Boolean(projectId) && repoIds.length === 0;

    const errors = useMemo(() => {
        const e: Partial<Record<FieldKey, string>> = {};
        if (!title.trim()) e.title = 'Title is required.';
        if (!description.trim()) e.description = 'Description is required.';
        if (!projectId) e.project = 'Pick a project.';
        return e;
    }, [title, description, projectId]);
    const isValid = Object.keys(errors).length === 0;
    const showError = (k: FieldKey): string | undefined =>
        (touched[k] || submitAttempted) && errors[k] ? errors[k] : undefined;

    async function submit(mode: 'draft' | 'submit') {
        if (!isValid) {
            setSubmitAttempted(true);
            return;
        }
        try {
            const created = await createTask.mutateAsync({
                project_id: projectId,
                title: title.trim(),
                description: description.trim(),
                priority,
                reporter_agent_id: reporterId === 'OWNER' ? null : reporterId,
                assignee_agent_id: assigneeId === 'OWNER' ? null : assigneeId,
                repo_ids: repoIds,
                // The API queues it (draft → ready) in the same request, so
                // there is no separate transition to fail half-way.
                ...(mode === 'submit' && workflow ? { workflow_id: workflow.id } : {}),
            });
            if (mode === 'submit' && workflow) {
                // It starts only when a runner can take it (the Queue says why it waits), so "queued", not "starting".
                toast.show({ message: `Submitted — queued for ${workflow.name}` });
            } else if (mode === 'submit') {
                try {
                    await transitionTask.mutateAsync({ id: created.id, status: 'ready' });
                    toast.show({ message: `Submitted — ${created.title}` });
                } catch {
                    // useTransitionTask toasts why; the Task stays a draft.
                }
            } else {
                toast.show({ message: `Saved as draft — ${created.title}` });
            }
            navigate(`/tasks/${created.id}`);
        } catch (err) {
            toast.show({ tone: 'error', message: (err as Error).message });
        }
    }

    return (
        <Box
            sx={{
                px: { xs: 1.5, md: 4 },
                py: 2,
                pb: {
                    xs: `calc(${MOBILE_SHELL.bottomNavHeight + 72}px + env(safe-area-inset-bottom))`,
                    md: 2,
                },
            }}
        >
            <PageHeader
                icon="flag"
                title="New task"
                breadcrumbs={[{ label: 'Tasks', href: '/tasks' }, { label: 'New task' }]}
                subtitle={
                    workflow
                        ? `${workflow.name} will start once you submit`
                        : 'Nothing runs until the Task is queued for a workflow'
                }
            />

            <Box
                sx={{
                    background: COLOR.bg.elevated,
                    border: `1px solid ${COLOR.border.base}`,
                    borderRadius: '12px',
                    p: 2.5,
                }}
            >
                <Box
                    sx={{
                        display: 'flex',
                        alignItems: 'flex-start',
                        gap: 1,
                        p: 1.25,
                        mb: 2,
                        background: 'rgba(0,185,255,.08)',
                        border: `1px solid rgba(0,185,255,.18)`,
                        borderRadius: '10px',
                    }}
                >
                    <SspartIcon
                        name='bulb'
                        size={18}
                        style={{
                            color: COLOR.brand.fg,
                            marginTop: 1
                        }} />
                    <SspartText variant='caption' tone='secondary' as='p'>
                        {taskNewBannerCopy(workflow?.name ?? null)}
                    </SspartText>
                </Box>

                <Box sx={{ mb: 2 }}>
                    <SspartText
                        variant='caption'
                        tone='secondary'
                        weight={600}
                        as='p'
                        sx={{
                            mb: 0.75
                        }}>
                        Title
                    </SspartText>
                    <SspartTextField
                        required
                        value={title}
                        placeholder="e.g. Refund automation"
                        autoFocus
                        error={showError('title')}
                        onChange={setTitle}
                        onBlur={() => touch('title')}
                        aria-label='Title' />
                </Box>

                <Box sx={{ mb: 2 }}>
                    <SspartText
                        variant='caption'
                        tone='secondary'
                        weight={600}
                        as='p'
                        sx={{
                            mb: 0.75
                        }}>
                        Description{' '}
                        <Box
                            component="span"
                            sx={{ color: COLOR.text.secondary, fontWeight: 400 }}
                        >
                            — what you're trying to do, why it matters, anything the work needs to
                            know
                        </Box>
                    </SspartText>
                    <SspartTextField
                        required
                        multiline
                        minRows={4}
                        maxRows={10}
                        value={description}
                        placeholder="Refunds today are manual: support reviews each request, posts a Stripe refund, and emails the customer…"
                        error={showError('description')}
                        onChange={setDescription}
                        onBlur={() => touch('description')}
                        aria-label='Description' />
                </Box>

                <Box
                    sx={{
                        display: 'grid',
                        gridTemplateColumns: { xs: '1fr', md: '1fr 1fr' },
                        gap: 2,
                        mb: 2,
                    }}
                >
                    <Box>
                        <SspartText
                            variant='caption'
                            tone='secondary'
                            weight={600}
                            as='p'
                            sx={{
                                mb: 0.75
                            }}>
                            Project
                        </SspartText>
                        <SspartSelect
                            aria-label="Project"
                            value={projectId}
                            disabled={projectMissing}
                            error={showError('project')}
                            onChange={(v) => {
                                setProjectId(v);
                                setRepoChoice(null);
                                setWorkflowChoice(null);
                                touch('project');
                            }}
                            onBlur={() => touch('project')}
                            options={[
                                { value: '', label: 'Choose a project…', disabled: true },
                                ...projects.map((p) => ({ value: p.id, label: p.name })),
                            ]}
                        />
                        {readOnlyEverywhere && (
                                <SspartText
                                    variant='caption'
                                    tone='secondary'
                                    as='p'
                                    sx={{
                                        mt: 0.25
                                    }}>
                                    You can read your projects but not add Tasks to them. Ask a project
                                    admin for the member role.
                                </SspartText>
                            )}
                    </Box>
                    <Box>
                        <SspartText
                            variant='caption'
                            tone='secondary'
                            weight={600}
                            as='p'
                            sx={{
                                mb: 0.75
                            }}>
                            Priority
                        </SspartText>
                        <SspartSelect
                            aria-label='Priority'
                            value={priority}
                            onChange={(v) => setPriority(v as IssuePriority)}
                            options={PRIORITY_OPTIONS.map((p) => (
                                ({
                                    value: p.value,
                                    label: p.label
                                })
                            ))} />
                    </Box>
                </Box>

                {repos.length > 0 && (
                    <Box sx={{ mb: 2 }}>
                        <SspartText
                            variant='caption'
                            tone='secondary'
                            weight={600}
                            as='p'
                            sx={{
                                mb: 0.75
                            }}>
                            Repos{' '}
                            <Box
                                component="span"
                                sx={{ color: COLOR.text.secondary, fontWeight: 400 }}
                            >
                                — what this Task changes
                            </Box>
                        </SspartText>
                        <RepoSelect repos={repos} value={repoIds} onChange={setRepoChoice} />
                    </Box>
                )}

                {projectId && repos.length === 0 && (
                    <Box
                        sx={{
                            mb: 2
                        }}>
                        <SspartAlert>This project has no repos yet. Add one on the project's Repos tab
                                                    before creating a Task for it.
                                                </SspartAlert>
                    </Box>
                )}

                <Box sx={{ mb: 2 }}>
                    <SspartText
                        variant='caption'
                        tone='secondary'
                        weight={600}
                        as='p'
                        sx={{
                            mb: 0.75
                        }}>
                        Workflow{' '}
                        <Box
                            component="span"
                            sx={{ color: COLOR.text.secondary, fontWeight: 400 }}
                        >
                            — starts on Submit; Save as draft never starts it
                        </Box>
                    </SspartText>
                    <SspartSelect
                        aria-label='Workflow'
                        value={workflowId}
                        onChange={setWorkflowChoice}
                        options={[{
                            value: "",
                            label: 'None — save for later'
                        }, ...taskWorkflows.map((w) => (
                            ({
                                value: w.id,
                                label: w.name
                            })
                        ))]} />
                </Box>

                <Box
                    sx={{
                        display: 'grid',
                        gridTemplateColumns: { xs: '1fr', md: '1fr 1fr' },
                        gap: 2,
                        mb: 2,
                    }}
                >
                    <Box>
                        <SspartText
                            variant='caption'
                            tone='secondary'
                            weight={600}
                            as='p'
                            sx={{
                                mb: 0.75
                            }}>
                            Reporter{' '}
                            <Box
                                component="span"
                                sx={{ color: COLOR.text.secondary, fontWeight: 400 }}
                            >
                                — defaults to you
                            </Box>
                        </SspartText>
                        <SspartSelect
                            aria-label='Reporter'
                            value={reporterId}
                            onChange={setReporterId}
                            options={[{
                                value: "OWNER",
                                label: `${ownerName} (Owner)`
                            }, ...activeAgents.map((w) => (
                                ({
                                    value: w.id,
                                    label: w.name
                                })
                            ))]} />
                    </Box>
                    <Box>
                        <SspartText
                            variant='caption'
                            tone='secondary'
                            weight={600}
                            as='p'
                            sx={{
                                mb: 0.75
                            }}>
                            Assignee{' '}
                            <Box
                                component="span"
                                sx={{ color: COLOR.text.secondary, fontWeight: 400 }}
                            >
                                — who works it first
                            </Box>
                        </SspartText>
                        <AgentSelect
                            agents={activeAgents}
                            value={assigneeId}
                            onChange={(v) => setAssigneeChoice(v || 'OWNER')}
                            ariaLabel="Assignee"
                            ownerName={ownerName}
                            suggestedRole="po"
                            placeholder="Search by name or designation…"
                        />
                    </Box>
                </Box>

                {!isMobile && (
                    <Box sx={{ display: 'flex', justifyContent: 'flex-end', gap: 1 }}>
                        <SspartButton
                            tone='neutral'
                            variant='outline'
                            onClick={() => void submit('draft')}
                            disabled={createTask.isPending || reposMissing}
                        >
                            Save as draft
                        </SspartButton>
                        <SspartButton
                            tone='neutral'
                            variant='ghost'
                            onClick={() => navigate('/tasks')}
                        >
                            Cancel
                        </SspartButton>
                        <SspartButton
                            onClick={() => void submit('submit')}
                            disabled={createTask.isPending || reposMissing}
                            icon='send'>
                            Submit
                        </SspartButton>
                    </Box>
                )}
            </Box>
            {isMobile && (
                <Box
                    sx={{
                        position: 'fixed',
                        left: 0,
                        right: 0,
                        bottom: `calc(${MOBILE_SHELL.bottomNavHeight}px + env(safe-area-inset-bottom))`,
                        bgcolor: COLOR.bg.elevated,
                        borderTop: `1px solid ${COLOR.border.base}`,
                        px: 1.5,
                        py: 1,
                        display: 'flex',
                        alignItems: 'center',
                        gap: 1,
                        zIndex: 10,
                    }}
                >
                    <Box
                        sx={{
                            flex: 1
                        }}>
                        <SspartButton
                            tone='neutral'
                            variant='outline'
                            onClick={() => void submit('draft')}
                            disabled={createTask.isPending || reposMissing}
                        >
                            Draft
                        </SspartButton>
                    </Box>
                    <SspartButton
                        tone='neutral'
                        variant='ghost'
                        onClick={() => navigate('/tasks')}
                    >
                        Cancel
                    </SspartButton>
                    <Box
                        sx={{
                            flex: 1
                        }}>
                        <SspartButton
                            onClick={() => void submit('submit')}
                            disabled={createTask.isPending || reposMissing}
                            icon='send'>
                            Submit
                        </SspartButton>
                    </Box>
                </Box>
            )}
        </Box>
    );
}
