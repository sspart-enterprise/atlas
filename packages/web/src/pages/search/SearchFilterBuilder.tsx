import { useState, useRef } from 'react';
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import type { IProject } from '@atlas/shared';
import { COLOR } from '../../theme/colors.js';
import {
    type FilterState,
    type SearchType,
    type UpdatedRange,
    type StatusFilter,
    TYPE_LABEL,
} from './searchViewModel.js';

import { SspartIcon } from '@sspart/ui/icon';
import { SspartMenu, type SspartMenuItem } from '@sspart/ui/overlays';

const MONO = '"JetBrains Mono", monospace';

const UPDATED_OPTIONS: Array<{ value: UpdatedRange; label: string }> = [
    { value: 'today', label: 'today' },
    { value: 'last_7_days', label: 'last 7 days' },
    { value: 'last_30_days', label: 'last 30 days' },
    { value: 'older', label: 'older than 30 days' },
];

const STATUS_OPTIONS: Array<{ value: StatusFilter; label: string }> = [
    { value: 'draft', label: 'draft' },
    { value: 'ready', label: 'ready' },
    { value: 'in_progress', label: 'in progress' },
    { value: 'waiting_for_info', label: 'waiting for info' },
    { value: 'in_review', label: 'in review' },
    { value: 'done', label: 'done' },
];

const TYPE_VALUES: SearchType[] = ['task', 'sub_task', 'prompt', 'run', 'terminal'];

interface AddOption {
    key: 'type' | 'project' | 'updated' | 'status' | 'labels';
    label: string;
}

const ADD_OPTIONS: AddOption[] = [
    { key: 'type', label: 'Type' },
    { key: 'project', label: 'Project' },
    { key: 'updated', label: 'Updated' },
    { key: 'status', label: 'Status' },
    { key: 'labels', label: 'Labels' },
];

interface Props {
    filters: FilterState;
    setFilters: (next: FilterState) => void;
    projects: IProject[];
    resultCount: number;
    resultTypeCount: number;
    /** Labels suggested in the future label-picker UI (P14 follow-up). Currently
     * passed but unused — Search.tsx threads project labels in so the prop is
     * forward-compatible when the picker lands. */
    availableLabels?: string[];
}

function PillContainer({
    children,
    color,
    onRemove,
}: {
    children: React.ReactNode;
    color: string;
    onRemove?: () => void;
}) {
    return (
        <Box
            sx={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 0.25,
                pl: 0.75,
                pr: onRemove ? 0.375 : 0.75,
                py: 0.375,
                borderRadius: '9999px',
                background: `color-mix(in srgb, ${color} 6%, transparent)`,
                border: `1px solid color-mix(in srgb, ${color} 25%, transparent)`,
                fontFamily: MONO,
                fontSize: 11.5,
            }}
        >
            {children}
            {onRemove ? (
                <Box
                    role="button"
                    tabIndex={0}
                    aria-label="Remove filter"
                    onClick={(e) => {
                        e.stopPropagation();
                        onRemove();
                    }}
                    onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            onRemove();
                        }
                    }}
                    sx={{
                        ml: 0.25,
                        width: 18,
                        height: 18,
                        borderRadius: '9999px',
                        display: 'inline-flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        cursor: 'pointer',
                        color: `color-mix(in srgb, ${color} 70%, transparent)`,
                        '&:hover': { background: `color-mix(in srgb, ${color} 13%, transparent)`, color },
                    }}
                >
                    <SspartIcon name='x' size={14} />
                </Box>
            ) : null}
        </Box>
    );
}

