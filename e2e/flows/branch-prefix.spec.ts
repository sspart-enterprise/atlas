// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { execFileSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import { test, expect, type APIRequestContext } from '@playwright/test';
import { goto } from '../helpers/nav.js';
import { API } from '../helpers/api.js';
import { one, sql } from '../helpers/db.js';
import { createProject, deleteProject, gitFixture, insertRepo } from '../helpers/projects.js';

// A project's branch prefix (migration 009): set on the Setup tab, it names the
// branches Atlas creates there. Its own project (prefix BPX), so the seed
// project's `atlas/` branches stay what other specs expect.

const NAME = 'Branch Prefix';
let projectId = '';
let git = { origin: '', clone: '' };

async function cleanup(request: APIRequestContext) {
    for (const [id] of sql(`SELECT id FROM projects WHERE issue_key_prefix = 'BPX'`)) {
        sql(`DELETE FROM cli_sessions WHERE project_id = '${id}'`);
        await deleteProject(request, id ?? '');
    }
}

test.beforeAll(async ({ request }) => {
    await cleanup(request);
    projectId = (await createProject(request, NAME, 'BPX')).id;
    git = gitFixture('bpx');
    insertRepo(projectId, { id: `${projectId}-r`, name: 'bpx', git_path: git.clone, git_url: git.origin });
});
test.afterAll(async ({ request }) => cleanup(request));

test('the Setup tab saves a branch prefix and a new terminal branch uses it', async ({ page, request }) => {
    await goto(page, `/projects/${projectId}?tab=setup`);
    const field = page.getByRole('textbox', { name: 'Branch prefix' });
    // The Setup tab has two Save buttons since 31754ed0 (Required tools): take the one after the field.
    const save = field.locator('xpath=following::button[normalize-space()="Save"][1]');
    await expect(field).toHaveValue('atlas');
    await expect(page.getByText('atlas/wf/BPX-12')).toBeVisible();
    await expect(save).toBeDisabled();

    await field.fill('Acme/x');
    await expect(page.getByText(/no slash/)).toBeVisible();
    await expect(save).toBeDisabled();

    await field.fill('acme');
    await expect(page.getByText('acme/wf/BPX-12')).toBeVisible();
    await save.click();
    await expect(page.getByText('Branch prefix saved', { exact: true }).first()).toBeVisible();
    expect(one(`SELECT branch_prefix FROM projects WHERE id = '${projectId}'`)).toBe('acme');

    const res = await request.post(`${API}/api/cli/sessions`, { data: { project_id: projectId, title: 'BPX prefix' } });
    expect(res.status(), await res.text()).toBe(201);
    const session = (await res.json()) as { id: string; worktree_branch: string; worktree_path: string | null };
    try {
        expect(session.worktree_branch).toMatch(/^acme\/terminal\/[0-9a-f]{8}$/);
        expect(execFileSync('git', ['-C', git.clone, 'branch', '--list', session.worktree_branch], { encoding: 'utf8' })).toContain(session.worktree_branch);
    } finally {
        await request.delete(`${API}/api/cli/sessions/${session.id}`);
        if (session.worktree_path) {
            try {
                execFileSync('git', ['-C', git.clone, 'worktree', 'remove', '--force', session.worktree_path], { stdio: 'pipe' });
            } catch {
                rmSync(session.worktree_path, { recursive: true, force: true });
            }
        }
    }
});
