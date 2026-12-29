// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { describe, expect, it } from 'vitest';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders } from '../../test-utils/renderWithProviders.js';
import { TerminalSessionsCard } from './_TerminalSessionsCard.js';

const emptySummary = {
    total_cost_usd: 0,
    input_tokens: 0,
    output_tokens: 0,
    cache_read_tokens: 0,
    session_count: 0,
};

const populatedSummary = {
    total_cost_usd: 0.42,
    input_tokens: 12_000,
    output_tokens: 800,
    cache_read_tokens: 4_500,
    session_count: 3,
};

const byCli = [
    {
        cli: 'claude' as const,
        total_cost_usd: 0.3,
        session_count: 2,
        input_tokens: 9_000,
        output_tokens: 600,
    },
    {
        cli: 'copilot' as const,
        total_cost_usd: 0.12,
        session_count: 1,
        input_tokens: 3_000,
        output_tokens: 200,
    },
];

const topSessions = [
    {
        session_id: 'sess-aaa',
        project_name: 'Atlas',
        title: 'Refactor cache layer',
        cli: 'claude' as const,
        total_cost_usd: 0.2,
        input_tokens: 6_000,
        output_tokens: 400,
        cache_read_tokens: 3_000,
        closed_at: '2026-06-30T10:00:00.000Z',
        subagents: [],
    },
    {
        session_id: 'sess-bbb',
        project_name: 'Atlas',
        title: 'Fix flaky test',
        cli: 'copilot' as const,
        total_cost_usd: 0.12,
        input_tokens: 3_000,
        output_tokens: 200,
        cache_read_tokens: 0,
        closed_at: '2026-06-30T11:00:00.000Z',
        subagents: [],
    },
];

