// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { test, expect } from '@playwright/test';
import { goto } from '../helpers/nav.js';

// Old and short paths land on their canonical pages, and an unknown path gets
// the Not found page with a way home. every-route.spec.ts only checks that
// these load; this checks where they land.

const PROJECT_ID = 'e2e-terminal-project';

for (const [from, to] of [
    ['/admin', /\/admin\/org$/],
    ['/admin/jira', /\/settings\?tab=jira$/],
    ['/settings/credentials', /\/admin\/credentials$/],
    [`/projects/${PROJECT_ID}/guard-rails`, new RegExp(`/projects/${PROJECT_ID}\\?tab=guardrails$`)],
    [`/projects/${PROJECT_ID}/guardrails`, new RegExp(`/projects/${PROJECT_ID}\\?tab=guardrails$`)],
] as const) {
    test(`${from} redirects to its canonical page`, async ({ page }) => {
        await goto(page, from);
        await expect(page).toHaveURL(to);
    });
}

test('an unknown path shows Not found with a way back to the Dashboard', async ({ page }) => {
    await goto(page, '/no-such-page');
    await expect(page.getByRole('heading', { name: 'Page not found' })).toBeVisible();
    await expect(page.getByText('Nothing lives at /no-such-page.')).toBeVisible();
    await page.getByRole('link', { name: 'Go to Dashboard' }).or(page.getByRole('button', { name: 'Go to Dashboard' })).click();
    await expect(page).toHaveURL(/\/$/);
});
