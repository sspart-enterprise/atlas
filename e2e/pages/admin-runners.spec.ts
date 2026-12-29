// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { test, expect } from '@playwright/test';
import { goto, rowMenu } from '../helpers/nav.js';
import { API } from '../helpers/api.js';
import { caps, connectRunner, registerRunner, type FakeRunner } from '../helpers/fake-runner.js';

// Admin → Runners (/admin/runners): every runner on the install. An org admin
// edits a runner's labels and Tasks at once, and revokes it after a confirm.

const NAME = `e2e-admin-runner-${Date.now().toString(36)}`;
let runner: FakeRunner | undefined;

test.afterAll(async ({ request }) => {
    await runner?.close();
    if (runner?.runnerId) await request.delete(`${API}/api/runners/${runner.runnerId}`);
});

test('an org admin edits a runner and revokes it after a confirm', async ({ page, request }) => {
    runner = await connectRunner(await registerRunner(request, NAME), caps({ claude: true }));

    await goto(page, '/admin/runners');
    const row = page.getByRole('row', { name: new RegExp(NAME) });
    await expect(row.getByText('Online')).toBeVisible();

    await row.getByRole('button', { name: /^Edit/ }).click();
    const dialog = page.getByRole('dialog', { name: `Edit runner ${NAME}` });
    const save = dialog.getByRole('button', { name: 'Save' });
    await dialog.getByLabel('Tasks at once').fill('0');
    await expect(save).toBeDisabled();
    await dialog.getByLabel('Tasks at once').fill('3');
    await dialog.getByLabel('Labels').fill('gpu, linux');
    await save.click();
    await expect(dialog).toHaveCount(0);
    await expect(row.getByText('gpu')).toBeVisible();
    const saved = (await (await request.get(`${API}/api/runners/${runner.runnerId}`)).json()) as { labels: string[]; max_parallel_jobs: number };
    expect(saved).toMatchObject({ labels: ['gpu', 'linux'], max_parallel_jobs: 3 });

    // Revoke asks first; Cancel keeps it.
    await rowMenu(row, 'Revoke');
    const confirm = page.getByRole('dialog', { name: `Revoke ${NAME}?` });
    await confirm.getByRole('button', { name: 'Cancel' }).click();
    await expect(row.getByText('Online')).toBeVisible();
    await rowMenu(row, 'Revoke');
    await page.getByRole('dialog').getByRole('button', { name: 'Revoke runner' }).click();
    await expect(row.getByText('Revoked')).toBeVisible();
    await expect(row.getByRole('button', { name: /^Edit/ })).toHaveCount(0);
});
