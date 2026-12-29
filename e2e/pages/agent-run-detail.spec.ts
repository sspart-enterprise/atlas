// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { test, expect } from '@playwright/test';
import { goto } from '../helpers/nav.js';
import { SEEDED_RUN_ID } from '../fixtures/seed-ids.js';

// /agents/:id/runs/:runId smoke spec.
// The e2e seed installs "PO Writer" from the marketplace and records one
// finished run of it (SEEDED_RUN_ID). Run rows are role="button" and show the
// first 8 characters of the run id.
//
// Navigation path: /agents/agent-po-writer?tab=runs → click first run row
// → assert live-tail / output panel, status badge, and back link.

test.describe('/agents/:id/runs/:runId', () => {
    test('Runs tab is visible on /agents/agent-po-writer', async ({ page }) => {
        await goto(page, '/agents/agent-po-writer');
        await expect(page.getByRole('button', { name: /Run now/i })).toBeVisible();
        const runsTab = page.getByRole('tab').filter({ hasText: 'Runs' }).first();
        await expect(runsTab).toBeVisible();
    });

    test('clicking first run row navigates to run detail page', async ({ page }) => {
        await goto(page, '/agents/agent-po-writer?tab=runs');
        // Wait for the Runs tab content to load
        await expect(page.getByRole('tab', { name: /Runs/i }).first()).toBeVisible();

        const runRow = page.getByRole('button').filter({ hasText: SEEDED_RUN_ID.slice(0, 8) });
        await expect(runRow).toBeVisible();

        await runRow.click();
        await expect(page).toHaveURL(/\/agents\/[a-z0-9-]+\/runs\/[a-z0-9-]+/);
    });

    test('run detail page shows output panel and back-to-agent link', async ({ page }) => {
        await goto(page, '/agents/agent-po-writer?tab=runs');
        await expect(page.getByRole('tab', { name: /Runs/i }).first()).toBeVisible();

        const runRow = page.getByRole('button').filter({ hasText: SEEDED_RUN_ID.slice(0, 8) });
        await expect(runRow).toBeVisible();

        await runRow.click();
        await expect(page).toHaveURL(/\/agents\/[a-z0-9-]+\/runs\/[a-z0-9-]+/);

        // The breadcrumb leads back to the agent.
        await expect(page.getByRole('link', { name: 'PO Writer', exact: true })).toHaveAttribute('href', '/agents/agent-po-writer');

        // The seeded transcript's final `result` is the run's summary.
        await expect(page.getByText(/Wrote three acceptance criteria/).first()).toBeVisible();
    });

    test('run detail page shows a status badge', async ({ page }) => {
        await goto(page, '/agents/agent-po-writer?tab=runs');
        await expect(page.getByRole('tab', { name: /Runs/i }).first()).toBeVisible();

        const runRow = page.getByRole('button').filter({ hasText: SEEDED_RUN_ID.slice(0, 8) });
        await expect(runRow).toBeVisible();

        await runRow.click();
        await expect(page).toHaveURL(/\/agents\/[a-z0-9-]+\/runs\/[a-z0-9-]+/);

        await expect(page.getByText('Completed', { exact: true }).first()).toBeVisible();
    });
});
