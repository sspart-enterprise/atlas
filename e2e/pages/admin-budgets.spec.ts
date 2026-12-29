// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { test, expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { goto, rowMenu } from '../helpers/nav.js';
import { API, chainGraph, createTask, createWorkflow } from '../helpers/api.js';

// Admin → Budgets against the real API: an org budget below this month's
// spend holds new work, and removing it lets work start again.

const ROOT = fileURLToPath(new URL('../..', import.meta.url));

function analyticsSeed(clean = false): void {
    execFileSync('pnpm', ['exec', 'tsx', 'e2e/fixtures/analytics-seed.ts', ...(clean ? ['--clean'] : [])], {
        cwd: ROOT,
        env: { ...process.env, DATABASE_URL: 'postgres://atlas:atlas@localhost:5500/atlas_e2e' },
        stdio: 'pipe',
        shell: process.platform === 'win32',
    });
}

test.describe('Admin → Budgets', () => {
    const name = `E2E budget workflow ${Date.now()}`;
    let workflowId = '';
    let taskId = '';

    test.beforeAll(() => analyticsSeed());
    test.afterAll(async ({ request }) => {
        await request.put(`${API}/api/budgets`, { data: { scope: 'org', scope_id: null, monthly_usd: null } });
        if (taskId) await request.delete(`${API}/api/tasks/${taskId}`);
        if (workflowId) await request.delete(`${API}/api/workflows/${workflowId}`);
        analyticsSeed(true);
    });

    test('an org budget below this month’s spend holds new work until it is removed', async ({ page, request }) => {
        test.setTimeout(90_000);
        workflowId = (await createWorkflow(request, name, chainGraph({ type: 'agent', agent_id: 'agent-po-writer' }))).id;
        taskId = (await createTask(request, 'E2E budget task')).id;
        expect((await request.patch(`${API}/api/tasks/${taskId}/status`, { data: { status: 'ready' } })).status()).toBeLessThan(300);
        expect((await request.put(`${API}/api/items/${taskId}/workflow`, { data: { workflow_id: workflowId } })).status()).toBeLessThan(300);

        await goto(page, '/admin/budgets');
        await expect(page.getByRole('heading', { name: 'Budgets' })).toBeVisible();
        await page.getByTestId('page-header-actions').getByRole('button', { name: 'Add budget' }).click();
        const dialog = page.getByRole('dialog', { name: 'Add budget' });
        await dialog.getByRole('spinbutton', { name: 'Monthly budget (USD)' }).fill('0.01');
        await dialog.getByRole('button', { name: 'Save' }).click();
        await expect(page.getByText('Budget saved')).toBeVisible();

        const row = page.getByRole('table', { name: 'Budgets' }).getByRole('row', { name: /Organisation/ });
        await expect(row.getByText('$0.01')).toBeVisible();
        await expect(row.getByText('Over budget')).toBeVisible();

        await goto(page, '/queue');
        const card = page.getByRole('region', { name, exact: true });
        await card.getByRole('button', { name: 'Start now' }).click();
        // The toast carries the API's refusal; the queue card's wait reason is the same sentence without the advice.
        await expect(page.getByText(/Over budget: the organisation's monthly budget is used up\. New work starts next month/)).toBeVisible();

        await goto(page, '/admin/budgets');
        await rowMenu(page.getByRole('table', { name: 'Budgets' }).getByRole('row', { name: /Organisation/ }), 'Remove');
        await expect(page.getByText('Budget removed')).toBeVisible();
        // Empty state from c0f2c579 (W11 Task 14).
        await expect(page.getByText('No budgets yet', { exact: true })).toBeVisible();
        await expect(page.getByText(/^Spend is not capped\./)).toBeVisible();
    });
});
