// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { font } from '@sspart/core/tokens';
import { useEffect, useState } from 'react';
import Box from '@mui/material/Box';
import { RunnerLabelsSchema, WORKFLOW_INPUT_KINDS, type IProject, type IWorkflow } from '@atlas/shared';
import { RUNNER_LABELS_RULE, formatRunnerLabels, parseRunnerLabels } from '../../utils/runnerLabels.js';
import { SelectableCard } from '../../components/SchedulePresetFields.js';
import { INPUT_KIND_HINT, INPUT_KIND_LABEL } from './labels.js';
import { WorkflowTriggerFields } from './WorkflowTriggerFields.js';
import { SspartSelect, SspartSwitch, SspartTextField } from '@sspart/ui/inputs';

import { SspartText } from '@sspart/ui/layout';

interface Props {
    workflow: IWorkflow;
    projects: IProject[];
    onChange: (patch: Partial<IWorkflow>) => void;
}

export function SectionLabel({ children }: { children: string }) {
    return (
        <SspartText
            variant='caption'
            tone='secondary'
            sx={{
                display: 'block',
                mb: 0.75
            }}>
            {children}
        </SspartText>
    );
}

export function StartInspector({ workflow: wf, projects, onChange }: Props) {
    const [labelsText, setLabelsText] = useState(() => formatRunnerLabels(wf.runner_labels));
    const [labelsBad, setLabelsBad] = useState(false);
    // Another workflow opened in the same inspector: show its labels, not the last one's.
    useEffect(() => {
        setLabelsText(formatRunnerLabels(wf.runner_labels));
        setLabelsBad(false);
    }, [wf.id]);
    const commitLabels = () => {
        const parsed = parseRunnerLabels(labelsText);
        const bad = !RunnerLabelsSchema.safeParse(parsed).success;
        setLabelsBad(bad);
        if (bad) return;
        setLabelsText(formatRunnerLabels(parsed));
        if (parsed.join() !== wf.runner_labels.join()) onChange({ runner_labels: parsed });
    };
    return (
        <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
            <SspartTextField
                label="Name"
                value={wf.name}
                error={wf.name.trim() ? null : 'A workflow needs a name'}
                onChange={(v) => onChange({ name: v })} />
            <SspartTextField
                label="Description"
                value={wf.description ?? ''}
                multiline
                minRows={2}
                onChange={(v) => onChange({ description: v || null })} />
            <SspartSelect
                label="Project"
                // Until projects load, an id with no matching option makes MUI warn.
                value={projects.some((p) => p.id === wf.project_id) ? (wf.project_id ?? '') : ''}
                onChange={(v) => onChange({ project_id: v || null })}
                options={projects.map((p) => (
                    ({
                        value: p.id,
                        label: p.name
                    })
                ))} />

            <Box>
                <SectionLabel>Input</SectionLabel>
                <Box sx={{ display: 'grid', gap: 0.75 }}>
                    {WORKFLOW_INPUT_KINDS.map((k) => (
                        <SelectableCard
                            key={k}
                            title={INPUT_KIND_LABEL[k]}
                            sub={INPUT_KIND_HINT[k]}
                            selected={wf.input_kind === k}
                            // A sub-workflow only ever starts from a Task run's
                            // Sub-tasks step, so it has no trigger of its own.
                            onClick={() =>
                                onChange(
                                    k === 'sub_task' || k === 'repo'
                                        ? { input_kind: k, trigger: 'manual' }
                                        : { input_kind: k }
                                )
                            }
                        />
                    ))}
                </Box>
            </Box>

            <WorkflowTriggerFields workflow={wf} onChange={onChange} />

            {wf.input_kind === 'item' && (
                <SspartTextField
                    label="Tasks in parallel"
                    type="number"
                    value={String(wf.max_parallel_runs)}
                    hint="Each Task runs on its own branch; its sub-tasks always run one at a time"
                    onChange={(v) =>
                        onChange({
                            max_parallel_runs: Math.min(
                                10,
                                Math.max(1, Math.round(Number(v) || 1))
                            ),
                        })}
                    min={1}
                    max={10} />
            )}

            {wf.input_kind !== 'sub_task' && (
                <SspartTextField
                    label="Runner labels"
                    value={labelsText}
                    error={labelsBad ? RUNNER_LABELS_RULE : null}
                    hint='Only runners that carry every label run this workflow. Empty: any runner. Labels are set by an org admin on Admin → Runners.'
                    onChange={setLabelsText}
                    onBlur={commitLabels} />
            )}

            <SspartTextField
                label="Max loops"
                type="number"
                value={String(wf.max_loops)}
                hint="Fail connections taken before the item goes back to you"
                onChange={(v) =>
                    onChange({
                        max_loops: Math.min(
                            20,
                            Math.max(1, Math.round(Number(v) || 1))
                        ),
                    })}
                min={1}
                max={20} />

            <SspartSwitch
                size='small'
                label={<SspartText variant='body3'>
                    Active — starts runs from its trigger
                </SspartText>}
                checked={wf.status === 'active'}
                onChange={on => onChange({ status: on ? 'active' : 'inactive' })} />

            {/* The worktree is PROVISIONED here, at the start of a run, but its
                toggle lives on End with the rest of Delivery (ADR 0014). Nothing
                on this node said a checkout would appear, which read as the flag
                being on the wrong step. */}
            {wf.use_worktree && wf.input_kind !== 'none' && (
                <SspartText variant='caption' tone='secondary' as='p'>
                    Starting a run checks out one worktree per repo on branch{' '}
                    <Box component="span" sx={{ fontFamily: font.mono }}>
                        &lt;prefix&gt;/wf/&lt;item&gt;
                    </Box>
                    , shared by every step. Turn it off, or change what happens to it, on the{' '}
                    <strong>End</strong> step.
                </SspartText>
            )}
        </Box>
    );
}
