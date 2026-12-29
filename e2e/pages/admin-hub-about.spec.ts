// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { test, expect } from '@playwright/test';
import { readdirSync, readFileSync } from 'node:fs';
import { goto } from '../helpers/nav.js';
import { retire, seedPerson, signedInAs } from '../helpers/team.js';

// The Admin hub (one sidenav entry, the sections listed beside the page) and
// the About page (GET /api/about).

test.describe('Admin hub and About', () => {
    test('an admin opens Admin on Org settings and moves to Teams from the hub list', async ({ page }) => {
        await goto(page, '/');
        await page.getByTestId('nav-item-admin').click();
        await expect(page).toHaveURL(/\/admin\/org$/);
        await expect(page.getByRole('heading', { name: 'Org settings' })).toBeVisible();

        await page.getByRole('tab', { name: 'Teams' }).click();
        await expect(page).toHaveURL(/\/admin\/teams$/);
        await expect(page.getByTestId('page-header-actions').getByRole('button', { name: 'New team' })).toBeVisible();
        await expect(page.getByTestId('nav-item-admin')).toHaveAttribute('aria-current', 'page');
    });

    test('a member sees no Admin entry', async ({ browser }) => {
        const member = seedPerson('Hubmember');
        const ctx = await signedInAs(browser, member);
        try {
            const page = await ctx.newPage();
            await goto(page, '/');
            await expect(page.getByTestId('nav-item-about')).toBeVisible();
            await expect(page.getByTestId('nav-item-admin')).toHaveCount(0);
        } finally {
            await ctx.close();
            retire(member);
        }
    });

    test('About shows the server version and database schema', async ({ page }) => {
        const { version } = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as { version: string };
        await goto(page, '/');
        await page.getByTestId('nav-item-about').click();
        await expect(page).toHaveURL(/\/about$/);
        await expect(page.getByRole('heading', { name: 'Help & About' })).toBeVisible();
        await expect(page.getByText(version, { exact: true })).toBeVisible();
        const latest = readdirSync(new URL('../../packages/api/src/db/migrations', import.meta.url))
            .filter((f) => /^\d+_.*\.sql$/.test(f))
            .sort()
            .at(-1)
            ?.replace(/\.sql$/, '');
        expect(latest).toBeTruthy();
        await expect(page.getByText(latest ?? '', { exact: true })).toBeVisible();
        await expect(page.getByRole('link', { name: 'Release notes' })).toHaveAttribute(
            'href',
            `https://github.com/sspart-enterprise/atlas/releases/tag/v${version}`
        );
    });
});
