import { useState } from 'react';
import Box from '@mui/material/Box';
import ButtonBase from '@mui/material/ButtonBase';
import Table from '@mui/material/Table';
import TableBody from '@mui/material/TableBody';
import TableCell from '@mui/material/TableCell';
import TableHead from '@mui/material/TableHead';
import TableRow from '@mui/material/TableRow';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';

import type { EvalAgentScore, EvalScorecard, EvalScorecardSummary, EvalTotals } from '../../api/types.js';
import { useEvalScorecard, useEvalScorecards } from '../../hooks/useEvalScorecards.js';
import { ATLAS_PALETTE, TYPOGRAPHY } from '../../theme/tokens.js';
import { formatCostUsd } from '../../utils/formatCost.js';
import { formatDate, formatSpan } from '../../utils/time.js';

// Golden-set scorecards on Fleet performance (ADR 0023). Hidden, not greyed:
// nothing renders while loading, on any error (a non-admin's 403 included) or
// with no scorecard. WHY no pass-rate column: ADR 0023 rules out a bare
// first-attempt rate; the page shows steps, loops, escalations, gate catches
// and cost.

const DASH = '—';
const MONO = { fontFamily: TYPOGRAPHY.fontFamilyMono };
const HEAD_SX = {
    fontSize: 11,
    fontWeight: 600,
    color: ATLAS_PALETTE.slate60,
    textTransform: 'uppercase' as const,
    letterSpacing: '.04em',
    whiteSpace: 'nowrap' as const,
};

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

function Head({ children, tip, right }: { children: string; tip?: string; right?: boolean }) {
    const cell = (
        <TableCell sx={HEAD_SX} align={right ? 'right' : 'left'}>
            {children}
        </TableCell>
    );
    return tip ? <Tooltip title={tip}>{cell}</Tooltip> : cell;
}

function Detail({ card }: { card: EvalScorecard }) {
    const agents = [...card.agents].sort((a, b) => a.agent_id.localeCompare(b.agent_id));
    return (
        <Box sx={{ display: 'grid', gap: 3, py: 2 }}>
            <Table size="small" aria-label="Fixtures">
                <TableHead>
                    <TableRow>
                        <Head>Fixture</Head>
                        <Head>Result</Head>
                        <Head>Status</Head>
                        <Head right>Dispatches</Head>
                        <Head right>Cost</Head>
                        <Head right>Time</Head>
                        <Head>Gates</Head>
                    </TableRow>
                </TableHead>
                <TableBody>
                    {card.runs.map((r) => (
                        <TableRow key={r.id}>
                            <TableCell sx={MONO}>{r.fixture?.fixture_id ?? r.item_id ?? r.id.slice(0, 8)}</TableCell>
                            <TableCell>
                                {r.fixture === null ? DASH : r.fixture.passed ? 'Met' : `Not met: ${r.fixture.failures.join('; ')}`}
                            </TableCell>
                            <TableCell>{r.status}</TableCell>
                            <TableCell align="right" sx={MONO}>{r.dispatches}</TableCell>
                            <TableCell align="right" sx={MONO}>{formatCostUsd(r.cost_usd)}</TableCell>
                            <TableCell align="right" sx={MONO}>{formatSpan(r.wall_clock_s)}</TableCell>
                            <TableCell sx={MONO}>
                                {r.gates.length ? r.gates.map((g) => `${g.script_id}:${g.verdict}`).join(', ') : DASH}
                            </TableCell>
                        </TableRow>
                    ))}
                </TableBody>
            </Table>
            <Table size="small" aria-label="Agents measured">
                <TableHead>
                    <TableRow>
                        <Head>Agent</Head>
                        <Head right>Steps</Head>
                        <Head right>Loops</Head>
                        <Head right>Escalations</Head>
                        <Head right>Gate catches</Head>
                        <Head right>Cost / step</Head>
                        <Head right>Cache read</Head>
                        <Head>Measured on</Head>
                        <Head>Catalog</Head>
                    </TableRow>
                </TableHead>
                <TableBody>
                    {agents.map((a) => {
                        const v = card.versions[a.agent_id];
                        const prompts = v?.prompt_versions.length ? ` · prompt v${v.prompt_versions.join(', v')}` : '';
                        return (
                            <TableRow key={a.agent_id}>
                                <TableCell sx={MONO}>{a.agent_id}</TableCell>
                                <TableCell align="right" sx={MONO}>{a.steps}</TableCell>
                                <TableCell align="right" sx={MONO}>{a.loops}</TableCell>
                                <TableCell align="right" sx={MONO}>{a.escalations}</TableCell>
                                <TableCell align="right" sx={MONO}>{a.gate_catch}</TableCell>
                                <TableCell align="right" sx={MONO}>{a.steps > 0 ? formatCostUsd(a.cost_usd / a.steps) : DASH}</TableCell>
                                <TableCell align="right" sx={MONO}>{cachePct(a)}</TableCell>
                                <TableCell>{v ? `${v.models.join(', ')} · ${v.efforts.join(', ')}${prompts}` : DASH}</TableCell>
                                <TableCell sx={MONO}>{v?.catalog_version != null ? `v${v.catalog_version}` : DASH}</TableCell>
                            </TableRow>
                        );
                    })}
                </TableBody>
            </Table>
        </Box>
    );
}

