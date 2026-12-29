// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { test, expect } from '@playwright/test';
import { goto } from '../helpers/nav.js';
import { one, sql } from '../helpers/db.js';

// AcceptUpgradeModal opens from "Review upgrade" on MarketplaceUpgradeBanner,
// which shows when the catalog version > agents.marketplace_pulled_version.
// The seed installs PO Writer at the catalog version, so we lower its pulled
// version for this file and restore it afterwards (flows/marketplace-upgrade
// asserts pulled == catalog). We never accept or dismiss — Cancel/Esc only.

const AGENT = 'agent-po-writer';
let pulled = '';

test.describe('AcceptUpgradeModal', () => {
    test.beforeAll(() => {
        pulled = one(`SELECT marketplace_pulled_version FROM agents WHERE id = '${AGENT}'`);
        expect(Number(pulled)).toBeGreaterThanOrEqual(1);
        sql(`UPDATE agents SET marketplace_pulled_version = ${Number(pulled) - 1} WHERE id = '${AGENT}'`);
    });

    test.afterAll(() => {
        sql(`UPDATE agents SET marketplace_pulled_version = ${Number(pulled)} WHERE id = '${AGENT}'`);
    });

    test.beforeEach(async ({ page }) => {
        await goto(page, `/agents/${AGENT}`);
        await expect(page.getByText('Marketplace upgrade available')).toBeVisible();
        await page.getByRole('button', { name: 'Review upgrade' }).click();
    });

    test('Review upgrade opens the diff modal; Cancel closes it', async ({ page }) => {
        const dialog = page.getByRole('dialog', { name: 'Review marketplace upgrade' });
        await expect(dialog).toBeVisible();
        await expect(dialog.getByRole('button', { name: 'Dismiss upgrade' })).toBeVisible();
        await dialog.getByRole('button', { name: 'Cancel' }).click();
        await expect(dialog).toBeHidden();
        await expect(page.getByText('Marketplace upgrade available')).toBeVisible();
    });

    test('Esc closes it', async ({ page }) => {
        const dialog = page.getByRole('dialog', { name: 'Review marketplace upgrade' });
        await expect(dialog).toBeVisible();
        await page.keyboard.press('Escape');
        await expect(dialog).toBeHidden();
    });
});
