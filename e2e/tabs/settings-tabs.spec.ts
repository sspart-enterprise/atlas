// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { test, expect } from '@playwright/test';
import { goto } from '../helpers/nav.js';

const TABS = [
    { label: 'Profile',       key: 'profile'       },
    { label: 'Notifications', key: 'notifications' },
    { label: 'Connections',   key: 'connections'   },
    { label: 'Jira',          key: 'jira'          },
] as const;
// Help & About is its own page now (/about); ?tab=help redirects there.

test.describe('/settings tabs', () => {
    test('each tab is selectable', async ({ page }) => {
        await goto(page, '/settings');

        for (const { label } of TABS) {
            // MUI Tabs may include icon text in the accessible name —
            // use filter({ hasText }) instead of name+exact for stability.
            const tab = page.getByRole('tab').filter({ hasText: label }).first();
            await expect(tab).toBeVisible();
            await tab.click();
            await expect(tab).toHaveAttribute('aria-selected', 'true');
        }
    });

    // Settings → Environment is gone; an old link lands on Profile.
    test('the removed ?tab=environment lands on Profile', async ({ page }) => {
        await goto(page, '/settings?tab=environment');
        await expect(
            page.getByRole('tab').filter({ hasText: 'Profile' }).first(),
        ).toHaveAttribute('aria-selected', 'true');
        await expect(page.getByRole('tab').filter({ hasText: 'Environment' })).toHaveCount(0);
    });

    // Jira came back as a personal tab (010_personal_jira); the org-level ones stay under Admin.
    test('the org-level tabs are gone from Preferences (they live under Admin)', async ({ page }) => {
        await goto(page, '/settings');
        await expect(page.getByRole('tab')).toHaveCount(TABS.length);
        for (const label of ['Shared Secrets', 'Model Registry']) {
            await expect(page.getByRole('tab').filter({ hasText: label })).toHaveCount(0);
        }
    });

    test('default route selects Profile tab', async ({ page }) => {
        await goto(page, '/settings');
        await expect(
            page.getByRole('tab').filter({ hasText: 'Profile' }).first(),
        ).toHaveAttribute('aria-selected', 'true');
    });
});