function OpenCard({ id }: { id: string }) {
    const { data } = useEvalScorecard(id);
    return data ? <Detail card={data} /> : null;
}

function Row({ s, open, onToggle }: { s: EvalScorecardSummary; open: boolean; onToggle: () => void }) {
    const t = s.totals;
    return (
        <>
            <TableRow hover onClick={onToggle} sx={{ cursor: 'pointer' }}>
                <TableCell sx={{ whiteSpace: 'nowrap' }}>{formatDate(s.generated_at)}</TableCell>
                <TableCell>
                    <ButtonBase
                        aria-expanded={open}
                        onClick={(e) => {
                            e.stopPropagation();
                            onToggle();
                        }}
                        sx={{ fontSize: 13, fontWeight: 600, color: ATLAS_PALETTE.slate }}
                    >
                        {s.label || DASH}
                    </ButtonBase>
                    {s.source === 'import' && (
                        <Typography component="span" sx={{ fontSize: 11, color: ATLAS_PALETTE.slate60, ml: 1 }}>
                            imported
                        </Typography>
                    )}
                </TableCell>
                <TableCell sx={MONO}>{s.atlas_version ?? DASH}</TableCell>
                <TableCell>{fixturesMet(t)}</TableCell>
                <TableCell align="right" sx={MONO}>{t.runs}</TableCell>
                <TableCell align="right" sx={MONO}>{t.dispatches}</TableCell>
                <TableCell align="right" sx={MONO}>{formatCostUsd(t.cost_usd)}</TableCell>
                <TableCell align="right" sx={MONO}>{costPerPr(t)}</TableCell>
                <TableCell>{gates(t)}</TableCell>
            </TableRow>
            {open && (
                <TableRow>
                    <TableCell colSpan={9}>
                        <OpenCard id={s.id} />
                    </TableCell>
                </TableRow>
            )}
        </>
    );
}

export function GoldenSetSection() {
    const { data } = useEvalScorecards();
    const [openId, setOpenId] = useState<string | null>(null);
    if (!data || data.length === 0) return null;
    // Derived from the stored scorecards (ruling D20); the largest, so a newer slice does not shrink the set.
    const fixtures = Math.max(0, ...data.map((s) => s.totals.fixtures_checked ?? 0));
    return (
        <Box component="section" sx={{ mt: 6 }}>
            <Typography variant="h4" sx={{ mb: 0.5 }}>
                Golden set
            </Typography>
            <Typography sx={{ fontSize: 13, color: ATLAS_PALETTE.slate60, mb: 2 }}>
                {`Atlas's own golden set: ${fixtures ? `${fixtures} fixture Tasks` : 'fixture Tasks'} run through the delivery workflow on sandbox repos. The numbers are comparable across Atlas versions and models. They are not a public benchmark.`}
            </Typography>
            <Box
                sx={{
                    background: ATLAS_PALETTE.white,
                    border: `1px solid ${ATLAS_PALETTE.slate10}`,
                    borderRadius: '12px',
                    overflowX: 'auto',
                }}
            >
                <Table size="small" aria-label="Golden-set scorecards">
                    <TableHead>
                        <TableRow>
                            <Head>Date</Head>
                            <Head>Label</Head>
                            <Head>Atlas</Head>
                            <Head>Fixtures</Head>
                            <Head right>Runs</Head>
                            <Head right>Dispatches</Head>
                            <Head right>Cost</Head>
                            <Head right tip="Total cost of the scorecard divided by the runs that opened a pull request.">Cost per PR</Head>
                            <Head tip="A skipped gate could not run. It is not a pass.">Gates</Head>
                        </TableRow>
                    </TableHead>
                    <TableBody>
                        {data.map((s) => (
                            <Row key={s.id} s={s} open={openId === s.id} onToggle={() => setOpenId(openId === s.id ? null : s.id)} />
                        ))}
                    </TableBody>
                </Table>
            </Box>
        </Box>
    );
}
