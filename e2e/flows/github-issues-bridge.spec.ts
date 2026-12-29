// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import http from 'node:http';
import { test, expect } from '@playwright/test';
import { goto } from '../helpers/nav.js';
import { API, FAKE_GITHUB_API_PORT, apiGet, apiPost, chainGraph } from '../helpers/api.js';
import { sql } from '../helpers/db.js';
import { createProject, deleteProject, gitFixture, insertRepo } from '../helpers/projects.js';
import { fakeGithubCredential } from '../helpers/fake-github.js';

// GitHub Issues bridge end to end (Wave 4b): a project admin adds a source on
// the project's Trackers tab, Sync now imports a labelled issue from a fake
// GitHub REST API (a real HTTP server; the e2e API's ATLAS_GITHUB_API_BASE
// points at it, see services/github-host.ts), the Task is queued on the
// source's workflow and runs (AI off: agent steps are simulated passes), and
// the next sync posts the final comment and closes the issue. The port of
// jira-bridge.spec.ts. Project prefix GHI; the project and credential are removed.

interface GhCall {
    method: string;
    path: string;
    body: unknown;
}

const NAME = 'Gill Issues';
const CRED = 'e2e-gh-issues';
const LABEL = 'atlas-e2e';
// The fake repo name is unique per attempt: github_issues is unique on (repo, number)
// across projects, and an issue whose Task was deleted is never re-imported.
let repoSlug = '';
let closed = false;
let calls: GhCall[] = [];
let server: http.Server;

const issue = () => ({
    number: 1,
    title: 'Add a --version flag',
    body: 'Print the version and exit.',
    html_url: `https://github.com/${repoSlug}/issues/1`,
    state: closed ? 'closed' : 'open',
    user: { login: 'pat-po' },
    author_association: 'OWNER',
    labels: [{ name: LABEL }],
    comments: 1,
    updated_at: '2026-11-10T10:00:00Z',
});

async function cleanup(request: Parameters<typeof deleteProject>[0]) {
    for (const [id] of sql(`SELECT id FROM projects WHERE issue_key_prefix = 'GHI'`)) await deleteProject(request, id ?? '');
    for (const [id] of sql(`SELECT id FROM credentials WHERE label = '${CRED}'`)) await request.delete(`${API}/api/credentials/${id}`);
}

test.beforeAll(async ({ request }) => {
    await cleanup(request);
    server = http.createServer((req, res) => {
        let raw = '';
        req.on('data', (c: Buffer) => (raw += c.toString()));
        req.on('end', () => {
            const url = new URL(req.url ?? '/', 'http://fake');
            calls.push({ method: req.method ?? 'GET', path: url.pathname, body: raw ? JSON.parse(raw) : null });
            const send = (status: number, body: unknown) => {
                res.writeHead(status, { 'content-type': 'application/json' });
                res.end(JSON.stringify(body));
            };
            if (req.headers.authorization !== 'Bearer ghpE2Efakegithubtoken0000000001') return send(401, { message: 'Bad credentials' });
            const base = `/repos/${repoSlug}/issues`;
            if (url.pathname === base && req.method === 'GET') {
                // The probe asks for one issue; the sync asks for the source's labels.
                return send(200, url.searchParams.get('labels') === LABEL ? [issue()] : []);
            }
            if (url.pathname === `${base}/1/comments` && req.method === 'GET') {
                return send(200, [{ id: 501, user: { login: 'pat-po' }, author_association: 'OWNER', body: 'Keep the output to one line.', created_at: '2026-11-10T11:00:00Z' }]);
            }
            if (url.pathname === `${base}/1/comments` && req.method === 'POST') return send(201, { id: 600 + calls.length });
            if (url.pathname === `${base}/1` && req.method === 'PATCH') {
                closed = true;
                return send(200, issue());
            }
            return send(404, { message: `unexpected ${req.method} ${url.pathname}` });
        });
    });
    await new Promise<void>((r) => server.listen(FAKE_GITHUB_API_PORT, '127.0.0.1', () => r()));
});

test.afterAll(async ({ request }) => {
    server.close();
    await cleanup(request);
});

