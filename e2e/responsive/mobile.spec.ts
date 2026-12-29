// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { test, expect } from '@playwright/test';
import { goto } from '../helpers/nav.js';
import { API, chainGraph, createWorkflow } from '../helpers/api.js';

// Runs under the `mobile-chrome` Playwright project (390×844, hasTouch).
// Every test title contains `@mobile` so the project's grep filter picks them up.

test.describe('mobile responsive @mobile', () => {
    test('the bottom bar has four pages and the menu has the rest @mobile', async ({ page }) => {
        await goto(page, '/');
        const quick = page.getByRole('navigation', { name: 'Quick' });
        for (const label of ['Dashboard', 'Tasks', 'Queue', 'Notifications']) {
            await expect(quick.getByRole('link', { name: label })).toBeVisible();
        }
        await expect(page.getByRole('banner').getByRole('link', { name: 'by SSPART' })).toBeVisible();
        await page.getByRole('button', { name: 'Open navigation' }).click();
        const menu = page.getByRole('dialog');
        await expect(menu.getByRole('link', { name: 'by SSPART' })).toBeVisible();
        await menu.getByRole('link', { name: 'Reminders' }).click();
        await expect(page).toHaveURL(/\/reminders$/);
        await expect(menu).toBeHidden();
    });

    test('tapping Tasks navigates to /tasks @mobile', async ({ page }) => {
        await goto(page, '/');
        await page.getByRole('navigation', { name: 'Quick' }).getByRole('link', { name: 'Tasks' }).click();
        await expect(page).toHaveURL(/\/tasks/);
    });

    test('tapping Queue navigates to /queue @mobile', async ({ page }) => {
        await goto(page, '/');
        await page.getByRole('navigation', { name: 'Quick' }).getByRole('link', { name: 'Queue' }).click();
        await expect(page).toHaveURL(/\/queue/);
    });

    test('the menu drawer reaches the pages outside the bottom bar @mobile', async ({ page }) => {
        await goto(page, '/');
        await page.getByRole('button', { name: 'Open navigation' }).click();
        await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Workflows' }).click();
        await expect(page).toHaveURL(/\/workflows$/);
        await expect(page.getByRole('navigation', { name: 'Main' })).toBeHidden();
    });

    // The workflow pages (ADR 0015): lists, the Workflow Marketplace and the
    // vertical canvas must fit the narrow screen without a sideways scroll.
    test('queue, workflows and the workflow marketplace fit the screen @mobile', async ({ page, request }) => {
        const wf = await createWorkflow(request, `E2E narrow ${Date.now()}`, chainGraph({ type: 'agent', agent_id: 'agent-po-writer' }));
        try {
            for (const path of ['/queue', '/workflows', '/agents/marketplace?tab=workflows', `/workflows/${wf.id}`]) {
                await goto(page, path);
                await expect(page.getByRole('heading').first()).toBeVisible();
                const fits = await page.evaluate(
                    () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
                );
                expect(fits, `${path} scrolls sideways`).toBe(true);
            }
        } finally {
            await request.delete(`${API}/api/workflows/${wf.id}`);
        }
    });
});
