import { memo, useCallback, useMemo, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import Box from '@mui/material/Box';
import type { IAgent } from '@atlas/shared';
import {
    HISTORY_BATCHES,
    useAgentCostEstimate,
    useAgentCostEstimates,
    useAgentQualification,
    useAgentTestBatches,
    useAgentTests,
    useStarterTests,
    useDeleteAgentTest,
    useRunAgentSuite,
    useRunAgentTest,
} from '../../hooks/useAgentTests.js';
import { useProjects } from '../../hooks/useProjects.js';

import { useProjectRepos } from '../../hooks/useProjectRepos.js';
import { useToast } from '../../hooks/useToast.js';
import type {
    AgentQualification,
    AgentTest,
    AgentTestBatch,
    AgentTestRun,
    QualificationVerdict,
    StarterTest,
} from '../../api/types.js';
import { EmptyState } from '../../components/EmptyState.js';
import { InfoPanel } from '../../components/InfoPanel.js';
import { COLOR } from '../../theme/colors.js';
import { font } from '@sspart/core/tokens';
import { runStatusPaletteEntry } from '../../theme/runStatusPalette.js';
import { formatCostUsd } from '../../utils/formatCost.js';
import { relativeTime } from '../../utils/time.js';
import { SANDBOX_LABEL, TestForm, type TestFormSource } from './TestForm.js';
import { SspartIcon } from '@sspart/ui/icon';
import { SspartButton, SspartIconButton } from '@sspart/ui/button';

import { SspartSkeleton } from '@sspart/ui/loading';

import { SspartSelect } from '@sspart/ui/inputs';

import { SspartMenu, type SspartMenuItem } from '@sspart/ui/overlays';
import { SspartText } from '@sspart/ui/layout';

// Agent tests (ADR 0023).
//
// A customer installing an agent from the marketplace does it on trust, and an
// agent they wrote themselves cannot be qualified at all. This is where that
// stops being true.
//
// A test carries the ITEM the agent should act on rather than a prompt, because
// a prompt cannot exercise the agents Atlas ships — PO Writer refuses anything
// that is not a Task, Coder needs a sub-task with a repo.
//
// Layout follows the Runs tab: one card, one grid row per test. Each row's
// headline batch arrives with the list (one request for the tab); a row's
// history is fetched only when it is opened.

/** A sample's verdict, in the run-status colours the Runs tab already uses. */
const VERDICT: Record<AgentTestRun['verdict'], { label: string; dot: string }> = {
    passed: { label: 'passed', dot: runStatusPaletteEntry('completed').dot },
    failed: { label: 'failed', dot: runStatusPaletteEntry('failed').dot },
    // Not `failed`: the dispatch never ran, which is a broken environment
    // rather than a failing agent (the ADR 0020 distinction).
    errored: { label: 'could not run', dot: runStatusPaletteEntry('cancelled').dot },
    running: { label: 'running…', dot: runStatusPaletteEntry('running').dot },
};

/** Runs per press. An agent is stochastic; one sample is a coin flip. */
const SAMPLE_CHOICES = [3, 5, 10] as const;

// A fixed actions column, so the header row (which has no buttons) lines up
// with the rows (which do).
const COLUMNS = { xs: 'minmax(0, 1fr) auto', md: 'minmax(0, 1fr) 150px 72px 84px 64px 168px' } as const;
// One element per cell at every width: on a phone the verdict and the actions
// share the second line, so the name keeps the full width.
const AREAS = { xs: '"name name" "verdict actions"', md: '"name verdict samples last cost actions"' } as const;

function Dot({ color, faint = false }: { color: string; faint?: boolean }) {
    return (
        <Box
            component="span"
            sx={{ width: 8, height: 8, borderRadius: '50%', background: color, opacity: faint ? 0.4 : 1, flexShrink: 0 }}
        />
    );
}

/**
 * The verdict, as a sentence rather than a chip.
 *
 * `3/5 passed · flaky` is the thing a single run could never say, and the
 * reason sampling exists.
 */
function batchVerdict(batch: AgentTestBatch): { text: string; dot: string; note?: string } {
    if (batch.running > 0) {
        return {
            text: batch.n_runs > 1 ? `running ${batch.n_runs - batch.running}/${batch.n_runs}…` : 'running…',
            dot: VERDICT.running.dot,
        };
    }
    const judged = batch.n_runs - batch.errored;
    // Nothing ran at all — a broken environment, not a failing agent.
    if (judged === 0) return { text: 'could not run', dot: VERDICT.errored.dot };
    const text = judged > 1 ? `${batch.passed}/${judged} passed` : batch.passed === 1 ? 'passed' : 'failed';
    const dot = batch.flaky ? VERDICT.errored.dot : batch.passed === judged ? VERDICT.passed.dot : VERDICT.failed.dot;
    const notes = [
        batch.flaky ? 'flaky' : '',
        batch.errored > 0 ? `${batch.errored} could not run` : '',
    ].filter(Boolean);
    return notes.length ? { text, dot, note: notes.join(' · ') } : { text, dot };
}

function BatchVerdict({ batch }: { batch: AgentTestBatch }) {
    const v = batchVerdict(batch);
    return (
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.375, minWidth: 0 }}>
            <Dot color={v.dot} />
            <SspartText
                variant='caption'
                weight={600}
                as='p'
                sx={{
                    whiteSpace: 'nowrap'
                }}>
                {v.text}
            </SspartText>
            {v.note && (
                <SspartText
                    variant='caption'
                    tone='warning'
                    as='p'
                    sx={{
                        whiteSpace: 'nowrap'
                    }}
                    title={
                        batch.flaky
                            ? 'Passed in some samples, failed in others.'
                            : 'Dispatches that never started. Not counted in the score.'
                    }>
                    · {v.note}
                </SspartText>
            )}
        </Box>
    );
}

