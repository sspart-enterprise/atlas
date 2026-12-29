// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { useMemo, useState } from 'react';
import Box from '@mui/material/Box';
import { COLOR } from '../../theme/colors.js';
import { InitialAvatar } from '../../components/InitialAvatar.js';
import { ProjectRowMenu } from './ProjectRowMenu.js';
import { RowLink } from '../../components/RouterLink.js';
import { SspartBadge } from '@sspart/ui/data';
import type { SspartListSort } from '@sspart/ui/ribbon';
import { SspartCard } from '@sspart/ui/layout';
import { SspartSimpleTable } from '@sspart/ui/simple-table';

export interface ProjectRow {
    id: string;
    displayId: string;
    name: string;
    /** Every repo's name, comma-joined (ADR 0018); '' when there are none. */
    gitPath: string;
    tasks: number;
    subTasks: number;
    lastActivity: string;
    updatedAt: string;
    /** The project's team name, shown as a chip beside the name. */
    team?: string;
}

interface IProjectsTableProps {
    rows: ProjectRow[];
    ownerName: string;
    onRowClick: (id: string) => void;
    onDelete: (id: string) => void;
}

function compare(a: ProjectRow, b: ProjectRow, key: keyof ProjectRow): number {
    // The column shows "2 days ago"; it sorts by the date behind it.
    if (key === 'lastActivity') return new Date(a.updatedAt).getTime() - new Date(b.updatedAt).getTime();
    const [x, y] = [a[key] ?? '', b[key] ?? ''];
    return x < y ? -1 : x > y ? 1 : 0;
}

export function ProjectsTable({ rows, ownerName, onRowClick, onDelete }: IProjectsTableProps) {
    const [sort, setSort] = useState<SspartListSort>({ field: 'lastActivity', dir: 'desc' });
    const sorted = useMemo(() => {
        const sign = sort.dir === 'asc' ? 1 : -1;
        return [...rows].sort((a, b) => sign * compare(a, b, sort.field as keyof ProjectRow));
    }, [rows, sort]);

    return (
        <SspartCard padding={0} radius="md">
            <SspartSimpleTable
                label="Projects"
                minWidth={980}
                rows={sorted}
                sort={sort}
                onSortChange={setSort}
                onRowClick={(row) => onRowClick(row.id)}
                empty="No projects match this filter."
                columns={[
                    { field: 'displayId', header: 'ID', sortable: true, mono: true },
                    {
                        field: 'name',
                        header: 'Project',
                        sortable: true,
                        render: (row) => (
                            <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}>
                                <RowLink href={`/projects/${row.id}`}>{row.name}</RowLink>
                                {row.team && (
                                    <Box component="span" role="img" aria-label={`Team ${row.team}`}>
                                        <SspartBadge>{row.team}</SspartBadge>
                                    </Box>
                                )}
                            </Box>
                        ),
                    },
                    {
                        field: 'gitPath',
                        header: 'Repos',
                        sortable: true,
                        render: (row) => (
                            <Box
                                title={row.gitPath}
                                sx={{ maxWidth: 280, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
                            >
                                {row.gitPath || 'No repos'}
                            </Box>
                        ),
                    },
                    { field: 'tasks', header: 'Tasks', sortable: true, type: 'number' },
                    { field: 'subTasks', header: 'Sub-tasks', sortable: true, type: 'number' },
                    { field: 'lastActivity', header: 'Last activity', sortable: true },
                    {
                        field: 'owner',
                        header: 'Owner',
                        render: () => (
                            <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.75 }}>
                                <InitialAvatar
                                    name={ownerName}
                                    color={COLOR.text.primary}
                                    size={20}
                                    fontSize={11}
                                    fontWeight={600}
                                />
                                {ownerName}
                            </Box>
                        ),
                    },
                    {
                        field: 'actions',
                        header: 'Actions',
                        align: 'right',
                        // Not `rowActions`: whether a row has a menu is that project's own role query.
                        render: (row) => (
                            <Box onClick={(e) => e.stopPropagation()}>
                                <ProjectRowMenu projectId={row.id} onDelete={() => onDelete(row.id)} />
                            </Box>
                        ),
                    },
                ]}
            />
        </SspartCard>
    );
}