export function SearchFilterBuilder({
    filters,
    setFilters,
    projects,
    resultCount,
    resultTypeCount,
    availableLabels = [],
}: Props) {
    const [addAnchor, setAddAnchor] = useState<HTMLElement | null>(null);
    const [editingPill, setEditingPill] = useState<{
        key: AddOption['key'];
        anchor: HTMLElement;
    } | null>(null);
    const builderRef = useRef<HTMLDivElement>(null);

    function openAdd(anchor: HTMLElement, key?: AddOption['key']) {
        if (key) setEditingPill({ key, anchor });
        else setAddAnchor(anchor);
    }

    function toggleType(t: SearchType) {
        const next = filters.types.includes(t)
            ? filters.types.filter((x) => x !== t)
            : [...filters.types, t];
        setFilters({ ...filters, types: next });
    }

    function setProject(id: string | null) {
        setFilters({ ...filters, projectIds: id ? [id] : [] });
    }

    function setUpdated(u: UpdatedRange) {
        setFilters({ ...filters, updated: u });
    }

    function setStatus(s: StatusFilter) {
        setFilters({ ...filters, status: s });
    }

    function toggleLabel(label: string) {
        const next = filters.labels.includes(label)
            ? filters.labels.filter((l) => l !== label)
            : [...filters.labels, label];
        setFilters({ ...filters, labels: next });
    }

    const activePills: Array<{
        key: AddOption['key'];
        label: string;
        value: string;
        color: string;
        onClick: (e: React.MouseEvent<HTMLDivElement>) => void;
        onRemove: () => void;
    }> = [];

    if (filters.types.length > 0) {
        activePills.push({
            key: 'type',
            label: 'Type',
            value: filters.types.map((t) => t.replace('_', '-')).join(', '),
            color: COLOR.brand.fg,
            onClick: (e) => openAdd(e.currentTarget, 'type'),
            onRemove: () => setFilters({ ...filters, types: [] }),
        });
    }
    if (filters.projectIds.length > 0) {
        const name =
            projects.find((p) => p.id === filters.projectIds[0])?.name ??
            filters.projectIds[0] ??
            '';
        activePills.push({
            key: 'project',
            label: 'Project',
            value: name,
            color: COLOR.brand.fg,
            onClick: (e) => openAdd(e.currentTarget, 'project'),
            onRemove: () => setFilters({ ...filters, projectIds: [] }),
        });
    }
    if (filters.updated !== 'any') {
        const label =
            UPDATED_OPTIONS.find((o) => o.value === filters.updated)?.label ?? filters.updated;
        activePills.push({
            key: 'updated',
            label: 'Updated',
            value: label,
            color: COLOR.warning.fg,
            onClick: (e) => openAdd(e.currentTarget, 'updated'),
            onRemove: () => setFilters({ ...filters, updated: 'any' }),
        });
    }
    if (filters.status !== 'any') {
        const label =
            STATUS_OPTIONS.find((o) => o.value === filters.status)?.label ?? filters.status;
        activePills.push({
            key: 'status',
            label: 'Status',
            value: label,
            color: COLOR.warning.fg,
            onClick: (e) => openAdd(e.currentTarget, 'status'),
            onRemove: () => setFilters({ ...filters, status: 'any' }),
        });
    }
    if (filters.labels.length > 0) {
        activePills.push({
            key: 'labels',
            label: 'Labels',
            value: filters.labels.join(', '),
            color: COLOR.brand.fg,
            onClick: (e) => openAdd(e.currentTarget, 'labels'),
            onRemove: () => setFilters({ ...filters, labels: [] }),
        });
    }

    const pillItems: Record<AddOption['key'], SspartMenuItem[]> = {
        type: TYPE_VALUES.map((t) => ({
            label: TYPE_LABEL[t],
            checked: filters.types.includes(t),
            onClick: () => toggleType(t),
        })),
        project: [
            { label: '(any project)', onClick: () => setProject(null) },
            ...projects.map((p) => ({ label: p.name, onClick: () => setProject(p.id) })),
        ],
        updated: [
            { label: '(any time)', onClick: () => setUpdated('any') },
            ...UPDATED_OPTIONS.map((o) => ({ label: o.label, onClick: () => setUpdated(o.value) })),
        ],
        status: [
            { label: '(any status)', onClick: () => setStatus('any') },
            ...STATUS_OPTIONS.map((o) => ({ label: o.label, onClick: () => setStatus(o.value) })),
        ],
        labels:
            availableLabels.length === 0
                ? [{ label: 'No labels exist yet', disabled: true }]
                : availableLabels.map((l) => ({
                      label: l,
                      checked: filters.labels.includes(l),
                      onClick: () => toggleLabel(l),
                  })),
    };

    return (
        <Box
            ref={builderRef}
            sx={{
                background: COLOR.bg.elevated,
                border: `1px solid ${COLOR.border.base}`,
                borderRadius: '12px',
                p: 2,
                mb: 2,
            }}
        >
            <Box
                sx={{
                    display: 'flex',
                    alignItems: 'flex-start',
                    justifyContent: 'space-between',
                    mb: 1.5,
                }}
            >
                <Box sx={{ display: 'flex', alignItems: 'flex-start', gap: 0.75 }}>
                    <Box
                        sx={{
                            width: 28,
                            height: 28,
                            borderRadius: '6px',
                            background: COLOR.brand.bg,
                            border: `1px solid ${COLOR.brand.muted}`,
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            flexShrink: 0,
                        }}
                    >
                        <SspartIcon
                            name='sliders'
                            size={16}
                            style={{
                                color: COLOR.brand.fg
                            }} />
                    </Box>
                    <Box>
                        <Typography
                            sx={{ fontSize: 13, fontWeight: 600, color: COLOR.text.primary }}
                        >
                            Pill builder
                        </Typography>
                        <Typography sx={{ fontSize: 11.5, color: COLOR.text.secondary, mt: 0.125 }}>
                            Click any pill to edit · drag to reorder · X to remove
                        </Typography>
                    </Box>
                </Box>
            </Box>

            <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.75, alignItems: 'center' }}>
                {activePills.map((p) => (
                    <Box
                        key={p.key}
                        role="button"
                        tabIndex={0}
                        onClick={p.onClick}
                        onKeyDown={(e) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                                e.preventDefault();
                                p.onClick(e as unknown as React.MouseEvent<HTMLDivElement>);
                            }
                        }}
                        sx={{ cursor: 'pointer' }}
                    >
                        <PillContainer color={p.color} onRemove={p.onRemove}>
                            <Typography
                                component="span"
                                sx={{
                                    fontFamily: MONO,
                                    fontSize: 11.5,
                                    color: p.color,
                                    fontWeight: 600,
                                }}
                            >
                                {p.label}:
                            </Typography>
                            <Typography
                                component="span"
                                sx={{
                                    fontFamily: MONO,
                                    fontSize: 11.5,
                                    color: COLOR.text.primary,
                                    ml: 0.25,
                                }}
                            >
                                {p.value}
                            </Typography>
                        </PillContainer>
                    </Box>
                ))}

                <Box
                    role="button"
                    tabIndex={0}
                    onClick={(e) => openAdd(e.currentTarget)}
                    onKeyDown={(e) => {
                        if (e.key === 'Enter') openAdd(e.currentTarget as HTMLElement);
                    }}
                    sx={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 0.25,
                        px: 0.75,
                        py: 0.375,
                        borderRadius: '9999px',
                        border: `1px dashed ${COLOR.border.control}`,
                        color: COLOR.text.secondary,
                        fontFamily: MONO,
                        fontSize: 11.5,
                        cursor: 'pointer',
                        transition: 'background 150ms ease, border-color 150ms ease',
                        '&:hover': {
                            background: COLOR.neutral.bg,
                            borderColor: COLOR.brand.mark,
                            color: COLOR.brand.fg,
                        },
                    }}
                >
                    <SspartIcon name='plus' size={14} />
                    Add Filter
                </Box>
            </Box>

            {/* Add menu */}
            <SspartMenu
                align="left"
                anchorEl={addAnchor}
                onClose={() => setAddAnchor(null)}
                items={ADD_OPTIONS.map((o) => ({
                    label: o.label,
                    onClick: () => addAnchor && setEditingPill({ key: o.key, anchor: addAnchor }),
                }))}
            />

            {/* Edit pill menus */}

            <SspartMenu
                align="left"
                anchorEl={editingPill?.anchor ?? null}
                onClose={() => setEditingPill(null)}
                items={editingPill ? pillItems[editingPill.key] : []}
            />

            {/* Status row — count summary for the current filters */}
            <Box
                sx={{
                    mt: 1.5,
                    pt: 1.5,
                    borderTop: `1px solid ${COLOR.border.base}`,
                    display: 'flex',
                    alignItems: 'center',
                    gap: 0.75,
                    flexWrap: 'wrap',
                }}
            >
                <SspartIcon
                    name='eye'
                    size={14}
                    style={{
                        color: COLOR.text.secondary
                    }} />
                <Typography sx={{ fontFamily: MONO, fontSize: 11.5, color: COLOR.text.secondary }}>
                    Showing{' '}
                    <Box component="b" sx={{ color: COLOR.text.primary, fontWeight: 600 }}>
                        {resultCount} result{resultCount === 1 ? '' : 's'}
                    </Box>{' '}
                    across{' '}
                    <Box component="b" sx={{ color: COLOR.text.primary, fontWeight: 600 }}>
                        {resultTypeCount} type{resultTypeCount === 1 ? '' : 's'}
                    </Box>
                </Typography>
            </Box>
        </Box>
    );
}