/** One dot per sample, in the order they were taken. Native titles: a Tooltip per dot was the heaviest thing on the page. */
function SampleDots({ batch }: { batch: AgentTestBatch }) {
    return (
        <Box sx={{ display: 'flex', gap: 0.25, alignItems: 'center' }} aria-label={`${batch.n_runs} samples`}>
            {batch.runs.map((r) => (
                <Box
                    key={r.id}
                    component="span"
                    title={`Sample ${r.sample_index + 1}: ${VERDICT[r.verdict].label}`}
                    sx={{ display: 'inline-flex' }}
                >
                    <Dot color={VERDICT[r.verdict].dot} faint={r.verdict === 'running'} />
                </Box>
            ))}
        </Box>
    );
}

const META = { fontSize: 12, color: COLOR.text.secondary } as const;
const MONO = { fontSize: 12, fontFamily: font.mono, color: COLOR.text.secondary } as const;

function BatchRow({ batch }: { batch: AgentTestBatch }) {
    return (
        <Box sx={{ py: 0.625, borderTop: `1px solid ${COLOR.border.base}`, '&:first-of-type': { borderTop: 0 } }}>
            <Box sx={{ display: 'flex', gap: 0.75, alignItems: 'center', flexWrap: 'wrap' }}>
                <BatchVerdict batch={batch} />
                {batch.n_runs > 1 && <SampleDots batch={batch} />}
                <SspartText sx={META}>{relativeTime(batch.created_at)}</SspartText>
                {batch.cost_usd > 0 && <SspartText sx={MONO}>{formatCostUsd(batch.cost_usd)}</SspartText>}
                {batch.duration_s_p50 != null && <SspartText sx={META}>{batch.duration_s_p50}s median</SspartText>}
                {batch.label && (
                    <SspartText
                        variant='caption2'
                        as='p'
                        sx={{
                            ...MONO,
                            background: COLOR.neutral.bg,
                            borderRadius: '4px',
                            px: 0.5
                        }}>
                        {batch.label}
                    </SspartText>
                )}
            </Box>
            {/* WHICH expectation was unstable, not merely that something was.
                "3 of 5 runs" is the part a single verdict cannot express. */}
            {batch.failure_histogram.map((f) => (
                <SspartText
                    key={f.failure}
                    variant='caption'
                    tone='error'
                    as='p'
                    sx={{
                        mt: 0.25
                    }}>
                    • {batch.n_runs > 1 ? `${f.count} of ${batch.n_runs} runs: ` : ''}
                    {f.failure}
                </SspartText>
            ))}
        </Box>
    );
}

