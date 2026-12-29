// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import http from 'node:http';
import { test, expect, type APIRequestContext, type Page } from '@playwright/test';
import { goto } from '../helpers/nav.js';
import { API, BITBUCKET_DC_HOST, FAKE_BITBUCKET_API_PORT, FAKE_BITBUCKET_DC_API_PORT, apiGet, apiPost, chainGraph } from '../helpers/api.js';
import { one, sql } from '../helpers/db.js';
import { createProject, deleteProject, gitFixture, insertRepo } from '../helpers/projects.js';

// Bitbucket delivery end to end (Wave 6b), modelled on gitlab-delivery.spec.ts.
// A Task on a raises_pr workflow (AI off: agent steps are simulated passes)
// pushes its branch to a local fixture origin, and the server opens the pull
// request on a fake Bitbucket API (Cloud REST 2.0 on 6095, Data Center REST 1.0
// on 6096; the e2e API's ATLAS_BITBUCKET_API_BASE / ATLAS_BITBUCKET_DC_API_BASE
// point here) with the repo's credential as a Bearer token. The Related card
// shows the PR, a failed build status shows as CI failed naming the build, and
// the merged PR closes the Task. Project prefixes BBC / BBD, cleaned up.

interface BbCall {
    method: string;
    path: string;
    auth: string | undefined;
    body: Record<string, unknown> | null;
}

/** A recording fake; `route` answers [status, body] or null for a 404. */
function fake(route: (c: BbCall) => [number, unknown] | null) {
    const calls: BbCall[] = [];
    const server = http.createServer((req, res) => {
        let raw = '';
        req.on('data', (c: Buffer) => (raw += c.toString()));
        req.on('end', () => {
            const call: BbCall = { method: req.method ?? 'GET', path: req.url ?? '/', auth: req.headers.authorization, body: raw ? (JSON.parse(raw) as Record<string, unknown>) : null };
            calls.push(call);
            const [status, body] = route(call) ?? [404, { error: { message: `unexpected ${call.method} ${call.path}` } }];
            res.writeHead(status, { 'content-type': 'application/json' });
            res.end(JSON.stringify(body));
        });
    });
    return { calls, server, listen: (port: number) => new Promise<void>((r) => server.listen(port, '127.0.0.1', () => r())) };
}

const CLOUD_TOKEN = 'ATCTTe2eFAKEbbc00001';
const DC_TOKEN = 'BBDCe2eFAKEbbd00001';
const CLOUD_CRED = 'e2e-bitbucket-cloud';
const DC_CRED = 'e2e-bitbucket-dc';
const CLOUD_PR = 'https://bitbucket.org/atlas-e2e/bbc/pull-requests/1';
const DC_PR = `https://${BITBUCKET_DC_HOST}/projects/BBD/repos/bbd/pull-requests/1`;
const SHORT = 'abc123def456';
// The 40-character SHA commit/{hash} resolves the PR's short hash to.
const FULL = `${SHORT}0718293a4b5c6d7e8f9012345678`;
const DC_SHA = 'f00dfeedf00dfeedf00dfeedf00dfeedf00dfeed';

let state = 'OPEN';
let statuses: unknown[] = [];

const cloud = fake((c) => {
    if (c.auth !== `Bearer ${CLOUD_TOKEN}`) return [401, { error: { message: 'Unauthorized' } }];
    const repo = '/repositories/atlas-e2e/bbc';
    const [path] = c.path.split('?');
    if (c.method === 'GET' && path === `${repo}/pullrequests`) return [200, { values: [] }];
    if (c.method === 'POST' && path === `${repo}/pullrequests`) return [201, { id: 1, links: { html: { href: CLOUD_PR } } }];
    if (c.method === 'GET' && path === `${repo}/pullrequests/1`) return [200, { id: 1, state, source: { commit: { hash: SHORT } } }];
    if (c.method === 'GET' && path === `${repo}/commit/${SHORT}`) return [200, { hash: FULL }];
    if (c.method === 'GET' && path === `${repo}/commit/${FULL}/statuses`) return [200, { values: statuses }];
    return null;
});

