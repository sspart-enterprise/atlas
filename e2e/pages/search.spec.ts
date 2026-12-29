// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { test, expect } from '@playwright/test';
import { goto } from '../helpers/nav.js';
import { apiGet, apiPost } from '../helpers/api.js';

test.describe('/search', () => {
    test('renders without console errors', async ({ page }) => {
        await goto(page, '/search');
        // Page heading and search input must both be visible on load
        await expect(page.getByRole('heading', { name: /Search/i }).first()).toBeVisible();
        await expect(page.getByLabel(/Search titles, descriptions, IDs and transcripts/i)).toBeVisible();
    });

    test('typing syncs ?q= to the URL', async ({ page }) => {
        await goto(page, '/search');
        const input = page.getByLabel(/Search titles, descriptions, IDs and transcripts/i);
        await input.fill('hello');
        // URL sync is debounced 250 ms — wait for it
        await expect(page).toHaveURL(/[?&]q=hello/, { timeout: 2000 });
        // Empty-state or results section must be present — either is valid
        // with a seed that may return no hits
        await expect(
            page.getByText(/No Items Match|no items match/i).or(page.locator('[data-testid="search-results"]')).first()
        ).toBeVisible({ timeout: 3000 });
    });

    test('Add Filter opens the filter menu', async ({ page }) => {
        await goto(page, '/search');
        // "Add Filter" is the dashed pill button in SearchFilterBuilder
        const addFilter = page.getByRole('button', { name: /Add Filter/i });
        await expect(addFilter).toBeVisible();
        await addFilter.click();
        // The dropdown menu should show filter options
        await expect(page.getByRole('menuitem', { name: /Type/i }).first()).toBeVisible();
        await expect(page.getByRole('menuitem', { name: /Status/i }).first()).toBeVisible();
    });

    test('Create a Task from an empty search opens the Task form with the text', async ({ page }) => {
        await goto(page, '/search');
        const text = 'zz no match & #1';
        await page.getByLabel(/Search titles, descriptions, IDs and transcripts/i).fill(text);
        await page.getByRole('button', { name: /Create a Task/i }).click();
        await expect(page).toHaveURL(/\/tasks\/new\?title=/);
        expect(new URL(page.url()).searchParams.get('title')).toBe(text);
        await expect(page.getByPlaceholder(/Refund automation/i)).toHaveValue(text);
    });

    test('a finished run is found by what it said and opens its run page', async ({ page, request }) => {
        const { runId } = await apiPost<{ runId: string }>(request, '/api/run', {
            agent_id: 'agent-po-writer',
            project_id: 'e2e-terminal-project',
        });
        await expect
            .poll(async () => (await apiGet<{ status: string }>(request, `/api/run/${runId}`)).status, { timeout: 20_000 })
            .toBe('completed');
        await goto(page, '/search?q=placeholder%20response');
        await expect(page.getByText('Agent run', { exact: true })).toBeVisible({ timeout: 10_000 });
        await page.getByText(/placeholder response/i).first().click();
        await expect(page).toHaveURL(/\/agents\/.+\/runs\/.+/);
    });
});
