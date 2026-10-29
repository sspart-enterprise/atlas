import { test, expect } from '@playwright/test';
import { E2E_ADMIN } from '../global-setup.js';

// Atlas Enterprise P2 (spec §9 Admin → Users & seats, §3.4 Admin → Audit log).
// The e2e install is unlicensed: one seat, already taken by the admin, so
// adding a person is refused with the seat message.

test.describe('Admin area', () => {
    test('Users lists the admin, and adding someone needs a free seat', async ({ page }) => {
        await page.goto('/', { waitUntil: 'load' });
        await page.getByTestId('nav-item-admin-users').click();
        await expect(page).toHaveURL(/\/admin\/users$/);
        await expect(page.getByTestId(`user-row-${E2E_ADMIN.email}`)).toBeVisible();
        await expect(page.getByText(/seats in use/)).toBeVisible();

        await page.getByRole('button', { name: 'Add user' }).click();
        await page.getByLabel('Email').fill('newcomer@e2e.atlas');
        await page.getByLabel('Name').fill('Newcomer');
        await page.getByRole('dialog').getByRole('button', { name: 'Add user' }).click();
        await expect(page.getByText(/No seat available/)).toBeVisible();
    });

    test('Audit log shows sign-ins and filters by action', async ({ page }) => {
        await page.goto('/admin/audit', { waitUntil: 'load' });
        await expect(page.getByRole('table', { name: 'Audit log' })).toBeVisible();
        // Newest first, paged: after a full run setup.complete is far past the first page, so the filter finds it.
        await expect(page.getByRole('table', { name: 'Audit log' }).getByRole('row').nth(1)).toBeVisible();
        await page.getByLabel('Action').click();
        await page.getByRole('option', { name: 'setup.complete' }).click();
        await expect(page.getByRole('cell', { name: 'auth.logout' })).toHaveCount(0);
        await expect(page.getByRole('cell', { name: 'setup.complete' })).toBeVisible();
    });
});
