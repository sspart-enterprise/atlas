// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { test, expect, type APIRequestContext } from '@playwright/test';
import { API } from '../helpers/api.js';
import { one, sql } from '../helpers/db.js';
import { caps, connectRunner, registerRunner, type FakeRunner } from '../helpers/fake-runner.js';
import { goto } from '../helpers/nav.js';
import { createProject, deleteProject, gitFixture, insertRepo } from '../helpers/projects.js';

// Required tools and "Test on my runner" (Wave 11, ADR 0049): a project asks
// for java, the caller's runner (the e2e fake, which has none) lists as
// missing it, and testing the repo's saved setup script on that runner streams
// its output (a masked value stays masked) and the verdict. No workflow run or
// agent run is created. Project prefix STP.

const NAME = `e2e-setup-${Date.now().toString(36)}`;
let runner: FakeRunner | undefined;

async function cleanup(request: APIRequestContext) {
    for (const [id] of sql(`SELECT id FROM projects WHERE issue_key_prefix = 'STP'`)) await deleteProject(request, id ?? '');
}

test.beforeAll(async ({ request }) => cleanup(request));
test.afterAll(async ({ request }) => {
    await runner?.close();
    if (runner?.runnerId) await request.delete(`${API}/api/runners/${runner.runnerId}`);
    await cleanup(request);
});

test('required tools mark the runner, and Test on my runner streams the script and its verdict', async ({ page, request }) => {
    const project = await createProject(request, 'Setup Tester', 'STP', 'Required tools and the setup test');
    const { clone } = gitFixture('stp');
    insertRepo(project.id, { id: `stp-repo-${Date.now()}`, name: 'stp', git_path: clone });
    runner = await connectRunner(await registerRunner(request, NAME), caps({ tools: { node: 'v22.11.0' } }));
    runner.setupTest = {
        progress: ['$ ./setup.sh', 'TOKEN=*** fetching deps', 'error: java: command not found'],
        result: { ok: false, exit_code: 2 },
    };
    const counts = () => `${one('SELECT count(*) FROM workflow_runs')}:${one('SELECT count(*) FROM agent_runs')}`;
    const before = counts();

    await goto(page, `/projects/${project.id}?tab=setup`);
    const tools = page.getByRole('combobox', { name: 'Required tools' });
    await tools.fill('java');
    await tools.press('Enter');
    await page.locator('section').filter({ hasText: 'Required tools' }).getByRole('button', { name: 'Save' }).click();
    await expect(page.getByRole('list', { name: 'My runners' }).getByRole('listitem').filter({ hasText: NAME })).toContainText('missing java');
    expect(one(`SELECT required_tools::text FROM projects WHERE id = '${project.id}'`)).toBe('{java}');

    await page.getByRole('button', { name: 'Edit setup scripts for stp' }).click();
    const scripts = page.getByRole('dialog');
    await scripts.getByLabel('Bash setup script').fill('./setup.sh');
    await expect(scripts.getByRole('button', { name: 'Test on my runner' })).toBeDisabled();
    await scripts.getByRole('button', { name: 'Save scripts' }).click();
    await expect(page.getByText('Setup scripts saved for stp')).toBeVisible();
    await page.getByRole('button', { name: 'Edit setup scripts for stp' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Test on my runner' }).click();

    const dialog = page.getByRole('dialog', { name: 'Test stp setup on my runner' });
    await expect(dialog.getByRole('combobox', { name: 'Runner' })).toContainText(`${NAME}`);
    await expect(dialog.getByRole('combobox', { name: 'Runner' })).toContainText('(missing java)');
    await expect(dialog.getByText(`${NAME} lacks java: setup steps that need them will fail there.`)).toBeVisible();
    await dialog.getByRole('button', { name: 'Run test' }).click();
    const log = dialog.getByRole('log', { name: 'Setup test output' });
    await expect(log).toContainText('Setup failed (exit 2)');
    for (const line of runner.setupTest.progress) await expect(log).toContainText(line);
    expect(runner.jobs.filter((j) => j.job_type === 'repo.op')).toHaveLength(1);
    expect(runner.jobs[0]?.payload).toMatchObject({ op: 'setupTest', setup: './setup.sh' });
    expect(counts()).toBe(before);
});
