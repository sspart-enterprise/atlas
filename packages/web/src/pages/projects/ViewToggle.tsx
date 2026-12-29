// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.


import { SspartSegmented } from '@sspart/ui/inputs';

export type ProjectsView = 'cards' | 'table';

interface IViewToggleProps {
    value: ProjectsView;
    onChange: (next: ProjectsView) => void;
}

export function ViewToggle({ value, onChange }: IViewToggleProps) {
    return (
        <SspartSegmented
            label='View'
            value={value}
            onChange={onChange}
            options={[{
                value: 'cards',
                label: 'Cards',
                icon: 'grid'
            }, {
                value: 'table',
                label: 'Table',
                icon: 'table'
            }]} />
    );
}
