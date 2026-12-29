// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { test, expect } from '@playwright/test';
import { goto } from '../helpers/nav.js';

// Desktop pages use the full content width: no page caps its own wrapper, so the
// header's actions sit at the right edge like on Projects (the Admin pages used to stop at 880–1200px).

const pages = ['/projects', '/admin/teams', '/admin/users', '/admin/audit', '/admin/org', '/admin/sso', '/runners', '/admin', '/about'];

for (const path of pages) {
    test(`${path} spans the content width`, async ({ page }) => {
        await goto(page, path);
        const header = page.getByRole('heading', { level: 1 }).first();
        await expect(header).toBeVisible();
        // The PageHeader grid is the heading's row; its right edge is the wrapper's content edge.
        // Polled: `/admin` redirects, which replaces the heading.
        await expect.poll(() => header.evaluate((h) => {
            let el: Element | null = h;
            while (el && getComputedStyle(el).display !== 'grid') el = el.parentElement;
            return window.innerWidth - (el ?? h).getBoundingClientRect().right;
        })).toBeLessThan(80);
    });
}
