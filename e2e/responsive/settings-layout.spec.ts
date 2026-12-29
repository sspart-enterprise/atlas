// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { test, expect } from '@playwright/test';
import { goto } from '../helpers/nav.js';

// Every Preferences tab, the org-settings Admin pages and Service credentials at phone and iPad width: no
// sideways scroll, the main heading visible, and add actions where they belong.

const pages: [string, RegExp][] = [
    ['/settings', /Your profile/],
    ['/admin/secrets', /secret/i],
    ['/admin/models', /Claude CLI/],
    ['/settings?tab=notifications', /External Notification Channel/],
    ['/settings?tab=jira', /Your Jira connection/],
    ['/about', /Help & About/],
    ['/admin/credentials', /Service credentials/],
];

for (const tag of ['@mobile', '@ipad']) {
    test.describe(`settings layout ${tag}`, () => {
        for (const [path, heading] of pages) {
            test(`${path} fits ${tag}`, async ({ page }) => {
                await goto(page, path);
                await expect(page.getByText(heading).first()).toBeVisible();
                const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
                expect(overflow).toBeLessThanOrEqual(0);
            });
        }
    });
}

test('New reminder is a floating button on phones @mobile', async ({ page }) => {
    await goto(page, '/reminders');
    const fab = page.getByTestId('page-fab').getByRole('button');
    await expect(fab).toHaveAccessibleName('New reminder');
    await fab.click();
    await expect(page.getByRole('dialog').first()).toBeVisible();
});
