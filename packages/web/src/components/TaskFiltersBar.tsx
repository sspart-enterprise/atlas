import { useEffect, useRef } from 'react';
import Box from '@mui/material/Box';
import ButtonBase from '@mui/material/ButtonBase';
import Typography from '@mui/material/Typography';
import TextField from '@mui/material/TextField';
import Menu from '@mui/material/Menu';
import MenuItem from '@mui/material/MenuItem';
import InputAdornment from '@mui/material/InputAdornment';
import { useState } from 'react';
import { COLOR } from '../theme/colors.js';
import { FilterPill } from './filterPrimitives.js';
import type { IProject } from '@atlas/shared';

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

function DropdownChip({
    label,
    value,
    options,
    onChange,
}: {
    label: string;
    value: string | null;
    options: Array<{ value: string | null; label: string }>;
    onChange: (v: string | null) => void;
}) {
    const [anchor, setAnchor] = useState<HTMLElement | null>(null);
    const current = options.find((o) => o.value === value) ?? options[0];
    return (
        <>
            <ButtonBase
                aria-haspopup="menu"
                onClick={(e) => setAnchor(e.currentTarget)}
                sx={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 0.5,
                    padding: '4px 10px 4px 12px',
                    borderRadius: '9999px',
                    cursor: 'pointer',
                    userSelect: 'none',
                    transition: 'all 150ms ease',
                    fontSize: 13,
                    fontWeight: 500,
                    bgcolor: COLOR.bg.elevated,
                    color: COLOR.text.primary,
                    border: `1px solid ${COLOR.border.base}`,
                    '&:hover, &.Mui-focusVisible': { bgcolor: COLOR.neutral.bg },
                }}
            >
                <Typography component="span" sx={{ fontSize: 13, color: COLOR.text.secondary }}>
                    {label}:
                </Typography>
                <Typography
                    component="span"
                    sx={{ fontSize: 13, color: COLOR.text.primary, fontWeight: 500 }}
                >
                    {current?.label ?? 'Any'}
                </Typography>
                <Box
                    component="span"
                    className="material-symbols-rounded"
                    aria-hidden="true"
                    sx={{ fontSize: 16, color: COLOR.text.secondary }}
                >
                    arrow_drop_down
                </Box>
            </ButtonBase>
            <Menu
                anchorEl={anchor}
                open={Boolean(anchor)}
                onClose={() => setAnchor(null)}
                slotProps={{
                    paper: {
                        sx: {
                            borderRadius: '10px',
                            border: `1px solid ${COLOR.border.base}`,
                            minWidth: 180,
                        },
                    },
                }}
            >
                {options.map((o) => (
                    <MenuItem
                        key={String(o.value)}
                        onClick={() => {
                            onChange(o.value);
                            setAnchor(null);
                        }}
                        sx={{ fontSize: 13, py: 0.625 }}
                    >
                        {o.label}
                        {o.value === value && (
                            <Box
                                component="span"
                                className="material-symbols-rounded"
                                aria-hidden="true"
                                sx={{ fontSize: 16, color: COLOR.brand.fg, ml: 'auto' }}
                            >
                                check
                            </Box>
                        )}
                    </MenuItem>
                ))}
            </Menu>
        </>
    );
}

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

            <TextField
                label="Search tasks"
                value={search}
                onChange={(e) => onSearchChange(e.target.value)}
                inputRef={searchRef}
                sx={{
                    width: { xs: '100%', md: 'auto' },
                    minWidth: { xs: 0, md: 240 },
                }}
                slotProps={{
                    input: {
                        startAdornment: (
                            <InputAdornment position="start">
                                <Box
                                    component="span"
                                    className="material-symbols-rounded"
                                    aria-hidden="true"
                                    sx={{ fontSize: 18, color: COLOR.text.secondary }}
                                >
                                    search
                                </Box>
                            </InputAdornment>
                        ),
                        endAdornment: (
                            <InputAdornment position="end">
                                <Box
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
                                </Box>
                            </InputAdornment>
                        ),
                    },
                }}
            />
        </Box>
    );
}