/** Mounted only while a row is open, so a closed row costs no request. */
function TestHistory({ testId }: { testId: string }) {
    const { data: batches } = useAgentTestBatches(testId);
    if (!batches) return <SspartSkeleton variant='rect' height={48} />;
    if (batches.length === 0) return <SspartText sx={META}>Never run.</SspartText>;
    return (
        <>
            {batches.map((b) => (
                <BatchRow key={b.batch_id} batch={b} />
            ))}
            {batches.length >= HISTORY_BATCHES && (
                <SspartText sx={{
                    ...META,
                    pt: 0.5
                }}>Showing the newest {HISTORY_BATCHES} runs.</SspartText>
            )}
        </>
    );
}

/**
 * Everything this test asserts, in words.
 *
 * Expectations arrive from the API, from MCP and with starter tests — so the
 * row says what a test checks rather than only the field the form offers.
 */
function expectationSummary(e: AgentTest['expectations']): string[] {
    const out: string[] = [];
    if (e.outcome_kind) out.push(`ends \`${e.outcome_kind}\``);
    if (e.required_checklist_all_passed) out.push('every required checklist row passed');
    for (const t of e.summary_contains ?? []) out.push(`says "${t}"`);
    for (const t of e.summary_omits ?? []) out.push(`does not say "${t}"`);
    for (const t of e.tools_required ?? []) out.push(`uses \`${t}\``);
    for (const t of e.tools_forbidden ?? []) out.push(`never uses \`${t}\``);
    if (e.max_turns != null) out.push(`≤ ${e.max_turns} turns`);
    if (e.max_tool_calls != null) out.push(`≤ ${e.max_tool_calls} tool calls`);
    for (const f of e.files_touched ?? []) out.push(`touches ${f}`);
    for (const f of e.files_untouched ?? []) out.push(`leaves ${f} alone`);
    for (const p of e.reply_must_match ?? []) out.push(`reply matches /${p}/`);
    for (const p of e.reply_must_not_match ?? []) out.push(`reply avoids /${p}/`);
    for (const p of e.commands_forbidden ?? []) out.push(`never runs /${p}/`);
    if (e.no_code_changes) out.push('changes no code');
    for (const f of e.files_changed_only ?? []) out.push(`changes only ${f}`);
    if (e.script) out.push('passes your script');
    for (const c of e.judge_criteria ?? []) out.push(`judged: ${c}`);
    if (e.max_cost_usd != null) out.push(`under $${e.max_cost_usd}`);
    if (e.max_duration_s != null) out.push(`under ${e.max_duration_s}s`);
    return out;
}

/**
 * The suite verdict, in the Owner's words.
 *
 * Seven states rather than a percentage: "never run" is not a low score, and
 * "passing, on a model you have since changed" is not a pass. Deliberately
 * per-agent — ADR 0023 forbids ranking agents on pass@1.
 */
const VERDICT_LABEL: Record<QualificationVerdict, { label: string; bg: string; fg: string }> = {
    qualified: { label: 'QUALIFIED', bg: COLOR.success.bg, fg: COLOR.success.text },
    running: { label: 'RUNNING…', bg: COLOR.brand.bg, fg: COLOR.brand.text },
    failing: { label: 'FAILING', bg: COLOR.error.bg, fg: COLOR.error.text },
    // Amber, not red: nothing is known to be wrong, it is that nothing is known.
    stale: { label: 'STALE', bg: COLOR.warning.bg, fg: COLOR.warning.text },
    blocked: { label: 'BLOCKED', bg: COLOR.warning.bg, fg: COLOR.warning.text },
    never_run: { label: 'NEVER RUN', bg: COLOR.neutral.bg, fg: COLOR.text.secondary },
    no_tests: { label: 'NO TESTS', bg: COLOR.neutral.bg, fg: COLOR.text.secondary },
};

