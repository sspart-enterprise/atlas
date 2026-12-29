// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { test, expect } from '@playwright/test';
import { goto } from '../helpers/nav.js';
import { API, chainGraph, createTask, createWorkflow } from '../helpers/api.js';

// The e2e seed creates Task ETM-1 ("E2E linked task") with one sub-task.

test.describe('/tasks', () => {
    test('renders without console errors and lists the seeded Task', async ({ page }) => {
        await goto(page, '/tasks');
        await expect(page.getByRole('heading', { name: /Tasks/i }).first()).toBeVisible();
        await expect(page.getByText('E2E linked task').first()).toBeVisible();
    });

    test('"New Task" navigates to /tasks/new', async ({ page }) => {
        await goto(page, '/tasks');
        await page.getByRole('button', { name: /New Task/i }).first().click();
        await expect(page).toHaveURL(/\/tasks\/new$/);
    });

    test('clicking a Task row opens its detail page', async ({ page }) => {
        await goto(page, '/tasks');
        await page.getByText('E2E linked task').first().click();
        await expect(page).toHaveURL(/\/tasks\/ETM-1$/);
    });

    test.describe('bulk queue', () => {
        const name = `E2E bulk workflow ${Date.now()}`;
        let workflowId = '';
        const taskIds: string[] = [];

        test.afterAll(async ({ request }) => {
            for (const id of taskIds) await request.delete(`${API}/api/tasks/${id}`);
            if (workflowId) await request.delete(`${API}/api/workflows/${workflowId}`);
        });

        test('queues two selected draft Tasks for a workflow, and /queue lists both under it', async ({ page, request }) => {
            workflowId = (await createWorkflow(request, name, chainGraph({ type: 'agent', agent_id: 'agent-po-writer' }))).id;
            const titles = [`E2E bulk A ${Date.now()}`, `E2E bulk B ${Date.now()}`];
            for (const title of titles) taskIds.push((await createTask(request, title)).id);

            await goto(page, '/tasks');
            for (const id of taskIds) await page.getByRole('checkbox', { name: `Select ${id}` }).check();
            const bar = page.getByRole('region', { name: 'Bulk actions' });
            await expect(bar.getByText('2 selected')).toBeVisible();
            await bar.getByRole('combobox', { name: 'Workflow' }).selectOption({ label: name });
            await bar.getByRole('button', { name: 'Queue' }).click();
            await expect(page.getByText(`Queued 2 Tasks for ${name}`)).toBeVisible();

            await goto(page, '/queue');
            const card = page.getByRole('region', { name, exact: true });
            for (const title of titles) await expect(card.getByText(title)).toBeVisible();
        });
    });
});
