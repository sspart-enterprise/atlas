import { test, expect } from '@playwright/test';
import { E2E_ADMIN } from '../global-setup.js';

// Atlas Enterprise P1 (spec §4): global-setup completes /setup without a
// licence, so the install is unlicensed (one seat) and shows no banner.

test.describe('Admin → License', () => {
    test('the admin reaches it from the user menu and sees the unlicensed state', async ({ page }) => {
        await page.goto('/', { waitUntil: 'load' });
        await page.getByText(E2E_ADMIN.display_name).first().click();
        await page.getByRole('menuitem', { name: 'License' }).click();
        await expect(page).toHaveURL(/\/admin\/license$/);
        await expect(page.getByText(/No license installed\. People who already have an account/)).toBeVisible();
        await expect(page.getByText('1 of 1')).toBeVisible();
        await expect(page.getByRole('link', { name: 'Export usage report' })).toBeVisible();
        await expect(page.getByRole('alert').filter({ hasText: /license expire/i })).toHaveCount(0);
    });

    test('a key that does not verify is refused with the reason', async ({ page }) => {
        await page.goto('/admin/license', { waitUntil: 'load' });
        await page.getByLabel('License key').fill('not.a-real-license');
        await page.getByRole('button', { name: 'Install license' }).click();
        await expect(page.getByText(/License is not valid: signature does not match/)).toBeVisible();
    });
});
