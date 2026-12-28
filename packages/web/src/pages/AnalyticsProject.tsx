import { lazy, Suspense, useState } from 'react';
import { Link as RouterLink, useParams } from 'react-router-dom';
import { useQuery, keepPreviousData } from '@tanstack/react-query';
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import { Breadcrumb } from '../components/Breadcrumb.js';
import { PAGE_TITLE_SX } from '../components/PageHeader.js';
import { PageTitleIcon } from '../components/PageTitleIcon.js';
import Pagination from '@mui/material/Pagination';
import Select from '@mui/material/Select';
import MenuItem from '@mui/material/MenuItem';
import { PieChart, Pie, Cell, ResponsiveContainer, Tooltip, Legend } from 'recharts';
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

// On a phone the table keeps title, runs and cost; the other two columns
// (`PHONE_HIDDEN`) come back from sm up, so cost is never behind a sideways scroll.
const TASK_COLUMNS_SX = {
    gridTemplateColumns: { xs: 'minmax(0, 1fr) 44px 84px', sm: '1.5fr 100px 100px 110px 100px' },
} as const;
const PHONE_HIDDEN = { display: { xs: 'none', sm: 'block' } } as const;

// Lazy: keeps the project-level chunk lean and shares the same
// component used by the /analytics page so terminal session
// formatting stays consistent.
const TerminalSessionsCard = lazy(() => import('./analytics/_TerminalSessionsCard.js'));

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