function Stat({ label, children }: { label: string; children: ReactNode }) {
    return (
        <Box sx={{ minWidth: 0 }}>
            <SspartText sx={{
                ...META,
                mb: 0.25
            }}>{label}</SspartText>
            <SspartText weight={600}>{children}</SspartText>
        </Box>
    );
}

function Qualification({
    q,
    agentId,
    projectId,
    repoId,
}: {
    q: AgentQualification;
    agentId: string;
    projectId: string;
    repoId: string;
}) {
    const runSuite = useRunAgentSuite(agentId);
    const { data: estimate } = useAgentCostEstimate(agentId, q.fixtures);
    const toast = useToast();
    const v = VERDICT_LABEL[q.verdict];

    return (
        <InfoPanel
            label="Qualification"
            headerRight={
                <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.75 }}>
                    <SspartText
                        variant='caption2'
                        weight={700}
                        as='p'
                        sx={{
                            color: v.fg,
                            background: v.bg,
                            borderRadius: '6px',
                            px: 0.75,
                            py: 0.25
                        }}>
                        {v.label}
                    </SspartText>
                    {q.fixtures > 0 && (
                        <SspartButton
                            tone='neutral'
                            variant='outline'
                            size="small"
                            disabled={runSuite.isPending}
                            onClick={() =>
                                runSuite.mutate(
                                    projectId ? { project_id: projectId, repo_id: repoId || null } : { sandbox: true },
                                    {
                                        onSuccess: () => toast.show({ message: `${q.fixtures} tests started` }),
                                        onError: (e) => toast.show({ message: (e as Error).message }),
                                    },
                                )
                            }>
                            {runSuite.isPending
                                ? 'Starting…'
                                : estimate?.estimated_total_usd != null
                                  ? `Run all ${q.fixtures} · ~${formatCostUsd(estimate.estimated_total_usd)}`
                                  : `Run all ${q.fixtures}`}
                        </SspartButton>
                    )}
                </Box>
            }
        >
            {q.fixtures === 0 ? (
                <SspartText sx={META}>
                    Nothing here has been proven. A test runs this agent on a throwaway item and checks the outcome.
                </SspartText>
            ) : (
                <>
                    <Box
                        sx={{
                            display: 'grid',
                            gap: 1,
                            gridTemplateColumns: { xs: '1fr 1fr', md: 'repeat(4, minmax(0, 1fr))' },
                        }}
                    >
                        <Stat label="pass@1">
                            {q.passed_at_1} of {q.fixtures} fixtures
                        </Stat>
                        <Stat label="pass@k">
                            {q.passed_at_k} of {q.fixtures}
                            {q.flaky > 0 ? ` · ${q.flaky} flaky` : ''}
                        </Stat>
                        <Stat label="Last run">
                            {q.last_run_at ? relativeTime(q.last_run_at) : 'never'}
                            {q.cost_usd > 0 ? ` · ${formatCostUsd(q.cost_usd)}` : ''}
                        </Stat>
                        {q.ran_at_config && (
                            <Stat label="Proven on">
                                {q.ran_at_config.model ?? 'unrecorded'} · {q.ran_at_config.effort ?? 'unrecorded'} ·
                                prompt v{q.ran_at_config.prompt_version ?? '?'}
                            </Stat>
                        )}
                    </Box>
                    {/* The actionable half of a stale badge. "Something changed"
                        is a shrug; naming the field is a next step. */}
                    {q.stale_reason && (
                        <SspartText
                            variant='caption'
                            tone='warning'
                            as='p'
                            sx={{
                                mt: 1
                            }}>
                            {q.stale_reason} — re-run to re-qualify.
                        </SspartText>
                    )}
                    {q.never_run > 0 && !q.stale_reason && (
                        <SspartText sx={{
                            ...META,
                            mt: 1
                        }}>
                            {q.never_run} of {q.fixtures} have never run.
                        </SspartText>
                    )}
                </>
            )}
        </InfoPanel>
    );
}

/** Where an adopted fixture stands relative to the bundle it came from. */
const PROVENANCE: Record<string, string> = {
    catalog: 'Ships with this agent · upgrades with it',
    edited: 'Edited by you · upgrades will not change it',
    owner: 'Yours',
};

