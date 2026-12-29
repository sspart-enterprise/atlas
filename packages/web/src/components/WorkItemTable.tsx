// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { useMemo, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import Box from '@mui/material/Box';
import type { IssueStatus, IssueType, SubTaskStatus } from '@atlas/shared';
import { SspartBadge } from '@sspart/ui/data';
import { SspartText } from '@sspart/ui/layout';
import type { SspartColumn, SspartRowAction } from '@sspart/ui/table';
import type { AgentSummary } from '../api/types.js';
import { useIsMobile } from '../hooks/useIsMobile.js';
import { relativeTime } from '../utils/time.js';
import { itemPath } from '../utils/itemPath.js';
import { AgentChip } from './AgentChip.js';
import { KindIcon } from './KindIcon.js';
import { CardLink, LazyTable } from './LazyTable.js';
import { LiveDot } from './LiveDot.js';
import { RowLink } from './RouterLink.js';
import { StatusChip } from './StatusChip.js';

const PAGE_SIZE = 50;

export interface WorkItemTableRow {
    id: string;
    kind: IssueType;
    shortId: string;
    title: string;
    status: IssueStatus | SubTaskStatus;
    assignee_agent_id: string | null;
    reporter_agent_id: string | null;
    updated_at: string;
    labels?: string[] | undefined;
}

interface Props {
    title: string;
    rows: WorkItemTableRow[];
    agentsById: Map<string, AgentSummary>;
    ownerName: string;
    ownerAccent: string;
    headerRight?: ReactNode;
    /** Desktop only: a phone card is one big link. */
    rowActions?: ((row: WorkItemTableRow) => readonly SspartRowAction[]) | undefined;
    /** Render nothing when there are no rows: the page's `+` menu is the add path. */
    hideWhenEmpty?: boolean;
}

export function WorkItemTable({
    title,
    rows,
    agentsById,
    ownerName,
    ownerAccent,
    headerRight,
    rowActions,
    hideWhenEmpty,
}: Props) {
    const navigate = useNavigate();
    const isMobile = useIsMobile();
    const [wanted, setPage] = useState(1);
    const page = Math.min(wanted, Math.max(1, Math.ceil(rows.length / PAGE_SIZE)));

    const columns = useMemo((): SspartColumn<WorkItemTableRow>[] => {
        const person = (id: string | null) =>
            agentsById.get(id ?? '') ?? { name: ownerName, accent_color: ownerAccent };
        return [
            {
                field: 'shortId',
                header: 'ID',
                width: 90,
                mobile: 'meta',
                render: (row) => (
                    <SspartText variant="caption" tone="secondary" mono>
                        {row.shortId}
                    </SspartText>
                ),
            },
            {
                field: 'kind',
                header: '',
                desktop: false,
                mobile: 'leading',
                render: (row) => <KindIcon kind={row.kind} size={18} />,
            },
            {
                field: 'title',
                header: 'Item',
                minWidth: 180,
                mobile: 'title',
                render: (row) => (
                    <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.75, minWidth: 0 }}>
                        <KindIcon kind={row.kind} size={14} />
                        <SspartText truncate sx={{ minWidth: 0 }}>
                            <RowLink href={itemPath(row.kind, row.id)}>{row.title}</RowLink>
                        </SspartText>
                        {row.labels?.map((l) => (
                            <Box key={l} sx={{ flexShrink: 0 }}>
                                <SspartBadge variant="outline">{l}</SspartBadge>
                            </Box>
                        ))}
                    </Box>
                ),
                renderMobile: (row) => (
                    <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.75 }}>
                        <CardLink href={itemPath(row.kind, row.id)}>{row.title}</CardLink>
                        {row.status === 'in_progress' && <LiveDot size={8} />}
                    </Box>
                ),
            },
            {
                field: 'reporter',
                header: 'Reporter',
                width: 120,
                mobile: 'hidden',
                render: (row) => <AgentChip agent={person(row.reporter_agent_id)} size="sm" layout="stacked" />,
            },
            {
                field: 'assignee',
                header: 'Assignee',
                width: 120,
                mobile: 'meta',
                render: (row) => <AgentChip agent={person(row.assignee_agent_id)} size="sm" layout="stacked" />,
                renderMobile: (row) => <AgentChip agent={person(row.assignee_agent_id)} size="xs" showName={false} />,
            },
            {
                field: 'status',
                header: 'Status',
                width: 130,
                mobile: 'value',
                render: (row) => <StatusChip status={row.status} size="sm" />,
            },
            {
                field: 'updated_at',
                header: 'Updated',
                width: 90,
                align: 'right',
                mobile: 'hidden',
                render: (row) => (
                    <SspartText variant="caption" tone="secondary" mono>
                        {relativeTime(row.updated_at)}
                    </SspartText>
                ),
            },
        ];
    }, [agentsById, ownerName, ownerAccent]);

    if (hideWhenEmpty && rows.length === 0) return null;

    return (
        <Box>
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.75, pb: 1 }}>
                <SspartText variant="caption2" tone="secondary" weight={600} as="p">
                    {title}
                </SspartText>
                <SspartText variant="caption" tone="secondary" mono as="p">
                    · {rows.length}
                </SspartText>
                {headerRight ? <Box sx={{ ml: 'auto' }}>{headerRight}</Box> : null}
            </Box>
            <LazyTable
                label={title}
                radius="md"
                ribbon={false}
                sortable={false}
                variant={rows.length > PAGE_SIZE ? 'paginated' : 'plain'}
                rows={rows.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE)}
                rowCount={rows.length}
                pageSize={PAGE_SIZE}
                page={page}
                onPageChange={setPage}
                columns={columns}
                getRowId={(row) => `${row.kind}-${row.id}`}
                rowHeight={56}
                forceMobile={isMobile}
                cardWrap
                {...(rowActions && !isMobile ? { rowActions } : {})}
                {...(!isMobile && { onRowClick: (row: WorkItemTableRow) => navigate(itemPath(row.kind, row.id)) })}
                empty={{ titleAs: 'p', title: `No ${title.toLowerCase()} yet.` }}
            />
        </Box>
    );
}
