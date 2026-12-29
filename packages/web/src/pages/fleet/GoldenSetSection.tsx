// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { useState } from 'react';
import Box from '@mui/material/Box';
import type { EvalAgentScore, EvalScorecard, EvalTotals } from '../../api/types.js';
import { useEvalScorecard, useEvalScorecards } from '../../hooks/useEvalScorecards.js';

import { COLOR } from '../../theme/colors.js';
import { formatCostUsd } from '../../utils/formatCost.js';
import { formatDate, formatSpan } from '../../utils/time.js';
import { SspartButton } from '@sspart/ui/button';
import { SspartSimpleTable } from '@sspart/ui/simple-table';
import { SspartText } from '@sspart/ui/layout';

// Golden-set scorecards on Fleet performance (ADR 0023). Hidden, not greyed:
// nothing renders while loading, on any error (a non-admin's 403 included) or
// with no scorecard. WHY no pass-rate column: ADR 0023 rules out a bare
// first-attempt rate; the page shows steps, loops, escalations, gate catches
// and cost.

const DASH = '—';

const fixturesMet = (t: EvalTotals) =>
    t.fixtures_checked ? `${t.fixtures_checked - (t.fixtures_failed ?? 0)} of ${t.fixtures_checked} met` : DASH;
const costPerPr = (t: EvalTotals) => (t.runs_with_pr > 0 ? formatCostUsd(t.cost_usd / t.runs_with_pr) : DASH);
const gates = (t: EvalTotals) =>
    t.gate_results > 0
        ? `${t.gate_failures} red of ${t.gate_results}${t.gate_skipped ? ` · ${t.gate_skipped} skipped` : ''}`
        : DASH;
const cachePct = (a: EvalAgentScore) => {
    const sum = a.input_tokens + a.cache_read_tokens;
    return sum > 0 ? `${Math.round((a.cache_read_tokens / sum) * 100)}%` : DASH;
};

function Detail({ card }: { card: EvalScorecard }) {
    const agents = [...card.agents].sort((a, b) => a.agent_id.localeCompare(b.agent_id));
    return (
        <Box sx={{ display: 'grid', gap: 1.5, py: 1 }}>
            <SspartSimpleTable
                label="Fixtures"
                rows={card.runs}
                columns={[
                    {
                        field: 'fixture',
                        header: 'Fixture',
                        mono: true,
                        render: (r) => r.fixture?.fixture_id ?? r.item_id ?? r.id.slice(0, 8),
                    },
                    {
                        field: 'result',
                        header: 'Result',
                        render: (r) =>
                            r.fixture === null ? DASH : r.fixture.passed ? 'Met' : `Not met: ${r.fixture.failures.join('; ')}`,
                    },
                    { field: 'status', header: 'Status' },
                    { field: 'dispatches', header: 'Dispatches', type: 'number' },
                    { field: 'cost_usd', header: 'Cost', align: 'right', render: (r) => formatCostUsd(r.cost_usd) },
                    { field: 'wall_clock_s', header: 'Time', align: 'right', render: (r) => formatSpan(r.wall_clock_s) },
                    {
                        field: 'gates',
                        header: 'Gates',
                        mono: true,
                        render: (r) => (r.gates.length ? r.gates.map((g) => `${g.script_id}:${g.verdict}`).join(', ') : DASH),
                    },
                ]}
            />
            <SspartSimpleTable
                label="Agents measured"
                rows={agents}
                getRowId={(a) => a.agent_id}
                columns={[
                    { field: 'agent_id', header: 'Agent', mono: true },
                    { field: 'steps', header: 'Steps', type: 'number' },
                    { field: 'loops', header: 'Loops', type: 'number' },
                    { field: 'escalations', header: 'Escalations', type: 'number' },
                    { field: 'gate_catch', header: 'Gate catches', type: 'number' },
                    {
                        field: 'cost_usd',
                        header: 'Cost / step',
                        align: 'right',
                        render: (a) => (a.steps > 0 ? formatCostUsd(a.cost_usd / a.steps) : DASH),
                    },
                    { field: 'cache', header: 'Cache read', align: 'right', render: cachePct },
                    {
                        field: 'measured',
                        header: 'Measured on',
                        render: (a) => {
                            const v = card.versions[a.agent_id];
                            if (!v) return DASH;
                            const prompts = v.prompt_versions.length ? ` · prompt v${v.prompt_versions.join(', v')}` : '';
                            return `${v.models.join(', ')} · ${v.efforts.join(', ')}${prompts}`;
                        },
                    },
                    {
                        field: 'catalog',
                        header: 'Catalog',
                        render: (a) => {
                            const version = card.versions[a.agent_id]?.catalog_version;
                            return version != null ? `v${version}` : DASH;
                        },
                    },
                ]}
            />
        </Box>
    );
}

