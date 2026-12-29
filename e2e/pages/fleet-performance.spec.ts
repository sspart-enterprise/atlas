// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { test, expect } from '@playwright/test';
import { goto } from '../helpers/nav.js';
import { sql } from '../helpers/db.js';

// /agents/performance: the Golden set section reads a stored scorecard.

const LABEL = 'e2e-golden-set';
const totals = { runs: 1, dispatches: 3, cost_usd: 4, wall_clock_s: 60, gate_results: 0, gate_failures: 0, gate_skipped: 0, fixtures_checked: 1, fixtures_failed: 0, runs_with_pr: 1 };
const agents = [{ agent_id: 'agent-coder', steps: 1, dispatches: 3, pass_at_1: 1, loops: 0, escalations: 0, gate_catch: 0, cost_usd: 4, input_tokens: 10, output_tokens: 5, cache_read_tokens: 10, cache_creation_tokens: 0 }];
const runs = [{ id: 'run-e2e', item_id: null, status: 'completed', fixture: { fixture_id: 'fx-e2e', passed: true, failures: [] }, dispatches: 3, cost_usd: 4, wall_clock_s: 60, loop_count: 0, pr_urls: ['https://example.test/pr/1'], gates: [] }];
const j = (v: unknown) => `'${JSON.stringify(v).replace(/'/g, "''")}'::jsonb`;

test.describe('Fleet performance: Golden set', () => {
    test.beforeAll(() => {
        sql(`DELETE FROM eval_scorecards WHERE label = '${LABEL}'`);
        sql(`INSERT INTO eval_scorecards (label, generated_at, atlas_version, source, scope, totals, agents, runs, versions)
             VALUES ('${LABEL}', now(), '9.9.9', 'score', '{}'::jsonb, ${j(totals)}, ${j(agents)}, ${j(runs)}, '{}'::jsonb)`);
    });
    test.afterAll(() => {
        sql(`DELETE FROM eval_scorecards WHERE label = '${LABEL}'`);
    });

    test('shows the section, the honesty line and opens a scorecard', async ({ page }) => {
        await goto(page, '/agents/performance');
        await expect(page.getByRole('heading', { name: 'Golden set' })).toBeVisible();
        await expect(page.getByText(/They are not a public benchmark\./)).toBeVisible();
        const table = page.getByRole('table', { name: 'Golden-set scorecards' });
        await expect(table.getByRole('row', { name: new RegExp(LABEL) })).toBeVisible();
        await table.getByRole('button', { name: LABEL }).click();
        await expect(page.getByRole('table', { name: 'Agents measured' })).toContainText('agent-coder');
    });
});
