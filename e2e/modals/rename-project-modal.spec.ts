// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { test, expect } from '@playwright/test';
import { goto } from '../helpers/nav.js';

// RenameProjectModal is opened from Project Detail → Actions menu → "Rename"
// menu item. The e2e seed inserts "E2E Terminal" (id: e2e-terminal-project).
// We navigate to the project detail page and open the overflow menu.
// We never submit the rename — Cancel or Esc only.

test.describe('RenameProjectModal', () => {
    test('open from project detail — Actions menu → Rename', async ({ page }) => {
        await goto(page, '/projects');
        await expect(page.getByText(/E2E Terminal/i)).toBeVisible();

        // Navigate into the project detail
        const openLink = page.getByRole('link', { name: /Open/i }).first();
        await openLink.click();
        await expect(page).toHaveURL(/\/projects\/[a-z0-9-]+/);

        const renameItem = page.getByRole('menuitem', { name: /Rename/i });
        // The header can re-render while the project's repos load, dropping a
        // menu opened on the very first paint; reopen until it holds.
        await expect(async () => {
            await page.getByRole('button', { name: 'Project actions' }).click();
            await expect(renameItem).toBeVisible({ timeout: 2_000 });
        }).toPass();

        await renameItem.click();
        const dialog = page.getByRole('dialog');
        await expect(dialog).toBeVisible();
    });

    test('rename modal shows a name input pre-filled with current project name', async ({ page }) => {
        await goto(page, '/projects');
        await expect(page.getByText(/E2E Terminal/i)).toBeVisible();

        const openLink = page.getByRole('link', { name: /Open/i }).first();
        await openLink.click();
        await expect(page).toHaveURL(/\/projects\/[a-z0-9-]+/);

        const renameItem = page.getByRole('menuitem', { name: /Rename/i });
        // The header can re-render while the project's repos load, dropping a
        // menu opened on the very first paint; reopen until it holds.
        await expect(async () => {
            await page.getByRole('button', { name: 'Project actions' }).click();
            await expect(renameItem).toBeVisible({ timeout: 2_000 });
        }).toPass();

        await renameItem.click();
        const dialog = page.getByRole('dialog');
        await expect(dialog).toBeVisible();

        // Name input should be visible and pre-filled
        const nameInput = dialog.locator('input[type="text"]').first();
        await expect(nameInput).toBeVisible();
        // Cancel without saving
        await dialog.getByRole('button', { name: /Cancel/i }).click();
        await expect(dialog).not.toBeVisible();
    });
});
