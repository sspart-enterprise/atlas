// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { test, expect, type Page } from '@playwright/test';
import { goto } from '../helpers/nav.js';
import { API, PROJECT_NAME } from '../helpers/api.js';

// /workflows: New workflow from Blank and from a template opens the builder,
// a file that is not a bundle is refused in plain words, and Delete asks
// first. (flows/workflow-export-import.spec.ts covers a real import.)

const created: string[] = [];

test.afterAll(async ({ request }) => {
    for (const id of created) await request.delete(`${API}/api/workflows/${id}`);
});

async function newWorkflow(page: Page, template: string): Promise<string> {
    await goto(page, '/workflows');
    await page.getByRole('button', { name: /New workflow/ }).first().click();
    const dialog = page.getByRole('dialog', { name: 'New workflow' });
    const create = dialog.getByRole('button', { name: 'Create workflow' });
    await expect(create).toBeDisabled();
    await dialog.getByRole('combobox', { name: 'Project' }).click();
    await page.getByRole('option', { name: PROJECT_NAME }).click();
    await dialog.getByText(template, { exact: true }).click();
    await create.click();
    await expect(page).toHaveURL(/\/workflows\/[0-9a-f-]{36}$/);
    const id = page.url().split('/').pop() as string;
    created.push(id);
    return id;
}

test('New workflow from Blank opens the builder with Start and End', async ({ page }) => {
    await newWorkflow(page, 'Blank');
    await expect(page.getByTestId('workflow-canvas')).toBeVisible();
    await expect(page.locator('.react-flow__node')).toHaveCount(2);
});

test('New workflow from a template opens its steps', async ({ page }) => {
    await newWorkflow(page, 'Quick change');
    await expect(page.locator('.react-flow__node').filter({ hasText: 'Coder' })).toHaveCount(1);
    await expect(page.locator('.react-flow__node').filter({ hasText: 'Code Reviewer' })).toHaveCount(1);
});

test('a file that is not a bundle is refused in plain words', async ({ page }) => {
    await goto(page, '/workflows', { allow: [/400 \(Bad Request\)/] });
    await page.getByRole('button', { name: /Import$/ }).click();
    const dialog = page.getByRole('dialog', { name: 'Import workflow' });
    await dialog.getByRole('combobox', { name: 'Project' }).click();
    await page.getByRole('option', { name: PROJECT_NAME }).click();
    await dialog.locator('input[type=file]').setInputFiles({ name: 'notes.zip', mimeType: 'application/zip', buffer: Buffer.from('not a zip') });
    await dialog.getByRole('button', { name: 'Import', exact: true }).click();
    await expect(dialog.getByText('Workflow bundle: not a valid zip archive. Pick the .zip Atlas exported.')).toBeVisible();
});

test('Delete asks first, then the workflow is gone from the list', async ({ page }) => {
    const id = await newWorkflow(page, 'Blank');
    await page.getByRole('button', { name: 'Delete workflow' }).click();
    const confirm = page.getByRole('dialog', { name: 'Delete workflow?' });
    await confirm.getByRole('button', { name: 'Cancel' }).click();
    await expect(page).toHaveURL(new RegExp(`/workflows/${id}$`));
    await page.getByRole('button', { name: 'Delete workflow' }).click();
    await page.getByRole('dialog', { name: 'Delete workflow?' }).getByRole('button', { name: 'Delete' }).click();
    await expect(page).toHaveURL(/\/workflows$/);
    await expect(page.locator(`a[href="/workflows/${id}"]`)).toHaveCount(0);
});