export function AnalyticsProject() {
    const { projectId } = useParams<{ projectId: string }>();
    const safeProjectId = projectId ?? '';
    useSetPageTitle('Project cost');

    const [showAll, setShowAll] = useState(false);
    const [page, setPage] = useState(1);
    const [limit, setLimit] = useState(25);

    const summary = useQuery({
        queryKey: ['analytics-project', safeProjectId],
        queryFn: () => api.analytics.project(safeProjectId),
        enabled: Boolean(safeProjectId),
        staleTime: 30_000,
    });
    const paged = useQuery({
        queryKey: ['analytics-project-tasks', safeProjectId, page, limit],
        queryFn: () => api.analytics.projectTasks(safeProjectId, { page, limit }),
        enabled: Boolean(safeProjectId) && showAll,
        placeholderData: keepPreviousData,
        staleTime: 30_000,
    });

    if (!safeProjectId) {
        return (
            <Box sx={{ px: { xs: 1.5, md: 4 }, py: { xs: 3, md: 6 } }}>
                <Typography sx={{ color: COLOR.text.secondary }}>
                    No project id in the URL.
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
                    Failed to load project analytics:{' '}
                    {(summary.error as Error)?.message ?? 'unknown error'}
                </Typography>
            </Box>
        );
    }

    const data = summary.data;
    const byKindPie = data.byKind.filter((k) => k.total_cost_usd > 0);
    const topMax =
        data.topTasks.length > 0
            ? Math.max(...data.topTasks.map((e) => e.totals.total_cost_usd))
            : 0;
    const remainingTasks = Math.max(0, data.task_count - data.topTasks.length);

    // Terminal aggregates may be absent on older API responses or stale
    // test fixtures — fall through to zero-shaped defaults so the
    // dedicated terminal card just renders its empty state.
    const terminalSummary = data.terminalSummary ?? {
        total_cost_usd: 0,
        input_tokens: 0,
        output_tokens: 0,
        cache_read_tokens: 0,
        cache_creation_tokens: 0,
        session_count: 0,
    };
    const terminalByCli = data.terminalByCli ?? [];
    const topTerminalSessions = data.topTerminalSessions ?? [];

    // Combined spend for the hero — a project funded only by terminal
    // sessions used to show $0 here even though the parent /analytics
    // listing reported the actual cost. The hero now always reflects
    // the same combined number.
    const combinedCost = data.totals.total_cost_usd + terminalSummary.total_cost_usd;
    const sessionCount = terminalSummary.session_count;
    const totalActivity = data.totals.run_count + sessionCount;
    const avgCostPerActivity = totalActivity > 0 ? combinedCost / totalActivity : 0;

    return (
        <Box sx={{ px: { xs: 1.5, md: 4 }, py: { xs: 3, md: 6 } }}>
            <Breadcrumb items={[{ label: 'Analytics', to: '/analytics' }, { label: data.project.name }]} />
            <Typography variant='h3' sx={{ ...PAGE_TITLE_SX, mb: 1.5 }} component='h1'>
                <PageTitleIcon name="analytics" />
                {data.project.name}
            </Typography>
            <Hero
                breadcrumb={null}
                sub={`${data.task_count.toLocaleString()} task${data.task_count === 1 ? '' : 's'} • ${data.totals.run_count.toLocaleString()} agentic run${data.totals.run_count === 1 ? '' : 's'} • ${sessionCount.toLocaleString()} terminal session${sessionCount === 1 ? '' : 's'}`}
            >
                <MetricMarquee
                    label="Total spend"
                    value={formatCostUsd(combinedCost)}
                    sub={`${formatCostUsd(data.totals.total_cost_usd)} agentic · ${formatCostUsd(terminalSummary.total_cost_usd)} terminal`}
                />
                <MetricMarquee
                    label="Agentic runs"
                    value={data.totals.run_count.toLocaleString()}
                    sub={`${sessionCount.toLocaleString()} terminal session${sessionCount === 1 ? '' : 's'}`}
                />
                <MetricMarquee
                    label="Tasks"
                    value={data.task_count.toLocaleString()}
                />
                <MetricMarquee
                    label="Avg cost / activity"
                    value={totalActivity > 0 ? formatCostUsd(avgCostPerActivity) : '—'}
                    sub="blended across runs + sessions"
                />
            </Hero>

            {/* byKind donut */}
            {byKindPie.length > 0 && (
                <Card sx={{ mb: 2 }}>
                    <ChartTitle
                        eyebrow="Spend mix"
                        title="Cost by item type"
                        sub="Rolled-up across every item in the project (task + its sub-tasks)."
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
                                                    ITEM_TYPE_COLORS[
                                                        k.type as keyof typeof ITEM_TYPE_COLORS
                                                    ] ?? COLOR.text.secondary
                                                }
                                            />
                                        ))}
                                    </Pie>
                                    <Tooltip
                                        formatter={(
                                            value: unknown,
                                            _name: unknown,
                                            p: { payload?: { type?: string } }
                                        ): [string, string] => [
                                            formatCostUsd(Number(value ?? 0)),
                                            (p.payload?.type &&
                                                ITEM_TYPE_LABEL[
                                                    p.payload.type as keyof typeof ITEM_TYPE_LABEL
                                                ]) ||
                                                p.payload?.type ||
                                                '',
                                        ]}
                                    />
                                    <Legend
                                        verticalAlign="bottom"
                                        formatter={(t) =>
                                            ITEM_TYPE_LABEL[t as keyof typeof ITEM_TYPE_LABEL] ?? t
                                        }
                                    />
                                </PieChart>
                            </ResponsiveContainer>
                        </Box>
                        <Box sx={{ display: 'flex', flexDirection: 'column', gap: 0.75 }}>
                            {byKindPie.map((k) => (
                                <Box
                                    key={k.type}
                                    sx={{
                                        display: 'grid',
                                        gridTemplateColumns: {
                                            xs: '12px minmax(0, 1fr) auto',
                                            sm: '12px 1fr 110px 70px',
                                        },
                                        gridTemplateAreas: {
                                            xs: `"dot label cost" ".   items items"`,
                                            sm: 'unset',
                                        },
                                        columnGap: { xs: 0.75, sm: 1 },
                                        rowGap: { xs: 0.25, sm: 0 },
                                        alignItems: 'center',
                                        py: 0.5,
                                        borderBottom: `1px solid ${COLOR.border.base}`,
                                    }}
                                >
                                    <Box
                                        sx={{
                                            gridArea: { xs: 'dot', sm: 'auto' },
                                            width: 12,
                                            height: 12,
                                            borderRadius: '3px',
                                            background:
                                                ITEM_TYPE_COLORS[
                                                    k.type as keyof typeof ITEM_TYPE_COLORS
                                                ] ?? COLOR.neutral.mark,
                                        }}
                                    />
                                    <Typography
                                        sx={{
                                            gridArea: { xs: 'label', sm: 'auto' },
                                            fontSize: 13,
                                            color: COLOR.text.primary,
                                            fontWeight: 600,
                                            minWidth: 0,
                                            overflow: 'hidden',
                                            textOverflow: 'ellipsis',
                                            whiteSpace: 'nowrap',
                                        }}
                                    >
                                        {ITEM_TYPE_LABEL[k.type as keyof typeof ITEM_TYPE_LABEL] ??
                                            k.type}
                                    </Typography>
                                    <Typography
                                        sx={{
                                            gridArea: { xs: 'cost', sm: 'auto' },
                                            fontFamily: MONO,
                                            fontSize: 13,
                                            fontWeight: 700,
                                            textAlign: 'right',
                                            fontVariantNumeric: 'tabular-nums',
                                            color: COLOR.text.primary,
                                        }}
                                    >
                                        {formatCostUsd(k.total_cost_usd)}
                                    </Typography>
                                    <Typography
                                        sx={{
                                            gridArea: { xs: 'items', sm: 'auto' },
                                            fontFamily: MONO,
                                            fontSize: 11,
                                            color: COLOR.text.secondary,
                                            textAlign: 'right',
                                        }}
                                    >
                                        {k.item_count} item{k.item_count === 1 ? '' : 's'}
                                    </Typography>
                                </Box>
                            ))}
                        </Box>
                    </Box>
                </Card>
            )}

            {/* Manual terminal sessions — project-scoped. Renders its
                own empty state when no sessions exist for this project,
                so the section is always visible (consistent with the
                page-level /analytics surface). */}
            <Box sx={{ mb: 2 }}>
                <Suspense fallback={<SspartSkeleton variant='rect' height={320} />}>
                    <TerminalSessionsCard
                        summary={terminalSummary}
                        byCli={terminalByCli}
                        topSessions={topTerminalSessions}
                        monthLabel="this project"
                    />
                </Suspense>
            </Box>

            {/* Top tasks ladder */}
            <Card sx={{ mb: 2 }}>
                <ChartTitle
                    eyebrow="Spend by task"
                    title="Top tasks by total cost"
                    sub={
                        remainingTasks > 0
                            ? `Showing top ${data.topTasks.length} of ${data.task_count} tasks — sorted by descendant-rolled cost.`
                            : `${data.task_count} task${data.task_count === 1 ? '' : 's'} total. Click any row to drill into the sub-tasks.`
                    }
                />
                <Box sx={{ display: 'flex', flexDirection: 'column', gap: 0.75 }}>
                    {/* All-zero bars would read as a ranking of nothing. */}
                    {topMax > 0 && data.topTasks.map((task) => {
                        const pct = topMax > 0 ? (task.totals.total_cost_usd / topMax) * 100 : 0;
                        return (
                            <Box
                                key={task.id}
                                component={RouterLink}
                                to={`/analytics/task/${task.id}`}
                                sx={{
                                    display: 'grid',
                                    gridTemplateColumns: {
                                        xs: 'minmax(0, 1fr) auto auto',
                                        sm: '1fr 2fr 110px 90px 90px',
                                    },
                                    gridTemplateAreas: {
                                        xs: `"title title cost" "bar bar bar" ".  runs descendant"`,
                                        sm: 'unset',
                                    },
                                    alignItems: 'center',
                                    columnGap: { xs: 0.75, sm: 1.5 },
                                    rowGap: { xs: 0.375, sm: 0 },
                                    py: 0.75,
                                    px: 1,
                                    borderRadius: '10px',
                                    textDecoration: 'none',
                                    color: 'inherit',
                                    border: `1px solid transparent`,
                                    transition: 'background 160ms ease, border-color 160ms ease',
                                    '&:hover': {
                                        background: COLOR.neutral.bg,
                                        borderColor: `color-mix(in srgb, ${CHART_PALETTE.cost} 18%, transparent)`,
                                    },
                                }}
                            >
                                <Box sx={{ gridArea: { xs: 'title', sm: 'auto' }, minWidth: 0 }}>
                                    <Typography
                                        sx={{
                                            fontSize: 13,
                                            fontWeight: 600,
                                            color: COLOR.text.primary,
                                            whiteSpace: 'nowrap',
                                            overflow: 'hidden',
                                            textOverflow: 'ellipsis',
                                        }}
                                        title={task.title}
                                    >
                                        {task.title}
                                    </Typography>
                                    <Typography
                                        sx={{
                                            fontFamily: MONO,
                                            fontSize: 10.5,
                                            color: COLOR.text.secondary,
                                            mt: 0.125,
                                        }}
                                    >
                                        {task.id}
                                    </Typography>
                                </Box>
                                <Box
                                    sx={{
                                        gridArea: { xs: 'bar', sm: 'auto' },
                                        position: 'relative',
                                        height: 8,
                                        borderRadius: '999px',
                                        background: COLOR.neutral.bg,
                                        overflow: 'hidden',
                                    }}
                                >
                                    <Box
                                        sx={{
                                            position: 'absolute',
                                            inset: 0,
                                            width: `${Math.max(2, pct)}%`,
                                            background: COLOR.brand.fill,
                                            borderRadius: '999px',
                                        }}
                                    />
                                </Box>
                                <Typography
                                    sx={{
                                        gridArea: { xs: 'cost', sm: 'auto' },
                                        fontFamily: MONO,
                                        fontSize: 13,
                                        fontWeight: 700,
                                        textAlign: 'right',
                                        color: COLOR.text.primary,
                                        fontVariantNumeric: 'tabular-nums',
                                    }}
                                >
                                    {formatCostUsd(task.totals.total_cost_usd)}
                                </Typography>
                                <Typography
                                    sx={{
                                        gridArea: { xs: 'runs', sm: 'auto' },
                                        fontFamily: MONO,
                                        fontSize: 11,
                                        color: COLOR.text.secondary,
                                        textAlign: 'right',
                                    }}
                                >
                                    {task.totals.run_count} runs
                                </Typography>
                                <Typography
                                    sx={{
                                        gridArea: { xs: 'descendant', sm: 'auto' },
                                        fontFamily: MONO,
                                        fontSize: 11,
                                        color: COLOR.text.secondary,
                                        textAlign: 'right',
                                    }}
                                >
                                    {task.descendant_count} sub-task{task.descendant_count === 1 ? '' : 's'}
                                </Typography>
                            </Box>
                        );
                    })}
                    {topMax === 0 && (
                        <Typography sx={{ color: COLOR.text.secondary, fontSize: 13, py: 1 }}>
                            No tasks with cost data yet.
                        </Typography>
                    )}
                </Box>
                {remainingTasks > 0 && !showAll && (
                    <Box sx={{ mt: 1.5, display: 'flex', justifyContent: 'flex-end' }}>
                        <Box
                            component="button"
                            onClick={() => setShowAll(true)}
                            sx={{
                                background: 'transparent',
                                border: `1px solid ${COLOR.border.base}`,
                                borderRadius: '8px',
                                px: 1.25,
                                py: 0.5,
                                color: CHART_PALETTE.cost,
                                fontFamily: MONO,
                                fontSize: 11.5,
                                letterSpacing: '0.04em',
                                cursor: 'pointer',
                                '&:hover': {
                                    background: COLOR.neutral.bg,
                                    borderColor: `color-mix(in srgb, ${CHART_PALETTE.cost} 22%, transparent)`,
                                },
                            }}
                        >
                            View all {data.task_count} tasks
                        </Box>
                    </Box>
                )}
            </Card>

            {/* Paginated tasks table */}
            {showAll && (
                <Card>
                    <ChartTitle
                        eyebrow="All tasks"
                        title="Full paginated list"
                        sub={`Sorted by cost. ${paged.data?.total ?? data.task_count} total — showing page ${page} of ${Math.max(1, Math.ceil((paged.data?.total ?? data.task_count) / limit))}.`}
                    />
                    <Box sx={{ overflowX: 'auto' }}>
                        <Box
                            sx={{
                                display: 'grid',
                                ...TASK_COLUMNS_SX,
                                gap: 1,
                                py: 0.5,
                                borderBottom: `1px solid ${COLOR.border.base}`,
                                mb: 0.5,
                            }}
                        >
                            {['Title', 'Descendants', 'Runs', 'Total cost', 'Last run'].map(
                                (h, i) => (
                                    <Box key={i} sx={i === 1 || i === 4 ? PHONE_HIDDEN : {}}>
                                <Eyebrow>{h}</Eyebrow>
                            </Box>
                                )
                            )}
                        </Box>
                        <Box
                            sx={{
                                display: 'flex',
                                flexDirection: 'column',
                                gap: 0.25,
                            }}
                        >
                            {paged.data?.rows.map((row) => (
                                <Box
                                    key={row.id}
                                    component={RouterLink}
                                    to={`/analytics/task/${row.id}`}
                                    sx={{
                                        display: 'grid',
                                        ...TASK_COLUMNS_SX,
                                        gap: 1,
                                        py: 0.625,
                                        px: 0.75,
                                        alignItems: 'center',
                                        borderRadius: '8px',
                                        textDecoration: 'none',
                                        color: 'inherit',
                                        '&:hover': { background: COLOR.neutral.bg },
                                    }}
                                >
                                    <Box sx={{ minWidth: 0 }}>
                                        <Typography
                                            sx={{
                                                fontSize: 13,
                                                fontWeight: 600,
                                                color: COLOR.text.primary,
                                                overflow: 'hidden',
                                                textOverflow: 'ellipsis',
                                                whiteSpace: 'nowrap',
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
                                    <Typography
                                        sx={{
                                            fontFamily: MONO,
                                            fontSize: 12,
                                            color: COLOR.text.secondary,
                                            textAlign: 'right',
                                            ...PHONE_HIDDEN,
                                        }}
                                    >
                                        {row.descendant_count}
                                    </Typography>
                                    <Typography
                                        sx={{
                                            fontFamily: MONO,
                                            fontSize: 12,
                                            color: COLOR.text.secondary,
                                            textAlign: 'right',
                                        }}
                                    >
                                        {row.totals.run_count}
                                    </Typography>
                                    <Typography
                                        sx={{
                                            fontFamily: MONO,
                                            fontSize: 13,
                                            fontWeight: 700,
                                            textAlign: 'right',
                                            color: COLOR.text.primary,
                                            fontVariantNumeric: 'tabular-nums',
                                        }}
                                    >
                                        {formatCostUsd(row.totals.total_cost_usd)}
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
                            {paged.isPending && (
                                <Box
                                    sx={{
                                        my: 0.25
                                    }}>
                                    <SspartSkeleton variant='rect' height={48} />
                                </Box>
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
                            <Typography id="analytics-project-rows-label" sx={{ fontSize: 12, color: COLOR.text.secondary }}>
                                Rows per page
                            </Typography>
                            <Select
                                size="small"
                                labelId="analytics-project-rows-label"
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
                        </Box>
                        <Pagination
                            count={Math.max(
                                1,
                                Math.ceil((paged.data?.total ?? data.task_count) / limit)
                            )}
                            page={page}
                            onChange={(_e, p) => setPage(p)}
                            size="small"
                            color="primary"
                        />
                    </Box>
                </Card>
            )}
        </Box>
    );
}
