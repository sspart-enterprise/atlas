// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import http from 'node:http';
import { test, expect, type APIRequestContext } from '@playwright/test';
import { goto } from '../helpers/nav.js';
import { API, FAKE_AZDO_API_PORT, apiGet, apiPost, chainGraph } from '../helpers/api.js';
import { sql } from '../helpers/db.js';
import { createProject, deleteProject, gitFixture, insertRepo } from '../helpers/projects.js';

// Azure DevOps Boards bridge end to end (ADR 0054), the port of
// linear-bridge.spec.ts: an org admin connects Azure DevOps on the project's
// Trackers tab with an org URL and a PAT, adds a source (project, area, types,
// done state), Sync now imports an open work item from a fake Azure DevOps
// REST API (a node:http server; the e2e API's ATLAS_AZDO_API_URL points at
// it), the Task runs (AI off: agent steps are simulated passes) to Done, and
// the next sync posts the final comment and sets the done state. Project
// prefix AZD; the project, source and connection are removed.

interface AzCall {
    method: string;
    path: string;
    body: unknown;
}

const TOKEN = 'azdo-e2e-fake-pat-0000000000000001';
const ORG = 'https://dev.azure.com/atlas-e2e';
const WI_URL = `${ORG}/Fabrikam/_workitems/edit/101`;
let calls: AzCall[] = [];
let server: http.Server;

const workItem = {
    id: 101,
    fields: {
        'System.Title': 'Add a --version flag',
        'System.Description': '<div>Print the version and <b>exit</b>.</div>',
        'System.State': 'New',
        'System.ChangedDate': '2026-11-12T10:00:00.000Z',
        'System.WorkItemType': 'Task',
        'System.TeamProject': 'Fabrikam',
        'System.CreatedBy': { displayName: 'Pat PO' },
    },
};

function answer(method: string, path: string): unknown {
    if (path === '/_apis/connectionData') return { authenticatedUser: { providerDisplayName: 'Pat PO' } };
    if (path === '/_apis/projects') return { value: [{ id: 'proj-fab', name: 'Fabrikam' }] };
    if (path === '/proj-fab/_apis/wit/classificationnodes/areas') return { name: 'Fabrikam', children: [{ name: 'Web' }] };
    if (path.startsWith('/proj-fab/_apis/wit/workitemtypes/')) return { value: [{ name: 'New' }, { name: 'Active' }, { name: 'Closed' }] };
    if (method === 'POST' && path === '/proj-fab/_apis/wit/wiql') return { workItems: [{ id: workItem.id }] };
    if (method === 'GET' && path === '/_apis/wit/workitems') return { count: 1, value: [workItem] };
    if (method === 'POST' && path === `/Fabrikam/_apis/wit/workItems/${workItem.id}/comments`) return { id: calls.length };
    if (method === 'PATCH' && path === `/_apis/wit/workitems/${workItem.id}`) return { id: workItem.id };
    return null;
}

async function cleanup(request: APIRequestContext) {
    for (const [id] of sql(`SELECT id FROM projects WHERE issue_key_prefix = 'AZD'`)) {
        for (const [wf] of sql(`SELECT id FROM workflows WHERE project_id = '${id}'`)) {
            sql(`DELETE FROM workflow_runs WHERE workflow_id = '${wf}'`);
            await request.delete(`${API}/api/workflows/${wf}`);
        }
        await deleteProject(request, id ?? '');
    }
    await request.delete(`${API}/api/azdo/connection`);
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
            const u = new URL(req.url ?? '/', 'http://127.0.0.1');
            const method = req.method ?? 'GET';
            if (req.headers.authorization !== `Basic ${Buffer.from(`:${TOKEN}`).toString('base64')}`) return send(401, {});
            calls.push({ method, path: u.pathname, body: raw ? (JSON.parse(raw) as unknown) : null });
            const data = answer(method, decodeURIComponent(u.pathname));
            return data ? send(200, data) : send(404, { message: `unexpected ${method} ${u.pathname}` });
        });
    });
    await new Promise<void>((r) => server.listen(FAKE_AZDO_API_PORT, '127.0.0.1', () => r()));
});

test.afterAll(async ({ request }) => {
    server.close();
    await cleanup(request);
});

