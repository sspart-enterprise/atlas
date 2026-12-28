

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
