// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { execFileSync } from 'node:child_process';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, expect, type APIRequestContext, type Page } from '@playwright/test';
import { goto } from '../helpers/nav.js';
import { API, apiPost } from '../helpers/api.js';
import { one, sql } from '../helpers/db.js';
import { fakeGhCalls, fakeGithubBranches } from '../helpers/fake-github.js';
import {
    createWf,
    dropForeachProject,
    getRun,
    graphOf,
    liveChildren,
    makeForeachProject,
    scratchDir,
    startProjectRun,
    statusOf,
    waitRun,
    type ForeachProject,
    type RunDetail,
} from '../helpers/foreach.js';

// ADR 0059 calls 1-4, 6, 8 and 11 through the real engine (in-process
// executor) and the run page: a repo run that needs the Owner frees its slot,
// the parent parks foreach_failed or takes its fail edge, Retry failed and
// re-entry rerun only the failed repos, Cancel all waiting, Stop cancels the
// children and pushes their committed work, a repo deleted mid-batch, and a
// repo held by a Task showing why it waits. Project prefix FEF.

const PREFIX = 'FEF';
const NAMES = ['fef-a', 'fef-b', 'fef-c'];
let project: ForeachProject;
/** Present: the gate Script lets fef-a through. */
let allow = '';

test.beforeAll(async ({ request }) => {
    project = await makeForeachProject(request, PREFIX, NAMES.map((name) => ({ name })));
    allow = join(scratchDir(PREFIX), 'allow-a');
});

test.afterAll(async ({ request }) => {
    await dropForeachProject(request, PREFIX, NAMES);
});

test.beforeEach(() => {
    rmSync(allow, { force: true });
});

/** A loop workflow: Start → gate (fef-a fails until `allow` exists) → `then` → End. */
async function gatedLoop(request: APIRequestContext, name: string, then = 'true', delivery: { push_code?: boolean; raises_pr?: boolean } = {}): Promise<string> {
    return (
        await createWf(request, {
            name,
            project_id: project.id,
            input_kind: 'repo',
            ...delivery,
            graph: graphOf(
                [
                    { id: 'start', type: 'start' },
                    { id: 'gate', type: 'script', label: 'gate', command: `test "$ATLAS_VAR_REPO_NAME" != fef-a || test -f '${allow}'` },
                    { id: 'work', type: 'script', label: 'work', command: then },
                    { id: 'end', type: 'end' },
                ],
                [
                    { source: 'start', target: 'gate' },
                    { source: 'gate', target: 'work' },
                    { source: 'work', target: 'end' },
                ],
            ),
        })
    ).id;
}

/** A project workflow: Start → For each (loop, max_parallel) → End, with an optional fail edge to an Owner step that loops back. */
async function parentOf(request: APIRequestContext, name: string, loopId: string, opts: { maxParallel?: number; ownerLoop?: boolean } = {}): Promise<string> {
    const nodes = [
        { id: 'start', type: 'start' },
        { id: 'each', type: 'foreach', label: 'Each repo', sub_workflow_id: loopId, max_parallel: opts.maxParallel ?? 3 },
        ...(opts.ownerLoop ? [{ id: 'fix', type: 'owner' }] : []),
        { id: 'end', type: 'end' },
    ];
    const edges: Array<{ source: string; target: string; kind?: 'pass' | 'fail' }> = [
        { source: 'start', target: 'each' },
        { source: 'each', target: 'end' },
        ...(opts.ownerLoop ? [{ source: 'each', target: 'fix', kind: 'fail' as const }, { source: 'fix', target: 'each' }] : []),
    ];
    return (await createWf(request, { name, project_id: project.id, input_kind: 'none', graph: graphOf(nodes, edges) })).id;
}

const panelOf = (page: Page) => page.getByRole('region', { name: 'For each: Each repo' });
const rowsPer = (r: RunDetail) => Object.fromEntries(NAMES.map((n) => [n, r.repo_children.filter((c) => c.repo_name === n).length]));
const auditCount = (action: string, runId: string) => Number(one(`SELECT count(*) FROM audit_log WHERE action = '${action}' AND target_id = '${runId}'`));

