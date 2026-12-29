// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { SspartButton } from '@sspart/ui/button';
import { SspartDialog } from '@sspart/ui/overlays';

import { SspartText } from '@sspart/ui/layout';

interface Props {
    open: boolean;
    title: string;
    body: string;
    confirmLabel: string;
    /** Visual tone of the confirm button. 'destructive' uses the error color
     *  (Detach), 'warning' uses an amber (Dismiss / irreversible-but-not-
     *  destructive), 'primary' is the default green (Accept / install). */
    tone?: 'primary' | 'warning' | 'destructive';
    busy?: boolean;
    onConfirm: () => void;
    onCancel: () => void;
}

const CONFIRM_TONE = { primary: 'brand', warning: 'warning', destructive: 'error' } as const;

export function ConfirmActionModal({
    open,
    title,
    body,
    confirmLabel,
    tone = 'primary',
    busy = false,
    onConfirm,
    onCancel,
}: Props) {
    return (
        <SspartDialog
            open={open}
            onClose={onCancel}
            title={title}
            size="xs"
            actions={<>
                <SspartButton tone='neutral' variant='ghost' onClick={onCancel} disabled={busy}>
                    Cancel
                </SspartButton>
                <SspartButton tone={CONFIRM_TONE[tone]} onClick={onConfirm} disabled={busy}>
                    {busy ? 'Working…' : confirmLabel}
                </SspartButton>
            </>}>
            <SspartText
                variant='body3'
                tone='secondary'
                sx={{
                    whiteSpace: 'pre-line'
                }}>
                {body}
            </SspartText>
        </SspartDialog>
    );
}
