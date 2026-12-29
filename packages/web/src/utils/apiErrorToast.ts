// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import type { IFailureHint } from '@atlas/shared';
import { AtlasApiError } from '../api/api.js';
import type { Toast } from '../hooks/useToast.js';

/** The `details.hint` an API error carries (no_runner, runner_offline, over budget; ADR 0049), else null. */
export function hintOf(err: unknown): IFailureHint | null {
    if (!(err instanceof AtlasApiError) || !err.details || typeof err.details !== 'object') return null;
    const hint = (err.details as { hint?: unknown }).hint;
    return hint && typeof hint === 'object' && 'fix' in hint ? (hint as IFailureHint) : null;
}

/**
 * A toast for a failed request: a hinted error shows its message, the fix (and command) as detail and its
 * link as the action; anything else shows `title` with the error message.
 */
export function toastFromError(
    err: unknown,
    navigate: (to: string) => void,
    title = 'Something went wrong',
): Toast {
    const hint = hintOf(err);
    if (!hint) return { tone: 'error', message: title, detail: err instanceof Error ? err.message : String(err) };
    const link = hint.link;
    return {
        tone: 'error',
        message: hint.message,
        detail: hint.command ? `${hint.fix} Run: ${hint.command}` : hint.fix,
        ...(link ? { action: { label: link.label, onClick: () => navigate(link.href) } } : {}),
    };
}
