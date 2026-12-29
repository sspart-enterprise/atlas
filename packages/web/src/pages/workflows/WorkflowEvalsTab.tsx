// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { useQuery } from '@tanstack/react-query';
import { Link as RouterLink } from 'react-router-dom';
import Box from '@mui/material/Box';
import { api } from '../../api/api.js';
import { useAgentTestBatches, useRunAgentTest } from '../../hooks/useAgentTests.js';
import { useToast } from '../../hooks/useToast.js';

import type { AgentTest, AgentTestBatch, ParkedFixture } from '../../api/types.js';
import { COLOR } from '../../theme/colors.js';
import { formatCostUsd } from '../../utils/formatCost.js';
import { relativeTime } from '../../utils/time.js';
import { SspartButton } from '@sspart/ui/button';
import { SspartSpinner, SspartAlert } from '@sspart/ui/feedback';
import { SspartText } from '@sspart/ui/layout';

// Workflow evals (ADR 0023 phase 3, ATL-173).
//
// `evals/` measures the whole delivery chain and every part of it is a CLI: a
// manifest path printed to a terminal, a markdown scorecard in a gitignored
// directory, and comparing two runs means opening two files side by side.
//
// The same fixture primitive as an agent test, pointed at a workflow instead of
// one agent — so the expectations, the verdict, the batching and the sampling
// are all the ones already there.
//
// **The parked inbox is not a nicety.** ATL-173: every fixture parks once at PO
// Writer's brainstorm by design, that is ~12 substantive answers across a set,
// and it is the slowest part of the whole exercise — the Owner is the
// bottleneck, not the agents. If those parks are not something to answer in the
// UI, a set run from the UI is worse than the CLI, not better. It also shows
// every park reason together, because two fixtures once escalated on the same
// defect and the two rulings would have contradicted each other: each run only
// ever sees its own branch.

function verdictOf(batch: AgentTestBatch | undefined): { label: string; color: string } {
    if (!batch) return { label: 'never run', color: COLOR.text.secondary };
    if (batch.running > 0) return { label: 'running…', color: COLOR.text.secondary };
    const judged = batch.n_runs - batch.errored;
    if (judged === 0) return { label: 'could not run', color: COLOR.warning.fg };
    if (batch.flaky) return { label: `${batch.passed}/${judged} passed · flaky`, color: COLOR.warning.fg };
    return batch.passed === judged
        ? { label: judged > 1 ? `${judged}/${judged} passed` : 'passed', color: COLOR.brand.fg }
        : { label: 'failed', color: COLOR.error.fg };
}

function ParkedInbox({ parked, workflowId }: { parked: ParkedFixture[]; workflowId: string }) {
    if (parked.length === 0) return null;
    return (
        <Box sx={{ mb: 1.25 }}><SspartAlert tone="warning" title={`${parked.length} ${parked.length === 1 ? 'fixture is' : 'fixtures are'} waiting on you`}>
                    <SspartText
                        variant='caption'
                        as='p'
                        sx={{
                            mb: 0.75,
                            color: 'inherit'
                        }}>
                        Every fixture parks once by design. Across a set this is the slowest part of the exercise — and the
                        answers are visible to each other here, so two of them cannot contradict.
                    </SspartText>
                    <Box sx={{ display: 'grid', gap: 0.5 }}>
                        {parked.map((p) => (
                            <Box key={p.run_id} sx={{ display: 'flex', gap: 0.75, alignItems: 'baseline', flexWrap: 'wrap' }}>
                                <SspartText
                                    variant='body3'
                                    weight={600}
                                    sx={{
                                        minWidth: 180,
                                        color: 'inherit'
                                    }}>{p.test_name}</SspartText>
                                {p.parked_node_id && (
                                    <SspartText variant='caption2' tone='secondary' mono as='p'>
                                        {p.parked_node_id}
                                    </SspartText>
                                )}
                                <SspartText
                                    variant='caption'
                                    as='p'
                                    sx={{
                                        flex: 1,
                                        minWidth: 200,
                                        color: 'inherit'
                                    }}>
                                    {p.park_reason ?? 'No reason recorded.'}
                                </SspartText>
                                <SspartButton
                                    tone='neutral'
                                    variant='ghost'
                                    size="small"
                                    component={RouterLink}
                                    to={`/workflows/${workflowId}/runs/${p.workflow_run_id}`}>
                                    Answer
                                </SspartButton>
                            </Box>
                        ))}
                    </Box>
                </SspartAlert></Box>
    );
}

