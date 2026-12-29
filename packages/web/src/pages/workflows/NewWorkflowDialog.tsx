// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import Box from '@mui/material/Box';
import { WORKFLOW_TRIGGERS, type WorkflowInputKind, type WorkflowTrigger } from '@atlas/shared';
import { useProjects } from '../../hooks/useProjects.js';
import { useProjectRoles } from '../../hooks/useTeam.js';
import { useAgents } from '../../hooks/useAgents.js';
import {
    useCreateWorkflow,
    useCreateWorkflowFromTemplate,
    useWorkflowTemplates,
} from '../../hooks/useWorkflows.js';
import { COLOR } from '../../theme/colors.js';
import { AgentChips } from './AgentChips.js';
import {
    INPUT_KIND_LABEL,
    TRIGGER_LABEL,
    agentLabel,
    deliveryLabel,
    templateAgentIds,
} from './labels.js';
import { SspartButton } from '@sspart/ui/button';
import { SspartAlert } from '@sspart/ui/feedback';
import { SspartDialog } from '@sspart/ui/overlays';

import { SspartSelect } from '@sspart/ui/inputs';

import { SspartText } from '@sspart/ui/layout';

const BLANK = 'blank';

interface OptionCardProps {
    title: string;
    description: string;
    meta: string;
    selected: boolean;
    onClick: () => void;
    children?: React.ReactNode;
}

function OptionCard({ title, description, meta, selected, onClick, children }: OptionCardProps) {
    const ref = useRef<HTMLDivElement>(null);
    // A template picked in the marketplace can sit below the fold of the dialog.
    useEffect(() => {
        if (selected) ref.current?.scrollIntoView?.({ block: 'nearest' });
    }, [selected]);
    return (
        <Box
            ref={ref}
            role="radio"
            aria-checked={selected}
            aria-label={title}
            tabIndex={0}
            onClick={onClick}
            onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') onClick();
            }}
            sx={{
                p: 1.5,
                borderRadius: '12px',
                cursor: 'pointer',
                border: `1.5px solid ${selected ? COLOR.brand.mark : COLOR.border.base}`,
                background: selected ? COLOR.brand.bg : COLOR.bg.elevated,
                transition: 'border-color 120ms ease, background 120ms ease',
                '&:hover': {
                    borderColor: selected ? COLOR.brand.mark : COLOR.border.control,
                },
            }}
        >
            <Box
                sx={{
                    display: 'flex',
                    alignItems: 'baseline',
                    justifyContent: 'space-between',
                    gap: 1,
                }}
            >
                <SspartText weight={600}>
                    {title}
                </SspartText>
                <SspartText
                    variant='caption2'
                    tone='secondary'
                    as='p'
                    sx={{
                        whiteSpace: 'nowrap'
                    }}>
                    {meta}
                </SspartText>
            </Box>
            <SspartText
                variant='caption'
                tone='secondary'
                as='p'
                sx={{
                    mt: 0.5
                }}>
                {description}
            </SspartText>
            {children}
        </Box>
    );
}

