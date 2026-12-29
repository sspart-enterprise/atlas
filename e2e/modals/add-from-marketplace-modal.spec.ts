// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { test, expect } from '@playwright/test';
import { goto } from '../helpers/nav.js';

// AddFromMarketplaceModal opens from "Add to my agents" on the marketplace
// detail page of a catalog agent that is NOT installed. The e2e seed installs
// only PO Writer, and no spec installs Regulations Scout.
// We never install — Cancel or Esc only.

const PATH = '/agents/marketplace/agent-regulations';

test.describe('AddFromMarketplaceModal', () => {
    test.beforeEach(async ({ page }) => {
        await goto(page, PATH);
        await page.getByRole('button', { name: 'Add to my agents' }).click();
    });

    test('opens with the catalog slug and version', async ({ page }) => {
        const dialog = page.getByRole('dialog', { name: 'Add Regulations Scout to your agents' });
        await expect(dialog).toBeVisible();
        await expect(dialog.getByText('agent-regulations')).toBeVisible();
        await expect(dialog.getByText(/^v\d+$/)).toBeVisible();
        await dialog.getByRole('button', { name: 'Cancel' }).click();
        await expect(dialog).toBeHidden();
        await expect(page.getByRole('button', { name: 'Add to my agents' })).toBeVisible();
    });

    test('Esc closes it without installing', async ({ page }) => {
        const dialog = page.getByRole('dialog', { name: 'Add Regulations Scout to your agents' });
        await expect(dialog).toBeVisible();
        await page.keyboard.press('Escape');
        await expect(dialog).toBeHidden();
        await expect(page.getByRole('button', { name: 'Add to my agents' })).toBeVisible();
    });
});
