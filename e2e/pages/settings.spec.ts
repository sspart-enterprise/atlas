import { test, expect } from '@playwright/test';
import { goto } from '../helpers/nav.js';

test.describe('/settings', () => {
    test('renders without console errors', async ({ page }) => {
        await goto(page, '/settings');
        await expect(page.getByRole('heading', { name: /Settings/i }).first()).toBeVisible();
    });

    // Spec §9: deployment env lives in the container, so there is no Environment tab.
    test('has no Environment tab', async ({ page }) => {
        await goto(page, '/settings');
        await expect(page.getByRole('tab', { name: /Profile/ })).toBeVisible();
        await expect(page.getByRole('tab', { name: /Environment/i })).toHaveCount(0);
    });
});