const dc = fake((c) => {
    if (c.auth !== `Bearer ${DC_TOKEN}`) return [401, { errors: [{ message: 'Unauthorized' }] }];
    const repo = '/rest/api/1.0/projects/BBD/repos/bbd';
    const [path] = c.path.split('?');
    if (c.method === 'GET' && path === `${repo}/pull-requests`) return [200, { values: [], isLastPage: true }];
    if (c.method === 'POST' && path === `${repo}/pull-requests`) return [201, { id: 1, version: 0, links: { self: [{ href: DC_PR }] } }];
    if (c.method === 'GET' && path === `${repo}/pull-requests/1`) return [200, { id: 1, version: 0, state, fromRef: { latestCommit: DC_SHA } }];
    if (c.method === 'GET' && path === `/rest/build-status/1.0/commits/${DC_SHA}`) return [200, { values: statuses }];
    return null;
});

async function cleanup(request: APIRequestContext) {
    for (const [id] of sql(`SELECT id FROM projects WHERE issue_key_prefix IN ('BBC', 'BBD')`)) {
        for (const [wf] of sql(`SELECT id FROM workflows WHERE project_id = '${id}'`)) {
            sql(`DELETE FROM workflow_runs WHERE workflow_id = '${wf}'`);
            await request.delete(`${API}/api/workflows/${wf}`);
        }
        await deleteProject(request, id ?? '');
    }
    for (const [id] of sql(`SELECT id FROM credentials WHERE label IN ('${CLOUD_CRED}', '${DC_CRED}')`)) await request.delete(`${API}/api/credentials/${id}`);
}

test.beforeAll(async ({ request }) => {
    await cleanup(request);
    await cloud.listen(FAKE_BITBUCKET_API_PORT);
    await dc.listen(FAKE_BITBUCKET_DC_API_PORT);
});

test.afterAll(async ({ request }) => {
    cloud.server.close();
    dc.server.close();
    await cleanup(request);
});

/** Queue a Task on a raises_pr chain workflow; returns the Task, run and a status poll. */
async function deliver(request: APIRequestContext, projectId: string) {
    const wf = await apiPost<{ id: string }>(request, '/api/workflows', {
        name: `E2E Bitbucket delivery ${Date.now()}`,
        project_id: projectId,
        status: 'active',
        input_kind: 'item',
        trigger: 'manual',
        use_worktree: true,
        push_code: true,
        raises_pr: true,
        // Simulated agents change nothing, and a Task that changes nothing gets no PR.
        graph: chainGraph({ type: 'script', label: 'Change', command: 'echo 1.0.0 > VERSION' }, { type: 'agent', agent_id: 'agent-po-writer' }),
    });
    const task = await apiPost<{ id: string }>(request, '/api/tasks', { project_id: projectId, title: 'Add a --version flag' });
    const queued = await request.put(`${API}/api/items/${task.id}/workflow`, { data: { workflow_id: wf.id } });
    expect(queued.status()).toBeLessThan(300);
    const { run_id: runId } = await apiPost<{ run_id: string }>(request, `/api/workflows/${wf.id}/runs`, { item_id: task.id });
    const status = async () => (await apiGet<{ status: string }>(request, `/api/tasks/${task.id}`)).status;
    await expect.poll(status, { timeout: 60_000, intervals: [1_000] }).toBe('in_review');
    return { taskId: task.id, branch: one(`SELECT branch FROM workflow_runs WHERE id = '${runId}'`), status };
}

/** The Related card shows the PR; a failed build shows CI failed naming it; MERGED closes the Task. */
async function ciThenMerge(page: Page, request: APIRequestContext, taskId: string, prUrl: string, status: () => Promise<string>) {
    await goto(page, `/tasks/${taskId}`);
    await expect(page.locator(`a[href="${prUrl}"]`).first()).toBeVisible();

    statuses = [{ state: 'FAILED', key: 'unit', name: 'unit' }];
    const refresh = () => request.post(`${API}/api/issues/task/${taskId}/external-links/refresh`);
    expect((await refresh()).status()).toBe(200);
    await page.reload();
    await expect(page.getByText('CI failed').first()).toBeVisible();
    await expect(page.getByLabel(/Failing: unit/).first()).toBeVisible();

    // CI follow-through starts a fix run; only a Task back in review closes on merge.
    await expect
        .poll(
            async () => `${await status()}:${one(`SELECT count(*) FROM workflow_runs WHERE item_id = '${taskId}' AND status IN ('running', 'waiting_for_owner')`)}`,
            { timeout: 90_000, intervals: [1_000] },
        )
        .toBe('in_review:0');

    state = 'MERGED';
    expect((await refresh()).status()).toBe(200);
    await expect.poll(status, { timeout: 30_000, intervals: [1_000] }).toBe('done');
}

