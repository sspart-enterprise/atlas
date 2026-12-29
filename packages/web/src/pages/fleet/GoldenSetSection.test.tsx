// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { describe, expect, it } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';

import { server } from '../../test-setup.js';
import { renderWithProviders } from '../../test-utils/renderWithProviders.js';
import { GoldenSetSection } from './GoldenSetSection.js';
import type { EvalScorecard, EvalScorecardSummary, EvalTotals } from '../../api/types.js';

const BASE = 'http://localhost:3000/api';

const totals = (over: Partial<EvalTotals> = {}): EvalTotals => ({
    runs: 2, dispatches: 9, cost_usd: 10, wall_clock_s: 600, gate_results: 4, gate_failures: 1, gate_skipped: 1,
    fixtures_checked: 2, fixtures_failed: 1, runs_with_pr: 1, ...over,
});
const v5: EvalScorecardSummary = { id: 'id-v5', label: 'v5', generated_at: '2026-11-01T10:00:00Z', atlas_version: '1.4.0', source: 'score', totals: totals() };
const imported: EvalScorecardSummary = {
    id: 'id-old', label: 'baseline-pre-v1', generated_at: '2026-06-01T10:00:00Z', atlas_version: null, source: 'import',
    totals: totals({ fixtures_checked: null, fixtures_failed: null, runs_with_pr: 0, gate_results: 0, gate_failures: 0, gate_skipped: null }),
};
const agentRow = { steps: 2, dispatches: 3, loops: 1, escalations: 0, gate_catch: 1, cost_usd: 4, input_tokens: 100, cache_read_tokens: 300 };
const full: EvalScorecard = {
    ...v5,
    agents: [{ agent_id: 'agent-zed', ...agentRow }, { agent_id: 'agent-coder', ...agentRow }],
    runs: [
        { id: 'run-aaaaaaaa', item_id: null, status: 'completed', fixture: { fixture_id: 'fx-a', passed: false, failures: ['requires_pr: expected a pull request, none was opened'] }, dispatches: 4, cost_usd: 5, wall_clock_s: 300, loop_count: 0, pr_urls: [], gates: [{ script_id: 'lint', verdict: 'fail' }] },
        { id: 'run-bbbbbbbb', item_id: null, status: 'failed', fixture: null, dispatches: 5, cost_usd: 5, wall_clock_s: 300, loop_count: 0, pr_urls: [], gates: [] },
    ],
    versions: { 'agent-coder': { catalog_version: 3, catalog_hash: null, prompt_versions: [2], models: ['opus'], efforts: ['high'] } },
};

function mount(list: EvalScorecardSummary[] | 403) {
    let opened: string[] = [];
    server.use(
        http.get(`${BASE}/evals/scorecards`, () => (list === 403 ? HttpResponse.json({ error: 'Forbidden' }, { status: 403 }) : HttpResponse.json(list))),
        http.get(`${BASE}/evals/scorecards/:id`, ({ params }) => {
            opened.push(String(params['id']));
            return HttpResponse.json(full);
        }),
    );
    const r = renderWithProviders(<GoldenSetSection />);
    return { ...r, opened: () => opened };
}

describe('GoldenSetSection', () => {
    it('a) renders nothing when there are no scorecards, and nothing on a 403', async () => {
        const a = mount([]);
        await new Promise((r) => setTimeout(r, 50));
        expect(a.container).toBeEmptyDOMElement();
        a.unmount();
        const b = mount(403);
        await new Promise((r) => setTimeout(r, 50));
        expect(b.container).toBeEmptyDOMElement();
        expect(screen.queryByRole('alert')).toBeNull();
    });

    it('b) shows the honesty line with the fixture count from data and one row per scorecard', async () => {
        mount([v5, imported]);
        expect(await screen.findByText(/They are not a public benchmark\./)).toBeVisible();
        expect(screen.getByText(/2 fixture Tasks run through the delivery workflow/)).toBeVisible();
        const row = screen.getByRole('button', { name: 'v5' }).closest('tr') as HTMLElement;
        expect(within(row).getByText('1 of 2 met')).toBeVisible();
        expect(within(row).getByText('1 red of 4 · 1 skipped')).toBeVisible();
        expect(within(row).getByText('1.4.0')).toBeVisible();
    });

    it('b2) the honesty line counts the largest set scored, not the newest slice', async () => {
        const slice = { ...v5, id: 'id-slice', label: 'slice', generated_at: '2026-11-05T10:00:00Z', totals: totals({ fixtures_checked: 1, fixtures_failed: 0 }) };
        mount([slice, v5]);
        expect(await screen.findByText(/2 fixture Tasks run through the delivery workflow/)).toBeVisible();
    });

    it('c) an import with missing totals and no PR shows dashes, never zero or NaN', async () => {
        const { container } = mount([imported]);
        const row = (await screen.findByRole('button', { name: 'baseline-pre-v1' })).closest('tr') as HTMLElement;
        expect(within(row).getByText('imported')).toBeVisible();
        expect(within(row).getAllByText('—')).toHaveLength(4);
        expect(container.textContent).not.toMatch(/NaN|Infinity|0 of 0/);
    });

    it('d) opening a row fetches that scorecard once and shows fixtures and agents', async () => {
        const { opened } = mount([v5]);
        const btn = await screen.findByRole('button', { name: 'v5' });
        await userEvent.click(btn);
        const fixtures = await screen.findByRole('table', { name: 'Fixtures' });
        expect(within(fixtures).getByText('Not met: requires_pr: expected a pull request, none was opened')).toBeVisible();
        const noFixture = within(fixtures).getByText('run-bbbb');
        expect(within(noFixture.closest('tr') as HTMLElement).getAllByText('—').length).toBeGreaterThan(0);
        const agents = screen.getByRole('table', { name: 'Agents measured' });
        const rows = within(agents).getAllByRole('row').slice(1);
        expect(rows[0]).toHaveTextContent('agent-coder');
        expect(rows[0]).toHaveTextContent('opus · high · prompt v2');
        expect(rows[0]).toHaveTextContent('75%');
        expect(rows[0]).toHaveTextContent('v3');
        // deleted agent: id kept, catalog dash
        expect(rows[1]).toHaveTextContent('agent-zed');
        expect(rows[1]).toHaveTextContent('—');
        await userEvent.click(btn);
        await waitFor(() => expect(screen.queryByRole('table', { name: 'Fixtures' })).toBeNull());
        expect(opened()).toEqual(['id-v5']);
    });

    it('e) there is no pass-rate column', async () => {
        mount([v5]);
        await screen.findByRole('button', { name: 'v5' });
        expect(screen.queryByText(/pass@1|first attempt|pass rate/i)).toBeNull();
    });
});
