// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { test, expect } from '@playwright/test';
import { goto } from '../helpers/nav.js';

// GlyphPickerModal opens from the Glyph row in the Agent Detail sidebar
// (AgentSidebar → "Replace glyph"). The e2e seed installs PO Writer.
// We never save — Cancel or Esc only.

test.describe('GlyphPickerModal', () => {
    test.beforeEach(async ({ page }) => {
        await goto(page, '/agents/agent-po-writer');
        await page.getByRole('button', { name: 'Replace glyph' }).click();
    });

    test('opens from the sidebar with a grid of glyph choices', async ({ page }) => {
        const dialog = page.getByRole('dialog', { name: 'Replace glyph' });
        await expect(dialog).toBeVisible();
        await expect(dialog.locator('[aria-pressed]').first()).toBeVisible();
        await dialog.getByRole('button', { name: 'Cancel' }).click();
        await expect(dialog).toBeHidden();
    });

    test('Esc closes it', async ({ page }) => {
        const dialog = page.getByRole('dialog', { name: 'Replace glyph' });
        await expect(dialog).toBeVisible();
        await page.keyboard.press('Escape');
        await expect(dialog).toBeHidden();
    });
});