test.describe('a repo that needs the Owner', () => {
    test('frees its slot, parks the parent foreach_failed, and Retry failed reruns only it (audited)', async ({ page, request }) => {
        test.setTimeout(180_000);
        const loop = await gatedLoop(request, 'FEF gated');
        // One at a time: fef-a parks first, and fef-b and fef-c still run.
        const wf = await parentOf(request, 'FEF retry', loop, { maxParallel: 1 });
        const runId = await startProjectRun(request, wf);

        const parked = await waitRun(request, runId, (r) => r.status, 'waiting_for_owner');
        expect(parked.park_reason).toBe('1 of 3 repos needs you');
        expect(one(`SELECT park_kind FROM workflow_run_events WHERE workflow_run_id = '${runId}' AND park_kind IS NOT NULL ORDER BY id DESC LIMIT 1`)).toBe('foreach_failed');
        expect(parked.foreach[0]).toMatchObject({ completed: 2, needs_attention: 1, pending: 0, running: 0 });
        const kids = liveChildren(parked);
        expect(kids['fef-a']).toMatchObject({ status: 'waiting_for_owner' });
        expect([kids['fef-b']?.status, kids['fef-c']?.status]).toEqual(['completed', 'completed']);
        // A child's park notifies no one (call 11): only the parent's.
        expect(Number(one(`SELECT count(*) FROM notifications WHERE link_url LIKE '%/runs/${kids['fef-a']?.id}'`))).toBe(0);
        expect(Number(one(`SELECT count(*) FROM notifications WHERE link_url LIKE '%/runs/${runId}'`))).toBe(1);

        await goto(page, `/workflows/${wf}/runs/${runId}`);
        const panel = panelOf(page);
        await expect(panel.getByText('2 completed · 0 skipped · 0 running · 1 needs attention · 0 pending')).toBeVisible();
        await expect(panel.getByTestId(`foreach-row-${project.repos[0]?.id}`).getByText('needs attention')).toBeVisible();
        await panel.getByRole('tab', { name: 'Needs attention 1' }).click();
        await expect(panel.getByTestId(/^foreach-row-/)).toHaveCount(1);

        writeFileSync(allow, '');
        await panel.getByRole('button', { name: 'Retry failed (1)' }).click();
        const done = await waitRun(request, runId, statusOf, 'completed');
        expect(rowsPer(done)).toEqual({ 'fef-a': 2, 'fef-b': 1, 'fef-c': 1 });
        expect(done.repo_children.filter((c) => c.superseded_at).map((c) => c.repo_name)).toEqual(['fef-a']);
        await expect(panel.getByText('3 completed · 0 skipped · 0 running · 0 need attention · 0 pending')).toBeVisible();
        await expect(panel.getByRole('button', { name: /Retry failed/ })).toHaveCount(0);
        expect(auditCount('workflow.foreach_retry', runId)).toBe(1);

        // Admin → Audit log lists it.
        await goto(page, '/admin/audit');
        await page.getByLabel('Action').click();
        await page.getByRole('option', { name: 'workflow.foreach_retry', exact: true }).click();
        await expect(page.getByRole('table', { name: 'Audit log' }).getByRole('cell', { name: 'workflow.foreach_retry' }).first()).toBeVisible();
    });

    test('Cancel all waiting cancels it; with nothing to retry the parent parks again (audited)', async ({ page, request }) => {
        test.setTimeout(120_000);
        const loop = await gatedLoop(request, 'FEF gated 2');
        const wf = await parentOf(request, 'FEF cancel', loop);
        const runId = await startProjectRun(request, wf);
        await waitRun(request, runId, (r) => r.status, 'waiting_for_owner');

        await goto(page, `/workflows/${wf}/runs/${runId}`);
        const panel = panelOf(page);
        await panel.getByRole('button', { name: 'Cancel all waiting (1)' }).click();
        await expect.poll(async () => liveChildren(await getRun(request, runId))['fef-a']?.status).toBe('cancelled');
        // A cancelled repo is not done: the batch still needs the Owner, and Retry failed offers it again.
        const after = await waitRun(request, runId, (r) => `${r.status}|${r.foreach[0]?.cancelled}`, 'waiting_for_owner|1');
        expect(after.park_reason).toBe('1 of 3 repos needs you');
        await expect(panel.getByRole('button', { name: 'Cancel all waiting (1)' })).toHaveCount(0);
        await expect(panel.getByRole('button', { name: 'Retry failed (1)' })).toBeVisible();
        expect(auditCount('workflow.foreach_cancel_waiting', runId)).toBe(1);
        await goto(page, '/admin/audit');
        await page.getByLabel('Action').click();
        await page.getByRole('option', { name: 'workflow.foreach_cancel_waiting', exact: true }).click();
        await expect(page.getByRole('table', { name: 'Audit log' }).getByRole('cell', { name: 'workflow.foreach_cancel_waiting' }).first()).toBeVisible();
        await request.post(`${API}/api/workflow-runs/${runId}/stop`);
    });

    test('with a fail edge the parent goes to it; re-entering the For-each step retries only the failed repo', async ({ page, request }) => {
        test.setTimeout(180_000);
        const loop = await gatedLoop(request, 'FEF gated 3');
        const wf = await parentOf(request, 'FEF reentry', loop, { ownerLoop: true });
        const runId = await startProjectRun(request, wf);
        const atOwner = await waitRun(request, runId, (r) => `${r.status}@${r.current_node_id}`, 'waiting_for_owner@fix');
        expect(atOwner.park_reason).toMatch(/^Sent back to you: /);
        expect(atOwner.vars).toMatchObject({ 'foreach.each.completed': '2', 'foreach.each.failed': '1' });

        writeFileSync(allow, '');
        await goto(page, `/workflows/${wf}/runs/${runId}`);
        await page.getByRole('button', { name: 'Resume' }).click();
        const done = await waitRun(request, runId, statusOf, 'completed');
        expect(rowsPer(done)).toEqual({ 'fef-a': 2, 'fef-b': 1, 'fef-c': 1 });
        expect(done.vars).toMatchObject({ 'foreach.each.completed': '3', 'foreach.each.failed': '0' });
    });
});

