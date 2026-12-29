// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import Box from '@mui/material/Box';
import type { AgentCategory, SdlcRole } from '@atlas/shared';
import { SDLC_ROLES, SDLC_ROLE_LABELS } from '@atlas/shared';
import { FilterPill } from '../../components/filterPrimitives.js';
import { COLOR } from '../../theme/colors.js';
import { SspartIcon } from '@sspart/ui/icon';

import { iconFor } from '../../theme/icons.js';
import { SspartSelect } from '@sspart/ui/inputs';

import { SspartText } from '@sspart/ui/layout';

export type FilterKey = 'all' | AgentCategory | 'favorites';
export type SortKey = 'category-role' | 'role' | 'last-run' | 'queue-depth';

// A08 — Role filter selector. `'all'` is the no-op default; selecting
// a role narrows the agent list to agents with that role_id. Autonomous
// agents (role_id = null) only appear when this is `'all'`.
export type RoleFilterKey = 'all' | SdlcRole;

interface ChipDef {
    key: FilterKey;
    label: string;
    icon: string;
    activeBg: string;
    activeFg: string;
}

const CHIPS: ChipDef[] = [
    {
        key: 'all',
        label: 'All',
        icon: 'apps',
        activeBg: COLOR.text.primary,
        activeFg: COLOR.brand.onFill,
    },
    {
        key: 'software-dev',
        label: 'Software dev',
        icon: 'developer_board',
        activeBg: COLOR.brand.fill,
        activeFg: COLOR.brand.onFill,
    },
    {
        key: 'marketing',
        label: 'Marketing',
        icon: 'campaign',
        activeBg: COLOR.brand.fill,
        activeFg: COLOR.brand.onFill,
    },
    {
        key: 'content',
        label: 'Content',
        icon: 'edit_note',
        activeBg: COLOR.brand.fill,
        activeFg: COLOR.brand.onFill,
    },
    {
        key: 'design',
        label: 'Design',
        icon: 'palette',
        activeBg: COLOR.warning.fill,
        activeFg: COLOR.brand.onFill,
    },
    {
        key: 'favorites',
        label: 'My favorites',
        icon: 'star',
        activeBg: COLOR.warning.fill,
        activeFg: COLOR.brand.onFill,
    },
];

interface Props {
    active: FilterKey;
    counts: Record<FilterKey, number>;
    onChange: (key: FilterKey) => void;
    sort: SortKey;
    onSortChange: (sort: SortKey) => void;
    // A08 — Role filter (separate axis from category). Optional so older
    // callers / fixtures keep compiling; defaults to 'all'.
    role?: RoleFilterKey;
    onRoleChange?: (role: RoleFilterKey) => void;
    roleCounts?: Record<RoleFilterKey, number>;
}

export function AgentFilterChips({
    active,
    counts,
    onChange,
    sort,
    onSortChange,
    role = 'all',
    onRoleChange,
    roleCounts,
}: Props) {
    return (
        <Box
            sx={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 2,
                mb: 3,
                flexWrap: 'wrap',
            }}
        >
            <Box
                sx={{
                    display: 'flex',
                    gap: 0.75,
                    alignItems: 'center',
                    flexWrap: { xs: 'nowrap', md: 'wrap' },
                    overflowX: { xs: 'auto', md: 'visible' },
                    pb: { xs: 0.5, md: 0 },
                    mx: { xs: -1.5, md: 0 },
                    px: { xs: 1.5, md: 0 },
                    '&::-webkit-scrollbar': { display: 'none' },
                    msOverflowStyle: 'none',
                    scrollbarWidth: 'none',
                    '& > *': { flexShrink: 0 },
                    width: { xs: '100%', md: 'auto' },
                }}
            >
                {CHIPS.map((chip) => (
                    <FilterPill
                        key={chip.key}
                        label={chip.label}
                        count={counts[chip.key] ?? 0}
                        selected={active === chip.key}
                        onClick={() => onChange(chip.key)}
                        icon={
                            <Box
                                component="span"
                                aria-hidden="true"
                                sx={{
                                    display: 'inline-flex',
                                    opacity: active === chip.key ? 1 : 0.7
                                }}>
<SspartIcon name={iconFor(chip.icon)} size={16} />
</Box>
                        }
                        accentColor={{ bg: chip.activeBg, fg: chip.activeFg }}
                    />
                ))}
            </Box>

            <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'wrap' }}>
                {onRoleChange ? (
                    <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}>
                        <SspartText variant='caption' tone='secondary' as='p'>
                            Role:
                        </SspartText>
                        <SspartSelect
                            aria-label='Filter by role'
                            value={role}
                            quiet
                            onChange={(v) => onRoleChange(v as RoleFilterKey)}
                            options={[{
                                value: "all",
                                label: `All roles${roleCounts ? ` (${roleCounts.all})` : ''}`
                            }, ...SDLC_ROLES.map(r => ({
                                value: r,
                                label: `${SDLC_ROLE_LABELS[r]}${roleCounts ? ` (${roleCounts?.[r] ?? 0})` : ''}`
                            }))]} />
                    </Box>
                ) : null}
                <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}>
                    <SspartText variant='caption' tone='secondary' as='p'>
                        Sort:
                    </SspartText>
                    <SspartSelect
                        aria-label='Sort agents'
                        value={sort}
                        quiet
                        onChange={(v) => onSortChange(v as SortKey)}
                        options={[{
                            value: "category-role",
                            label: 'Category, then role'
                        }, {
                            value: "role",
                            label: 'Role A → Z'
                        }, {
                            value: "last-run",
                            label: 'Last run'
                        }, {
                            value: "queue-depth",
                            label: 'Queue depth'
                        }]} />
                </Box>
            </Box>
        </Box>
    );
}
