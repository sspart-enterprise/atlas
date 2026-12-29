// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { test, expect, type APIRequestContext, type Page } from '@playwright/test';
import { API, apiPost } from '../helpers/api.js';
import { sql } from '../helpers/db.js';
import { caps, connectRunner, registerRunner, type FakeRunner } from '../helpers/fake-runner.js';
import { goto } from '../helpers/nav.js';
import { createProject, deleteProject, gitFixture, insertRepo } from '../helpers/projects.js';
import { retire, seedPerson, signedInAs, type Person } from '../helpers/team.js';

// The Dashboard's Get started checklist (Wave 11), the golden path. A fresh
// member sees four steps; their runner (the e2e fake, Claude logged in) ticks
// the runner and CLI steps within one poll; being added to a project ticks the
// third; Quick change is preselected on New Task; a Task of theirs with a
// branch link (what generic-git delivery leaves, generic-git-delivery.spec.ts)
// ticks the last and the card goes. An admin sees the three organisation
// steps, hides the card, and Settings → Help brings it back. Prefix GST.

const card = (page: Page) => page.getByRole('region', { name: 'Get started' });
let member: Person | undefined;
let runner: FakeRunner | undefined;

async function cleanup(request: APIRequestContext) {
    for (const [id] of sql(`SELECT id FROM projects WHERE issue_key_prefix = 'GST'`)) {
        for (const [wf] of sql(`SELECT id FROM workflows WHERE project_id = '${id}'`)) await request.delete(`${API}/api/workflows/${wf}`);
        await deleteProject(request, id ?? '');
    }
}

test.beforeAll(async ({ request }) => cleanup(request));
test.afterAll(async ({ request }) => {
    await runner?.close();
    if (runner?.runnerId) sql(`UPDATE runners SET revoked_at = now() WHERE id = '${runner.runnerId}'`);
    await cleanup(request);
    if (member) retire(member);
});

test('a member works down the checklist and it goes away when done', async ({ browser, request }) => {
    test.setTimeout(120_000);
    member = seedPerson('Starter');
    const project = await createProject(request, 'Get Started', 'GST', 'The Get started golden path');
    insertRepo(project.id, { id: `gst-repo-${Date.now()}`, name: 'gst', git_path: gitFixture('gst').clone });
    const quick = await apiPost<{ id: string }>(request, '/api/workflows/from-template', { template_id: 'quick', project_id: project.id });

    const ctx = await signedInAs(browser, member);
    try {
        const page = await ctx.newPage();
        await goto(page, '/');
        await expect(card(page)).toContainText('0 of 4 done');
        await expect(card(page).getByRole('heading', { level: 3 })).toHaveText([
            'Install a runner on your machine',
            'Log in to an AI CLI on that runner',
            'Join a project',
            'Run your first Task to a pull request',
        ]);
        await expect(card(page).getByText('Your organisation')).toHaveCount(0);

        runner = await connectRunner(
            await registerRunner(ctx.request, `e2e-starter-${Date.now().toString(36)}`),
            caps({ claude: true, versions: { claude: '2.1.0 (Claude Code)' }, logged_in: { gh: null, glab: null, claude: true, codex: null, copilot: null, gemini: null, opencode: null } }),
        );
        // Within one poll (15 s).
        await expect(card(page)).toContainText('2 of 4 done', { timeout: 20_000 });

        await apiPost(request, `/api/projects/${project.id}/members`, { user_id: member.id, role: 'member' });
        await expect(card(page)).toContainText('3 of 4 done', { timeout: 20_000 });

        await card(page).getByRole('link', { name: 'New Task' }).click();
        await expect(page).toHaveURL(new RegExp(`/tasks/new\\?workflow=${quick.id}$`));
        await expect(page.getByRole('combobox', { name: 'Workflow' })).toContainText('Quick change');

        const task = await apiPost<{ id: string }>(ctx.request, '/api/tasks', { project_id: project.id, title: 'First change' });
        sql(`INSERT INTO item_external_links (item_id, link_kind, url, title) VALUES ('${task.id}', 'branch', 'https://git.e2e.test/acme/gst/-/tree/atlas/wf/${task.id}', 'Branch pushed')`);
        await goto(page, '/');
        await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
        await expect(card(page)).toHaveCount(0);
    } finally {
        await ctx.close();
    }
});

test('an admin sees the organisation steps, hides the card, and Settings → Help restores it', async ({ page }) => {
    await goto(page, '/');
    await expect(card(page).getByText('Your organisation')).toBeVisible();
    for (const step of ['Turn on single sign-on', 'Add a git credential']) await expect(card(page).getByRole('heading', { name: step })).toBeVisible();
    await card(page).getByRole('button', { name: 'Hide the Get started checklist' }).click();
    await expect(card(page)).toHaveCount(0);
    await page.reload();
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await expect(card(page)).toHaveCount(0);

    await goto(page, '/settings?tab=help');
    await page.getByRole('button', { name: 'Show the Get started checklist' }).click();
    await expect(page).toHaveURL(/\/$/);
    await expect(card(page)).toBeVisible();
});
