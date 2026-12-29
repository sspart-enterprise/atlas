// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import Box from '@mui/material/Box';
import type { IProject, ITaskListItem } from '@atlas/shared';
import { SspartButton } from '@sspart/ui/button';
import { SspartCheckbox } from '@sspart/ui/checks';
import { SspartIcon } from '@sspart/ui/icon';
import { SspartText } from '@sspart/ui/layout';
import type { SspartListSort } from '@sspart/ui/ribbon';
import type { SspartColumn } from '@sspart/ui/table';
import type { AgentSummary } from '../api/types.js';
import { useIsMobile } from '../hooks/useIsMobile.js';
import { useUserChips } from '../hooks/useTeam.js';
import { COLOR } from '../theme/colors.js';
import { relativeTime } from '../utils/time.js';
import { AgentChip } from './AgentChip.js';
import { CardLink, LazyTable } from './LazyTable.js';
import { LiveDot } from './LiveDot.js';
import { PageFooter } from './PageFooter.js';
import { ProjectTag } from './ProjectTag.js';
import { RowLink } from './RouterLink.js';
import { StatusChip } from './StatusChip.js';
import { TestItemTag } from './TestItemTag.js';

// At most 100: the data grid draws no more than that.
const PAGE_SIZES = [20, 50, 100] as const;

interface Props {
    rows: ITaskListItem[];
    projects: IProject[];
    agents: AgentSummary[];
    ownerName: string;
    ownerAccent: string;
    onCreate?: (() => void) | undefined;
    selectedIds?: ReadonlySet<string> | undefined;
    /** Set: a leading checkbox column (desktop only). */
    onToggleSelect?: ((id: string) => void) | undefined;
    /** Rows it returns false for get no checkbox (default: every row). */
    selectable?: ((row: ITaskListItem) => boolean) | undefined;
}

function compare(a: ITaskListItem, b: ITaskListItem, field: string): number {
    if (field === 'id') return a.id.localeCompare(b.id, undefined, { numeric: true });
    if (field === 'title') return a.title.localeCompare(b.title);
    return new Date(a.updated_at).getTime() - new Date(b.updated_at).getTime();
}

