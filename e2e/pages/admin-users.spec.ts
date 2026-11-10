import { execFileSync } from 'node:child_process';
import { test, expect } from '@playwright/test';
import { E2E_ADMIN } from '../global-setup.js';

// Atlas Enterprise P2 (Admin → Users & seats, Admin → Audit log).
// The e2e install is unlicensed: one seat, already taken by the admin, so
// adding a person is refused with the seat message.

test.describe('Admin area', () => {
    test('Users lists the admin, and adding someone needs a free seat', async ({ page }) => {
        await page.goto('/', { waitUntil: 'load' });
        await page.getByTestId('nav-item-admin').click();
        await page.getByRole('tab', { name: 'Users' }).click();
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

    test('Audit log exports as CSV', async ({ page }) => {
        await page.goto('/admin/audit', { waitUntil: 'load' });
        const download = page.waitForEvent('download');
        await page.getByRole('link', { name: 'Export CSV' }).click();
        expect((await download).suggestedFilename()).toMatch(/^atlas-audit-\d{4}-\d{2}-\d{2}\.csv$/);
    });

    test('Audit log Load more neither drops nor repeats rows that share a timestamp', async ({ page }) => {
        // One INSERT shares now() across 60 rows, straddling the 50-row page.
        const tag = `e2e-page-${Date.now()}`;
        execFileSync('docker', ['exec', 'atlas-postgres', 'psql', '-U', 'atlas', '-d', 'atlas_e2e', '-c',
            `INSERT INTO audit_log (action, target_type, target_id) SELECT 'repo.add', 'audit', '${tag}-' || n FROM generate_series(1, 60) n`], { stdio: 'pipe' });
        await page.goto('/admin/audit', { waitUntil: 'load' });
        const table = page.getByRole('table', { name: 'Audit log' });
        await expect(table.getByRole('cell', { name: new RegExp(`^audit ${tag}-`) })).toHaveCount(50);
        await page.getByRole('button', { name: 'Load more' }).click();
        const cells = table.getByRole('cell', { name: new RegExp(`^audit ${tag}-`) });
        await expect(cells).toHaveCount(60);
        expect(new Set((await cells.allTextContents()).map((t) => t.trim())).size).toBe(60);
    });
});
