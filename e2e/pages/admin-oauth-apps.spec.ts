// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { test, expect, type Page } from '@playwright/test';
import { goto } from '../helpers/nav.js';
import { API } from '../helpers/api.js';

// Admin → OAuth apps: each provider's app is saved on its own form. A new
// app needs both its client id and its secret; the secret is write-only, and
// clearing the id removes the app.

const github = (page: Page) =>
    page.locator('form').filter({ has: page.getByRole('textbox', { name: 'GitHub callback URL' }) });

test.describe('Admin → OAuth apps', () => {
    test.afterEach(async ({ request }) => {
        await request.put(`${API}/api/admin/oauth-apps`, { data: { github_client_id: null } });
    });

    test('shows each provider with its callback URL', async ({ page }) => {
        await goto(page, '/admin/oauth-apps');
        for (const name of ['Atlassian (Jira)', 'GitHub', 'Linear', 'Asana']) {
            await expect(page.getByRole('textbox', { name: `${name} callback URL` })).toHaveValue(/\/api\/me\/connections\//);
        }
    });

    test('saves an app with both halves, keeps the secret write-only, and clearing the id removes it', async ({ page }) => {
        await goto(page, '/admin/oauth-apps');
        const form = github(page);
        const save = form.getByRole('button', { name: 'Save' });
        await expect(save).toBeDisabled();

        // An id without its secret is not a usable app.
        await form.getByLabel('Client ID').fill('gh-e2e-client');
        await expect(save).toBeDisabled();
        await form.getByLabel('Client secret').fill('gh-e2e-secret');
        await save.click();
        await expect(page.getByText('GitHub app saved')).toBeVisible();

        await page.reload();
        await expect(github(page).getByLabel('Client ID')).toHaveValue('gh-e2e-client');
        await expect(github(page).getByLabel('Client secret')).toHaveValue('');

        await github(page).getByLabel('Client ID').fill('');
        await github(page).getByRole('button', { name: 'Save' }).click();
        await expect(page.getByText('GitHub app saved')).toBeVisible();
        await page.reload();
        await expect(github(page).getByLabel('Client ID')).toHaveValue('');
    });
});
