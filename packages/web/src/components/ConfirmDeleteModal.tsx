// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { useState, useEffect } from 'react';
import Box from '@mui/material/Box';
import { ENTITY_LABELS, type DeletableEntityKind } from './deleteLabels.js';

import { SspartButton } from '@sspart/ui/button';

import { SspartAlert } from '@sspart/ui/feedback';

import { SspartDialog } from '@sspart/ui/overlays';

interface Props {
    open: boolean;
    entityKind: DeletableEntityKind;
    /** Displayed inside the confirm prompt — e.g. the task's title or short id. */
    entityTitle: string;
    /** Awaited on confirm. Throws to surface an error in the modal. */
    onConfirm: () => Promise<void>;
    onClose: () => void;
}

// Synchronous-delete confirm modal. Unlike `DeleteProjectModal` (which spawns
// a subprocess and tracks job progress over SSE), issue deletions resolve
// inside a single DB transaction — there's no progress bar, just an idle
// state, an in-flight state, and an error state on rare failure.
export function ConfirmDeleteModal({ open, entityKind, entityTitle, onConfirm, onClose }: Props) {
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const labels = ENTITY_LABELS[entityKind];

    // Reset transient state every time the dialog is re-opened so a stale
    // error message from a prior attempt doesn't leak across sessions.
    useEffect(() => {
        if (open) {
            setBusy(false);
            setError(null);
        }
    }, [open]);

    async function handleConfirm() {
        setBusy(true);
        setError(null);
        try {
            await onConfirm();
            // Caller is responsible for closing the modal on success (usually
            // by navigating away from the page); guard with isMounted check
            // not needed because Dialog unmounts gracefully on `open=false`.
            onClose();
        } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            setError(msg || 'Delete failed.');
            setBusy(false);
        }
    }

    return (
        <SspartDialog
            open={open}
            onClose={onClose}
            persistent={busy}
            title={<>Delete this{' '}{labels.lower}?
                                        </>}
            icon='trash'
            description={<>
                {labels.singular} <strong>{entityTitle}</strong> {labels.describeImpact}
            </>}
            size="xs"
            actions={<>
                <SspartButton tone='neutral' variant='ghost' onClick={onClose} disabled={busy}>
                    Cancel
                </SspartButton>
                <SspartButton
                    tone='error'
                    onClick={handleConfirm}
                    disabled={busy}
                    loading={busy}
                    icon={'trash'}>
                    {busy ? 'Deleting…' : `Delete ${labels.lower}`}
                </SspartButton>
            </>}>
            {error && (
                <Box
                    sx={{
                        mb: 1.5
                    }}>
                    <SspartAlert tone="error">
                        {error}
                    </SspartAlert>
                </Box>
            )}
        </SspartDialog>
    );
}

// ─────────────────────────────────────────────────────────────────────────
// IssueDeleteAction — kebab + ConfirmDeleteModal + post-delete navigation
// ─────────────────────────────────────────────────────────────────────────
// Drop into an `<IssueDetailShell actions={...} />` slot. The detail page
// stays free of state plumbing — it just supplies the entity metadata and
// the mutation callback that hits the API.
