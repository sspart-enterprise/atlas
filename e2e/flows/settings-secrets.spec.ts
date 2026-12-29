// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { test, expect } from '@playwright/test';
import { goto } from '../helpers/nav.js';
import { API, apiGet } from '../helpers/api.js';

// Admin → Shared secrets: add, edit twice, rename, validation, delete.

const secretValue = async (request: import('@playwright/test').APIRequestContext, key: string) => {
    const res = await request.get(`${API}/api/environment-secrets/${key}/value`);
    return res.ok() ? ((await res.json()) as { value: string }).value : null;
};

test.afterAll(async ({ request }) => {
    await request.put(`${API}/api/environment-secrets`, { data: { vars: [] } });
});

test.describe('Shared secrets', () => {
    test('add, edit twice, rename, validate and delete', async ({ page, request }) => {
        await request.put(`${API}/api/environment-secrets`, { data: { vars: [] } });
        await goto(page, '/admin/secrets');
        const save = page.getByRole('button', { name: 'Save', exact: true });

        await page.getByRole('button', { name: /Add secret/ }).click();
        await page.getByPlaceholder('UPPER_SNAKE_CASE').fill('e2e_token');
        await expect(page.getByPlaceholder('UPPER_SNAKE_CASE')).toHaveValue('E2E_TOKEN');
        await expect(page.getByText('"E2E_TOKEN" needs a value')).toBeVisible();
        await expect(save).toBeDisabled();
        await page.getByPlaceholder('value').fill('one');
        await save.click();
        await expect.poll(() => secretValue(request, 'E2E_TOKEN')).toBe('one');

        for (const next of ['two', 'three']) {
            await page.reload();
            await page.getByPlaceholder(/click Reveal/).fill(next);
            await page.getByRole('button', { name: 'Save', exact: true }).click();
            await expect.poll(() => secretValue(request, 'E2E_TOKEN')).toBe(next);
        }

        await page.reload();
        await page.getByPlaceholder('UPPER_SNAKE_CASE').fill('E2E_RENAMED');
        await page.getByRole('button', { name: 'Save', exact: true }).click();
        await expect.poll(() => secretValue(request, 'E2E_RENAMED')).toBe('three');
        expect(await secretValue(request, 'E2E_TOKEN')).toBeNull();

        await page.getByRole('button', { name: /Add secret/ }).click();
        await page.getByPlaceholder('UPPER_SNAKE_CASE').last().fill('E2E_RENAMED');
        await page.getByPlaceholder('value').last().fill('x');
        await expect(page.getByText(/is duplicated/)).toBeVisible();
        await expect(page.getByRole('button', { name: 'Save', exact: true })).toBeDisabled();
        await page.getByRole('button', { name: 'Delete this secret' }).last().click();

        await page.getByRole('button', { name: 'Delete this secret' }).click();
        await page.getByRole('button', { name: 'Save', exact: true }).click();
        await expect.poll(async () => (await apiGet<{ vars: unknown[] }>(request, '/api/environment-secrets')).vars).toHaveLength(0);
    });
});

test('secrets: unicode values round-trip; reveal shows them', async ({ page, request }) => {
    await request.put(`${API}/api/environment-secrets`, { data: { vars: [] } });
    await goto(page, '/admin/secrets');
    await page.getByRole('button', { name: /Add secret/ }).click();
    await page.getByPlaceholder('UPPER_SNAKE_CASE').fill('E2E_UNICODE');
    await page.getByPlaceholder('value').fill('pässwörd 🔑 = "quoted" & <tag>');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect.poll(() => secretValue(request, 'E2E_UNICODE')).toBe('pässwörd 🔑 = "quoted" & <tag>');
    await page.reload();
    await page.getByRole('button', { name: /Reveal/ }).first().click();
    await expect(page.locator('input[value="pässwörd 🔑 = \\"quoted\\" & <tag>"]')).toBeVisible();
});