function FixtureRow({ fixture }: { fixture: AgentTest }) {
    const { data: batches } = useAgentTestBatches(fixture.id);
    const run = useRunAgentTest();
    const toast = useToast();
    const last = batches?.[0];
    const v = verdictOf(last);

    return (
        <Box sx={{ border: `1px solid ${COLOR.border.base}`, borderRadius: 1, p: 1, mb: 0.75 }}>
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.75, flexWrap: 'wrap' }}>
                <SspartText
                    weight={600}
                    sx={{
                        flex: 1
                    }}>{fixture.name}</SspartText>
                <SspartText
                    variant='caption'
                    weight={700}
                    as='p'
                    sx={{
                        color: v.color
                    }}>{v.label}</SspartText>
                {last && last.cost_usd > 0 && (
                    <SspartText variant='caption' tone='secondary' as='p'>
                        {formatCostUsd(last.cost_usd)} · {relativeTime(last.created_at)}
                    </SspartText>
                )}
                <SspartButton
                    tone='neutral'
                    variant='outline'
                    size="small"
                    disabled={run.isPending}
                    onClick={() =>
                        run.mutate(
                            { testId: fixture.id },
                            {
                                onSuccess: () => toast.show({ message: 'Eval started' }),
                                onError: (e) => toast.show({ tone: 'error', message: (e as Error).message }),
                            },
                        )
                    }>
                    Run
                </SspartButton>
            </Box>
            <SspartText
                variant='caption'
                tone='secondary'
                as='p'
                sx={{
                    mt: 0.25
                }}>
                {fixture.item_template.title}
                {fixture.suite ? ` · in "${fixture.suite}"` : ''}
            </SspartText>
            {last?.failure_histogram.map((f) => (
                <SspartText
                    key={f.failure}
                    variant='caption'
                    tone='error'
                    as='p'
                    sx={{
                        pl: 0.25,
                        mt: 0.25
                    }}>
                    • {last.n_runs > 1 ? `${f.count} of ${last.n_runs} runs: ` : ''}
                    {f.failure}
                </SspartText>
            ))}
        </Box>
    );
}

export function WorkflowEvalsTab({ workflowId }: { workflowId: string }) {
    const { data: fixtures, isLoading } = useQuery({
        queryKey: ['workflow-evals', workflowId],
        queryFn: () => api.agentTests.forWorkflow(workflowId),
        enabled: Boolean(workflowId),
    });
    const { data: parked = [] } = useQuery({
        queryKey: ['workflow-evals-parked', workflowId],
        queryFn: () => api.agentTests.parked(workflowId),
        enabled: Boolean(workflowId),
        // A run parks mid-flight, so the inbox has to find out without a reload.
        refetchInterval: 15_000,
    });

    if (isLoading) return <SspartSpinner size='small' inline />;

    return (
        <Box>
            <ParkedInbox parked={parked} workflowId={workflowId} />
            <SspartText
                variant='body3'
                tone='secondary'
                sx={{
                    mb: 1
                }}>
                A fixture is an input item, a repo and what should happen. Run one through this whole workflow and it
                is measured end to end — the same primitive the Tests tab runs through a single agent.
            </SspartText>
            {(fixtures ?? []).length === 0 ? (
                <SspartText variant='body3' tone='secondary'>
                    No fixtures point at this workflow yet. One run of a delivery chain is dollars and tens of
                    minutes, so they are written deliberately — through the API or MCP, or seeded from the golden set.
                </SspartText>
            ) : (
                (fixtures ?? []).map((f) => <FixtureRow key={f.id} fixture={f} />)
            )}
        </Box>
    );
}
