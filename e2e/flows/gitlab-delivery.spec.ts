// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import http from 'node:http';
import { test, expect, type APIRequestContext } from '@playwright/test';
import { goto } from '../helpers/nav.js';
import { API, FAKE_GITLAB_API_PORT, apiGet, apiPost, chainGraph } from '../helpers/api.js';
import { one, sql } from '../helpers/db.js';
import { createProject, deleteProject, gitFixture, insertRepo } from '../helpers/projects.js';

// GitLab delivery end to end (Wave 6a): a Task on a raises_pr workflow (AI off:
// agent steps are simulated passes) pushes its branch and the server opens a
// merge request on a fake GitLab REST API (a real HTTP server; the e2e API's
// ATLAS_GITLAB_API_BASE points at it, see git-providers/gitlab.ts) with the
// repo's GitLab credential. The Related card shows the MR, a red pipeline
// shows as CI failed naming the job, and the merged MR closes the Task.
// Project prefix GLD; the project and credential are removed.

interface GlCall {
    method: string;
    path: string;
    token: string | undefined;
    body: Record<string, unknown> | null;
}

const CRED = 'e2e-gitlab-delivery';
// Short of a real token's length, so secretlint does not take it for one.
const TOKEN = 'glpat-e2eFAKEgld00001';
// The repo's URL on the e2e API's GitLab host (ATLAS_GITLAB_HOST unset → gitlab.com).
const PROJECT_PATH = 'atlas-e2e/gld';
const MR_URL = `https://gitlab.com/${PROJECT_PATH}/-/merge_requests/1`;
const SHA = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678';
let mrState = 'opened';
let pipeline: { id: number; status: string } | null = null;
let calls: GlCall[] = [];
let server: http.Server;

async function cleanup(request: APIRequestContext) {
    for (const [id] of sql(`SELECT id FROM projects WHERE issue_key_prefix = 'GLD'`)) {
        for (const [wf] of sql(`SELECT id FROM workflows WHERE project_id = '${id}'`)) {
            sql(`DELETE FROM workflow_runs WHERE workflow_id = '${wf}'`);
            await request.delete(`${API}/api/workflows/${wf}`);
        }
        await deleteProject(request, id ?? '');
    }
    for (const [id] of sql(`SELECT id FROM credentials WHERE label = '${CRED}'`)) await request.delete(`${API}/api/credentials/${id}`);
}

test.beforeAll(async ({ request }) => {
    await cleanup(request);
    const project = `/projects/${encodeURIComponent(PROJECT_PATH)}`;
    server = http.createServer((req, res) => {
        let raw = '';
        req.on('data', (c: Buffer) => (raw += c.toString()));
        req.on('end', () => {
            // Keep the path raw: the project id is the URL-encoded path (%2F).
            const [path = '/'] = (req.url ?? '/').split('?');
            const token = req.headers['private-token'];
            calls.push({ method: req.method ?? 'GET', path, token: Array.isArray(token) ? token[0] : token, body: raw ? (JSON.parse(raw) as Record<string, unknown>) : null });
            const send = (status: number, body: unknown) => {
                res.writeHead(status, { 'content-type': 'application/json' });
                res.end(JSON.stringify(body));
            };
            if (token !== TOKEN) return send(401, { message: '401 Unauthorized' });
            // A re-delivery (the CI fix run) posts again; the same MR answers.
            if (req.method === 'POST' && path === `${project}/merge_requests`) return send(201, { iid: 1, web_url: MR_URL });
            if (req.method === 'GET' && path === `${project}/merge_requests/1`) {
                return send(200, { iid: 1, state: mrState, sha: SHA, web_url: MR_URL, head_pipeline: pipeline });
            }
            if (req.method === 'GET' && pipeline && path === `${project}/pipelines/${pipeline.id}/jobs`) {
                return send(200, [{ name: 'unit', stage: 'test', status: 'failed', failure_reason: 'script_failure', allow_failure: false }]);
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

test.describe('GitLab delivery', () => {
    test('a Task opens a merge request, shows its red pipeline, and closes when it merges', async ({ page, request }) => {
        test.setTimeout(180_000);
        calls = [];
        mrState = 'opened';
        pipeline = null;

        const project = await createProject(request, 'Gulliver Lab', 'GLD', 'Delivery against a fake GitLab API');
        const cred = await request.post(`${API}/api/credentials`, { data: { label: CRED, kind: 'pat', host: 'gitlab', token: TOKEN } });
        expect(cred.status(), await cred.text()).toBeLessThan(300);
        const credId = ((await cred.json()) as { id: string }).id;
        const { clone } = gitFixture('gld');
        insertRepo(project.id, { id: `gld-repo-${Date.now()}`, name: 'gld', git_path: clone, git_url: `https://gitlab.com/${PROJECT_PATH}.git`, credential_id: credId });
        const wf = await apiPost<{ id: string }>(request, '/api/workflows', {
            name: `E2E GitLab delivery ${Date.now()}`,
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

        const status = async () => (await apiGet<{ status: string }>(request, `/api/tasks/${task.id}`)).status;
        await expect.poll(status, { timeout: 60_000, intervals: [1_000] }).toBe('in_review');

        // One MR, from the Task's branch, with the run receipt, sent with the GitLab token.
        const branch = one(`SELECT branch FROM workflow_runs WHERE id = '${runId}'`);
        const posts = calls.filter((c) => c.method === 'POST');
        expect(posts).toHaveLength(1);
        expect(posts[0]?.path).toBe(`/projects/${encodeURIComponent(PROJECT_PATH)}/merge_requests`);
        expect(posts[0]?.body).toMatchObject({ source_branch: branch, target_branch: 'main' });
        expect(String(posts[0]?.body?.['description'])).toContain('## Run receipt');

        await goto(page, `/tasks/${task.id}`);
        await expect(page.locator(`a[href="${MR_URL}"]`).first()).toBeVisible();

        // A red pipeline: the card says CI failed and names the job.
        pipeline = { id: 42, status: 'failed' };
        const refresh = () => request.post(`${API}/api/issues/task/${task.id}/external-links/refresh`);
        expect((await refresh()).status()).toBe(200);
        await page.reload();
        await expect(page.getByText('CI failed').first()).toBeVisible();
        await expect(page.getByLabel(/Failing: unit/).first()).toBeVisible();

        // The red pipeline starts a fix run (CI follow-through); the Task leaves
        // in_review until it ends, and only a Task in review closes on merge.
        await expect
            .poll(() => one(`SELECT count(*) FROM comments WHERE item_id = '${task.id}' AND body LIKE '**CI failed**%'`), { timeout: 30_000, intervals: [1_000] })
            .toBe('1');
        await expect
            .poll(
                async () => `${await status()}:${one(`SELECT count(*) FROM workflow_runs WHERE item_id = '${task.id}' AND status IN ('running', 'waiting_for_owner')`)}`,
                { timeout: 90_000, intervals: [1_000] },
            )
            .toBe('in_review:0');

        mrState = 'merged';
        expect((await refresh()).status()).toBe(200);
        await expect.poll(status, { timeout: 30_000, intervals: [1_000] }).toBe('done');
    });
});
