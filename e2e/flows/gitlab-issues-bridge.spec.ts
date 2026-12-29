// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import http from 'node:http';
import { test, expect, type APIRequestContext } from '@playwright/test';
import { goto } from '../helpers/nav.js';
import { API, FAKE_GITLAB_API_PORT, apiGet, apiPost, chainGraph } from '../helpers/api.js';
import { sql } from '../helpers/db.js';
import { createProject, deleteProject, gitFixture, insertRepo } from '../helpers/projects.js';

// GitLab Issues bridge end to end (Wave 6a): the port of
// github-issues-bridge.spec.ts on the fake GitLab REST API (v4; the e2e API's
// ATLAS_GITLAB_API_BASE points at it). A project admin adds a source on the
// Trackers tab, Sync now imports a labelled issue by a Developer, the Task runs
// (AI off) to Done, and the next sync posts the final note and closes the
// issue with state_event close. Project prefix GLI; the project and credential are removed.

interface GlCall {
    method: string;
    path: string;
    query: URLSearchParams;
    body: Record<string, unknown> | null;
}

const NAME = 'Gilda Issues';
const CRED = 'e2e-gitlab-issues';
// Short of a real token's length, so secretlint does not take it for one.
const TOKEN = 'glpat-e2eFAKEgli00001';
const LABEL = 'atlas-e2e';
// Unique per attempt: gitlab_issues is unique on (project path, iid) across
// projects, and an issue whose Task was deleted is never re-imported.
let projectPath = '';
let closed = false;
let calls: GlCall[] = [];
let server: http.Server;

const issue = () => ({
    iid: 1,
    title: 'Add a --version flag',
    description: 'Print the version and exit.',
    web_url: `https://gitlab.com/${projectPath}/-/issues/1`,
    state: closed ? 'closed' : 'opened',
    author: { id: 7, username: 'pat-po' },
    labels: [LABEL],
    user_notes_count: 1,
    updated_at: '2026-11-10T10:00:00Z',
});

async function cleanup(request: APIRequestContext) {
    for (const [id] of sql(`SELECT id FROM projects WHERE issue_key_prefix = 'GLI'`)) await deleteProject(request, id ?? '');
    for (const [id] of sql(`SELECT id FROM credentials WHERE label = '${CRED}'`)) await request.delete(`${API}/api/credentials/${id}`);
}

test.beforeAll(async ({ request }) => {
    await cleanup(request);
    server = http.createServer((req, res) => {
        let raw = '';
        req.on('data', (c: Buffer) => (raw += c.toString()));
        req.on('end', () => {
            // Keep the path raw: the project id is the URL-encoded path (%2F).
            const [path = '/', qs = ''] = (req.url ?? '/').split('?');
            calls.push({ method: req.method ?? 'GET', path, query: new URLSearchParams(qs), body: raw ? (JSON.parse(raw) as Record<string, unknown>) : null });
            const send = (status: number, body: unknown) => {
                res.writeHead(status, { 'content-type': 'application/json' });
                res.end(JSON.stringify(body));
            };
            if (req.headers['private-token'] !== TOKEN) return send(401, { message: '401 Unauthorized' });
            const issues = `/projects/${encodeURIComponent(projectPath)}/issues`;
            if (path === issues && req.method === 'GET') {
                // The probe asks for one issue; the sync asks for the source's labels.
                return send(200, new URLSearchParams(qs).get('labels') === LABEL ? [issue()] : []);
            }
            if (path === `/projects/${encodeURIComponent(projectPath)}/members/all/7`) return send(200, { id: 7, access_level: 30 });
            if (path === `${issues}/1/notes` && req.method === 'GET') {
                return send(200, [
                    { id: 501, body: 'Keep the output to one line.', system: false, author: { id: 7, username: 'pat-po' }, created_at: '2026-11-10T11:00:00Z' },
                    { id: 502, body: 'added ~atlas-e2e label', system: true, author: { id: 7, username: 'pat-po' }, created_at: '2026-11-10T11:01:00Z' },
                ]);
            }
            if (path === `${issues}/1/notes` && req.method === 'POST') return send(201, { id: 600 + calls.length });
            if (path === `${issues}/1` && req.method === 'PUT') {
                closed = true;
                return send(200, issue());
            }
            return send(404, { message: `unexpected ${req.method} ${path}` });
        });
    });
    await new Promise<void>((r) => server.listen(FAKE_GITLAB_API_PORT, '127.0.0.1', () => r()));
});

test.afterAll(async ({ request }) => {
    server.close();
    await cleanup(request);
});

