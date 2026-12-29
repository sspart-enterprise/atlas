// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import type { KeyboardEvent } from 'react';

/**
 * A role, a tab stop and Enter (and Space for a button) for an element that
 * already has an `onClick` but is not a button or a link. Keys pressed on a
 * child control are left to that control.
 */
export function keyActivate(
    onActivate: (() => void) | undefined,
    role: 'button' | 'link' = 'button'
) {
    if (!onActivate) return {};
    return {
        role,
        tabIndex: 0,
        onKeyDown: (e: KeyboardEvent) => {
            if (e.target !== e.currentTarget) return;
            if (e.key === 'Enter' || (role === 'button' && e.key === ' ')) {
                e.preventDefault();
                onActivate();
            }
        },
    };
}