describe('TerminalSessionsCard', () => {
    it('renders the empty state when session_count is zero (TSC-EMPTY)', () => {
        renderWithProviders(
            <TerminalSessionsCard
                summary={emptySummary}
                byCli={[]}
                topSessions={[]}
                monthLabel="June"
            />
        );
        // Empty-state copy explicitly mentions /terminal and the month.
        expect(screen.getByText(/No terminal session has closed here yet/i)).toBeInTheDocument();
        expect(screen.getByText(/— no terminal sessions for June —/i)).toBeInTheDocument();
        // None of the metric tiles render in the empty state.
        expect(screen.queryByText(/Sessions closed/i)).not.toBeInTheDocument();
        expect(screen.queryByText(/Avg per session/i)).not.toBeInTheDocument();
    });

    it('renders metric tiles, CLI breakdown, and top sessions when populated (TSC-FULL)', () => {
        renderWithProviders(
            <TerminalSessionsCard
                summary={populatedSummary}
                byCli={byCli}
                topSessions={topSessions}
                monthLabel="June"
            />
        );
        // Eyebrow + title for the populated state.
        expect(screen.getByText(/Hands-on runs/i)).toBeInTheDocument();
        expect(screen.getByText(/Hands-on runs/i)).toBeInTheDocument();
        // Three metric tile labels.
        expect(screen.getByText(/Sessions closed/i)).toBeInTheDocument();
        expect(screen.getByText(/Total spend/i)).toBeInTheDocument();
        expect(screen.getByText(/Avg per session/i)).toBeInTheDocument();
        // Total spend value rendered via formatCostUsd.
        expect(screen.getByText('$0.42')).toBeInTheDocument();
        // Per-CLI breakdown surfaces both CLI labels. "Claude" appears at
        // least twice — once in the CLI-split bar and again as a chip on
        // the Claude top-session row — so use getAllByText.
        expect(screen.getAllByText('Claude').length).toBeGreaterThan(0);
        expect(screen.getAllByText('Copilot').length).toBeGreaterThan(0);
        // Top sessions table surfaces the session titles.
        expect(screen.getByText('Refactor cache layer')).toBeInTheDocument();
        expect(screen.getByText('Fix flaky test')).toBeInTheDocument();
    });

    it('links each top-session row to /terminal/<id>/history (TSC-LINKS)', () => {
        renderWithProviders(
            <TerminalSessionsCard
                summary={populatedSummary}
                byCli={byCli}
                topSessions={topSessions}
                monthLabel="June"
            />
        );
        // Every visible top-session row is an <a> linking to /terminal/<id>/history.
        const aaa = screen.getByText('Refactor cache layer').closest('a');
        const bbb = screen.getByText('Fix flaky test').closest('a');
        expect(aaa).toHaveAttribute('href', '/terminal/sess-aaa/history');
        expect(bbb).toHaveAttribute('href', '/terminal/sess-bbb/history');
    });

    it('caps the top-sessions list at 5 rows even when more are passed (TSC-CAP-5)', () => {
        // Synthesize 8 top sessions so the .slice(0, 5) branch fires.
        const many = Array.from({ length: 8 }, (_, i) => ({
            session_id: `sess-${i}`,
            project_name: 'Atlas',
            title: `Session #${i}`,
            cli: 'claude' as const,
            total_cost_usd: 0.5 - i * 0.05,
            input_tokens: 1_000,
            output_tokens: 100,
            cache_read_tokens: 0,
            closed_at: '2026-06-29T10:00:00.000Z',
            subagents: [],
        }));
        renderWithProviders(
            <TerminalSessionsCard
                summary={{ ...populatedSummary, session_count: 8 }}
                byCli={byCli}
                topSessions={many}
                monthLabel="June"
            />
        );
        // First 5 rendered; rows 6-8 (titles #5, #6, #7) suppressed.
        expect(screen.getByText('Session #0')).toBeInTheDocument();
        expect(screen.getByText('Session #4')).toBeInTheDocument();
        expect(screen.queryByText('Session #5')).not.toBeInTheDocument();
        expect(screen.queryByText('Session #7')).not.toBeInTheDocument();
    });

    it('shows percentage labels per CLI when totalCliCost > 0 (TSC-CLI-PCT)', () => {
        renderWithProviders(
            <TerminalSessionsCard
                summary={populatedSummary}
                byCli={byCli}
                topSessions={topSessions}
                monthLabel="June"
            />
        );
        // Per-CLI percentages: claude = 0.30 / 0.42 ≈ 71.4%, copilot = 0.12 / 0.42 ≈ 28.6%.
        // Assert presence via partial regex so toFixed rounding doesn't break the test.
        expect(screen.getByText(/71\.4%/)).toBeInTheDocument();
        expect(screen.getByText(/28\.6%/)).toBeInTheDocument();
    });

    it('says how long ago each session closed, and — for a missing or bad time (TSC-AGO)', () => {
        const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
        const row = (id: string, closed_at: string) => ({ ...topSessions[0]!, session_id: id, title: id, closed_at });
        const { unmount } = renderWithProviders(
            <TerminalSessionsCard
                summary={populatedSummary}
                byCli={byCli}
                topSessions={[
                    row('mins', ago(5 * 60_000)),
                    row('hours', ago(3 * 3_600_000)),
                    row('days', ago(5 * 86_400_000)),
                    row('empty', ''),
                    row('bad', 'not a date'),
                ]}
                monthLabel="June"
            />
        );
        expect(screen.getByText(/5m ago/)).toBeInTheDocument();
        expect(screen.getByText(/3h ago/)).toBeInTheDocument();
        expect(screen.getByText(/5d ago/)).toBeInTheDocument();
        expect(screen.getAllByText(/Atlas · — ·/)).toHaveLength(2);
        unmount();
        renderWithProviders(
            <TerminalSessionsCard
                summary={populatedSummary}
                byCli={byCli}
                topSessions={[row('old', '2026-01-15T12:00:00.000Z')]}
                monthLabel="June"
            />
        );
        expect(screen.getByText(/Atlas · Jan 15 ·|Atlas · 15 Jan ·/)).toBeInTheDocument();
    });

    it('expands and collapses a standalone Copilot session with one unpriced subagent (TSC-SUBAGENT)', async () => {
        const user = userEvent.setup();
        renderWithProviders(
            <TerminalSessionsCard
                summary={populatedSummary}
                byCli={byCli}
                topSessions={[
                    {
                        ...topSessions[1]!,
                        project_name: null,
                        subagents: [
                            {
                                subagent_key: 'sa-1',
                                source: 'copilot_list',
                                agent_type: null,
                                description: null,
                                spawn_depth: null,
                                input_tokens: null,
                                output_tokens: null,
                                cache_read_tokens: null,
                                cache_creation_tokens: null,
                                cost_usd: null,
                                is_estimate: false,
                            },
                        ],
                    },
                ]}
                monthLabel="June"
            />
        );
        expect(screen.getByText(/Standalone ·.* · 1 subagent$/)).toBeInTheDocument();
        await user.click(screen.getByRole('button', { name: 'Expand subagents' }));
        // No agent type: the key names it; no cost: a dash; Copilot lists only.
        expect(screen.getByText('sa-1')).toBeInTheDocument();
        expect(screen.getByText('—')).toBeInTheDocument();
        expect(screen.getByText(/does not record per-subagent token\/cost/)).toBeInTheDocument();
        await user.click(screen.getByRole('button', { name: 'Collapse subagents' }));
        expect(screen.queryByText('sa-1')).not.toBeInTheDocument();
    });

    // W10 Task 12: Gemini is its own segment, and like Codex/Copilot lists subagents without cost.
    it('labels a Gemini segment and lists its subagents without per-subagent cost (TSC-GEMINI)', async () => {
        const user = userEvent.setup();
        renderWithProviders(
            <TerminalSessionsCard
                summary={populatedSummary}
                byCli={[
                    byCli[0]!,
                    { cli: 'gemini' as const, total_cost_usd: 0.12, session_count: 1, input_tokens: 3_000, output_tokens: 200 },
                ]}
                topSessions={[
                    {
                        ...topSessions[1]!,
                        cli: 'gemini' as const,
                        subagents: [
                            {
                                subagent_key: 'gem-sa',
                                source: 'copilot_list',
                                agent_type: null,
                                description: null,
                                spawn_depth: null,
                                input_tokens: null,
                                output_tokens: null,
                                cache_read_tokens: null,
                                cache_creation_tokens: null,
                                cost_usd: null,
                                is_estimate: false,
                            },
                        ],
                    },
                ]}
                monthLabel="June"
            />
        );
        expect(screen.getAllByText('Gemini').length).toBeGreaterThan(0);
        expect(screen.getByText(/1 gemini/)).toBeInTheDocument();
        await user.click(screen.getByRole('button', { name: 'Expand subagents' }));
        expect(screen.getByText('Gemini does not record per-subagent token/cost — list only.')).toBeInTheDocument();
    });

    // W10 Task 14e (ADR 0048): OpenCode is its own segment and lists subagents without cost.
    it('labels an OpenCode segment and lists its subagents without per-subagent cost (TSC-OPENCODE)', async () => {
        const user = userEvent.setup();
        renderWithProviders(
            <TerminalSessionsCard
                summary={populatedSummary}
                byCli={[byCli[0]!, { cli: 'opencode' as const, total_cost_usd: 0, session_count: 1, input_tokens: 3_000, output_tokens: 200 }]}
                topSessions={[
                    {
                        ...topSessions[1]!,
                        cli: 'opencode' as const,
                        subagents: [
                            {
                                subagent_key: 'oc-sa',
                                source: 'copilot_list',
                                agent_type: null,
                                description: null,
                                spawn_depth: null,
                                input_tokens: null,
                                output_tokens: null,
                                cache_read_tokens: null,
                                cache_creation_tokens: null,
                                cost_usd: null,
                                is_estimate: false,
                            },
                        ],
                    },
                ]}
                monthLabel="June"
            />
        );
        expect(screen.getAllByText('OpenCode').length).toBeGreaterThan(0);
        expect(screen.getByText(/1 opencode/)).toBeInTheDocument();
        await user.click(screen.getByRole('button', { name: 'Expand subagents' }));
        expect(screen.getByText('OpenCode does not record per-subagent token/cost — list only.')).toBeInTheDocument();
    });

    it('names an untitled session by its id and lists priced Claude subagents (TSC-SUBAGENTS-CLAUDE)', async () => {
        const user = userEvent.setup();
        const sub = {
            source: 'claude_jsonl' as const,
            spawn_depth: 1,
            cache_creation_tokens: 0,
        };
        renderWithProviders(
            <TerminalSessionsCard
                summary={populatedSummary}
                byCli={byCli}
                topSessions={[
                    {
                        ...topSessions[0]!,
                        session_id: 'abcdef1234567890',
                        title: '',
                        subagents: [
                            {
                                ...sub,
                                subagent_key: 'k1',
                                agent_type: 'Explore',
                                description: 'Find the cache code',
                                input_tokens: 1_000,
                                output_tokens: 200,
                                cache_read_tokens: 300,
                                cost_usd: 0.05,
                                is_estimate: true,
                            },
                            {
                                ...sub,
                                subagent_key: 'k2',
                                agent_type: 'Plan',
                                description: null,
                                input_tokens: 0,
                                output_tokens: 0,
                                cache_read_tokens: 0,
                                cost_usd: 0,
                                is_estimate: false,
                            },
                        ],
                    },
                ]}
                monthLabel="June"
            />
        );
        expect(screen.getByText('Session abcdef12')).toBeInTheDocument();
        expect(screen.getByText(/ · 2 subagents$/)).toBeInTheDocument();
        await user.click(screen.getByRole('button', { name: 'Expand subagents' }));
        expect(screen.getByText('Explore')).toHaveTextContent('Explore~ estimate');
        expect(screen.getByText('Find the cache code')).toBeInTheDocument();
        expect(screen.getByText('$0.05')).toHaveTextContent('$0.05' + '1.5K tok');
        // Nothing counted: a zero cost and no token tally.
        expect(screen.getByText('$0.00')).not.toHaveTextContent('tok');
        expect(screen.queryByText(/does not record per-subagent/)).not.toBeInTheDocument();
    });

    it('reads empty when there is no CLI breakdown, no cost and no top sessions (TSC-EMPTY-PARTS)', () => {
        const { unmount } = renderWithProviders(
            <TerminalSessionsCard summary={populatedSummary} byCli={[]} topSessions={[]} monthLabel="June" />
        );
        expect(screen.getByText('no CLI breakdown')).toBeInTheDocument();
        expect(screen.getByText('no sessions yet')).toBeInTheDocument();
        unmount();
        renderWithProviders(
            <TerminalSessionsCard
                summary={populatedSummary}
                byCli={byCli.map((r) => ({ ...r, total_cost_usd: 0 }))}
                topSessions={[]}
                monthLabel="June"
            />
        );
        expect(screen.getAllByText(/0\.0%/)).toHaveLength(2);
    });
});

