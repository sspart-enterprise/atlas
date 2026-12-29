// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import http from 'node:http';
import { test, expect, type APIRequestContext } from '@playwright/test';
import { goto } from '../helpers/nav.js';
import { API, FAKE_ASANA_API_PORT, apiGet, apiPost, chainGraph } from '../helpers/api.js';
import { sql } from '../helpers/db.js';
import { createProject, deleteProject, gitFixture, insertRepo } from '../helpers/projects.js';

// Asana bridge end to end (ADR 0053), the port of linear-bridge.spec.ts: an
// org admin connects Asana on the project's Trackers tab with a token, adds a
// source (Asana project + section + tag), Sync now imports a tagged task from a
// fake Asana REST API (a node:http server; the e2e API's ATLAS_ASANA_API_URL
// points at it), the Task runs (AI off: agent steps are simulated passes) to
// Done, and the next sync posts the final story and completes the task.
// Project prefix ASN; the project, source and connection are removed.

interface AsCall {
    method: string;
    path: string;
    body: unknown;
}

const TOKEN = 'asana_e2efake0000000000000001';
const TAG = 'atlas-e2e';
const TASK_GID = '1209000000000001';
const TASK_URL = `https://app.asana.com/0/1209000000000100/${TASK_GID}`;
let calls: AsCall[] = [];
let server: http.Server;

const task = {
    gid: TASK_GID,
    name: 'Add a --version flag',
    notes: 'Print the version and exit.',
    permalink_url: TASK_URL,
    modified_at: '2026-11-21T10:00:00.000Z',
    completed: false,
    memberships: [{ section: { gid: 'sec-ready' } }],
    tags: [{ name: TAG }],
};

function answer(method: string, path: string): [number, unknown] {
    if (method === 'GET' && path === '/users/me') return [200, { data: { gid: 'u-pat', name: 'Pat PO', workspaces: [{ gid: 'ws-e2e', name: 'E2E Asana' }] } }];
    if (method === 'GET' && path === '/workspaces/ws-e2e/projects') return [200, { data: [{ gid: 'proj-roadmap', name: 'Roadmap' }], next_page: null }];
    if (method === 'GET' && path === '/projects/proj-roadmap/sections') return [200, { data: [{ gid: 'sec-ready', name: 'Ready' }], next_page: null }];
    if (method === 'GET' && path === '/projects/proj-roadmap/tasks') return [200, { data: [task], next_page: null }];
    if (method === 'POST' && path === `/tasks/${TASK_GID}/stories`) return [201, { data: { gid: `st-${calls.length}` } }];
    if (method === 'PUT' && path === `/tasks/${TASK_GID}`) return [200, { data: { gid: TASK_GID, completed: true } }];
    return [404, { errors: [{ message: `unexpected ${method} ${path}` }] }];
}

async function cleanup(request: APIRequestContext) {
    for (const [id] of sql(`SELECT id FROM projects WHERE issue_key_prefix = 'ASN'`)) {
        for (const [wf] of sql(`SELECT id FROM workflows WHERE project_id = '${id}'`)) {
            sql(`DELETE FROM workflow_runs WHERE workflow_id = '${wf}'`);
            await request.delete(`${API}/api/workflows/${wf}`);
        }
        await deleteProject(request, id ?? '');
    }
    await request.delete(`${API}/api/asana/connection`);
}

test.beforeAll(async ({ request }) => {
    await cleanup(request);
    server = http.createServer((req, res) => {
        let raw = '';
        req.on('data', (c: Buffer) => (raw += c.toString()));
        req.on('end', () => {
            const send = (status: number, body: unknown) => {
                res.writeHead(status, { 'content-type': 'application/json' });
                res.end(JSON.stringify(body));
            };
            const url = new URL(req.url ?? '/', 'http://127.0.0.1');
            if (!url.pathname.startsWith('/api/1.0/')) return send(404, { errors: [{ message: 'not found' }] });
            if (req.headers.authorization !== `Bearer ${TOKEN}`) return send(401, { errors: [{ message: 'Not Authorized' }] });
            const path = url.pathname.slice('/api/1.0'.length);
            const method = req.method ?? 'GET';
            calls.push({ method, path, body: raw ? JSON.parse(raw) : null });
            const [status, body] = answer(method, path);
            return send(status, body);
        });
    });
    await new Promise<void>((r) => server.listen(FAKE_ASANA_API_PORT, '127.0.0.1', () => r()));
});

test.afterAll(async ({ request }) => {
    server.close();
    await cleanup(request);
});

const stories = () => calls.filter((c) => c.method === 'POST' && c.path.endsWith('/stories'));
const completions = () => calls.filter((c) => c.method === 'PUT');

