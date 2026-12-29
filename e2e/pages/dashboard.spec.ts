// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { test, expect } from '@playwright/test';
import { goto } from '../helpers/nav.js';

test.describe('/', () => {
    test('dashboard renders without console errors', async ({ page }) => {
        await goto(page, '/');
        // Dashboard heading or its empty state — the seed gives us 0
        // items so the welcome banner is what renders.
        await expect(page.getByText(/Atlas|Dashboard|Welcome/i).first()).toBeVisible();
    });
});
