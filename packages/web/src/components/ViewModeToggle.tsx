// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.


import { SspartSegmented } from '@sspart/ui/inputs';

export type ViewMode = 'table' | 'kanban';

interface Props {
    value: ViewMode;
    onChange: (next: ViewMode) => void;
}

export function ViewModeToggle({ value, onChange }: Props) {
    return (
        <SspartSegmented
            label='View'
            value={value}
            onChange={onChange}
            options={[{
                value: 'table',
                label: 'Table',
                icon: 'table'
            }, {
                value: 'kanban',
                label: 'Kanban',
                icon: 'columns'
            }]} />
    );
}

const STORAGE_KEY = (page: string) => `atlas.viewMode.${page}`;

// Storage can throw (blocked site data, some private windows); the view mode
// is a convenience, so fall back instead of breaking the page's render.
export function loadViewMode(page: string, fallback: ViewMode = 'table'): ViewMode {
    try {
        const raw = window.localStorage.getItem(STORAGE_KEY(page));
        if (raw === 'kanban' || raw === 'table') return raw;
    } catch {
        // fall through
    }
    return fallback;
}

export function saveViewMode(page: string, mode: ViewMode): void {
    try {
        window.localStorage.setItem(STORAGE_KEY(page), mode);
    } catch {
        // not remembered this time
    }
}
