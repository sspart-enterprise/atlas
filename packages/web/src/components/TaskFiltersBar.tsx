// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { useEffect, useRef } from 'react';
import Box from '@mui/material/Box';
import { COLOR } from '../theme/colors.js';
import { DropdownChip, FilterPill } from './filterPrimitives.js';
import type { IProject } from '@atlas/shared';


import { SspartTextField } from '@sspart/ui/inputs';

export type TaskFilterKey = 'all' | 'mine' | 'ai';

interface Props {
    filterKey: TaskFilterKey;
    onFilterChange: (key: TaskFilterKey) => void;
    counts: Record<TaskFilterKey, number>;
    projects: IProject[];
    projectFilter: string | null;
    onProjectChange: (projectId: string | null) => void;
    statusFilter: string | null;
    onStatusChange: (status: string | null) => void;
    search: string;
    onSearchChange: (value: string) => void;
}

const STATUS_OPTIONS: Array<{ value: string | null; label: string }> = [
    { value: null, label: 'Any' },
    { value: 'draft', label: 'Draft' },
    { value: 'ready', label: 'Ready' },
    { value: 'in_progress', label: 'In Progress' },
    { value: 'waiting_for_info', label: 'Waiting for Info' },
    { value: 'in_review', label: 'In Review' },
    { value: 'done', label: 'Done' },
];

interface ChipDef {
    key: TaskFilterKey;
    label: string;
}

const PRIMARY_CHIPS: ChipDef[] = [
    { key: 'all', label: 'All' },
    { key: 'mine', label: 'Assigned to me' },
    { key: 'ai', label: 'Assigned to AI' },
];

export function TaskFiltersBar(props: Props) {
    const {
        filterKey,
        onFilterChange,
        counts,
        projects,
        projectFilter,
        onProjectChange,
        statusFilter,
        onStatusChange,
        search,
        onSearchChange,
    } = props;

    const searchRef = useRef<HTMLInputElement | null>(null);

    useEffect(() => {
        function onKey(e: KeyboardEvent) {
            if (e.key === '/' && !e.ctrlKey && !e.metaKey && !e.altKey) {
                const target = e.target as HTMLElement;
                if (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA') return;
                e.preventDefault();
                searchRef.current?.focus();
            }
        }
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, []);

    const projectOptions: Array<{ value: string | null; label: string }> = [
        { value: null, label: 'Any' },
        ...projects.map((p) => ({ value: p.id, label: p.name })),
    ];

    return (
        <Box
            sx={{
                display: 'flex',
                flexDirection: { xs: 'column', md: 'row' },
                alignItems: { xs: 'stretch', md: 'center' },
                gap: { xs: 2, md: 1 },
                mb: 2.5,
            }}
        >
            <Box
                sx={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 1,
                    rowGap: { md: 1 },
                    flexWrap: { xs: 'nowrap', md: 'wrap' },
                    flex: { md: 1 },
                    minWidth: 0,
                    overflowX: { xs: 'auto', md: 'visible' },
                    pb: { xs: 0.5, md: 0 },
                    mx: { xs: -1.5, md: 0 },
                    px: { xs: 1.5, md: 0 },
                    '&::-webkit-scrollbar': { display: 'none' },
                    msOverflowStyle: 'none',
                    scrollbarWidth: 'none',
                    '& > *': { flexShrink: 0 },
                }}
            >
                {PRIMARY_CHIPS.map(({ key, label }) => (
                    <FilterPill
                        key={key}
                        label={label}
                        count={counts[key]}
                        selected={filterKey === key}
                        onClick={() => onFilterChange(key)}
                    />
                ))}

                <DropdownChip
                    label="By project"
                    value={projectFilter}
                    options={projectOptions}
                    onChange={onProjectChange}
                />

                <DropdownChip
                    label="Status"
                    value={statusFilter}
                    options={STATUS_OPTIONS}
                    onChange={onStatusChange}
                />
            </Box>

            <Box
                sx={{
                    width: { xs: '100%', md: 'auto' },
                    minWidth: { xs: 0, md: 240 },
                }}>
                <SspartTextField
                    label="Search tasks"
                    value={search}
                    onChange={onSearchChange}
                    ref={searchRef}
                    startIcon='search'
                    suffix={<Box
                        component="span"
                        sx={{
                            fontFamily: '"JetBrains Mono", monospace',
                            fontSize: 11,
                            color: COLOR.text.secondary,
                            border: `1px solid ${COLOR.border.base}`,
                            borderRadius: '4px',
                            px: 0.375,
                            py: 0.125,
                            lineHeight: 1.2,
                        }}
                    >
                        /
                    </Box>} />
            </Box>
        </Box>
    );
}