test.describe('GitHub Issues bridge', () => {
    test('add source → import → workflow run → Done comments and closes the issue', async ({ page, request }) => {
        test.setTimeout(120_000);
        calls = [];
        closed = false;
        const repoName = `ghi${Date.now()}`;
        repoSlug = `atlas-e2e/${repoName}`;

        const project = await createProject(request, NAME, 'GHI', 'GitHub Issues against a fake GitHub API');
        const credId = await fakeGithubCredential(request, CRED);
        const { clone } = gitFixture(`ghi-${repoName}`);
        insertRepo(project.id, { id: `ghi-repo-${repoName}`, name: repoName, git_path: clone, git_url: `https://github.com/${repoSlug}.git`, credential_id: credId });
        const workflowName = `E2E GitHub delivery ${Date.now()}`;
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

        // The GitHub Issues card leads the Trackers tab, above the Jira card.
        await goto(page, `/projects/${project.id}?tab=jira`);
        await page.getByRole('button', { name: 'Add source' }).first().click();
        const dialog = page.getByRole('dialog');
        await expect(dialog.getByText('Add GitHub Issues source')).toBeVisible();
        await dialog.getByLabel('Labels').fill(LABEL);
        await dialog.getByLabel('Labels').press('Enter');
        await dialog.getByLabel('Workflow').click();
        await page.getByRole('option', { name: workflowName }).click();
        await dialog.getByRole('button', { name: 'Add source' }).click();
        await expect(page.getByText('Source added')).toBeVisible();
        // The save probed the repo's issues with the repo's credential.
        expect(calls.some((c) => c.method === 'GET' && c.path === `/repos/${repoSlug}/issues`)).toBe(true);

        calls = [];
        await page.getByRole('button', { name: 'Sync now' }).first().click();
        await expect(page.getByText('Imported 1 (1 queued, 0 need a workflow), refreshed 0, 1 comment(s) out.')).toBeVisible();

        const tasks = await apiGet<Array<{ id: string; title: string; status: string; workflow_id: string | null }>>(request, '/api/tasks');
        const task = tasks.find((t) => t.title === `[${repoName}#1] Add a --version flag`);
        expect(task, 'imported Task').toBeTruthy();
        if (!task) return;
        expect(task).toMatchObject({ workflow_id: wf.id, status: 'ready' });
        const pickedUp = calls.filter((c) => c.method === 'POST' && c.path.endsWith('/issues/1/comments'));
        expect(pickedUp).toHaveLength(1);
        expect(JSON.stringify(pickedUp[0]?.body)).toContain(`queued on the ${workflowName} workflow`);

        // The Task carries the issue, its owner's comment, and links back to GitHub.
        await goto(page, `/tasks/${task.id}`);
        await expect(page.getByText('Print the version and exit.').first()).toBeVisible();
        await expect(page.getByText('Keep the output to one line.').first()).toBeVisible();
        await expect(page.locator(`a[href="https://github.com/${repoSlug}/issues/1"]`).first()).toBeVisible();

        // The workflow works the Task; no PR in e2e, so the run ends it Done.
        calls = [];
        const run = await request.post(`${API}/api/workflows/${wf.id}/runs`, { data: { item_id: task.id } });
        expect(run.status(), await run.text()).toBeLessThan(300);
        await expect
            .poll(async () => (await apiGet<{ status: string }>(request, `/api/tasks/${task.id}`)).status, { timeout: 60_000, intervals: [1_000] })
            .toBe('done');

        // The next sync reports Done on the issue and closes it. Atlas also syncs on every clock minute and may
        // get there before the click, so what GitHub received counts, not the button's own tally.
        await goto(page, `/projects/${project.id}?tab=jira`);
        await page.getByRole('button', { name: 'Sync now' }).first().click();
        await expect(page.getByText(/Imported 0 .*comment\(s\) out\./)).toBeVisible();
        const final = calls.filter(
            (c) => c.method === 'POST' && c.path.endsWith('/issues/1/comments') && JSON.stringify(c.body).includes('done.'),
        );
        expect(final).toHaveLength(1);
        expect(JSON.stringify(final[0]?.body)).toContain(`**Atlas ${task.id}**`);
        const close = calls.filter((c) => c.method === 'PATCH' && c.path === `/repos/${repoSlug}/issues/1`);
        expect(close.map((c) => c.body)).toEqual([{ state: 'closed', state_reason: 'completed' }]);

        // Idempotent: another sync neither re-imports, re-comments nor re-closes.
        calls = [];
        await page.getByRole('button', { name: 'Sync now' }).first().click();
        await expect(page.getByText(/Imported 0 .*0 comment\(s\) out\./)).toBeVisible();
        expect(calls.filter((c) => c.method !== 'GET')).toHaveLength(0);
    });
});