test.describe('GitLab Issues bridge', () => {
    test('add source → import → workflow run → Done notes and closes the issue', async ({ page, request }) => {
        test.setTimeout(120_000);
        calls = [];
        closed = false;
        const repoName = `gli${Date.now()}`;
        projectPath = `atlas-e2e/${repoName}`;

        const project = await createProject(request, NAME, 'GLI', 'GitLab Issues against a fake GitLab API');
        const cred = await request.post(`${API}/api/credentials`, { data: { label: CRED, kind: 'pat', host: 'gitlab', token: TOKEN } });
        expect(cred.status(), await cred.text()).toBeLessThan(300);
        const credId = ((await cred.json()) as { id: string }).id;
        const { clone } = gitFixture(`gli-${repoName}`);
        insertRepo(project.id, { id: `gli-repo-${repoName}`, name: repoName, git_path: clone, git_url: `https://gitlab.com/${projectPath}.git`, credential_id: credId });
        const workflowName = `E2E GitLab Issues delivery ${Date.now()}`;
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

        // The Trackers tab: GitHub Issues, then GitLab Issues, then Jira.
        await goto(page, `/projects/${project.id}?tab=jira`);
        await expect(page.getByText('No GitLab Issues sources yet.')).toBeVisible();
        await page.getByRole('button', { name: 'Add source' }).nth(1).click();
        const dialog = page.getByRole('dialog');
        await expect(dialog.getByText('Add GitLab Issues source')).toBeVisible();
        await dialog.getByLabel('Labels').fill(LABEL);
        await dialog.getByLabel('Labels').press('Enter');
        await dialog.getByLabel('Workflow').click();
        await page.getByRole('option', { name: workflowName }).click();
        await dialog.getByRole('button', { name: 'Add source' }).click();
        await expect(page.getByText('Source added')).toBeVisible();
        // The save probed the project's issues with the repo's credential.
        expect(calls.some((c) => c.method === 'GET' && c.path === `/projects/${encodeURIComponent(projectPath)}/issues`)).toBe(true);

        calls = [];
        await page.getByRole('button', { name: 'Sync now' }).nth(1).click();
        await expect(page.getByText('Imported 1 (1 queued, 0 need a workflow), refreshed 0, 1 comment(s) out.')).toBeVisible();

        const tasks = await apiGet<Array<{ id: string; title: string; status: string; workflow_id: string | null }>>(request, '/api/tasks');
        const task = tasks.find((t) => t.title === `[${repoName}#1] Add a --version flag`);
        expect(task, 'imported Task').toBeTruthy();
        if (!task) return;
        expect(task).toMatchObject({ workflow_id: wf.id, status: 'ready' });
        const pickedUp = calls.filter((c) => c.method === 'POST' && c.path.endsWith('/issues/1/notes'));
        expect(pickedUp).toHaveLength(1);
        expect(JSON.stringify(pickedUp[0]?.body)).toContain(`queued on the ${workflowName} workflow`);

        // The Task carries the issue and the Developer's note (not the system note), and links back to GitLab.
        await goto(page, `/tasks/${task.id}`);
        await expect(page.getByText('Print the version and exit.').first()).toBeVisible();
        await expect(page.getByText('Keep the output to one line.').first()).toBeVisible();
        await expect(page.getByText('added ~atlas-e2e label')).toHaveCount(0);
        await expect(page.getByText('GitLab issue', { exact: true })).toBeVisible();
        await expect(page.locator(`a[href="https://gitlab.com/${projectPath}/-/issues/1"]`).first()).toBeVisible();

        // The workflow works the Task; no PR in e2e, so the run ends it Done.
        calls = [];
        const run = await request.post(`${API}/api/workflows/${wf.id}/runs`, { data: { item_id: task.id } });
        expect(run.status(), await run.text()).toBeLessThan(300);
        await expect
            .poll(async () => (await apiGet<{ status: string }>(request, `/api/tasks/${task.id}`)).status, { timeout: 60_000, intervals: [1_000] })
            .toBe('done');

        // The next sync reports Done on the issue and closes it. Atlas also syncs on every clock minute and may
        // get there before the click, so what GitLab received counts, not the button's own tally.
        await goto(page, `/projects/${project.id}?tab=jira`);
        await page.getByRole('button', { name: 'Sync now' }).nth(1).click();
        await expect(page.getByText(/Imported 0 .*comment\(s\) out\./)).toBeVisible();
        const final = calls.filter(
            (c) => c.method === 'POST' && c.path.endsWith('/issues/1/notes') && JSON.stringify(c.body).includes('done.'),
        );
        expect(final).toHaveLength(1);
        expect(JSON.stringify(final[0]?.body)).toContain(`**Atlas ${task.id}**`);
        const close = calls.filter((c) => c.method === 'PUT' && c.path === `/projects/${encodeURIComponent(projectPath)}/issues/1`);
        expect(close.map((c) => c.body)).toEqual([{ state_event: 'close' }]);

        // Idempotent: another sync neither re-imports, re-notes nor re-closes.
        calls = [];
        await page.getByRole('button', { name: 'Sync now' }).nth(1).click();
        await expect(page.getByText(/Imported 0 .*0 comment\(s\) out\./)).toBeVisible();
        expect(calls.filter((c) => c.method !== 'GET')).toHaveLength(0);
    });
});