export function NewWorkflowDialog({
    open,
    onClose,
    templateId = BLANK,
    inputKind,
}: {
    open: boolean;
    onClose: () => void;
    /** Pre-selects a template (the marketplace's "Use in a project"). */
    templateId?: string;
    /** Blank workflows are born with this input kind (the For-each inspector's "New loop workflow"). */
    inputKind?: WorkflowInputKind;
}) {
    const navigate = useNavigate();
    const { data: allProjects = [] } = useProjects();
    // A project's workflows are its admins' to create.
    const roleOf = useProjectRoles(allProjects.map((p) => p.id));
    const projects = allProjects.filter((p) => roleOf(p.id).canAdmin);
    const { data: agents = [] } = useAgents();
    const { data: templates = [] } = useWorkflowTemplates({ enabled: open && inputKind !== 'repo' });
    const createBlank = useCreateWorkflow();
    const createFromTemplate = useCreateWorkflowFromTemplate();
    const [projectId, setProjectId] = useState('');
    const [choice, setChoice] = useState(templateId);
    // Blank workflows used to be born `manual`, so the only way to run one was
    // the Run now button and per-workflow scheduling went unnoticed. Templates
    // carry their own trigger (Delivery ships `item_ready`), so this only
    // applies to Blank.
    const [trigger, setTrigger] = useState<WorkflowTrigger>('item_ready');

    // A loop workflow is always born Blank: no template has the repo input
    // kind, and it only ever starts from a For-each step, so it has no trigger to pick.
    const loopOnly = inputKind === 'repo';
    const agentsById = useMemo(() => new Map(agents.map((a) => [a.id, a])), [agents]);
    const pending = createBlank.isPending || createFromTemplate.isPending;
    const error = createBlank.error ?? createFromTemplate.error;
    const selectedTemplate = templates.find((t) => t.id === choice);
    // The template's FULL agent closure, its sub-templates' included. Using
    // the parent graph alone under-reported badly: picking Delivery listed
    // four agents while creating it actually installs ten, the other six
    // belonging to the Build and Test sub-templates.
    const missing = selectedTemplate
        ? templateAgentIds(selectedTemplate, templates).filter((id) => !agentsById.has(id))
        : [];

    async function handleCreate() {
        const wf =
            choice === BLANK
                ? await createBlank.mutateAsync({
                      name: 'Untitled workflow',
                      project_id: projectId,
                      // A loop workflow only ever starts from a For-each step.
                      trigger: inputKind === 'repo' ? 'manual' : trigger,
                      ...(inputKind ? { input_kind: inputKind } : {}),
                      // Same seed the Start inspector uses: the API refuses a
                      // schedule trigger with no preset. The cadence is tuned
                      // afterwards from the header's schedule chip.
                      ...(trigger === 'schedule'
                          ? { schedule_preset: 'daily' as const, schedule_time_of_day: '09:00' }
                          : {}),
                  })
                : await createFromTemplate.mutateAsync({ templateId: choice, projectId });
        onClose();
        navigate(`/workflows/${wf.id}`);
    }

    return (
        <SspartDialog
            open={open}
            onClose={onClose}
            persistent={pending}
            title='New workflow'
            size="md"
            contentSx={{
                display: 'flex',
                flexDirection: 'column',
                gap: 2
            }}
            actions={<>
                <SspartButton tone='neutral' variant='outline' onClick={onClose} disabled={pending}>
                    Cancel
                </SspartButton>
                <SspartButton
                    onClick={() => void handleCreate().catch(() => undefined)}
                    disabled={!projectId || pending}>
                    {pending ? 'Creating…' : 'Create workflow'}
                </SspartButton>
            </>}>
            <SspartSelect
                label="Project"
                value={projectId}
                hint={"Workflows run on one project's repository and items."}
                onChange={setProjectId}
                options={projects.map((p) => (
                    ({
                        value: p.id,
                        label: p.name
                    })
                ))} />

            <Box
                role="radiogroup"
                aria-label="Start from"
                sx={{
                    display: 'grid',
                    gridTemplateColumns: { xs: '1fr', sm: 'repeat(2, minmax(0, 1fr))' },
                    gap: 1.5,
                }}
            >
                <OptionCard
                    title={loopOnly ? 'Blank loop workflow' : 'Blank'}
                    description={
                        loopOnly
                            ? 'Runs once per repo, started by a For-each step. A Start and an End node; add its steps yourself.'
                            : 'A Start and an End node. Drag agents in and connect them yourself.'
                    }
                    meta={loopOnly ? 'Once per repo · Push + PR' : 'Per Task · Push + PR'}
                    selected={choice === BLANK}
                    onClick={() => setChoice(BLANK)}
                />
                {!loopOnly && templates.map((t) => (
                    <OptionCard
                        key={t.id}
                        title={t.name}
                        description={t.description}
                        meta={`${INPUT_KIND_LABEL[t.input_kind]} · ${deliveryLabel(t)}`}
                        selected={choice === t.id}
                        onClick={() => setChoice(t.id)}
                    >
                        <AgentChips
                            ids={templateAgentIds(t, templates)}
                            agentsById={agentsById}
                        />
                    </OptionCard>
                ))}
            </Box>

            {choice === BLANK && !loopOnly && (
                <SspartSelect
                    label="Runs when"
                    value={trigger}
                    hint={"A scheduled or on-ready workflow starts itself; you can change this any time from the workflow's schedule. It stays inactive until you've built its graph."}
                    onChange={(v) => setTrigger(v as WorkflowTrigger)}
                    options={WORKFLOW_TRIGGERS.map((t) => (
                        ({
                            value: t,
                            label: TRIGGER_LABEL[t]
                        })
                    ))} />
            )}

            {missing.length > 0 && (
                <SspartText variant='caption' tone='secondary' as='p'>
                    Installs from the marketplace:{' '}
                    {missing.map((id) => agentLabel(id, agentsById)).join(', ')}
                </SspartText>
            )}
            {error && <SspartAlert tone="error">{error.message}</SspartAlert>}
        </SspartDialog>
    );
}
