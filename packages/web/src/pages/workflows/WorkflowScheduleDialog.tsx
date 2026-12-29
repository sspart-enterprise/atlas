// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import type { IWorkflow } from '@atlas/shared';
import { WorkflowTriggerFields } from './WorkflowTriggerFields.js';
import { SspartButton } from '@sspart/ui/button';
import { SspartDialog } from '@sspart/ui/overlays';

import { SspartText } from '@sspart/ui/layout';

interface Props {
    open: boolean;
    workflow: IWorkflow;
    onChange: (patch: Partial<IWorkflow>) => void;
    onClose: () => void;
}

/**
 * Reaching the schedule used to mean opening the canvas and selecting the Start
 * node, so workflows sat on `manual` and the orchestrator read as a button.
 *
 * Edits the builder's DRAFT through the same `onChange` the inspector uses,
 * rather than PATCHing on its own — one save path, so this can't fight the
 * unsaved-changes guard.
 */
export function WorkflowScheduleDialog({ open, workflow, onChange, onClose }: Props) {
    return (
        <SspartDialog
            open={open}
            onClose={onClose}
            title='Schedule'
            actions={<SspartButton onClick={onClose}>
                Done
            </SspartButton>}>
            <SspartText
                variant='body3'
                sx={{
                    mb: 1.5
                }}>
                A scheduled run takes the Tasks that were ready at its last fire, up to
                its Tasks-in-parallel limit; later ones wait for the next fire. On item
                ready starts a Task as soon as it becomes ready, if a slot is free.
            </SspartText>
            <WorkflowTriggerFields workflow={workflow} onChange={onChange} />
        </SspartDialog>
    );
}
