// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { test, expect } from '@playwright/test';
import { E2E_ADMIN } from '../global-setup.js';

// Atlas Enterprise P0: log in through the break-glass local
// account. global-setup already completed /setup; these run signed out.

test.use({ storageState: { cookies: [], origins: [] } });

test.describe('sign in', () => {
    test('a signed-out visitor is sent to /login', async ({ page }) => {
        await page.goto('/tasks', { waitUntil: 'load' });
        await expect(page).toHaveURL(/\/login/);
    });

    test('a wrong password is refused with a generic message', async ({ page }) => {
        await page.goto('/login', { waitUntil: 'load' });
        await page.getByLabel(/email/i).fill(E2E_ADMIN.email);
        await page.getByLabel(/password/i).fill('not-the-password');
        await page.getByRole('button', { name: /^sign in$/i }).click();
        await expect(page.getByText('Invalid email or password')).toBeVisible();
        await expect(page).toHaveURL(/\/login/);
    });

    test('the break-glass admin signs in, sees their name, and signs out', async ({ page }) => {
        await page.goto('/login', { waitUntil: 'load' });
        await page.getByLabel(/email/i).fill(E2E_ADMIN.email);
        await page.getByLabel(/password/i).fill(E2E_ADMIN.password);
        await page.getByRole('button', { name: /^sign in$/i }).click();
        await expect(page).not.toHaveURL(/\/login/);
        await page.getByRole('button', { name: `Account: ${E2E_ADMIN.display_name}` }).click();
        await page.getByRole('menuitem', { name: /sign out/i }).click();
        await expect(page).toHaveURL(/\/login/);
        await page.goto('/tasks', { waitUntil: 'load' });
        await expect(page).toHaveURL(/\/login/);
    });

    test('/setup refuses to run twice', async ({ request }) => {
        const res = await request.post('http://127.0.0.1:6001/api/setup', {
            data: {
                setup_token: 'anything',
                admin: { email: 'x@e2e.atlas', display_name: 'X', password: 'another-long-password' },
                org_name: 'X',
                scheduling_timezone: 'UTC',
            },
        });
        expect(res.status()).toBe(409);
    });
});
