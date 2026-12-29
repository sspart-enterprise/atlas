// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
// ADR 0014: workflow-run statuses, in the same tones as the item statuses they correspond to.
import type { WorkflowRunStatus } from '@atlas/shared';
import { STATUS_TONE, type StatusPaletteEntry } from './tokens.js';

export const WORKFLOW_RUN_STATUS_PALETTE: Record<WorkflowRunStatus, StatusPaletteEntry> = {
    running: { label: 'Running', ...STATUS_TONE.active },
    waiting_for_owner: { label: 'Waiting for Task owner', ...STATUS_TONE.waiting },
    completed: { label: 'Completed', ...STATUS_TONE.done },
    cancelled: { label: 'Cancelled', ...STATUS_TONE.waiting },
    error: { label: 'Error', ...STATUS_TONE.failed },
};

export const LIVE_WORKFLOW_RUN_STATUSES: readonly WorkflowRunStatus[] = ['running', 'waiting_for_owner'];
