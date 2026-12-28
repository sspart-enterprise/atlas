import { useState } from 'react';
import { useParams } from 'react-router-dom';
import { useQuery, keepPreviousData } from '@tanstack/react-query';
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import { Breadcrumb } from '../components/Breadcrumb.js';
import { PAGE_TITLE_SX } from '../components/PageHeader.js';
import { PageTitleIcon } from '../components/PageTitleIcon.js';
import Pagination from '@mui/material/Pagination';
import Select from '@mui/material/Select';
import MenuItem from '@mui/material/MenuItem';
import Chip from '@mui/material/Chip';
import { PieChart, Pie, Cell, ResponsiveContainer, Tooltip, Legend } from 'recharts';
import type { IssueType } from '@atlas/shared';
import { api } from '../api/api.js';
import { useSetPageTitle } from '../components/shell/index.js';
import { CHART_PALETTE } from '../theme/tokens.js';
import { COLOR } from '../theme/colors.js';
import { formatCostUsd } from '../utils/formatCost.js';
import {
    Card,
    ChartTitle,
    Eyebrow,
    Hero,
    ITEM_TYPE_COLORS,
    ITEM_TYPE_LABEL,
    MONO,
    MetricMarquee,
} from './analytics/_chrome.js';

import { SspartSkeleton } from '@sspart/ui/loading';
import { SspartBadge } from '@sspart/ui/data';

// On a phone the table keeps title, runs and cost; the other two columns
// (`PHONE_HIDDEN`) come back from sm up, so cost is never behind a sideways scroll.
const CHILD_COLUMNS_SX = {
    gridTemplateColumns: { xs: 'minmax(0, 1fr) 44px 84px', sm: '1.6fr 90px 70px 110px 100px' },
} as const;
const PHONE_HIDDEN = { display: { xs: 'none', sm: 'block' } } as const;

type Kind = IssueType;

function fmtRelativeOrDash(iso: string | null): string {
    if (!iso) return '—';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '—';
    const diff = Date.now() - d.getTime();
    const mins = Math.floor(diff / 60000);
    if (mins < 1) return 'just now';
    if (mins < 60) return `${mins}m ago`;
    const hours = Math.floor(mins / 60);
    if (hours < 24) return `${hours}h ago`;
    const days = Math.floor(hours / 24);
    if (days < 7) return `${days}d ago`;
    return d.toLocaleDateString(undefined, { day: '2-digit', month: 'short' });
}

