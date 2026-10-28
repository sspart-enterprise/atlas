import { test, expect, type APIRequestContext } from '@playwright/test';
import { goto } from '../helpers/nav.js';
import { getMe, setPrefs } from '../helpers/api.js';

// Settings → Profile: every field, edited twice, checked after reload. Name
// and accent are the signed-in user's preferences. The workspace folder left
// Profile in Enterprise P3: it is runner configuration (`atlas-runner
// configure --workspace`) or, for the in-process executor, ATLAS_WORKSPACE_PATH.

type S = { display_name: string; accent_color: string };
const settings = async (r: APIRequestContext): Promise<S> => {
    const me = await getMe(r);
    return { display_name: me.display_name, accent_color: me.accent_color };
};
let orig: S;

test.beforeAll(async ({ request }) => {
    orig = await settings(request);
});
test.afterAll(async ({ request }) => {
    await setPrefs(request, { display_name: orig.display_name, accent_color: orig.accent_color });
});

test('display name: Enter and blur save, blank reverts, capped at 100, unicode kept', async ({ page, request }) => {
    await goto(page, '/settings');
    const name = page.getByLabel('Display Name');
    await name.fill('E2E Owner');
    await name.press('Enter');
    await expect.poll(async () => (await settings(request)).display_name).toBe('E2E Owner');
    await page.reload();
    await page.getByLabel('Display Name').fill('Ünïcødé 名前 👋');
    await page.getByLabel('Display Name').blur();
    await expect.poll(async () => (await settings(request)).display_name).toBe('Ünïcødé 名前 👋');

    await page.getByLabel('Display Name').fill('   ');
    await page.getByLabel('Display Name').blur();
    await expect(page.getByLabel('Display Name')).toHaveValue('Ünïcødé 名前 👋');

    await page.getByLabel('Display Name').fill('x'.repeat(150));
    await expect(page.getByLabel('Display Name')).toHaveValue('x'.repeat(100));
});

test('accent: two picks persist across reload', async ({ page, request }) => {
    await goto(page, '/settings');
    const swatches = page.getByRole('button', { name: /^Accent / });
    await swatches.nth(1).click();
    const first = await expect.poll(async () => (await settings(request)).accent_color).not.toBe(orig.accent_color);
    void first;
    const a1 = (await settings(request)).accent_color;
    await swatches.nth(3).click();
    await expect.poll(async () => (await settings(request)).accent_color).not.toBe(a1);
    const a2 = (await settings(request)).accent_color;
    await page.reload();
    await expect(page.getByText(new RegExp(`^${a2} · `, 'i'))).toBeVisible();
});

test('theme: dark survives a reload, then back to light', async ({ page }) => {
    await goto(page, '/settings');
    const group = page.getByRole('radiogroup', { name: 'Theme mode' });
    await group.getByRole('radio', { name: /Dark/ }).click();
    await page.reload();
    expect(await page.evaluate(() => localStorage.getItem('atlas.themeMode'))).toBe('dark');
    await expect(page.getByRole('radiogroup', { name: 'Theme mode' }).getByRole('radio', { name: /Dark/ })).toHaveAttribute('aria-checked', 'true');
    await page.getByRole('radiogroup', { name: 'Theme mode' }).getByRole('radio', { name: /Light/ }).click();
    expect(await page.evaluate(() => localStorage.getItem('atlas.themeMode'))).toBe('light');
});

test('the workspace folder is not a Profile field any more', async ({ page }) => {
    await goto(page, '/settings');
    await expect(page.getByLabel('Display Name')).toBeVisible();
    await expect(page.getByLabel('Workspace Folder')).toHaveCount(0);
});

test('Manage credentials goes to the credentials page', async ({ page }) => {
    await goto(page, '/settings');
    await page.getByRole('button', { name: /Manage credentials/ }).click();
    await expect(page).toHaveURL(/\/settings\/credentials$/);
});