test('Stop the parent: its running children are cancelled and their committed work is pushed, with no PR', async ({ page, request }) => {
    test.setTimeout(180_000);
    writeFileSync(allow, '');
    const loop = await gatedLoop(
        request,
        'FEF stop',
        "echo wip > WIP.md && git add WIP.md && git -c user.name=e2e -c user.email=e2e@example.com -c commit.gpgsign=false commit -qm wip && sleep 120",
        { push_code: true, raises_pr: true },
    );
    const wf = await parentOf(request, 'FEF stop all', loop);
    const prsBefore = fakeGhCalls().length;
    const runId = await startProjectRun(request, wf);
    // Every child has committed and is sleeping.
    await expect
        .poll(async () => Number(one(`SELECT count(*) FROM workflow_runs WHERE parent_workflow_run_id = '${runId}' AND status = 'running' AND current_node_id = 'work'`)), { timeout: 60_000 })
        .toBe(3);
    const kids = liveChildren(await getRun(request, runId));
    // ...and each has its wip commit (the Script commits, then sleeps).
    for (const n of NAMES) {
        const wt = (await getRun(request, kids[n]?.id ?? '')).worktree_path ?? '';
        await expect.poll(() => { try { return execFileSync('git', ['-C', wt, 'log', '-1', '--format=%s'], { encoding: 'utf8' }).trim(); } catch { return ''; } }).toBe('wip');
    }

    await goto(page, `/workflows/${wf}/runs/${runId}`);
    await page.getByRole('button', { name: 'Stop', exact: true }).click();
    await page.getByRole('button', { name: 'Stop run' }).click();
    await waitRun(request, runId, (r) => r.status, 'cancelled');
    await expect.poll(async () => Object.values(liveChildren(await getRun(request, runId))).map((c) => c.status)).toEqual(['cancelled', 'cancelled', 'cancelled']);
    // Each child's branch reaches its repo in the background (call 11), and no PR opens.
    for (const n of NAMES) {
        const branch = kids[n]?.branch ?? '';
        await expect.poll(() => one(`SELECT stopped_push FROM workflow_runs WHERE id = '${kids[n]?.id}'`), { timeout: 60_000 }).toBe('pushed');
        expect(fakeGithubBranches(n)).toContain(branch);
    }
    expect(fakeGhCalls().slice(prsBefore)).toEqual([]);
});

