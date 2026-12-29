// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { useState } from 'react';
import Box from '@mui/material/Box';
import type { IProject } from '@atlas/shared';
import { useUpdateProject } from '../../hooks/useProjects.js';
import { useWorkflows } from '../../hooks/useWorkflows.js';
import { RetryAlert } from '../../components/ApiErrorAlert.js';
import { useToast } from '../../hooks/useToast.js';
import { SspartSelect } from '@sspart/ui/inputs';

import { SspartText } from '@sspart/ui/layout';

interface Props {
    project: IProject;
}

/**
 * Migration 022 — the workflow /tasks/new preselects for this project, so
 * submitting a Task starts it. Saved on change: a single select has no draft
 * worth guarding behind a Save button.
 *
 * Only the create form reads it. Jira sources keep their own workflow, and a
 * source without one still leaves its Tasks as drafts (ADR 0016) — the helper
 * text says so, because "default" otherwise reads as "applies everywhere".
 */
export function DefaultWorkflowCard({ project }: Props) {
    const { data: workflows = [], error: loadError, refetch, isLoading } = useWorkflows();
    const update = useUpdateProject();
    const toast = useToast();
    // Inline rather than a toast: the refusal belongs next to the control.
    const [error, setError] = useState<string | null>(null);

    // Same filter as the Jira source dialog and the API's own check.
    const options = workflows.filter(
        (w) => w.input_kind === 'item' && (!w.project_id || w.project_id === project.id)
    );
    // A default the list no longer offers (still loading, or deleted and not
    // yet refetched) shows as None rather than an out-of-range MUI value.
    const value = options.find((w) => w.id === project.default_workflow_id)?.id ?? '';

    async function change(next: string) {
        setError(null);
        try {
            await update.mutateAsync({
                id: project.id,
                data: { default_workflow_id: next || null },
            });
            toast.show({ message: 'Default workflow saved' });
        } catch (e) {
            // api.ts always throws an Error carrying the API's message.
            setError((e as Error).message);
        }
    }

    return (
        <Box sx={{ mb: 2.5 }}>
            <SspartText
                variant='h6'
                as='p'
                sx={{
                    mb: 0.25
                }}>
                Default workflow
            </SspartText>
            <SspartText
                variant='body3'
                tone='secondary'
                sx={{
                    mb: 1
                }}>
                New Tasks for this project start on this workflow when you submit them. You can
                still pick another, or none, on the form. Jira imports use their source&apos;s
                workflow instead.
            </SspartText>
            {loadError && workflows.length === 0 ? (
                // Showing "None" here would misstate the saved default.
                <RetryAlert
                    error={loadError}
                    label="Could not load workflows"
                    onRetry={() => void refetch()}
                />
            ) : (
                <Box sx={{ minWidth: 280 }}>
                    <SspartSelect
                        label="Default workflow"
                        value={value}
                        disabled={update.isPending || isLoading}
                        error={error}
                        onChange={(v) => void change(v)}
                        options={[{
                            value: "",
                            label: 'None — Tasks wait until you pick one'
                        }, ...options.map((w) => (
                            ({
                                value: w.id,
                                label: w.name
                            })
                        ))]} />
                </Box>
            )}
        </Box>
    );
}
