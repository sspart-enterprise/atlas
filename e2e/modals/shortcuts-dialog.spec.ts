import { test, expect, type Page } from '@playwright/test';
import { goto } from '../helpers/nav.js';

// ShortcutsDialog (mounted in App.tsx) opens on Ctrl/Cmd+K or "?"
// (hooks/useGlobalShortcuts.ts) and from the Topbar "Shortcuts" pill.

// The pill's accessible name comes from its "Ctrl + K" tooltip.
const pillOf = (page: Page) =>
    page.getByRole('button', { name: 'Ctrl + K' }).filter({ hasText: 'Shortcuts' });

const dialogOf = (page: Page) =>
    page.getByRole('dialog').filter({ hasText: 'Keyboard Shortcuts' });

test.describe('ShortcutsDialog', () => {
    test.beforeEach(async ({ page }) => {
        await goto(page, '/');
        await expect(pillOf(page)).toBeVisible();
    });

    test('Ctrl+K opens it with the shortcut list; Esc closes it', async ({ page }) => {
        await page.keyboard.press('Control+k');
        const dialog = dialogOf(page);
        await expect(dialog).toBeVisible();
        await expect(dialog.locator('kbd', { hasText: 'Ctrl' }).first()).toBeVisible();
        await expect(dialog.getByText('Dashboard')).toBeVisible();
        await page.keyboard.press('Escape');
        await expect(dialog).toBeHidden();
    });

    test('"?" opens it', async ({ page }) => {
        await page.keyboard.press('?');
        await expect(dialogOf(page)).toBeVisible();
    });

    test('the Topbar Shortcuts pill opens it', async ({ page }) => {
        await pillOf(page).click();
        await expect(dialogOf(page)).toBeVisible();
    });
});
