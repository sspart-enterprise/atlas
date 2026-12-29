// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { test, expect } from '@playwright/test';
import { goto } from '../helpers/nav.js';
import { API, PROJECT_NAME, chainGraph, createTask, createWorkflow } from '../helpers/api.js';

test.describe('/queue', () => {
    test('renders without console errors', async ({ page }) => {
        await goto(page, '/queue');
        await expect(page.getByRole('heading', { name: /queue/i }).first()).toBeVisible();
    });

    test('shows the workflow counter strip and project filter', async ({ page }) => {
        await goto(page, '/queue');
        await expect(page.getByText(/\d+ running · \d+ queued · \d+ waiting on you · \d+ need a workflow/)).toBeVisible();
        await expect(page.getByRole('combobox', { name: 'Project' })).toBeVisible();
    });

    test('lists workflow cards, or points at /workflows when there are none', async ({ page }) => {
        await goto(page, '/queue');
        const empty = page.getByRole('link', { name: 'Go to workflows' });
        const card = page.getByRole('progressbar', { name: /running slots/ }).first();
        await expect(empty.or(card)).toBeVisible();
    });

    test.describe('a ready Task without a workflow', () => {
        const name = `E2E queue workflow ${Date.now()}`;
        let workflowId = '';
        let taskId = '';

        test.afterAll(async ({ request }) => {
            if (taskId) await request.delete(`${API}/api/tasks/${taskId}`);
            if (workflowId) await request.delete(`${API}/api/workflows/${workflowId}`);
        });

        test('is picked into a workflow card from "Needs a workflow"', async ({ page, request }) => {
            workflowId = (await createWorkflow(request, name, chainGraph({ type: 'agent', agent_id: 'agent-po-writer' }))).id;
            const task = await createTask(request, 'E2E queue task');
            taskId = task.id;
            const ready = await request.patch(`${API}/api/tasks/${taskId}/status`, { data: { status: 'ready' } });
            expect(ready.status(), await ready.text()).toBeLessThan(300);

            await goto(page, '/queue');
            const card = page.getByRole('region', { name, exact: true });
            await expect(card.getByText(`${PROJECT_NAME} · Manual`)).toBeVisible();
            await expect(card.getByText('Nothing running or queued.', { exact: false })).toBeVisible();

            const unassigned = page.getByRole('region', { name: 'Needs a workflow' });
            await expect(unassigned.getByText('E2E queue task')).toBeVisible();
            await unassigned.getByRole('combobox', { name: `Workflow for ${taskId}` }).click();
            await page.getByRole('option', { name }).click();

            await expect(card.getByText('E2E queue task')).toBeVisible();
            await expect(card.getByText('Manual: these wait until you start them.')).toBeVisible();
            await expect(card.getByRole('button', { name: 'Start now' })).toBeVisible();
            await expect(unassigned.getByText('E2E queue task')).toBeHidden();
        });
    });

    test.describe('priority order', () => {
        const name = `E2E queue priority ${Date.now()}`;
        let workflowId = '';
        const taskIds: string[] = [];

        test.afterAll(async ({ request }) => {
            for (const id of taskIds) await request.delete(`${API}/api/tasks/${id}`);
            if (workflowId) await request.delete(`${API}/api/workflows/${workflowId}`);
        });

        test('lists an urgent Task queued second ahead of a low one queued first', async ({ page, request }) => {
            workflowId = (await createWorkflow(request, name, chainGraph({ type: 'agent', agent_id: 'agent-po-writer' }))).id;
            // The workflow is manual, so queued Tasks wait and keep their order.
            for (const [title, priority] of [['E2E low first', 'low'], ['E2E urgent second', 'urgent']] as const) {
                const task = await createTask(request, title);
                taskIds.push(task.id);
                const set = await request.patch(`${API}/api/tasks/${task.id}`, { data: { priority } });
                expect(set.status(), await set.text()).toBeLessThan(300);
                const ready = await request.patch(`${API}/api/tasks/${task.id}/status`, { data: { status: 'ready' } });
                expect(ready.status(), await ready.text()).toBeLessThan(300);
                const queued = await request.put(`${API}/api/items/${task.id}/workflow`, { data: { workflow_id: workflowId } });
                expect(queued.status(), await queued.text()).toBeLessThan(300);
            }

            await goto(page, '/queue');
            const rows = page.getByRole('region', { name, exact: true }).getByRole('listitem').filter({ hasText: 'E2E ' });
            await expect(rows).toHaveCount(2);
            await expect(rows.nth(0)).toContainText('E2E urgent second');
            await expect(rows.nth(0)).toContainText('Urgent');
            await expect(rows.nth(1)).toContainText('E2E low first');
        });
    });

    test.describe('wait reasons', () => {
        const name = `E2E queue reasons ${Date.now()}`;
        let workflowId = '';
        const taskIds: string[] = [];

        test.afterAll(async ({ request }) => {
            for (const id of taskIds) await request.delete(`${API}/api/tasks/${id}`);
            if (workflowId) await request.delete(`${API}/api/workflows/${workflowId}`);
        });

        test('says a queued Task waits for the Task it depends on', async ({ page, request }) => {
            workflowId = (await createWorkflow(request, name, chainGraph({ type: 'agent', agent_id: 'agent-po-writer' }))).id;
            for (const title of ['E2E dep A', 'E2E dep B']) {
                const task = await createTask(request, title);
                taskIds.push(task.id);
                const ready = await request.patch(`${API}/api/tasks/${task.id}/status`, { data: { status: 'ready' } });
                expect(ready.status(), await ready.text()).toBeLessThan(300);
                const queued = await request.put(`${API}/api/items/${task.id}/workflow`, { data: { workflow_id: workflowId } });
                expect(queued.status(), await queued.text()).toBeLessThan(300);
            }
            const [a, b] = taskIds as [string, string];
            const link = await request.post(`${API}/api/issues/task/${b}/links`, {
                data: { to_type: 'task', to_id: a, relation_type: 'depends_on' },
            });
            expect(link.status(), await link.text()).toBeLessThan(300);

            await goto(page, '/queue');
            const rows = page.getByRole('region', { name, exact: true }).getByRole('listitem');
            await expect(rows.filter({ hasText: 'E2E dep B' })).toContainText(`Waiting for ${a} to be done`);
            await expect(rows.filter({ hasText: 'E2E dep A' })).not.toContainText('Waiting for');
        });
    });
});
