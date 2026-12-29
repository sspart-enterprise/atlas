// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import http from 'node:http';
import { test, expect, type APIRequestContext } from '@playwright/test';
import { goto } from '../helpers/nav.js';
import { API, FAKE_LINEAR_API_PORT, apiGet, apiPost, chainGraph } from '../helpers/api.js';
import { sql } from '../helpers/db.js';
import { createProject, deleteProject, gitFixture, insertRepo } from '../helpers/projects.js';

// Linear bridge end to end (Wave 10, ADR 0046), the port of
// github-issues-bridge.spec.ts: an org admin connects Linear on the project's
// Trackers tab with a key, adds a source, Sync now imports a labelled issue
// from a fake Linear GraphQL API (a node:http server answering by
// operationName; the e2e API's ATLAS_LINEAR_API_URL points at it), the Task
// runs (AI off: agent steps are simulated passes) to Done, and the next sync
// posts the final comment and moves the issue to the team's first completed
// state. Project prefix LIN; the project, source and connection are removed.

interface LnCall {
    operationName: string;
    variables: Record<string, unknown>;
}

const KEY = 'lin_api_e2efake0000000000000001';
const LABEL = 'atlas-e2e';
const ISSUE_URL = 'https://linear.app/e2e/issue/ENG-1/add-a-version-flag';
const MEMBER = { id: 'u-pat', name: 'Pat PO', guest: false };
let calls: LnCall[] = [];
let server: http.Server;

const issue = {
    id: 'issue-eng-1',
    identifier: 'ENG-1',
    title: 'Add a --version flag',
    description: 'Print the version and exit.',
    url: ISSUE_URL,
    updatedAt: '2026-11-12T10:00:00.000Z',
    state: { type: 'unstarted' },
    creator: MEMBER,
    labels: { nodes: [{ name: LABEL }] },
    team: { id: 'team-eng' },
};

function answer(op: string, variables: Record<string, unknown>): unknown {
    switch (op) {
        case 'AtlasViewer':
            return { viewer: { name: 'Pat PO', organization: { name: 'E2E Linear' } } };
        case 'AtlasTeams':
            return { teams: { nodes: [{ id: 'team-eng', key: 'ENG', name: 'Engineering' }], pageInfo: { hasNextPage: false, endCursor: null } } };
        case 'AtlasIssues':
            return { issues: { nodes: [issue], pageInfo: { hasNextPage: false, endCursor: null } } };
        case 'AtlasComments':
            return { issue: { comments: { nodes: [{ id: 'c-1', body: 'Keep the output to one line.', createdAt: '2026-11-12T11:00:00.000Z', user: MEMBER }] } } };
        case 'AtlasCommentCreate':
            return { commentCreate: { success: true, comment: { id: `c-${calls.length}` } } };
        case 'AtlasCompletedStates':
            // Two completed states: the move picks the lower position.
            return {
                team: {
                    states: {
                        nodes: [
                            { id: 'st-started', type: 'started', position: 0 },
                            { id: 'st-shipped', type: 'completed', position: 2 },
                            { id: 'st-done', type: 'completed', position: 1 },
                        ],
                    },
                },
            };
        case 'AtlasIssueUpdate':
            return variables['id'] === issue.id ? { issueUpdate: { success: true } } : null;
        default:
            return null;
    }
}

async function cleanup(request: APIRequestContext) {
    for (const [id] of sql(`SELECT id FROM projects WHERE issue_key_prefix = 'LIN'`)) {
        for (const [wf] of sql(`SELECT id FROM workflows WHERE project_id = '${id}'`)) {
            sql(`DELETE FROM workflow_runs WHERE workflow_id = '${wf}'`);
            await request.delete(`${API}/api/workflows/${wf}`);
        }
        await deleteProject(request, id ?? '');
    }
    await request.delete(`${API}/api/linear/connection`);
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
            if (req.method !== 'POST' || req.url !== '/graphql') return send(404, { errors: [{ message: 'not found' }] });
            if (req.headers.authorization !== KEY) return send(400, { errors: [{ message: 'Authentication required', extensions: { code: 'AUTHENTICATION_ERROR' } }] });
            const { operationName, variables } = JSON.parse(raw) as LnCall;
            calls.push({ operationName, variables });
            const data = answer(operationName, variables);
            return data ? send(200, { data }) : send(400, { errors: [{ message: `unexpected ${operationName}` }] });
        });
    });
    await new Promise<void>((r) => server.listen(FAKE_LINEAR_API_PORT, '127.0.0.1', () => r()));
});

test.afterAll(async ({ request }) => {
    server.close();
    await cleanup(request);
});

