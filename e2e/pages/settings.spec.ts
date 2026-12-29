// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { test, expect } from '@playwright/test';
import { goto } from '../helpers/nav.js';

test.describe('/settings', () => {
    test('renders without console errors', async ({ page }) => {
        await goto(page, '/settings');
        await expect(page.getByRole('heading', { name: 'Preferences' }).first()).toBeVisible();
    });

    // The org-level tabs moved under Admin; an old link follows them.
    test('the old ?tab=secrets link lands on Admin → Shared secrets', async ({ page }) => {
        await goto(page, '/settings?tab=secrets');
        await expect(page).toHaveURL(/\/admin\/secrets$/);
        await expect(page.getByRole('heading', { name: 'Shared secrets' }).first()).toBeVisible();
    });

    // Deployment env lives in the container, so there is no Environment tab.
    test('has no Environment tab', async ({ page }) => {
        await goto(page, '/settings');
        await expect(page.getByRole('tab', { name: /Profile/ })).toBeVisible();
        await expect(page.getByRole('tab', { name: /Environment/i })).toHaveCount(0);
    });
});