function OpenCard({ id }: { id: string }) {
    const { data } = useEvalScorecard(id);
    return data ? <Detail card={data} /> : null;
}

export function GoldenSetSection() {
    const { data } = useEvalScorecards();
    const [openId, setOpenId] = useState<string | null>(null);
    const toggle = (id: string) => setOpenId(openId === id ? null : id);
    if (!data || data.length === 0) return null;
    // Derived from the stored scorecards (ruling D20); the largest, so a newer slice does not shrink the set.
    const fixtures = Math.max(0, ...data.map((s) => s.totals.fixtures_checked ?? 0));
    return (
        <Box component="section" sx={{ mt: 3 }}>
            <SspartText variant='subtitle2' as='h4' sx={{
                mb: 0.25
            }}>
                Golden set
            </SspartText>
            <SspartText
                variant='body3'
                tone='secondary'
                sx={{
                    mb: 1
                }}>
                {`Atlas's own golden set: ${fixtures ? `${fixtures} fixture Tasks` : 'fixture Tasks'} run through the delivery workflow on sandbox repos. The numbers are comparable across Atlas versions and models. They are not a public benchmark.`}
            </SspartText>
            <Box
                sx={{
                    background: COLOR.bg.elevated,
                    border: `1px solid ${COLOR.border.base}`,
                    borderRadius: '12px',
                    overflowX: 'auto',
                }}
            >
                <SspartSimpleTable
                    label="Golden-set scorecards"
                    rows={data}
                    onRowClick={(s) => toggle(s.id)}
                    renderDetail={(s) => (openId === s.id ? <OpenCard id={s.id} /> : null)}
                    columns={[
                        { field: 'generated_at', header: 'Date', nowrap: true, render: (s) => formatDate(s.generated_at) },
                        {
                            field: 'label',
                            header: 'Label',
                            render: (s) => (
                                <>
                                    <SspartButton
                                        variant="ghost"
                                        tone="neutral"
                                        size="small"
                                        aria-expanded={openId === s.id}
                                        onClick={(e) => {
                                            e.stopPropagation();
                                            toggle(s.id);
                                        }}
                                    >
                                        {s.label || DASH}
                                    </SspartButton>
                                    {s.source === 'import' && (
                                        <SspartText
                                            variant='caption2'
                                            tone='secondary'
                                            sx={{
                                                ml: 0.5
                                            }}>
                                            imported
                                        </SspartText>
                                    )}
                                </>
                            ),
                        },
                        { field: 'atlas_version', header: 'Atlas' },
                        { field: 'fixtures', header: 'Fixtures', render: (s) => fixturesMet(s.totals) },
                        { field: 'runs', header: 'Runs', align: 'right', render: (s) => s.totals.runs },
                        { field: 'dispatches', header: 'Dispatches', align: 'right', render: (s) => s.totals.dispatches },
                        { field: 'cost', header: 'Cost', align: 'right', render: (s) => formatCostUsd(s.totals.cost_usd) },
                        {
                            field: 'cost_per_pr',
                            header: 'Cost per PR',
                            align: 'right',
                            tip: 'Total cost of the scorecard divided by the runs that opened a pull request.',
                            render: (s) => costPerPr(s.totals),
                        },
                        {
                            field: 'gates',
                            header: 'Gates',
                            tip: 'A skipped gate could not run. It is not a pass.',
                            render: (s) => gates(s.totals),
                        },
                    ]}
                />
            </Box>
        </Box>
    );
}