test('connect → add source → Sync now imports ENG-1 → the run ends Done → the next sync comments and moves it', async ({ page, request }) => {
    test.setTimeout(120_000);
    const project = await createProject(request, 'Linnea Linear', 'LIN', 'Linear against a fake Linear API');
    const { clone } = gitFixture('lin');
    insertRepo(project.id, { id: `lin-repo-${Date.now()}`, name: 'lin', git_path: clone });
    const workflowName = `E2E Linear delivery ${Date.now()}`;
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

    // The org admin connects Linear from the card.
    await goto(page, `/projects/${project.id}?tab=jira`);
    const card = page.getByTestId('project-linear-card');
    await card.getByRole('button', { name: 'Connect', exact: true }).click();
    const connect = page.getByRole('dialog', { name: 'Connect Linear' });
    await expect(connect.getByLabel('API key')).toHaveAttribute('type', 'password');
    await connect.getByLabel('API key').fill(KEY);
    await connect.getByRole('button', { name: 'Connect' }).click();
    await expect(page.getByText('Linear connected')).toBeVisible();
    await expect(card.getByText('Connected to E2E Linear as Pat PO')).toBeVisible();

    await card.getByRole('button', { name: 'Add Linear source' }).click();
    const dialog = page.getByRole('dialog', { name: 'Add Linear source' });
    await expect(dialog.getByLabel('Team')).toContainText('ENG · Engineering');
    await dialog.getByLabel('Labels').fill(LABEL);
    await dialog.getByLabel('Labels').press('Enter');
    await dialog.getByLabel('Workflow').click();
    await page.getByRole('option', { name: workflowName }).click();
    await dialog.getByRole('button', { name: 'Add source' }).click();
    await expect(page.getByText('Source added')).toBeVisible();

    calls = [];
    await card.getByRole('button', { name: 'Sync now' }).click();
    await expect(page.getByText('Imported 1 (1 queued, 0 need a workflow), refreshed 0, 1 comment(s) out.')).toBeVisible();
    const tasks = await apiGet<Array<{ id: string; title: string; status: string; workflow_id: string | null }>>(request, '/api/tasks');
    const task = tasks.find((t) => t.title === '[ENG-1] Add a --version flag');
    expect(task, 'imported Task').toBeTruthy();
    if (!task) return;
    expect(task).toMatchObject({ workflow_id: wf.id, status: 'ready' });
    const queued = calls.filter((c) => c.operationName === 'AtlasCommentCreate');
    expect(queued).toHaveLength(1);
    expect(JSON.stringify(queued[0]?.variables)).toContain(`queued on the ${workflowName} workflow`);

    // The Task carries the issue, its member's comment, and a Related link back to Linear.
    await goto(page, `/tasks/${task.id}`);
    await expect(page.getByText('Print the version and exit.').first()).toBeVisible();
    await expect(page.getByText('Keep the output to one line.').first()).toBeVisible();
    await expect(page.locator(`a[href="${ISSUE_URL}"]`).first()).toContainText('ENG-1');

    // The work's PR, linked by hand (no PR is opened in e2e), goes into the done comment.
    const pr = 'https://github.com/atlas-e2e/lin/pull/7';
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
    await expect(page.getByText(/Imported 0 .*comment\(s\) out\./)).toBeVisible();
    const pushed = calls.filter((c) => c.operationName !== 'AtlasIssues' && c.operationName !== 'AtlasComments');
    // One done comment (an in-progress milestone may precede it if a tick saw that status), then the move.
    const done = pushed.findIndex((c) => c.operationName === 'AtlasCommentCreate' && JSON.stringify(c.variables).includes('done.'));
    expect(done, JSON.stringify(pushed.map((c) => c.operationName))).toBeGreaterThanOrEqual(0);
    expect(pushed.slice(done).map((c) => c.operationName)).toEqual(['AtlasCommentCreate', 'AtlasCompletedStates', 'AtlasIssueUpdate']);
    const body = JSON.stringify(pushed[done]?.variables);
    expect(body).toContain(`**Atlas ${task.id}**`);
    expect(body).toContain(`Pull request: ${pr}`);
    expect(pushed.filter((c) => c.operationName === 'AtlasIssueUpdate').map((c) => c.variables)).toEqual([{ id: issue.id, input: { stateId: 'st-done' } }]);

    // Idempotent: another sync neither re-comments nor moves it again.
    calls = [];
    await card.getByRole('button', { name: 'Sync now' }).click();
    await expect(page.getByText(/Imported 0 .*0 comment\(s\) out\./)).toBeVisible();
    expect(calls.filter((c) => c.operationName === 'AtlasCommentCreate' || c.operationName === 'AtlasIssueUpdate')).toHaveLength(0);
});