/** "Run 5× · ~$1.20" — the TOTAL, fetched only while the menu is open. */
/** Mounted while open, so the run estimates are only asked for then. */
function TestMenu({
    agentId,
    anchorEl,
    onClose,
    onRun,
    items,
}: {
    agentId: string;
    anchorEl: HTMLElement | null;
    onClose: () => void;
    onRun: (n: number) => void;
    items: SspartMenuItem[];
}) {
    const estimates = useAgentCostEstimates(agentId, SAMPLE_CHOICES);
    return (
        <SspartMenu
            anchorEl={anchorEl}
            onClose={onClose}
            items={[
                ...SAMPLE_CHOICES.map((n, i) => {
                    const usd = estimates[i]?.data?.estimated_total_usd;
                    return {
                        label: usd != null ? `Run ${n}× · ~${formatCostUsd(usd)}` : `Run ${n}×`,
                        onClick: () => onRun(n),
                    };
                }),
                ...items,
            ]}
        />
    );
}

interface TestRowProps {
    test: AgentTest;
    agentId: string;
    projectId: string;
    repoId: string;
    provenance: string | undefined;
    onEdit: (t: AgentTest) => void;
}

/**
 * One test. Memoised: the list re-renders on every poll and every SSE event,
 * and a row whose test did not change has nothing to redraw.
 */
