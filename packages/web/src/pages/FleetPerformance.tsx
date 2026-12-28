import Box from '@mui/material/Box';
import { Suspense } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import type { FleetAgentRow, FleetDelivery, FleetWindowDays } from '../api/types.js';

import { EmptyState } from '../components/EmptyState.js';
import { KpiTile } from '../components/KpiTile.js';
import { TrendSparkline } from '../components/TrendSparkline.js';
import { useFleetPerformance } from '../hooks/useAgentTests.js';
import { COLOR } from '../theme/colors.js';
import { font } from '@sspart/core/tokens';
import { formatCostUsd } from '../utils/formatCost.js';
import { formatSpan } from '../utils/time.js';
import { formatDate } from '../utils/time.js';
import { FirstAttempt, OUTCOMES } from './agents/PerformanceTabContent.js';
import { PageHeader } from '../components/PageHeader.js';
import { lazyNamed } from '../utils/lazyNamed.js';
import { useCurrentUser } from '../hooks/useAuth.js';
import { NotFound } from './NotFound.js';
import { RowLink } from '../components/RouterLink.js';

import { SspartIcon } from '@sspart/ui/icon';
import { SspartAlert } from '@sspart/ui/feedback';

import { SspartSkeleton } from '@sspart/ui/loading';
import { SspartSegmented } from '@sspart/ui/inputs';

import { SspartSimpleTable, type SspartSimpleColumn } from '@sspart/ui/simple-table';
import { SspartText } from '@sspart/ui/layout';

const GoldenSetSection = lazyNamed(() => import('./fleet/GoldenSetSection.js'), 'GoldenSetSection');

// Fleet performance — every agent side by side, and what the fleet delivered.
//
// **A comparison, not a leaderboard.** ADR 0023 rules out ranking agents on
// first-attempt success: a reviewer whose job is to send work back would sort
// to the bottom of any such table, and the page would recommend culling the
// best reviewer in the fleet. So rows come back sorted by name, there is no
// pass rate anywhere, and "Sent back" wears the same blue it wears on the
// agent's own tab — never the error colour.
//
// The delivery tiles are the fleet's outcome rather than its behaviour. The
// one that could not be computed before migration 024 (Owner interventions)
// says when its series starts instead of passing a partial count off as whole.

const WINDOWS: FleetWindowDays[] = [30, 90];

function secs(v: number | null): string {
    return v === null ? '—' : v < 60 ? `${Math.round(v)}s` : `${Math.round(v / 60)}m`;
}


function DeliveryTiles({ d }: { d: FleetDelivery }) {
    const iv = d.interventions;
    return (
        <Box
            sx={{
                display: 'grid',
                gap: 1.5,
                gridTemplateColumns: { xs: '1fr 1fr', md: 'repeat(4, minmax(0, 1fr))' },
                mb: 2.5,
            }}
        >
            <KpiTile
                label="PRs merged"
                dotColor={COLOR.success.fill}
                value={<Box component="span" sx={{ fontFamily: font.mono }}>{d.prs_merged}</Box>}
                caption={`of ${d.prs_opened} opened`}
                captionTitle="Merged as last checked on the git host. Agent-test Tasks are not counted."
            />
            <KpiTile
                label="Cost per merged Task"
                dotColor={COLOR.brand.fill}
                value={d.cost_per_merged_task_usd === null ? '—' : formatCostUsd(d.cost_per_merged_task_usd)}
                caption={`${d.tasks_merged} delivered · every step, failed ones too`}
                captionTitle="What the delivered Tasks spent — every step of the Task run and its sub-task runs, including failed ones — divided by the Tasks whose every PR merged. A multi-repo Task's PRs count as one delivery."
            />
            <KpiTile
                label="Median time to PR"
                dotColor={COLOR.neutral.mark}
                value={formatSpan(d.median_s_to_pr)}
                caption="from run start"
            />
            <KpiTile
                label="Task owner interventions per Task"
                dotColor={COLOR.warning.fill}
                value={iv.per_task === null ? '—' : iv.per_task.toFixed(1)}
                caption={
                    iv.since === null
                        ? 'not recorded yet'
                        : `${iv.parked} over ${iv.tasks} Tasks since ${formatDate(iv.since)}`
                }
                captionTitle="Times a Task's run stopped and waited for you. Park history only exists from the date shown; earlier runs are left out rather than counted as zero."
            />
        </Box>
    );
}

