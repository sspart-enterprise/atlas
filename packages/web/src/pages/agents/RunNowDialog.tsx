// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import Box from '@mui/material/Box';
import { useMutation } from '@tanstack/react-query';
import type { IAgent } from '@atlas/shared';
import { api } from '../../api/api.js';
import { useToast } from '../../hooks/useToast.js';
import { toastFromError } from '../../utils/apiErrorToast.js';
import { PromptPreviewDialog } from './PromptPreviewDialog.js';
import { ApiErrorAlert } from '../../components/ApiErrorAlert.js';
import { CliUnavailableAlert } from '../../components/CliUnavailableAlert.js';
import { SspartButton } from '@sspart/ui/button';

import { SspartDialog } from '@sspart/ui/overlays';

import { SspartText } from '@sspart/ui/layout';

interface Props {
    open: boolean;
    agent: IAgent;
    onClose: () => void;
}

// Item-attached ad-hoc runs are gone (ADR 0014): work on an item runs through
// its workflow. This dialog only starts a project-level run with no item.
export function RunNowDialog({ open, agent, onClose }: Props) {
    const navigate = useNavigate();
    const toast = useToast();

    const triggerRun = useMutation({
        mutationFn: () => api.run.trigger(agent.id, null, null),
        onSuccess: ({ runId }) => {
            toast.show({ message: `${agent.name} run queued`, detail: runId.slice(0, 8) });
            onClose();
            navigate(`/agents/${agent.id}/runs/${runId}`);
        },
        onError: (e) => toast.show(toastFromError(e, navigate, 'Could not start run')),
    });

    const [previewOpen, setPreviewOpen] = useState(false);
    const compilePreview = useMutation({
        mutationFn: () => api.agents.compilePrompt(agent.id, null, null),
        onMutate: () => {
            setPreviewOpen(true);
        },
        onError: (e) => {
            setPreviewOpen(false);
            toast.show({
                message: 'Could not compile prompt',
                detail: (e as Error).message,
            });
        },
    });

    return (
        <SspartDialog
            open={open}
            onClose={onClose}
            title={`Run ${agent.name}`}
            actions={<>
                <SspartButton tone='neutral' variant='ghost' onClick={onClose}>
                    Cancel
                </SspartButton>
                <Box sx={{ flex: 1 }} />
                <SspartButton
                    variant='outline'
                    onClick={() => compilePreview.mutate()}
                    disabled={compilePreview.isPending || triggerRun.isPending}
                    icon='eye'>
                    {compilePreview.isPending ? 'Compiling…' : 'Preview prompt'}
                </SspartButton>
                <SspartButton
                    onClick={() => triggerRun.mutate()}
                    disabled={triggerRun.isPending}
                    icon='play'>
                    {triggerRun.isPending ? 'Starting…' : 'Run now'}
                </SspartButton>
            </>}>
            <SspartText
                variant='caption'
                tone='secondary'
                as='p'
                sx={{
                    mb: 1.5
                }}>
                Starts a run with no item. It spawns immediately and streams output into the
                Runs tab. To run an agent on an item, assign the item to a workflow.
            </SspartText>

            {triggerRun.error && (
                <Box sx={{ mb: 1 }}>
                    <ApiErrorAlert error={triggerRun.error} contextLabel="Couldn't start run" />
                </Box>
            )}

            <CliUnavailableAlert cli={agent.cli} sx={{ mb: 1 }} />
            <PromptPreviewDialog
                open={previewOpen}
                data={compilePreview.data ?? null}
                onClose={() => setPreviewOpen(false)}
            />
        </SspartDialog>
    );
}
