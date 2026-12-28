import { useState, useEffect } from 'react';
import Dialog from '@mui/material/Dialog';
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import { COLOR } from '../theme/colors.js';
import { FormHeading } from './FormHeading.js';
import { ENTITY_LABELS, type DeletableEntityKind } from './deleteLabels.js';

import { SspartIcon } from '@sspart/ui/icon';

import { SspartButton, SspartIconButton } from '@sspart/ui/button';

import { SspartAlert } from '@sspart/ui/feedback';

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
        <Dialog
            open={open}
            onClose={busy ? undefined : onClose}
            aria-labelledby="confirm-delete-title"
            maxWidth="xs"
            fullWidth
            slotProps={{
                paper: {
                    sx: {
                        borderRadius: '12px',
                        m: { xs: 1, sm: 2 },
                        maxHeight: { xs: 'calc(100% - 32px)', sm: 'calc(100% - 64px)' },
                    },
                },
            }}
        >
            <Box sx={{ p: 2.5 }}>
                <Box sx={{ display: 'flex', alignItems: 'flex-start', gap: 1.5, mb: 2 }}>
                    <Box
                        sx={{
                            width: 32,
                            height: 32,
                            borderRadius: '8px',
                            bgcolor: 'rgba(220,38,38,0.12)',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            flexShrink: 0,
                        }}
                    >
                        <SspartIcon
                            name='trash'
                            size={20}
                            style={{
                                color: COLOR.error.fg
                            }} />
                    </Box>
                    <Box sx={{ flex: 1, minWidth: 0 }}>
                        <FormHeading id="confirm-delete-title">
                            Delete this {labels.lower}?
                        </FormHeading>
                        <Typography sx={{ fontSize: 13, color: COLOR.text.secondary, mt: 0.25 }}>
                            {labels.singular} <strong>{entityTitle}</strong> {labels.describeImpact}
                        </Typography>
                    </Box>
                    <SspartIconButton icon='x' label="Close" size="small" onClick={onClose} disabled={busy} />
                </Box>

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

                <Box sx={{ display: 'flex', justifyContent: 'flex-end', gap: 1 }}>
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
                </Box>
            </Box>
        </Dialog>
    );
}

// ─────────────────────────────────────────────────────────────────────────
// IssueDeleteAction — kebab + ConfirmDeleteModal + post-delete navigation
// ─────────────────────────────────────────────────────────────────────────
// Drop into an `<IssueDetailShell actions={...} />` slot. The detail page
// stays free of state plumbing — it just supplies the entity metadata and
// the mutation callback that hits the API.