const AGENT_COLUMNS: SspartSimpleColumn<FleetAgentRow>[] = [
    {
        field: 'name',
        header: 'Agent',
        nowrap: true,
        render: (a) => (
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.625 }}>
                <Box
                    sx={{
                        width: 8,
                        height: 8,
                        borderRadius: '50%',
                        flexShrink: 0,
                        background: a.accent_color ?? COLOR.neutral.mark,
                    }}
                />
                <RowLink href={`/agents/${a.agent_id}?tab=performance`}>{a.name}</RowLink>
            </Box>
        ),
    },
    { field: 'steps', header: 'Steps', align: 'right', render: (a) => a.quality.steps },
    {
        field: 'first_pass',
        header: 'First attempt',
        minWidth: 180,
        render: (a) => <FirstAttempt fp={a.quality.first_pass} />,
    },
    { field: 'loops', header: 'Loops', align: 'right', render: (a) => a.quality.loops },
    { field: 'gate_catch', header: 'Gate catches', align: 'right', render: (a) => a.quality.gate_catch },
    {
        field: 'per_step_usd',
        header: 'Cost / step',
        align: 'right',
        render: (a) => (a.cost.per_step_usd === null ? '—' : formatCostUsd(a.cost.per_step_usd)),
    },
    { field: 'p95_s', header: 'p95', align: 'right', render: (a) => secs(a.latency.p95_s) },
    {
        field: 'trend',
        header: 'Steps by week',
        render: (a) => <TrendSparkline label={`${a.name} steps by week`} values={a.trend.map((b) => b.steps)} />,
    },
];

// GET /api/agents/performance is org_admin; a member gets the not-found page, like the Admin pages.
export function FleetPerformance() {
    const me = useCurrentUser();
    if (me && me.org_role !== 'admin') return <NotFound />;
    return <FleetPerformanceBody />;
}

function FleetPerformanceBody() {
    const [params, setParams] = useSearchParams();
    const days: FleetWindowDays = params.get('days') === '30' ? 30 : 90;
    const navigate = useNavigate();
    const { data, isLoading, error } = useFleetPerformance(days);

    const nothing = data && data.agents.length === 0 && data.delivery.runs === 0;

    return (
        <Box sx={{ px: { xs: 1.5, md: 4 }, py: 2 }}>
            <PageHeader
                icon="speed"
                title="Fleet performance"
                breadcrumbs={[{ label: 'Agents', to: '/agents' }, { label: 'Fleet performance' }]}
                subtitle={
                    <>
                        Workflow steps and deliveries over the last{' '}
                        <Box component="span" sx={{ fontFamily: font.mono }}>
                            {days}
                        </Box>{' '}
                        days. Ad-hoc runs are not counted, and agent tests are left out of deliveries.
                    </>
                }
                actions={
            <SspartSegmented
                label='Window'
                value={String(days)}
                onChange={(v) => setParams(v === '90' ? {} : { days: v }, { replace: true })}
                options={WINDOWS.map(w => ({
                    value: String(w),
                    label: `${w} days`
                }))} />
                }
            />

            {isLoading ? (
                <Box sx={{ display: 'grid', gap: 1.5 }}>
                    <SspartSkeleton variant='rect' height={120} />
                    <SspartSkeleton variant='rect' height={240} />
                </Box>
            ) : error ? (
                <SspartAlert tone="error">{(error as Error).message}</SspartAlert>
            ) : !data ? null : nothing ? (
                <EmptyState
                    variant="dashed"
                    icon={
                        <SspartIcon name='activity' size={32} />
                    }
                    title="Nothing to compare yet"
                    description={`No workflow runs in the last ${days} days. Agents appear here once a workflow step runs.`}
                />
            ) : (
                <>
                    <DeliveryTiles d={data.delivery} />
                    <Box
                        sx={{
                            background: COLOR.bg.elevated,
                            border: `1px solid ${COLOR.border.base}`,
                            borderRadius: '12px',
                            overflowX: 'auto',
                        }}
                    >
                        {data.agents.length === 0 ? (
                            <SspartText
                                variant='body3'
                                tone='secondary'
                                sx={{
                                    p: 1.5
                                }}>
                                No agent took a workflow step in this window.
                            </SspartText>
                        ) : (
                            <>
                                <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.75, px: 1, pt: 1, fontSize: 12, color: COLOR.text.secondary }}>
                                    First attempt:
                                    {OUTCOMES.map((o) => (
                                        <Box key={o.key} sx={{ display: 'flex', alignItems: 'center', gap: 0.25 }}>
                                            <Box sx={{ width: 8, height: 8, borderRadius: '2px', background: o.color }} />
                                            {o.label}
                                        </Box>
                                    ))}
                                </Box>
                                <SspartSimpleTable
                                    label="Agents compared"
                                    rows={data.agents}
                                    getRowId={(a) => a.agent_id}
                                    onRowClick={(a) => navigate(`/agents/${a.agent_id}?tab=performance`)}
                                    columns={AGENT_COLUMNS}
                                />
                            </>
                        )}
                    </Box>
                </>
            )}
            {!isLoading && !error && data && (
                <Suspense fallback={null}>
                    <GoldenSetSection />
                </Suspense>
            )}
        </Box>
    );
}
