// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { toast, type FeedbackTone } from '@sspart/ui/feedback-store';

export interface Toast {
    message: string;
    detail?: string;
    action?: { label: string; onClick: () => void };
    /** Defaults to what the wording says: an error for a failure, otherwise a success. */
    tone?: FeedbackTone;
}

const FAILURE = /\b(couldn'?t|could not|cannot|can'?t|failed|blocked|error)\b/i;

function show({ message, detail, action, tone }: Toast) {
    toast(detail ?? message, {
        tone: tone ?? (FAILURE.test(message) ? 'error' : 'success'),
        ...(detail === undefined ? {} : { title: message }),
        ...(action ? { action } : {}),
    });
}

const TOASTS = { show };

/** Shown by the `SspartToaster` in `App`. */
export function useToast() {
    return TOASTS;
}