export function AnalyticsTask() {
    const { taskId } = useParams<{ taskId: string }>();
    const safeTaskId = taskId ?? '';
    useSetPageTitle('Task cost');

    const [page, setPage] = useState(1);
    const [limit, setLimit] = useState(25);
    const [typeFilter, setTypeFilter] = useState<Kind | null>(null);

    const summary = useQuery({
        queryKey: ['analytics-task', safeTaskId],
        queryFn: () => api.analytics.task(safeTaskId),
        enabled: Boolean(safeTaskId),
        staleTime: 30_000,
    });
    const children = useQuery({
        queryKey: ['analytics-task-children', safeTaskId, page, limit, typeFilter ?? 'all'],
        queryFn: () =>
            api.analytics.taskChildren(safeTaskId, {
                page,
                limit,
                ...(typeFilter ? { type: typeFilter } : {}),
            }),
        enabled: Boolean(safeTaskId),
        placeholderData: keepPreviousData,
        staleTime: 30_000,
    });

    if (!safeTaskId) {
        return (
            <Box sx={{ px: { xs: 1.5, md: 4 }, py: { xs: 3, md: 6 } }}>
                <Typography sx={{ color: COLOR.text.secondary }}>
                    No task id in the URL.
                </Typography>
            </Box>
        );
    }

    if (summary.isPending) {
        return (
            <Box sx={{ px: { xs: 1.5, md: 4 }, py: { xs: 3, md: 6 } }}>
                <Box
                    sx={{
                        mb: 2
                    }}>
                    <SspartSkeleton variant='rect' height={180} />
                </Box>
                <Box
                    sx={{
                        mb: 2
                    }}>
                    <SspartSkeleton variant='rect' height={320} />
                </Box>
                <SspartSkeleton variant='rect' height={420} />
            </Box>
        );
    }

    if (summary.isError || !summary.data) {
        return (
            <Box sx={{ px: { xs: 1.5, md: 4 }, py: { xs: 3, md: 6 } }}>
                <Typography sx={{ color: COLOR.error.fg }}>
                    Failed to load task analytics:{' '}
                    {(summary.error as Error)?.message ?? 'unknown error'}
                </Typography>
            </Box>
        );
    }

    const data = summary.data;
    const byKindPie = data.byKind.filter((k) => k.total_cost_usd > 0);
    const totalPages = Math.max(1, Math.ceil((children.data?.total ?? 0) / limit));

    return (
        <Box sx={{ px: { xs: 1.5, md: 4 }, py: { xs: 3, md: 6 } }}>
            <Breadcrumb
                items={[
                    { label: 'Analytics', to: '/analytics' },
                    { label: data.task.project_name || data.task.project_id || 'Project', to: `/analytics/project/${data.task.project_id}` },
                    { label: data.task.id, mono: true },
                ]}
            />
            <Typography variant='h3' sx={{ ...PAGE_TITLE_SX, mb: 1.5 }} component='h1'>
                <PageTitleIcon name="analytics" />
                {data.task.title}
            </Typography>
            <Hero
                breadcrumb={null}
                sub={`${data.descendant_count.toLocaleString()} child item${data.descendant_count === 1 ? '' : 's'} • ${data.totals.run_count.toLocaleString()} completed runs`}
            >
                <MetricMarquee
                    label="Total cost"
                    value={formatCostUsd(data.totals.total_cost_usd)}
                />
                <MetricMarquee
                    label="Runs"
                    value={data.totals.run_count.toLocaleString()}
                />
                <MetricMarquee
                    label="Descendants"
                    value={data.descendant_count.toLocaleString()}
                />
                <MetricMarquee
                    label="Avg cost / run"
                    value={
                        data.totals.run_count > 0
                            ? formatCostUsd(data.totals.total_cost_usd / data.totals.run_count)
                            : '—'
                    }
                />
            </Hero>

            {/* Per-kind summary cards */}
            {byKindPie.length > 0 && (
                <Card sx={{ mb: 2 }}>
                    <ChartTitle
                        eyebrow="By item type"
                        title="Cost split across the task's sub-tasks"
                        sub="Click any type card to filter the items table below."
                    />
                    <Box
                        sx={{
                            display: 'grid',
                            gridTemplateColumns: { xs: '1fr', md: '1fr 1fr' },
                            gap: 2,
                            alignItems: 'center',
                        }}
                    >
                        <Box sx={{ height: 240 }}>
                            <ResponsiveContainer width="100%" height="100%">
                                <PieChart>
                                    <Pie
                                        data={byKindPie}
                                        dataKey="total_cost_usd"
                                        nameKey="type"
                                        innerRadius={56}
                                        outerRadius={92}
                                        paddingAngle={2}
                                        strokeWidth={0}
                                    >
                                        {byKindPie.map((k) => (
                                            <Cell
                                                key={k.type}
                                                fill={
                                                    ITEM_TYPE_COLORS[k.type as Kind] ??
                                                    COLOR.text.secondary
                                                }
                                            />
                                        ))}
                                    </Pie>
                                    <Tooltip
                                        formatter={(
                                            value: unknown,
                                            _n: unknown,
                                            p: { payload?: { type?: string } }
                                        ): [string, string] => [
                                            formatCostUsd(Number(value ?? 0)),
                                            (p.payload?.type &&
                                                ITEM_TYPE_LABEL[p.payload.type as Kind]) ||
                                                p.payload?.type ||
                                                '',
                                        ]}
                                    />
                                    <Legend
                                        verticalAlign="bottom"
                                        formatter={(t) => ITEM_TYPE_LABEL[t as Kind] ?? t}
                                    />
                                </PieChart>
                            </ResponsiveContainer>
                        </Box>
                        <Box
                            sx={{
                                display: 'grid',
                                gridTemplateColumns: { xs: '1fr', sm: '1fr 1fr' },
                                gap: 1,
                            }}
                        >
                            {byKindPie.map((k) => {
                                const isActive = typeFilter === k.type;
                                return (
                                    <Box
                                        key={k.type}
                                        component="button"
                                        onClick={() => {
                                            setTypeFilter(isActive ? null : (k.type as Kind));
                                            setPage(1);
                                        }}
                                        sx={{
                                            textAlign: 'left',
                                            background: isActive
                                                ? COLOR.neutral.bg
                                                : COLOR.bg.elevated,
                                            border: `1px solid ${isActive ? CHART_PALETTE.cost : COLOR.border.base}`,
                                            borderRadius: '10px',
                                            p: 1,
                                            cursor: 'pointer',
                                            transition: 'all 160ms ease',
                                            '&:hover': {
                                                borderColor: COLOR.border.control,
                                                background: COLOR.neutral.bg,
                                            },
                                        }}
                                    >
                                        <Box
                                            sx={{
                                                display: 'flex',
                                                alignItems: 'center',
                                                gap: 0.5,
                                                mb: 0.5,
                                            }}
                                        >
                                            <Box
                                                sx={{
                                                    width: 10,
                                                    height: 10,
                                                    borderRadius: '3px',
                                                    background:
                                                        ITEM_TYPE_COLORS[k.type as Kind] ??
                                                        COLOR.neutral.mark,
                                                }}
                                            />
                                            <Eyebrow>
                                                {ITEM_TYPE_LABEL[k.type as Kind] ?? k.type}
                                            </Eyebrow>
                                        </Box>
                                        <Typography
                                            sx={{
                                                fontSize: 18,
                                                fontWeight: 700,
                                                color: COLOR.text.primary,
                                                fontVariantNumeric: 'tabular-nums',
                                            }}
                                        >
                                            {formatCostUsd(k.total_cost_usd)}
                                        </Typography>
                                        <Typography
                                            sx={{
                                                fontFamily: MONO,
                                                fontSize: 11,
                                                color: COLOR.text.secondary,
                                                mt: 0.25,
                                            }}
                                        >
                                            {k.item_count} item{k.item_count === 1 ? '' : 's'} •{' '}
                                            {k.run_count} run
                                            {k.run_count === 1 ? '' : 's'}
                                        </Typography>
                                    </Box>
                                );
                            })}
                        </Box>
                    </Box>
                </Card>
            )}

            {/* Paginated children table */}
            <Card>
                <ChartTitle
                    eyebrow="Child items"
                    title="Per-item cost"
                    sub={`Every descendant of this task. Sorted by cost.${typeFilter ? ` Filtered to ${ITEM_TYPE_LABEL[typeFilter]} only.` : ''}`}
                />
                <Box sx={{ display: 'flex', gap: 0.5, mb: 1, flexWrap: 'wrap' }}>
                    {typeFilter ? (
                        <Chip
                            label={`Showing only: ${ITEM_TYPE_LABEL[typeFilter]}`}
                            onDelete={() => {
                                setTypeFilter(null);
                                setPage(1);
                            }}
                            sx={{
                                background: COLOR.neutral.bg,
                                color: CHART_PALETTE.cost,
                                fontFamily: MONO,
                                fontSize: 11,
                            }}
                        />
                    ) : (
                        <SspartBadge size='medium'>Showing all kinds</SspartBadge>
                    )}
                </Box>
                <Box sx={{ overflowX: 'auto' }}>
                    <Box
                        sx={{
                            display: 'grid',
                            ...CHILD_COLUMNS_SX,
                            gap: 1,
                            py: 0.5,
                            borderBottom: `1px solid ${COLOR.border.base}`,
                            mb: 0.5,
                        }}
                    >
                        {['Title', 'Type', 'Runs', 'Total cost', 'Last run'].map((h, i) => (
                            <Box key={i} sx={i === 1 || i === 4 ? PHONE_HIDDEN : {}}>
                                <Eyebrow>{h}</Eyebrow>
                            </Box>
                        ))}
                    </Box>
                    <Box
                        sx={{
                            display: 'flex',
                            flexDirection: 'column',
                            gap: 0.25,
                        }}
                    >
                        {children.data?.rows.map((row) => (
                            <Box
                                key={row.id}
                                sx={{
                                    display: 'grid',
                                    ...CHILD_COLUMNS_SX,
                                    gap: 1,
                                    py: 0.625,
                                    px: 0.75,
                                    alignItems: 'center',
                                    borderRadius: '8px',
                                    '&:hover': { background: COLOR.neutral.bg },
                                }}
                            >
                                <Box
                                    sx={{
                                        minWidth: 0,
                                        pl: `${Math.max(0, row.depth - 1) * 16}px`,
                                    }}
                                >
                                    <Typography
                                        sx={{
                                            fontSize: 13,
                                            fontWeight: 600,
                                            color: COLOR.text.primary,
                                            whiteSpace: 'nowrap',
                                            overflow: 'hidden',
                                            textOverflow: 'ellipsis',
                                        }}
                                        title={row.title}
                                    >
                                        {row.title}
                                    </Typography>
                                    <Typography
                                        sx={{
                                            fontFamily: MONO,
                                            fontSize: 10.5,
                                            color: COLOR.text.secondary,
                                        }}
                                    >
                                        {row.id}
                                    </Typography>
                                </Box>
                                <Box sx={PHONE_HIDDEN}>
                                    <Box
                                        sx={{
                                            display: 'inline-flex',
                                            alignItems: 'center',
                                            gap: 0.25,
                                            px: 0.625,
                                            py: 0.125,
                                            borderRadius: '999px',
                                            background: `${ITEM_TYPE_COLORS[row.type] ?? COLOR.neutral.mark}1a`,

                                            // The tint carries the kind; chart hues as 10px text miss AA.
                                            color: COLOR.text.primary,

                                            fontFamily: MONO,
                                            fontSize: 10,
                                            fontWeight: 700
                                        }}
                                    >
                                        {ITEM_TYPE_LABEL[row.type] ?? row.type}
                                    </Box>
                                </Box>
                                <Typography
                                    sx={{
                                        fontFamily: MONO,
                                        fontSize: 12,
                                        color: COLOR.text.secondary,
                                        textAlign: 'right',
                                    }}
                                >
                                    {row.run_count}
                                </Typography>
                                <Typography
                                    sx={{
                                        fontFamily: MONO,
                                        fontSize: 13,
                                        fontWeight: 700,
                                        color: COLOR.text.primary,
                                        textAlign: 'right',
                                        fontVariantNumeric: 'tabular-nums',
                                    }}
                                >
                                    {formatCostUsd(row.total_cost_usd)}
                                </Typography>
                                <Typography
                                    sx={{
                                        fontFamily: MONO,
                                        fontSize: 11,
                                        color: COLOR.text.secondary,
                                        textAlign: 'right',
                                        ...PHONE_HIDDEN,
                                    }}
                                >
                                    {fmtRelativeOrDash(row.last_run_at)}
                                </Typography>
                            </Box>
                        ))}
                        {children.isPending && (
                            <Box
                                sx={{
                                    my: 0.25
                                }}>
                                <SspartSkeleton variant='rect' height={48} />
                            </Box>
                        )}
                        {!children.isPending && (children.data?.rows.length ?? 0) === 0 && (
                            <Typography
                                sx={{
                                    color: COLOR.text.secondary,
                                    fontSize: 13,
                                    py: 2,
                                    textAlign: 'center',
                                }}
                            >
                                {typeFilter
                                    ? 'No items match the current filter.'
                                    : 'No completed runs on this Task or its sub-tasks yet.'}
                            </Typography>
                        )}
                    </Box>
                </Box>
                <Box
                    sx={{
                        mt: 1.5,
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        flexWrap: 'wrap',
                        gap: 1,
                    }}
                >
                    <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}>
                        <Typography id="analytics-task-rows-label" sx={{ fontSize: 12, color: COLOR.text.secondary }}>
                            Rows per page
                        </Typography>
                        <Select
                            size="small"
                            labelId="analytics-task-rows-label"
                            value={limit}
                            onChange={(e) => {
                                setLimit(Number(e.target.value));
                                setPage(1);
                            }}
                            sx={{ fontSize: 12, height: 32 }}
                        >
                            <MenuItem value={25}>25</MenuItem>
                            <MenuItem value={50}>50</MenuItem>
                            <MenuItem value={100}>100</MenuItem>
                        </Select>
                        <Typography sx={{ fontSize: 12, color: COLOR.text.secondary, ml: 1 }}>
                            {children.data?.total ?? 0} total
                        </Typography>
                    </Box>
                    <Pagination
                        count={totalPages}
                        page={page}
                        onChange={(_e, p) => setPage(p)}
                        size="small"
                        color="primary"
                    />
                </Box>
            </Card>
        </Box>
    );
}
