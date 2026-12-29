// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { test, expect } from '@playwright/test';
import { goto } from '../helpers/nav.js';

test.describe('/notifications', () => {
    test('renders without console errors', async ({ page }) => {
        await goto(page, '/notifications');
        await expect(page.getByRole('heading', { name: /Notifications/i }).first()).toBeVisible();
    });
});
