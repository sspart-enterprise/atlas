// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { test, expect } from '@playwright/test';
import { goto } from '../helpers/nav.js';

// Smoke coverage for /analytics/task/:taskId.
// The e2e seed inserts Task ETM-1 ("E2E linked task") in the ETM project.

test.describe('/analytics/task/:taskId', () => {
    test('renders the Task title', async ({ page }) => {
        await goto(page, '/analytics/task/ETM-1');
        // The title is the page's h1 since c0f2c579 (W11 Task 14), after a decorative icon.
        await expect(page.getByRole('heading', { level: 1, name: 'E2E linked task' })).toBeVisible();
    });

    test('child-items table section is present in the DOM', async ({ page }) => {
        await goto(page, '/analytics/task/ETM-1');
        await expect(page.getByText('Child items', { exact: true }).first()).toBeVisible();
    });

    test('breadcrumb link back to /analytics is visible', async ({ page }) => {
        await goto(page, '/analytics/task/ETM-1');
        await expect(
            page.getByRole('link', { name: 'Analytics', exact: true }).first(),
        ).toBeVisible();
    });
});