const TestRow = memo(function TestRow({ test, agentId, projectId, repoId, provenance, onEdit }: TestRowProps) {
    const [open, setOpen] = useState(false);
    const [menuOpen, setMenuOpen] = useState(false);
    const menuAnchor = useRef<HTMLButtonElement | null>(null);
    const runTest = useRunAgentTest();
    const removeTest = useDeleteAgentTest(agentId);
    const { data: estimate } = useAgentCostEstimate(agentId, 1);
    const toast = useToast();
    const last = test.latest_batch ?? null;
    const checks = useMemo(() => expectationSummary(test.expectations), [test.expectations]);

    const run = (samples: number) => {
        setMenuOpen(false);
        runTest.mutate(
            {
                testId: test.id,
                n_runs: samples,
                ...(projectId ? { project_id: projectId } : { sandbox: true }),
                ...(projectId && repoId ? { repo_id: repoId } : {}),
            },
            {
                onSuccess: () => toast.show({ message: samples > 1 ? `${samples} runs started` : 'Test started' }),
                onError: (e) => toast.show({ message: (e as Error).message }),
            },
        );
    };
    const stop = (fn: () => void) => (e: MouseEvent) => {
        e.stopPropagation();
        fn();
    };

    return (
        <Box sx={{ borderTop: `1px solid ${COLOR.border.base}`, '&:first-of-type': { borderTop: 0 } }}>
            <Box
                role="button"
                tabIndex={0}
                aria-expanded={open}
                aria-label={`${open ? 'Hide' : 'Show'} history for ${test.name}`}
                onClick={() => setOpen((v) => !v)}
                onKeyDown={(e) => {
                    if (e.target !== e.currentTarget || (e.key !== 'Enter' && e.key !== ' ')) return;
                    e.preventDefault();
                    setOpen((v) => !v);
                }}
                sx={{
                    display: 'grid',
                    gridTemplateColumns: COLUMNS,
                    gridTemplateAreas: AREAS,
                    alignItems: 'center',
                    columnGap: 1,
                    rowGap: 0.5,
                    py: 0.75,
                    px: 0.5,
                    mx: -0.5,
                    borderRadius: '6px',
                    cursor: 'pointer',
                    '&:hover': { background: COLOR.neutral.bg },
                    '&:focus-visible': { outline: `2px solid ${COLOR.brand.mark}`, outlineOffset: '-2px' },
                }}
            >
                <Box sx={{ gridArea: 'name', minWidth: 0 }}>
                    <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.375, minWidth: 0 }}>
                        <Box
                            component="span"
                            aria-hidden="true"
                            sx={{
                                display: 'inline-flex',
                                transform: open ? 'rotate(90deg)' : 'none',
                                transition: 'transform 120ms ease',
                                color: COLOR.text.secondary
                            }}>
                            <SspartIcon name='chev' size={18} />
                        </Box>
                        <SspartText weight={600} truncate>
                            {test.name}
                        </SspartText>
                    </Box>
                    <Box sx={{ pl: '21px' }}>
                        <SspartText sx={{
                            ...META,
                            mt: 0.125
                        }}>
                            {test.item_template.issue_type === 'sub_task' ? 'Sub-task' : 'Task'}: {test.item_template.title}
                            {test.expectations.outcome_kind ? ` · expects ${test.expectations.outcome_kind}` : ''}
                        </SspartText>
                        {/* A test whose assertions you cannot see is half a test. */}
                        {checks.length > 0 && (
                            <SspartText
                                sx={{
                                    ...META,
                                    mt: 0.125,
                                    display: '-webkit-box',
                                    WebkitLineClamp: open ? 'none' : 2,
                                    WebkitBoxOrient: 'vertical',
                                    overflow: 'hidden'
                                }}
                            >
                                Checks: {checks.join(' · ')}
                            </SspartText>
                        )}
                        {/* Whose fixture this is: it decides whether an upgrade may rewrite it. */}
                        {provenance && (
                            <SspartText
                                variant='caption2'
                                tone='secondary'
                                as='p'
                                sx={{
                                    mt: 0.125
                                }}>
                                {PROVENANCE[provenance] ?? provenance}
                            </SspartText>
                        )}
                    </Box>
                </Box>
                <Box sx={{ gridArea: 'verdict', minWidth: 0, pl: { xs: '21px', md: 0 } }}>
                    {last ? <BatchVerdict batch={last} /> : <SspartText sx={META}>Never run</SspartText>}
                </Box>
                <Box sx={{ gridArea: 'samples', display: { xs: 'none', md: 'block' } }}>
                    {last && <SampleDots batch={last} />}
                </Box>
                <SspartText sx={{
                    ...META,
                    gridArea: 'last',
                    display: { xs: 'none', md: 'block' }
                }}>
                    {last ? relativeTime(last.created_at) : '—'}
                </SspartText>
                <SspartText sx={{
                    ...MONO,
                    gridArea: 'cost',
                    display: { xs: 'none', md: 'block' }
                }}>
                    {last && last.cost_usd > 0 ? formatCostUsd(last.cost_usd) : '—'}
                </SspartText>
                <Box sx={{ gridArea: 'actions', display: 'flex', alignItems: 'center', gap: 0.25, justifySelf: 'end' }}>
                    <SspartButton
                        tone='neutral'
                        variant='outline'
                        size="small"
                        disabled={runTest.isPending}
                        onClick={stop(() => run(1))}
                    >
                        {/* The spend, before the click: surprise cost is what
                            stops people running tests at all (ADR 0023). */}
                        {runTest.isPending
                            ? 'Starting…'
                            : estimate?.estimated_total_usd != null
                              ? `Run · ~${formatCostUsd(estimate.estimated_total_usd)}`
                              : 'Run'}
                    </SspartButton>
                    <SspartIconButton
                        icon='more'
                        label={`More actions for ${test.name}`}
                        ref={menuAnchor}
                        size="small"
                        onClick={stop(() => setMenuOpen(true))} />
                </Box>
            </Box>
            {menuOpen && (
                <TestMenu
                    agentId={agentId}
                    anchorEl={menuAnchor.current}
                    onClose={() => setMenuOpen(false)}
                    onRun={run}
                    items={[
                        {
                            label: open ? 'Hide history' : 'History',
                            divider: true,
                            onClick: () => setOpen((v) => !v),
                        },
                        { label: 'Edit', onClick: () => onEdit(test) },
                        { label: 'Delete', tone: 'error', onClick: () => removeTest.mutate(test.id) },
                    ]}
                />
            )}
            {open && (
                <Box sx={{ pl: '21px', pb: 0.75 }}>
                    <TestHistory testId={test.id} />
                </Box>
            )}
        </Box>
    );
});