test('connect → add source → Sync now imports the task → the run ends Done → the next sync comments and completes it', async ({ page, request }) => {
    test.setTimeout(120_000);
    const project = await createProject(request, 'Asa Asana', 'ASN', 'Asana against a fake Asana API');
    const { clone } = gitFixture('asn');
    insertRepo(project.id, { id: `asn-repo-${Date.now()}`, name: 'asn', git_path: clone });
    const workflowName = `E2E Asana delivery ${Date.now()}`;
    const wf = await apiPost<{ id: string }>(request, '/api/workflows', {
        name: workflowName,
        project_id: project.id,
        status: 'active',
        input_kind: 'item',
        trigger: 'manual',
        use_worktree: true,
        push_code: false,
        raises_pr: false,
        graph: chainGraph({ type: 'agent', agent_id: 'agent-po-writer' }),
    });

    // The org admin connects Asana from the card.
    await goto(page, `/projects/${project.id}?tab=jira`);
    const card = page.getByTestId('project-asana-card');
    await card.getByRole('button', { name: 'Connect', exact: true }).click();
    const connect = page.getByRole('dialog', { name: 'Connect Asana' });
    await expect(connect.getByLabel('Personal access token')).toHaveAttribute('type', 'password');
    await connect.getByLabel('Personal access token').fill(TOKEN);
    await connect.getByRole('button', { name: 'Connect' }).click();
    await expect(page.getByText('Asana connected')).toBeVisible();
    await expect(card.getByText('Connected to E2E Asana as Pat PO')).toBeVisible();

    await card.getByRole('button', { name: 'Add Asana source' }).click();
    const dialog = page.getByRole('dialog', { name: 'Add Asana source' });
    await expect(dialog.getByLabel('Asana project')).toContainText('Roadmap');
    await dialog.getByLabel('Section').click();
    await page.getByRole('option', { name: 'Ready' }).click();
    await dialog.getByLabel('Tags').fill(TAG);
    await dialog.getByLabel('Tags').press('Enter');
    await dialog.getByLabel('Workflow').click();
    await page.getByRole('option', { name: workflowName }).click();
    await dialog.getByRole('button', { name: 'Add source' }).click();
    await expect(page.getByText('Source added')).toBeVisible();
    await expect(card.getByText('Roadmap › Ready')).toBeVisible();

    calls = [];
    await card.getByRole('button', { name: 'Sync now' }).click();
    await expect(page.getByText('Imported 1 (1 queued, 0 need a workflow), refreshed 0, 1 comment(s) out.')).toBeVisible();
    const tasks = await apiGet<Array<{ id: string; title: string; status: string; workflow_id: string | null }>>(request, '/api/tasks');
    const imported = tasks.find((t) => t.title === 'Add a --version flag');
    expect(imported, 'imported Task').toBeTruthy();
    if (!imported) return;
    expect(imported).toMatchObject({ workflow_id: wf.id, status: 'ready' });
    expect(stories()).toHaveLength(1);
    expect(JSON.stringify(stories()[0]?.body)).toContain(`queued on the ${workflowName} workflow`);

    // The Task carries the task's notes and a Related link back to Asana.
    await goto(page, `/tasks/${imported.id}`);
    await expect(page.getByText('Print the version and exit.').first()).toBeVisible();
    await expect(page.locator(`a[href="${TASK_URL}"]`).first()).toContainText('Add a --version flag');

    // The work's PR, linked by hand (no PR is opened in e2e), goes into the done comment.
    const pr = 'https://github.com/atlas-e2e/asn/pull/7';
    await apiPost(request, `/api/issues/task/${imported.id}/external-links`, { link_kind: 'pull_request', url: pr, title: 'Add a --version flag' });

    // From here the scheduler's minute tick may push too, so calls are read from the run's start.
    calls = [];
    const run = await request.post(`${API}/api/workflows/${wf.id}/runs`, { data: { item_id: imported.id } });
    expect(run.status(), await run.text()).toBeLessThan(300);
    await expect
        .poll(async () => (await apiGet<{ status: string }>(request, `/api/tasks/${imported.id}`)).status, { timeout: 60_000, intervals: [1_000] })
        .toBe('done');

    await goto(page, `/projects/${project.id}?tab=jira`);
    await card.getByRole('button', { name: 'Sync now' }).click();
    await expect(page.getByText(/Imported 0 .*comment\(s\) out\./)).toBeVisible();
    const pushed = calls.filter((c) => c.method !== 'GET');
    // One done story (an in-progress milestone may precede it if a tick saw that status), then the completion.
    const done = pushed.findIndex((c) => c.method === 'POST' && JSON.stringify(c.body).includes('done.'));
    expect(done, JSON.stringify(pushed.map((c) => `${c.method} ${c.path}`))).toBeGreaterThanOrEqual(0);
    expect(pushed.slice(done).map((c) => `${c.method} ${c.path}`)).toEqual([`POST /tasks/${TASK_GID}/stories`, `PUT /tasks/${TASK_GID}`]);
    const body = JSON.stringify(pushed[done]?.body);
    expect(body).toContain(`Atlas ${imported.id}`);
    expect(body).toContain(`Pull request: ${pr}`);
    expect(completions().map((c) => c.body)).toEqual([{ data: { completed: true } }]);

    // Idempotent: another sync neither re-comments nor completes it again.
    calls = [];
    await card.getByRole('button', { name: 'Sync now' }).click();
    await expect(page.getByText(/Imported 0 .*0 comment\(s\) out\./)).toBeVisible();
    expect(stories()).toHaveLength(0);
    expect(completions()).toHaveLength(0);
});
