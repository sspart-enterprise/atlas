// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { test, expect } from '@playwright/test';
import { goto } from '../helpers/nav.js';
import { API, chainGraph, createWorkflow } from '../helpers/api.js';

// Runs under the `ipad-chrome` Playwright project (834×1194, hasTouch, isMobile:false).
// Every test title contains `@ipad` so the project's grep filter picks them up.
//
// NOTE: 834 px falls below MUI's `md` breakpoint (900 px), so `useIsMobile()`
// returns true at this viewport. The shell renders the bottom bar and a menu drawer
// instead of the permanent sidebar.

test.describe('iPad responsive @ipad', () => {
    test('the bottom bar shows at iPad portrait @ipad', async ({ page }) => {
        await goto(page, '/');
        const quick = page.getByRole('navigation', { name: 'Quick' });
        for (const label of ['Dashboard', 'Tasks', 'Queue', 'Notifications']) {
            await expect(quick.getByRole('link', { name: label })).toBeVisible();
        }
    });

    test('projects page renders without horizontal scroll @ipad', async ({ page }) => {
        await goto(page, '/projects');
        // No horizontal overflow on the page.
        const noHorizOverflow = await page.evaluate(
            () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
        );
        expect(noHorizOverflow).toBe(true);
    });

    test('project detail page fits within the viewport without overflow @ipad', async ({ page }) => {
        await goto(page, '/projects/e2e-terminal-project');
        const noHorizOverflow = await page.evaluate(
            () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
        );
        expect(noHorizOverflow).toBe(true);
    });

    test('tapping Tasks navigates to /tasks @ipad', async ({ page }) => {
        await goto(page, '/');
        await page.getByText('Tasks', { exact: true }).first().click();
        await expect(page).toHaveURL(/\/tasks/);
    });

    // The workflow pages (ADR 0015): lists, the Workflow Marketplace and the
    // vertical canvas must fit the narrow screen without a sideways scroll.
    test('queue, workflows and the workflow marketplace fit the screen @ipad', async ({ page, request }) => {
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