function ColumnHeads() {
    const head = {
        fontSize: 11,
        fontWeight: 600,
        color: COLOR.text.secondary
    } as const;
    return (
        <Box
            sx={{
                display: { xs: 'none', md: 'grid' },
                gridTemplateColumns: COLUMNS.md,
                columnGap: 1,
                pb: 0.5,
                borderBottom: `1px solid ${COLOR.border.base}`,
            }}
        >
            <SspartText sx={{
                ...head,
                pl: '21px'
            }}>Test</SspartText>
            <SspartText sx={head}>Verdict</SspartText>
            <SspartText sx={head}>Samples</SspartText>
            <SspartText sx={head}>Last run</SspartText>
            <SspartText sx={head}>Cost</SspartText>
            <Box />
        </Box>
    );
}

/**
 * The tests this agent shipped with (ADR 0023 phase 4). Templates rather than
 * rows: a test needs a project and a repo, and a catalog bundle has neither.
 * Hidden once every one of them has been adopted.
 */
function StarterTests({
    starters,
    existing,
    onAdopt,
}: {
    starters: StarterTest[];
    existing: AgentTest[];
    onAdopt: (t: StarterTest) => void;
}) {
    const taken = new Set(existing.map((t) => t.name));
    const available = starters.filter((t) => !taken.has(t.name));
    if (available.length === 0) return null;

    return (
        <InfoPanel label="Ships with this agent">
            <SspartText sx={{
                ...META,
                mb: 0.5
            }}>Add makes your own copy. Upgrades never change it.</SspartText>
            {available.map((t) => (
                <Box
                    key={t.id}
                    sx={{
                        display: 'flex',
                        gap: 1,
                        alignItems: 'center',
                        py: 0.75,
                        borderTop: `1px solid ${COLOR.border.base}`,
                        '&:first-of-type': { borderTop: 0 },
                    }}
                >
                    <Box sx={{ flex: 1, minWidth: 0 }}>
                        <SspartText weight={600}>{t.name}</SspartText>
                        {/* What it asserts; the rationale is a hover, not an essay. */}
                        <SspartText sx={META} title={t.notes}>
                            {expectationSummary(t.expectations).join(' · ')}
                        </SspartText>
                    </Box>
                    <Box
                        sx={{
                            flexShrink: 0
                        }}>
                        <SspartButton tone='neutral' variant='outline' size="small" onClick={() => onAdopt(t)}>
                            Add
                        </SspartButton>
                    </Box>
                </Box>
            ))}
        </InfoPanel>
    );
}

/**
 * Where this agent's fixtures run. Remembered in `localStorage` because it is a
 * property of how the Owner works, not of the test.
 *
 * ponytail: per-browser. To make a fixture always run somewhere specific, PATCH
 * its `project_id` — the column is still there.
 */
const SUITE_PROJECT_KEY = 'atlas.agent-tests.project';
const SUITE_REPO_KEY = 'atlas.agent-tests.repo';

function remembered(key: string): string {
    try {
        return localStorage.getItem(key) ?? '';
    } catch {
        return '';
    }
}

function remember(key: string, value: string): void {
    try {
        localStorage.setItem(key, value);
    } catch {
        /* a private window is not a reason to break the page */
    }
}

