// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { test, expect } from '@playwright/test';
import { goto } from '../helpers/nav.js';

// EditAgentColorModal opens from the accent swatch in the Agent Detail sidebar
// (AgentSidebar → "Edit accent color"). The e2e seed installs PO Writer.
// We never save — Cancel or Esc only.

test.describe('EditAgentColorModal', () => {
    test.beforeEach(async ({ page }) => {
        await goto(page, '/agents/agent-po-writer');
        await page.getByRole('button', { name: 'Edit accent color' }).click();
    });

    test('opens from the sidebar swatch with the accent palette', async ({ page }) => {
        const dialog = page.getByRole('dialog', { name: 'Edit accent color' });
        await expect(dialog).toBeVisible();
        await expect(dialog.getByRole('button', { name: /^Accent / }).first()).toBeVisible();
        await dialog.getByRole('button', { name: 'Cancel' }).click();
        await expect(dialog).toBeHidden();
    });

    test('Esc closes it', async ({ page }) => {
        const dialog = page.getByRole('dialog', { name: 'Edit accent color' });
        await expect(dialog).toBeVisible();
        await page.keyboard.press('Escape');
        await expect(dialog).toBeHidden();
    });
});
