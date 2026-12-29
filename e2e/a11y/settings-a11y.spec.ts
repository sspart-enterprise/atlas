// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { test, expect } from '@playwright/test';
import { setThemeMode } from '../helpers/theme.js';
import AxeBuilder from '@axe-core/playwright';
import { goto } from '../helpers/nav.js';

// Accessibility of every Preferences tab, the org-settings Admin pages and Service credentials, in light and
// dark mode: axe (WCAG 2.1 A/AA) finds no violations.

const pages = [
    '/settings',
    '/admin/secrets',
    '/admin/models',
    '/settings?tab=notifications',
    '/settings?tab=jira',
    '/settings?tab=help',
    '/admin/credentials',
];

for (const mode of ['light', 'dark'] as const) {
    test.describe(`axe · ${mode}`, () => {
        test.beforeEach(async ({ page }) => {
            await setThemeMode(page, mode);
        });
        for (const path of pages) {
            test(`${path} has no WCAG A/AA violations (${mode})`, async ({ page }) => {
                await goto(page, path);
                await page.waitForTimeout(500);
                const { violations } = await new AxeBuilder({ page })
                    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
                    .analyze();
                const summary = violations.map((v) => `${v.id} (${v.impact}) ×${v.nodes.length}: ${v.nodes.slice(0, 3).map((n) => n.target.join(' ')).join(' | ')}`);
                expect(summary, summary.join('\n')).toEqual([]);
            });
        }
    });
}

test('the project Jira tab (sources + status mapping) has no WCAG A/AA violations', async ({ page, request }) => {
    const projects = (await (await request.get('http://127.0.0.1:6001/api/projects')).json()) as { id: string }[];
    await goto(page, `/projects/${projects[0]!.id}?tab=jira`);
    await page.waitForTimeout(500);
    const { violations } = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
    const summary = violations.map((v) => `${v.id} (${v.impact}) ×${v.nodes.length}: ${v.nodes.slice(0, 3).map((n) => n.target.join(' ')).join(' | ')}`);
    expect(summary, summary.join('\n')).toEqual([]);
});