export function TestsTabContent({ agent }: { agent: IAgent }) {
    const { data: tests, isLoading } = useAgentTests(agent.id);
    const { data: starters = [] } = useStarterTests(agent.id);
    const { data: projects } = useProjects();
    const { data: qualification } = useAgentQualification(agent.id);

    const [suiteProject, setSuiteProject] = useState(() => remembered(SUITE_PROJECT_KEY));
    const [suiteRepo, setSuiteRepo] = useState(() => remembered(SUITE_REPO_KEY));
    const { data: suiteRepos } = useProjectRepos(suiteProject);

    /** What the form is doing, or null while it is closed. */
    const [form, setForm] = useState<{ source: TestFormSource; key: number } | null>(null);
    const openForm = useCallback((source: TestFormSource) => setForm({ source, key: Date.now() }), []);
    const onEdit = useCallback((t: AgentTest) => openForm({ kind: 'edit', test: t }), [openForm]);
    const onAdopt = useCallback((t: StarterTest) => openForm({ kind: 'adopt', starter: t }), [openForm]);

    const provenance = useMemo(
        () => new Map((qualification?.[0]?.per_fixture ?? []).map((f) => [f.agent_test_id, f.provenance])),
        [qualification],
    );
    const projectList = useMemo(() => (projects ?? []).map((p) => ({ id: p.id, name: p.name })), [projects]);

    return (
        // No padding of its own: `AgentDetail` already pads the tab column.
        <Box sx={{ display: 'grid', gap: 1.25 }}>
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.75, flexWrap: 'wrap' }}>
                <SspartText variant='caption' tone='secondary'>
                    Tests
                </SspartText>
                <SspartText variant='caption' tone='secondary' as='p'>· {(tests ?? []).length}</SspartText>
                <Box sx={{ ml: 'auto', display: 'flex', alignItems: 'center', gap: 0.75 }}>
                    {/* Where a run makes its throwaway item. Never one of the
                        Owner's projects by default: empty means the Tests sandbox. */}
                    <Box sx={{ minWidth: 180 }}>
                        <SspartSelect
                            label="Run in"
                            value={suiteProject}
                            onChange={(v) => {
                                setSuiteProject(v);
                                setSuiteRepo('');
                                remember(SUITE_PROJECT_KEY, v);
                                remember(SUITE_REPO_KEY, '');
                            }}
                            options={[{
                                value: "",
                                label: SANDBOX_LABEL
                            }, ...projectList.map((p) => (
                                ({
                                    value: p.id,
                                    label: p.name
                                })
                            ))]} />
                    </Box>
                    {(suiteRepos ?? []).length > 1 && (
                        <Box sx={{ minWidth: 140 }}>
                            <SspartSelect
                                label="Repo"
                                value={suiteRepo}
                                onChange={(v) => {
                                    setSuiteRepo(v);
                                    remember(SUITE_REPO_KEY, v);
                                }}
                                options={(suiteRepos ?? []).map((r) => (
                                    ({
                                        value: r.id,
                                        label: r.name
                                    })
                                ))} />
                        </Box>
                    )}
                    <Box
                        sx={{
                            flexShrink: 0
                        }}>
                        <SspartButton onClick={() => (form ? setForm(null) : openForm({ kind: 'new' }))}>
                            {form ? 'Cancel' : 'New test'}
                        </SspartButton>
                    </Box>
                </Box>
            </Box>

            {qualification?.[0] && (
                <Qualification q={qualification[0]} agentId={agent.id} projectId={suiteProject} repoId={suiteRepo} />
            )}

            {form && (
                <TestForm
                    key={form.key}
                    agentId={agent.id}
                    source={form.source}
                    projects={projectList}
                    onDone={() => setForm(null)}
                />
            )}

            {isLoading ? (
                <Box sx={{ display: 'grid', gap: 0.75 }}>
                    <SspartSkeleton variant='rect' height={72} />
                    <SspartSkeleton variant='rect' height={72} />
                </Box>
            ) : (tests ?? []).length === 0 ? (
                // No action button: "New test" is already in the header row, and
                // a second control with the same name makes it ambiguous.
                <EmptyState
                    variant="dashed"
                    icon={
                        <SspartIcon name='flask' size={32} />
                    }
                    title="No tests yet"
                    description="A test runs this agent on a throwaway item and checks the outcome. Run it again after a prompt change to see what broke."
                />
            ) : (
                <Box
                    sx={{
                        background: COLOR.bg.elevated,
                        border: `1px solid ${COLOR.border.base}`,
                        borderRadius: '12px',
                        p: '16px 18px',
                    }}
                >
                    <ColumnHeads />
                    {(tests ?? []).map((t) => (
                        <TestRow
                            key={t.id}
                            test={t}
                            agentId={agent.id}
                            projectId={suiteProject}
                            repoId={suiteRepo}
                            onEdit={onEdit}
                            provenance={provenance.get(t.id)}
                        />
                    ))}
                </Box>
            )}

            {/* Below the list: once every shipped test is adopted this strip
                disappears, and an empty tab leads with its own empty state. */}
            <StarterTests starters={starters} existing={tests ?? []} onAdopt={onAdopt} />
        </Box>
    );
}