export function TaskTable({
    rows,
    projects,
    agents,
    ownerName,
    ownerAccent,
    onCreate,
    selectedIds,
    onToggleSelect,
    selectable,
}: Props) {
    const navigate = useNavigate();
    const isMobile = useIsMobile();
    const ownerOf = useUserChips();
    const [sort, setSort] = useState<SspartListSort | null>({ field: 'updated_at', dir: 'desc' });
    const [paging, setPaging] = useState<{ page: number; limit: number }>({ page: 1, limit: PAGE_SIZES[0] });

    const sorted = useMemo(() => {
        if (!sort) return rows;
        const sign = sort.dir === 'asc' ? 1 : -1;
        return [...rows].sort((a, b) => sign * compare(a, b, sort.field));
    }, [rows, sort]);
    // A filter can leave fewer pages than the one on screen.
    const page = Math.min(paging.page, Math.max(1, Math.ceil(rows.length / paging.limit)));
    const visible = sorted.slice((page - 1) * paging.limit, page * paging.limit);

    const columns = useMemo((): SspartColumn<ITaskListItem>[] => {
        const projectsById = new Map(projects.map((p) => [p.id, p]));
        const agentsById = new Map(agents.map((a) => [a.id, a]));
        // Admins see other people's Tasks (ADR 0058): name the Task's owner, not the viewer.
        const person = (row: ITaskListItem, agentId: string | null) =>
            agentsById.get(agentId ?? '') ??
            ownerOf(row.owner_user_id) ?? { name: ownerName, accent_color: ownerAccent };
        const tags = (row: ITaskListItem) => (
            <>
                {row.status === 'in_progress' && <LiveDot size={8} />}
                {row.is_test && <TestItemTag />}
            </>
        );
        const projectTag = (row: ITaskListItem) => {
            const project = projectsById.get(row.project_id);
            return project && <ProjectTag projectId={project.id} name={project.name} clickable={!isMobile} />;
        };
        const flag = <SspartIcon name="flag" size={18} style={{ color: COLOR.brand.fg, flexShrink: 0 }} />;
        const select: SspartColumn<ITaskListItem> = {
            field: 'select',
            header: 'Select',
            width: 72,
            sortable: false,
            mobile: 'hidden',
            render: (row) =>
                (selectable?.(row) ?? true) && (
                    <Box onClick={(e) => e.stopPropagation()}>
                        <SspartCheckbox
                            size="small"
                            label={`Select ${row.id}`}
                            hideLabel
                            checked={selectedIds?.has(row.id) ?? false}
                            onChange={() => onToggleSelect?.(row.id)}
                        />
                    </Box>
                ),
        };
        return [
            ...(onToggleSelect ? [select] : []),
            {
                field: 'id',
                header: 'ID',
                width: 100,
                mobile: 'meta',
                render: (row) => (
                    <SspartText variant="caption" tone="secondary" mono>
                        {row.id}
                    </SspartText>
                ),
            },
            { field: 'flag', header: '', desktop: false, mobile: 'leading', render: () => flag },
            {
                field: 'title',
                header: 'Task',
                minWidth: 240,
                mobile: 'title',
                render: (row) => (
                    <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, minWidth: 0 }}>
                        {flag}
                        <SspartText truncate sx={{ minWidth: 0 }}>
                            <RowLink href={`/tasks/${row.id}`}>{row.title}</RowLink>
                        </SspartText>
                        {tags(row)}
                        {projectTag(row)}
                    </Box>
                ),
                renderMobile: (row) => (
                    <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.75 }}>
                        <CardLink href={`/tasks/${row.id}`}>{row.title}</CardLink>
                        {tags(row)}
                    </Box>
                ),
            },
            { field: 'sub_task_count', header: 'Sub-tasks', type: 'number', width: 96, sortable: false, mobile: 'hidden' },
            {
                field: 'reporter',
                header: 'Reporter',
                width: 140,
                sortable: false,
                mobile: 'hidden',
                render: (row) => <AgentChip agent={person(row, row.reporter_agent_id)} size="sm" layout="stacked" />,
            },
            {
                field: 'assignee',
                header: 'Assignee',
                width: 140,
                sortable: false,
                mobile: 'meta',
                render: (row) => <AgentChip agent={person(row, row.assignee_agent_id)} size="sm" layout="stacked" />,
                renderMobile: (row) => <AgentChip agent={person(row, row.assignee_agent_id)} size="xs" showName={false} />,
            },
            {
                field: 'status',
                header: 'Status',
                width: 130,
                sortable: false,
                mobile: 'value',
                render: (row) => <StatusChip status={row.status} size="sm" />,
            },
            {
                field: 'project',
                header: 'Project',
                desktop: false,
                mobile: 'meta',
                render: (row) => projectsById.has(row.project_id) && <Box sx={{ display: 'flex' }}>{projectTag(row)}</Box>,
            },
            {
                field: 'updated_at',
                header: 'Updated',
                width: 110,
                align: 'right',
                mobile: 'hidden',
                render: (row) => (
                    <SspartText variant="caption" tone="secondary" mono>
                        {relativeTime(row.updated_at)}
                    </SspartText>
                ),
            },
        ];
    }, [projects, agents, ownerOf, ownerName, ownerAccent, selectedIds, onToggleSelect, selectable, isMobile]);

    return (
        <>
            <LazyTable
                label="Tasks"
                radius="md"
                ribbon={false}
                rows={visible}
                // Sorted and paged here, so phones page too instead of drawing every card.
                rowCount={rows.length}
                columns={columns}
                rowHeight={64}
                // The grid scrolls sideways on a narrow desktop; cards there would lose the checkboxes.
                forceMobile={isMobile}
                cardWrap
                view={{ search: '', filters: {}, sort }}
                onViewChange={(next) => {
                    setSort(next.sort);
                    setPaging({ ...paging, page: 1 });
                }}
                {...(!isMobile && { onRowClick: (row: ITaskListItem) => navigate(`/tasks/${row.id}`) })}
                empty={{
                    titleAs: 'p',
                    title: 'No tasks match this view.',
                    action: onCreate && !isMobile && (
                        <SspartButton icon="plus" onClick={onCreate}>
                            New task
                        </SspartButton>
                    ),
                }}
            />
            {rows.length > PAGE_SIZES[0] && (
                <PageFooter
                    page={page}
                    limit={paging.limit}
                    total={rows.length}
                    options={PAGE_SIZES}
                    onChange={(p, limit) => setPaging({ page: p, limit })}
                />
            )}
        </>
    );
}
