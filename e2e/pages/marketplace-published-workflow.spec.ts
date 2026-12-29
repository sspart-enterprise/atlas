// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { test, expect } from '@playwright/test';
import { goto } from '../helpers/nav.js';
import { API, PROJECT_NAME, apiPost, chainGraph, createWorkflow } from '../helpers/api.js';

// A workflow an org admin published (/agents/marketplace/workflows/published/:id):
// its canvas, Export, Use in a project, and Unpublish after a confirm.

const workflows: string[] = [];

test.afterAll(async ({ request }) => {
    for (const id of workflows) await request.delete(`${API}/api/workflows/${id}`);
});

test('a published workflow: export it, use it in a project, unpublish it', async ({ page, request }) => {
    const name = `E2E Published ${Date.now().toString(36)}`;
    const wf = await createWorkflow(request, name, chainGraph({ type: 'script', label: 'Tests', command: 'true' }));
    workflows.push(wf.id);
    const entry = await apiPost<{ id: string }>(request, `/api/workflows/${wf.id}/publish`, {});

    await goto(page, '/agents/marketplace?tab=workflows');
    await page.getByRole('region', { name: 'Published by you' }).getByText(name, { exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/agents/marketplace/workflows/published/${entry.id}$`));
    await expect(page.getByRole('heading', { name, exact: true })).toBeVisible();
    await expect(page.locator('.react-flow__node')).toHaveCount(3);

    const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('link', { name: 'Export' }).click()]);
    expect(download.suggestedFilename()).toMatch(/\.zip$/);

    await page.getByRole('button', { name: 'Use in a project' }).click();
    const use = page.getByRole('dialog', { name: 'Use in a project' });
    await use.getByRole('combobox', { name: 'Project' }).click();
    await page.getByRole('option', { name: PROJECT_NAME }).click();
    await use.getByRole('button', { name: 'Add workflow' }).click();
    await expect(page).toHaveURL(/\/workflows\/[0-9a-f-]{36}$/);
    workflows.push(page.url().split('/').pop() as string);
    await expect(page.getByRole('heading', { name: `${name} (imported)`, exact: true })).toBeVisible();

    // Unpublish asks first; the entry is then gone, and the page does not ask for it again.
    await goto(page, `/agents/marketplace/workflows/published/${entry.id}`);
    await page.getByRole('button', { name: 'Unpublish' }).click();
    const confirm = page.getByRole('dialog', { name: `Unpublish ${name}?` });
    await confirm.getByRole('button', { name: 'Unpublish' }).click();
    await expect(page).toHaveURL(/\/agents\/marketplace\?tab=workflows$/);
    await expect(page.getByText(`Unpublished ${name}`)).toBeVisible();
    expect((await request.get(`${API}/api/marketplace/workflows/${entry.id}`)).status()).toBe(404);
});