test('a repo deleted mid-batch: its child still counts, so the step does not settle before it ends', async ({ request }) => {
    test.setTimeout(150_000);
    writeFileSync(allow, '');
    const marker = join(scratchDir(PREFIX), 'release-b');
    rmSync(marker, { force: true });
    // fef-b's run waits for the marker; the others finish at once.
    const loop = await gatedLoop(request, 'FEF delete', `test "$ATLAS_VAR_REPO_NAME" != fef-b || { while [ ! -f '${marker}' ]; do sleep 0.5; done; }`);
    const wf = await parentOf(request, 'FEF delete all', loop);
    const runId = await startProjectRun(request, wf);
    await waitRun(request, runId, (r) => `${r.foreach[0]?.completed}|${r.foreach[0]?.running}`, '2|1');
    const b = project.repos.find((r) => r.name === 'fef-b');
    const kid = liveChildren(await getRun(request, runId))['fef-b'];

    const del = await request.delete(`${API}/api/projects/${project.id}/repos/${b?.id}`);
    expect(del.status(), await del.text()).toBeLessThan(300);
    // The child lost its repo but is still the step's: the parent keeps waiting for it.
    expect(one(`SELECT repo_id IS NULL AND foreach_child FROM workflow_runs WHERE id = '${kid?.id}'`)).toBe('t');
    await new Promise((r) => setTimeout(r, 3_000));
    expect((await getRun(request, runId)).status).toBe('running');

    writeFileSync(marker, '');
    const done = await waitRun(request, runId, statusOf, 'completed');
    expect(one(`SELECT status FROM workflow_runs WHERE id = '${kid?.id}'`)).toBe('completed');
    expect(done.vars).toMatchObject({ 'foreach.each.completed': '3', 'foreach.each.failed': '0' });
    // Put the repo back for the next test.
    const clone = b?.clone ?? '';
    sql(
        `INSERT INTO project_repos (id, project_id, name, git_path, git_url, credential_id, default_branch, clone_status, position) VALUES ('${b?.id}', '${project.id}', 'fef-b', '${clone}', '${b?.url}', '${project.credentialId}', 'main', 'ready', 1)`,
    );
});

test('a repo held by a running Task waits, and the run page says why', async ({ page, request }) => {
    test.setTimeout(180_000);
    writeFileSync(allow, '');
    // Repos take one Task at a time by default (max_concurrent_tasks 1).
    const a = project.repos.find((r) => r.name === 'fef-a');
    const marker = join(scratchDir(PREFIX), 'release-task');
    rmSync(marker, { force: true });
    const taskWf = await createWf(request, {
        name: 'FEF hold the repo',
        project_id: project.id,
        input_kind: 'item',
        graph: graphOf(
            [
                { id: 'start', type: 'start' },
                // A (simulated) agent first, so the start request returns before the Script holds the repo.
                { id: 'agent', type: 'agent', agent_id: 'agent-po-writer' },
                { id: 'hold', type: 'script', label: 'hold', command: `while [ ! -f '${marker}' ]; do sleep 0.5; done` },
                { id: 'end', type: 'end' },
            ],
            [
                { source: 'start', target: 'agent' },
                { source: 'agent', target: 'hold' },
                { source: 'hold', target: 'end' },
            ],
        ),
    });
    const task = await apiPost<{ id: string }>(request, '/api/tasks', { project_id: project.id, title: 'FEF holds fef-a', repo_ids: [a?.id] });
    const taskRun = (await apiPost<{ run_id: string }>(request, `/api/workflows/${taskWf.id}/runs`, { item_id: task.id })).run_id;
    await waitRun(request, taskRun, (r) => r.current_node_id, 'hold');

    const loop = await gatedLoop(request, 'FEF wait');
    const wf = await parentOf(request, 'FEF wait all', loop);
    const runId = await startProjectRun(request, wf);
    const waiting = await waitRun(request, runId, (r) => `${r.foreach[0]?.completed}|${r.foreach[0]?.pending}`, '2|1');
    expect(waiting.foreach[0]?.waiting_reason).toBe("fef-a already has 1 run going. This repo's run starts when one finishes.");
    await goto(page, `/workflows/${wf}/runs/${runId}`);
    await expect(panelOf(page).getByText(`Waiting: ${waiting.foreach[0]?.waiting_reason ?? ''}`)).toBeVisible();

    writeFileSync(marker, '');
    await waitRun(request, taskRun, (r) => r.status, 'completed');
    await waitRun(request, runId, statusOf, 'completed');
    await expect(panelOf(page).getByText(/^Waiting: /)).toHaveCount(0);
    await request.delete(`${API}/api/tasks/${task.id}`);
});
