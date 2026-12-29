// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
// Agent-run statuses, in the same tones as the item statuses they correspond to (STATUS_PALETTE).
import type { RunStatus } from '@atlas/shared';
import { STATUS_TONE, type StatusPaletteEntry } from './tokens.js';

export type RunStatusPaletteEntry = Omit<StatusPaletteEntry, 'label'>;

export const RUN_STATUS_PALETTE: Record<RunStatus | 'running' | 'failed', RunStatusPaletteEntry> = {
    queued: STATUS_TONE.idle,
    in_progress: STATUS_TONE.active,
    running: STATUS_TONE.active,
    completed: STATUS_TONE.done,
    error: STATUS_TONE.failed,
    failed: STATUS_TONE.failed,
    cancelled: STATUS_TONE.waiting,
    setup_failed: STATUS_TONE.failed,
};

export const DEFAULT_RUN_STATUS_PALETTE_ENTRY: RunStatusPaletteEntry = STATUS_TONE.idle;

export function runStatusPaletteEntry(status: string): RunStatusPaletteEntry {
    return (
        (RUN_STATUS_PALETTE as Record<string, RunStatusPaletteEntry>)[status] ??
        DEFAULT_RUN_STATUS_PALETTE_ENTRY
    );
}
