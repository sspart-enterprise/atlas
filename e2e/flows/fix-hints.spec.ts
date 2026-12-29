// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { execFileSync } from 'node:child_process';
import { chmodSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, expect, type APIRequestContext } from '@playwright/test';
import { API, apiPost, chainGraph } from '../helpers/api.js';
import { one, sql } from '../helpers/db.js';
import { goto } from '../helpers/nav.js';
import { createProject, deleteProject, gitFixture, insertRepo } from '../helpers/projects.js';
import { retire, seedPerson, signedInAs, type Person } from '../helpers/team.js';

// Fix hints (Wave 11, ADR 0049), AI off. A push the git server's pre-receive
// hook refuses parks the run: the run page shows the server-hook message with
// its Fix line, and the Task's park comment carries **Fix:**. An org budget
// below this month's spend holds a queued Task: the admin sees its hint with
// the Budgets link, a member sees the admin's name and no link. Prefix FXH.

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
let member: Person | undefined;

function analyticsSeed(clean = false): void {
    execFileSync('pnpm', ['exec', 'tsx', 'e2e/fixtures/analytics-seed.ts', ...(clean ? ['--clean'] : [])], {
        cwd: ROOT,
        env: { ...process.env, DATABASE_URL: 'postgres://atlas:atlas@localhost:5500/atlas_e2e' },
        stdio: 'pipe',
        shell: process.platform === 'win32',
    });
}

async function cleanup(request: APIRequestContext) {
    await request.put(`${API}/api/budgets`, { data: { scope: 'org', scope_id: null, monthly_usd: null } });
    for (const [id] of sql(`SELECT id FROM projects WHERE issue_key_prefix = 'FXH'`)) {
        for (const [wf] of sql(`SELECT id FROM workflows WHERE project_id = '${id}'`)) {
            sql(`DELETE FROM workflow_runs WHERE workflow_id = '${wf}'`);
            await request.delete(`${API}/api/workflows/${wf}`);
        }
        await deleteProject(request, id ?? '');
    }
}

test.describe.configure({ mode: 'serial' });
test.beforeAll(async ({ request }) => cleanup(request));
test.afterAll(async ({ request }) => {
    await cleanup(request);
    if (member) retire(member);
});

test('a push the server hook refuses parks the run with its Fix line', async ({ page, request }) => {
    test.setTimeout(120_000);
    const project = await createProject(request, 'Fix Hints', 'FXH', 'Fix hints');
    const { origin, clone } = gitFixture('fxh');
    // The server's hook says why, the way GitHub Enterprise or GitLab hooks do.
    const hook = join(origin, 'hooks', 'pre-receive');
    writeFileSync(hook, '#!/bin/sh\necho "FXH policy: every commit subject must start with a ticket key" >&2\nexit 1\n');
    chmodSync(hook, 0o755);
    // A GitHub repo (no credential: the push goes to the fixture's file origin), so the hint names GitHub.
    insertRepo(project.id, { id: `fxh-repo-${Date.now()}`, name: 'fxh', git_path: clone, git_url: 'https://github.com/atlas-e2e/fxh.git' });
    const wf = await apiPost<{ id: string }>(request, '/api/workflows', {
        name: `E2E fix hints push ${Date.now()}`,
        project_id: project.id,
        status: 'active',
        input_kind: 'item',
        trigger: 'manual',
        use_worktree: true,
        push_code: true,
        raises_pr: false,
        graph: chainGraph({ type: 'agent', agent_id: 'agent-po-writer' }),
    });
    const task = await apiPost<{ id: string }>(request, '/api/tasks', { project_id: project.id, title: 'Push past the hook' });
    expect((await request.put(`${API}/api/items/${task.id}/workflow`, { data: { workflow_id: wf.id } })).status()).toBeLessThan(300);
    const { run_id: runId } = await apiPost<{ run_id: string }>(request, `/api/workflows/${wf.id}/runs`, { item_id: task.id });
    await expect.poll(() => one(`SELECT park_hint->>'kind' FROM workflow_runs WHERE id = '${runId}'`), { timeout: 60_000, intervals: [1_000] }).toBe('push_hook');

    await goto(page, `/workflows/${wf.id}/runs/${runId}`);
    const banner = page.getByRole('alert').filter({ hasText: 'server hook refused the push' });
    await expect(banner).toContainText('FXH policy: every commit subject must start with a ticket key');
    await expect(banner).toContainText("GitHub's server hook refused the push");
    await expect(banner).toContainText("Fix: The hook's own message is in the log above");
    expect(Number(one(`SELECT count(*) FROM comments WHERE item_id = '${task.id}' AND body LIKE '%**Fix:**%'`))).toBe(1);
});

test('an org budget below spend: the admin gets the Budgets link, a member the admin names', async ({ page, browser, request }) => {
    test.setTimeout(120_000);
    analyticsSeed();
    try {
        const projectId = one(`SELECT id FROM projects WHERE issue_key_prefix = 'FXH'`);
        member = seedPerson('Fixer');
        await apiPost(request, `/api/projects/${projectId}/members`, { user_id: member.id, role: 'member' });
        const name = `E2E fix hints budget ${Date.now()}`;
        const wf = await apiPost<{ id: string }>(request, '/api/workflows', {
            name,
            project_id: projectId,
            status: 'active',
            input_kind: 'item',
            trigger: 'manual',
            use_worktree: true,
            push_code: false,
            raises_pr: false,
            graph: chainGraph({ type: 'agent', agent_id: 'agent-po-writer' }),
        });
        expect((await request.put(`${API}/api/budgets`, { data: { scope: 'org', scope_id: null, monthly_usd: 0.01 } })).status()).toBeLessThan(300);
        // The member's own Task: members see only their own work in the queue (ADR 0058).
        const task = await apiPost<{ id: string }>(request, '/api/tasks', { project_id: projectId, title: 'Held by the budget' });
        expect((await request.patch(`${API}/api/tasks/${task.id}`, { data: { owner_user_id: member.id } })).status()).toBeLessThan(300);
        expect((await request.patch(`${API}/api/tasks/${task.id}/status`, { data: { status: 'ready' } })).status()).toBeLessThan(300);
        expect((await request.put(`${API}/api/items/${task.id}/workflow`, { data: { workflow_id: wf.id } })).status()).toBeLessThan(300);

        await goto(page, '/queue');
        const card = page.getByRole('region', { name, exact: true });
        await expect(card.getByText(/Raise or remove the budget in Admin → Budgets/)).toBeVisible({ timeout: 20_000 });
        await expect(card.getByRole('link', { name: 'Budgets' })).toHaveAttribute('href', '/admin/budgets');

        const ctx = await signedInAs(browser, member);
        try {
            const mine = await ctx.newPage();
            await goto(mine, '/queue');
            const theirs = mine.getByRole('region', { name, exact: true });
            await expect(theirs.getByText('Ask an org admin (E2E Admin) to raise it, or wait for next month.')).toBeVisible({ timeout: 20_000 });
            await expect(theirs.getByRole('link', { name: 'Budgets' })).toHaveCount(0);
        } finally {
            await ctx.close();
        }
    } finally {
        analyticsSeed(true);
    }
});