test.describe.serial('Bitbucket delivery', () => {
    test('Bitbucket Cloud: the server opens the PR, shows a failed build, and the merge closes the Task', async ({ page, request }) => {
        test.setTimeout(180_000);
        state = 'OPEN';
        statuses = [];
        cloud.calls.length = 0;

        // The credential goes in through the Credentials page.
        await goto(page, '/admin/credentials');
        await page.getByRole('button', { name: /Add credential/ }).first().click();
        await page.getByRole('button', { name: 'Continue' }).click();
        const d = page.getByRole('dialog');
        await d.getByLabel('Host').click();
        await page.getByRole('option', { name: 'Bitbucket Cloud' }).click();
        await d.getByLabel(/^Label/).fill(CLOUD_CRED);
        await expect(d.getByText(/repository:write and pullrequest:write/)).toBeVisible();
        await d.getByLabel(/^Access token/).fill(CLOUD_TOKEN);
        await d.getByRole('button', { name: 'Save credential' }).click();
        await expect(page.getByText('Credential saved')).toBeVisible();
        await page.keyboard.press('Escape');
        const credId = one(`SELECT id FROM credentials WHERE label = '${CLOUD_CRED}'`);
        expect(one(`SELECT host || ':' || username FROM credentials WHERE id = '${credId}'`)).toBe('bitbucket:x-token-auth');

        const project = await createProject(request, 'Bitbucket Cloud', 'BBC', 'Delivery against a fake Bitbucket Cloud API');
        const { clone } = gitFixture('bbc');
        insertRepo(project.id, { id: `bbc-repo-${Date.now()}`, name: 'bbc', git_path: clone, git_url: 'https://bitbucket.org/atlas-e2e/bbc.git', credential_id: credId });

        const { taskId, branch, status } = await deliver(request, project.id);
        const posts = cloud.calls.filter((c) => c.method === 'POST');
        expect(posts).toHaveLength(1);
        expect(posts[0]?.auth).toBe(`Bearer ${CLOUD_TOKEN}`);
        expect(posts[0]?.body).toMatchObject({ source: { branch: { name: branch } }, destination: { branch: { name: 'main' } } });
        expect(String(posts[0]?.body?.['description'])).toContain('## Run receipt');

        await ciThenMerge(page, request, taskId, CLOUD_PR, status);
    });

    test('Bitbucket Data Center: the same flow against the DC REST API', async ({ page, request }) => {
        test.setTimeout(180_000);
        state = 'OPEN';
        statuses = [];
        dc.calls.length = 0;

        const cred = await request.post(`${API}/api/credentials`, { data: { label: DC_CRED, kind: 'pat', host: 'bitbucket_dc', token: DC_TOKEN } });
        expect(cred.status(), await cred.text()).toBeLessThan(300);
        const credId = ((await cred.json()) as { id: string }).id;
        const project = await createProject(request, 'Bitbucket DC', 'BBD', 'Delivery against a fake Bitbucket Data Center API');
        const { clone } = gitFixture('bbd');
        insertRepo(project.id, { id: `bbd-repo-${Date.now()}`, name: 'bbd', git_path: clone, git_url: `https://${BITBUCKET_DC_HOST}/scm/bbd/bbd.git`, credential_id: credId });

        const { taskId, branch, status } = await deliver(request, project.id);
        const posts = dc.calls.filter((c) => c.method === 'POST');
        expect(posts).toHaveLength(1);
        expect(posts[0]?.auth).toBe(`Bearer ${DC_TOKEN}`);
        expect(posts[0]?.body).toMatchObject({
            fromRef: { id: `refs/heads/${branch}`, repository: { slug: 'bbd', project: { key: 'BBD' } } },
            toRef: { id: 'refs/heads/main' },
        });
        expect(String(posts[0]?.body?.['description'])).toContain('## Run receipt');

        await ciThenMerge(page, request, taskId, DC_PR, status);
    });
});
