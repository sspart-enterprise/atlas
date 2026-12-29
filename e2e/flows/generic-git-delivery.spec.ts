// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { execFileSync } from 'node:child_process';
import { test, expect, type APIRequestContext } from '@playwright/test';
import { goto } from '../helpers/nav.js';
import { API, apiGet, apiPost, chainGraph } from '../helpers/api.js';
import { one, sql } from '../helpers/db.js';
import { createProject, deleteProject, gitFixture, insertRepo } from '../helpers/projects.js';

// Generic git delivery end to end (Wave 6a): a repo on a host no provider
// claims is push only. A Task on a raises_pr workflow (AI off: agent steps are
// simulated passes) pushes its branch to the bare origin, opens no PR, goes to
// review, links the branch from the repo's Branch link template and posts the
// run receipt as a Task comment. The repo's git_url is only metadata here: the
// fixture clone's origin is a local bare repo. Project prefix GGD; removed after.

const HOST_URL = 'https://git.e2e.test/acme/ggd';
const TEMPLATE = 'https://git.e2e.test/{owner}/{repo}/src/branch/{branch}';
const CRED = 'e2e-generic-delivery';
const NO_PR = 'This git host has no pull-request support in Atlas: open the PR on the host and mark the Task done when it merges.';

async function cleanup(request: APIRequestContext) {
    for (const [id] of sql(`SELECT id FROM projects WHERE issue_key_prefix = 'GGD'`)) {
        for (const [wf] of sql(`SELECT id FROM workflows WHERE project_id = '${id}'`)) {
            sql(`DELETE FROM workflow_runs WHERE workflow_id = '${wf}'`);
            await request.delete(`${API}/api/workflows/${wf}`);
        }
        await deleteProject(request, id ?? '');
    }
    for (const [id] of sql(`SELECT id FROM credentials WHERE label = '${CRED}'`)) await request.delete(`${API}/api/credentials/${id}`);
}

test.beforeAll(async ({ request }) => cleanup(request));
test.afterAll(async ({ request }) => cleanup(request));

test.describe('Generic git delivery', () => {
    test('a Task on a generic host ends at "Branch pushed" with its link and the receipt', async ({ page, request }) => {
        test.setTimeout(180_000);
        const project = await createProject(request, 'Gideon Git', 'GGD', 'Delivery to a push-only git host');
        const { origin, clone } = gitFixture('ggd');
        // A push needs a credential of the repo's provider; over the file origin it is never sent.
        const cred = await request.post(`${API}/api/credentials`, { data: { label: CRED, kind: 'pat', host: 'generic', username: 'ci-bot', token: 'e2e-generic-pw' } });
        expect(cred.status(), await cred.text()).toBeLessThan(300);
        const credId = ((await cred.json()) as { id: string }).id;
        insertRepo(project.id, { id: `ggd-repo-${Date.now()}`, name: 'ggd', git_path: clone, git_url: `${HOST_URL}.git`, credential_id: credId });

        // The Repos tab says push only; Edit sets the branch link.
        await goto(page, `/projects/${project.id}?tab=repos`);
        const row = page.getByTestId('repo-row-ggd');
        await expect(row).toContainText('Generic git: push only');
        await row.getByRole('button', { name: 'Actions for ggd' }).click();
        await page.getByRole('menuitem', { name: 'Edit' }).click();
        const dialog = page.getByRole('dialog');
        await dialog.getByLabel('Branch link').fill(TEMPLATE);
        await dialog.getByRole('button', { name: 'Save' }).click();
        await expect(dialog).toBeHidden();
        expect(one(`SELECT branch_url_template FROM project_repos WHERE project_id = '${project.id}'`)).toBe(TEMPLATE);

        const wf = await apiPost<{ id: string }>(request, '/api/workflows', {
            name: `E2E generic delivery ${Date.now()}`,
            project_id: project.id,
            status: 'active',
            input_kind: 'item',
            trigger: 'manual',
            use_worktree: true,
            push_code: true,
            raises_pr: true,
            // Simulated agents change nothing, and a Task that changes nothing gets no PR.
            graph: chainGraph({ type: 'script', label: 'Change', command: 'echo 1.0.0 > VERSION' }, { type: 'agent', agent_id: 'agent-po-writer' }),
        });
        const task = await apiPost<{ id: string }>(request, '/api/tasks', { project_id: project.id, title: 'Add a --version flag' });
        const queued = await request.put(`${API}/api/items/${task.id}/workflow`, { data: { workflow_id: wf.id } });
        expect(queued.status()).toBeLessThan(300);
        const { run_id: runId } = await apiPost<{ run_id: string }>(request, `/api/workflows/${wf.id}/runs`, { item_id: task.id });

        // The park reason rides along so a parked delivery says why.
        const status = async () =>
            `${(await apiGet<{ status: string }>(request, `/api/tasks/${task.id}`)).status}${one(`SELECT coalesce(park_reason, '') FROM workflow_runs WHERE id = '${runId}'`)}`;
        await expect.poll(status, { timeout: 60_000, intervals: [1_000] }).toBe('in_review');
        const branch = one(`SELECT branch FROM workflow_runs WHERE id = '${runId}'`);
        expect(one(`SELECT coalesce(pr_url, '') FROM items WHERE id = '${task.id}'`)).toBe('');
        expect(one(`SELECT count(*) FROM item_external_links WHERE item_id = '${task.id}' AND link_kind = 'pull_request'`)).toBe('0');

        // The bare origin holds the pushed branch.
        const refs = execFileSync('git', ['-C', origin, 'for-each-ref', '--format=%(refname:short)', 'refs/heads/'], { encoding: 'utf8' });
        expect(refs.split('\n')).toContain(branch);

        // The Task page: Branch pushed, linking the branch on the host, and the no-PR line.
        const href = `${HOST_URL}/src/branch/${branch.split('/').map(encodeURIComponent).join('/')}`;
        await goto(page, `/tasks/${task.id}`);
        // The rail row and the comment's bold lead both say it.
        await expect(page.getByText('Branch pushed', { exact: true })).toHaveCount(2);
        await expect(page.getByRole('link', { name: branch, exact: true })).toHaveAttribute('href', href);
        await expect(page.getByText(NO_PR)).toBeVisible();
        // The receipt, as a Task comment.
        expect(one(`SELECT count(*) FROM comments WHERE item_id = '${task.id}' AND body LIKE '**Branch pushed**%' AND body LIKE '%## Run receipt%'`)).toBe('1');
        await expect(page.getByRole('heading', { name: 'Run receipt' }).first()).toBeVisible();
    });
});
