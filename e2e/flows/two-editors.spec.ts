// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { test, expect, type Browser, type Page } from '@playwright/test';
import { goto } from '../helpers/nav.js';
import { API, E2E_ORIGIN_URL, chainGraph, createTask, createWorkflow } from '../helpers/api.js';

// Two tabs on the same thing: what one saves shows up in the other without a
// reload, and a workflow save can no longer silently undo the other's.

const workflows: string[] = [];

test.afterAll(async ({ request }) => {
    for (const id of workflows) await request.delete(`${API}/api/workflows/${id}`);
});

/** A second signed-in tab (same admin, its own browser context). */
async function otherTab(browser: Browser): Promise<Page> {
    const ctx = await browser.newContext({ storageState: 'e2e-logs/auth.json', baseURL: E2E_ORIGIN_URL });
    return ctx.newPage();
}

test('a task edit and a comment from another tab appear without a reload', async ({ page, request, browser }) => {
    const task = await createTask(request, `Two tabs ${Date.now().toString(36)}`);
    await goto(page, `/tasks/${task.id}`);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();

    const other = await otherTab(browser);
    expect((await other.request.patch(`${API}/api/tasks/${task.id}`, { data: { title: 'Renamed in the other tab', description: 'Edited there' } })).status()).toBe(200);
    await expect(page.getByRole('heading', { level: 1, name: 'Renamed in the other tab' })).toBeVisible();
    await expect(page.getByRole('paragraph').filter({ hasText: /^Edited there$/ })).toBeVisible();

    const posted = await other.request.post(`${API}/api/comments`, {
        data: { author: 'owner', issue_type: 'task', issue_id: task.id, body: 'Comment from the other tab' },
    });
    expect(posted.status()).toBe(201);
    await expect(page.getByText('Comment from the other tab')).toBeVisible();
    const { id } = (await posted.json()) as { id: number };
    expect((await other.request.delete(`${API}/api/comments/${id}`)).status()).toBe(204);
    await expect(page.getByText('Comment from the other tab')).toHaveCount(0);
    await other.context().close();
});

test('a workflow save based on an older version is refused, keeps the draft, and loads theirs on request', async ({ page, request, browser }) => {
    const name = `Two editors ${Date.now().toString(36)}`;
    const wf = await createWorkflow(request, name, chainGraph({ type: 'script', label: 'Tests', command: 'true' }));
    workflows.push(wf.id);
    await goto(page, `/workflows/${wf.id}`, { allow: [/409 \(Conflict\)/] });
    await expect(page.getByTestId('workflow-canvas')).toBeVisible();
    await page.getByLabel('Name').fill(`${name} (mine)`);
    await expect(page.getByText('Unsaved changes')).toBeVisible();

    const other = await otherTab(browser);
    expect((await other.request.patch(`${API}/api/workflows/${wf.id}`, { data: { name: `${name} (theirs)` } })).status()).toBe(200);
    await other.context().close();

    await page.getByRole('button', { name: 'Save' }).click();
    await expect(page.getByRole('status').getByText('Someone else saved this workflow', { exact: true })).toBeVisible();
    await expect(page.getByLabel('Name')).toHaveValue(`${name} (mine)`);
    expect((await (await request.get(`${API}/api/workflows/${wf.id}`)).json()).name).toBe(`${name} (theirs)`);

    await page.getByRole('button', { name: 'Load their version' }).click();
    await expect(page.getByLabel('Name')).toHaveValue(`${name} (theirs)`);
    await expect(page.getByText('Unsaved changes')).toHaveCount(0);
});