test('connect → add source → Sync now imports AB#101 → the run ends Done → the next sync comments and closes it', async ({ page, request }) => {
    test.setTimeout(120_000);
    const project = await createProject(request, 'Azure Boards', 'AZD', 'Azure DevOps against a fake Azure DevOps API');
    const { clone } = gitFixture('azd');
    insertRepo(project.id, { id: `azd-repo-${Date.now()}`, name: 'azd', git_path: clone });
    const workflowName = `E2E Azure DevOps delivery ${Date.now()}`;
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

    // The org admin connects Azure DevOps from the card.
    await goto(page, `/projects/${project.id}?tab=jira`);
    const card = page.getByTestId('project-azdo-card');
    await card.getByRole('button', { name: 'Connect', exact: true }).click();
    const connect = page.getByRole('dialog', { name: 'Connect Azure DevOps' });
    await expect(connect.getByLabel('Personal access token')).toHaveAttribute('type', 'password');
    await connect.getByLabel('Organization URL').fill(ORG);
    await connect.getByLabel('Personal access token').fill(TOKEN);
    await connect.getByRole('button', { name: 'Connect' }).click();
    await expect(page.getByText('Azure DevOps connected')).toBeVisible();
    await expect(card.getByText(`Connected to ${ORG} as Pat PO`)).toBeVisible();

    await card.getByRole('button', { name: 'Add Azure DevOps source' }).click();
    const dialog = page.getByRole('dialog', { name: 'Add Azure DevOps source' });
    await expect(dialog.getByLabel('Azure project')).toContainText('Fabrikam');
    await expect(dialog.getByLabel('Done state')).toContainText('Closed');
    await dialog.getByLabel('Area path').click();
    await page.getByRole('option', { name: 'Fabrikam\\Web' }).click();
    await dialog.getByLabel('Workflow').click();
    await page.getByRole('option', { name: workflowName }).click();
    await dialog.getByRole('button', { name: 'Add source' }).click();
    await expect(page.getByText('Source added')).toBeVisible();

    calls = [];
    // The response first: a failure then says what the sync did, not only that its toast never matched.
    const synced = page.waitForResponse((r) => r.url().endsWith(`/projects/${project.id}/azdo-sync`) && r.request().method() === 'POST');
    await card.getByRole('button', { name: 'Sync now' }).click();
    expect(await (await synced).json()).toEqual({ imported: 1, queued: 1, needs_workflow: 0, updated: 0, comments_posted: 1 });
    await expect(page.getByText('Imported 1 (1 queued, 0 need a workflow), refreshed 0, 1 comment(s) out.')).toBeVisible();
    const wiql = calls.find((c) => c.path.endsWith('/wiql'));
    expect(JSON.stringify(wiql?.body)).toContain("[System.AreaPath] UNDER 'Fabrikam\\\\Web'");
    const tasks = await apiGet<Array<{ id: string; title: string; status: string; workflow_id: string | null }>>(request, '/api/tasks');
    const task = tasks.find((t) => t.title === '[AB#101] Add a --version flag');
    expect(task, 'imported Task').toBeTruthy();
    if (!task) return;
    expect(task).toMatchObject({ workflow_id: wf.id, status: 'ready' });
    const queued = calls.filter((c) => c.path.endsWith('/comments'));
    expect(queued).toHaveLength(1);
    expect(JSON.stringify(queued[0]?.body)).toContain(`queued on the ${workflowName} workflow`);

    // The Task carries the work item's text as plain text, and a Related link back to Azure DevOps.
    await goto(page, `/tasks/${task.id}`);
    await expect(page.getByText('Print the version and exit.').first()).toBeVisible();
    await expect(page.locator(`a[href="${WI_URL}"]`).first()).toContainText('AB#101');

    // The work's PR, linked by hand (no PR is opened in e2e), goes into the done comment.
    const pr = 'https://github.com/atlas-e2e/azd/pull/7';
    await apiPost(request, `/api/issues/task/${task.id}/external-links`, { link_kind: 'pull_request', url: pr, title: 'Add a --version flag' });

    // From here the scheduler's minute tick may push too (it pushes every tick), so the
    // calls are read from the run's start, and Sync now settles whatever is left.
    calls = [];
    const run = await request.post(`${API}/api/workflows/${wf.id}/runs`, { data: { item_id: task.id } });
    expect(run.status(), await run.text()).toBeLessThan(300);
    await expect
        .poll(async () => (await apiGet<{ status: string }>(request, `/api/tasks/${task.id}`)).status, { timeout: 60_000, intervals: [1_000] })
        .toBe('done');

    await goto(page, `/projects/${project.id}?tab=jira`);
    await card.getByRole('button', { name: 'Sync now' }).click();
    await expect(page.getByText(/Imported 0 .*comment\(s\) out\./).first()).toBeVisible();
    const pushed = calls.filter((c) => c.path.endsWith('/comments') || c.method === 'PATCH');
    // One done comment (an in-progress milestone may precede it if a tick saw that status), then the state change.
    const done = pushed.findIndex((c) => c.path.endsWith('/comments') && JSON.stringify(c.body).includes('done.'));
    expect(done, JSON.stringify(pushed.map((c) => `${c.method} ${c.path}`))).toBeGreaterThanOrEqual(0);
    expect(pushed.slice(done).map((c) => c.method)).toEqual(['POST', 'PATCH']);
    const body = JSON.stringify(pushed[done]?.body);
    expect(body).toContain(`<b>Atlas ${task.id}</b>`);
    expect(body).toContain(`Pull request: ${pr}`);
    expect(pushed.filter((c) => c.method === 'PATCH').map((c) => c.body)).toEqual([[{ op: 'add', path: '/fields/System.State', value: 'Closed' }]]);

    // Idempotent: another sync neither re-comments nor closes it again.
    calls = [];
    await card.getByRole('button', { name: 'Sync now' }).click();
    await expect(page.getByText(/Imported 0 .*0 comment\(s\) out\./).first()).toBeVisible();
    expect(calls.filter((c) => c.path.endsWith('/comments') || c.method === 'PATCH')).toHaveLength(0);
});
