// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { describe, expect, it } from 'vitest';
import { screen, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { server } from '../../test-setup.js';
import { renderWithProviders } from '../../test-utils/renderWithProviders.js';
import { spendFixture } from '../../test-utils/analyticsFixtures.js';
import { SpendTab } from './SpendTab.js';

const BASE = 'http://localhost:3000/api';

function serve(body: Parameters<typeof HttpResponse.json>[0]) {
    server.use(http.get(`${BASE}/analytics`, () => HttpResponse.json(body)));
}

describe('SpendTab', () => {
    it('says why when spend fails to load', async () => {
        server.use(http.get(`${BASE}/analytics`, () => HttpResponse.json({ error: 'boom' }, { status: 500 })));
        renderWithProviders(<SpendTab window="month" />);
        expect(await screen.findByRole('alert')).toHaveTextContent(/Could not load spend/);
    });

    it('buckets by week over 90 days and names an unknown model', async () => {
        const s = spendFixture({ shipped_tasks: 1 });
        serve({
            ...s,
            cost_efficiency: {
                by_workflow: s.cost_efficiency.by_workflow,
                by_model: [{ model: null, cli: null, runs: 1, cost_usd: 2, prs: 1, shipped_tasks: 1, per_pr_usd: 2, per_task_usd: 2 }],
            },
            topRuns: [
                {
                    run_id: 'r1',
                    agent_id: 'agent-coder',
                    agent_name: 'Coder',
                    issue_id: 'ATL-7',
                    issue_type: 'task',
                    total_cost_usd: 1.25,
                    input_tokens: 10,
                    output_tokens: 5,
                    cache_read_tokens: 0,
                    created_at: '2026-10-02T00:00:00.000Z',
                },
            ],
        });
        renderWithProviders(<SpendTab window="90d" />);
        expect(await screen.findByRole('heading', { name: 'Spend per week' })).toBeInTheDocument();
        expect(screen.getByRole('heading', { name: 'Tokens per week' })).toBeInTheDocument();
        expect(screen.getByText('1 Task shipped')).toBeInTheDocument();
        const byModel = screen.getByRole('table', { name: 'Cost per PR and Task by model' });
        expect(within(byModel).getByText('Unknown model')).toBeInTheDocument();
        expect(await screen.findByText(/· ATL-7$/)).toBeInTheDocument();
    });

    it('reads empty for a window with no spend', async () => {
        const s = spendFixture();
        const { shipped_tasks: _sh, cache_savings_usd: _cs, cache_savings_unpriced_tokens: _cu, ...rest } = s;
        serve({
            ...rest,
            summary: { total_cost_usd: 0, input_tokens: 0, output_tokens: 0, cache_read_tokens: 0, cache_creation_tokens: 0, run_count: 0 },
            terminalSummary: { total_cost_usd: 0, input_tokens: 0, output_tokens: 0, cache_read_tokens: 0, cache_creation_tokens: 0, session_count: 0 },
            daily: [],
            byModel: [],
        });
        renderWithProviders(<SpendTab window="month" />);
        expect(await screen.findByText('0 Tasks shipped')).toBeInTheDocument();
        expect(screen.getByText('0 cached tokens')).toBeInTheDocument();
        // Spend by source, cost by model and spend per day all say so.
        expect(screen.getAllByText('No spend in this window')).toHaveLength(3);
        expect(screen.getByText('No tokens in this window')).toBeInTheDocument();
    });

    it('still charts a response from an API that sends no terminal fields', async () => {
        const s = spendFixture();
        const { terminalSummary: _t, terminalByProject: _p, terminalByCli: _c, topTerminalSessions: _s, byModel: _m, ...rest } = s;
        serve({
            ...rest,
            daily: s.daily.map(({ date, total_cost_usd, input_tokens, output_tokens, cache_read_tokens, run_count }) => ({
                date,
                total_cost_usd,
                input_tokens,
                output_tokens,
                cache_read_tokens,
                run_count,
            })),
            monthly: [{ month: '2026', total_cost_usd: 20, input_tokens: 0, output_tokens: 0, cache_read_tokens: 0, run_count: 12 }],
            // More buckets than savings points: the extra bucket reads as $0.
            buckets: [...s.buckets, '2026-10-04'],
        });
        renderWithProviders(<SpendTab window="month" />);
        expect(await screen.findByRole('heading', { name: 'Spend per day' })).toBeInTheDocument();
        // Agent runs alone still make the window's spend, so the charts are not empty.
        expect(screen.queryByText('No tokens in this window')).not.toBeInTheDocument();
        expect(screen.getByRole('list', { name: 'Spend by source' })).toHaveTextContent(/0 sessions · 0%/);
    });
});
