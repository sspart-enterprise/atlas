// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { expect, test, type Locator } from '@playwright/test';

/** True when a tap near the control's lower edge reaches it, not something drawn over it. */
const reachable = (l: Locator) =>
    l.evaluate((el) => {
        const r = el.getBoundingClientRect();
        return el.contains(document.elementFromPoint(r.left + r.width / 2, r.bottom - 3));
    });

test('the Guard-rails save bar stays above the bottom menu @mobile', async ({ page }) => {
    await page.goto('/guardrails');
    const save = page.getByRole('button', { name: 'Save Guard-rails' });
    await expect(save).toBeVisible();
    await expect.poll(() => reachable(save)).toBe(true);
});

test('the last project card scrolls clear of the floating button @mobile', async ({ page }) => {
    // Short, so one card is enough to need scrolling.
    await page.setViewportSize({ width: 390, height: 460 });
    await page.goto('/projects');
    await expect(page.getByTestId('page-fab')).toBeVisible();
    const open = page.locator('main').getByText(/^Open/).last();
    await expect(open).toBeVisible();
    await page.locator('main').evaluate((m) => m.scrollTo(0, m.scrollHeight));
    await expect.poll(() => reachable(open)).toBe(true);
});
