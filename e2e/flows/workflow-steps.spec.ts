// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import http from 'node:http';
import { test, expect, type APIRequestContext } from '@playwright/test';
import { goto } from '../helpers/nav.js';
import { API, FAKE_WORKFLOW_HTTP_PORT, apiPost } from '../helpers/api.js';
import { one } from '../helpers/db.js';
import { createWf, dropForeachProject, getRun, graphOf, makeForeachProject, statusOf, waitRun, type ForeachProject, type RunDetail } from '../helpers/foreach.js';

// ADR 0059 on a Task run (in-process executor): run variables from
// $ATLAS_OUTPUT into later Scripts' ATLAS_VAR_* and the agent's
// .atlas/current-task.md, Condition true / false / unset, HTTP against a local
// server (pick, fail edge, route_on_status off, no redirects, URL-encoded vars,
// a secret header masked, a secret URL refused at save, a timeout), and Extract
// in regex / json / xml modes, a glob, no match and an oversized file.
// Project prefix FES; the HTTP server listens on FAKE_WORKFLOW_HTTP_PORT.

const PREFIX = 'FES';
const REPO = 'fes-app';
const SECRET = 'fes-' + 'header-s3cret-value';
const BIG = `{"pad":"${'x'.repeat(1_100_000)}","version":"9.9.9"}`;
let project: ForeachProject;

/** What the server saw, newest last. */
const seen: Array<{ url: string; token: string | undefined }> = [];
const server = http.createServer((req, res) => {
    seen.push({ url: req.url ?? '', token: req.headers['x-token'] as string | undefined });
    const url = req.url ?? '';
    if (url.startsWith('/ok')) {
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ data: { id: 'abc-123', n: 5, echo: `token was ${String(req.headers['x-token'])}` } }));
    } else if (url === '/fail') {
        res.statusCode = 500;
        res.end('boom');
    } else if (url === '/redirect') {
        res.statusCode = 302;
        res.setHeader('location', '/ok/after-redirect');
        res.end();
    } else if (url === '/slow') {
        setTimeout(() => res.end('late'), 5_000);
    } else {
        res.statusCode = 404;
        res.end();
    }
});

test.beforeAll(async ({ request }) => {
    project = await makeForeachProject(request, PREFIX, [
        {
            name: REPO,
            files: {
                'version.txt': 'name: app\nversion: 1.2.3\n',
                'package.json': JSON.stringify({ name: 'app', version: '4.5.6', engines: { node: '>=20' } }),
                'config/app.xml': '<config>\n  <Version>7.8.9</Version>\n</config>\n',
                'src/one/a.cfg': 'mode=none\n',
                'src/two/b.cfg': 'key=alpha\n',
                'big/huge.json': BIG,
            },
        },
    ]);
    const put = await request.put(`${API}/api/projects/${project.id}/env`, { data: { vars: [{ key: 'FES_TOKEN', value: SECRET }] } });
    expect(put.status(), await put.text()).toBeLessThan(300);
    await new Promise<void>((r) => server.listen(FAKE_WORKFLOW_HTTP_PORT, '127.0.0.1', () => r()));
});

test.afterAll(async ({ request }) => {
    await new Promise<void>((r) => server.close(() => r()));
    await dropForeachProject(request, PREFIX, [REPO]);
});

type N = Record<string, unknown> & { id: string; type: string };
type E = { source: string; target: string; kind?: 'pass' | 'fail' };

/** A Task workflow from `nodes` (Start and End added) chained by pass edges, plus `extra` edges. */
async function runTask(request: APIRequestContext, name: string, nodes: N[], extra: E[] = [], ends: N[] = []): Promise<{ runId: string; workflowId: string }> {
    const chain = [{ id: 'start', type: 'start' }, ...nodes, { id: 'end', type: 'end' }];
    const edges: E[] = [...chain.slice(1).map((n, i) => ({ source: chain[i]?.id ?? '', target: n.id })), ...extra];
    const wf = await createWf(request, { name, project_id: project.id, input_kind: 'item', graph: graphOf([...chain, ...ends], edges) });
    const task = await apiPost<{ id: string }>(request, '/api/tasks', { project_id: project.id, title: name });
    const { run_id } = await apiPost<{ run_id: string }>(request, `/api/workflows/${wf.id}/runs`, { item_id: task.id });
    return { runId: run_id, workflowId: wf.id };
}

const gates = (runId: string) =>
    one(`SELECT coalesce(string_agg(node_id || ':' || verdict || ':' || replace(coalesce(output_tail, ''), chr(10), ' '), ' ¦ ' ORDER BY created_at), '') FROM run_gate_results WHERE workflow_run_id = '${runId}'`);
const done = (request: APIRequestContext, runId: string): Promise<RunDetail> => waitRun(request, runId, statusOf, 'completed');

test.describe('run variables and Condition', () => {
    const vars: N[] = [
        { id: 's1', type: 'script', label: 's1', command: 'echo "color=blue" >> "$ATLAS_OUTPUT" && echo "count=3" >> "$ATLAS_OUTPUT"' },
        { id: 's2', type: 'script', label: 's2', command: 'test "$ATLAS_VAR_S1_COLOR" = blue && test "$ATLAS_VAR_COLOR" = blue && test "$ATLAS_VAR_COUNT" = 3' },
        { id: 'coder', type: 'agent', agent_id: 'agent-po-writer' },
        // The agent's task file carries the vars (AI is off in e2e, but the file is staged all the same).
        { id: 'saw', type: 'script', label: 'saw', command: "grep -q '^## Run variables' .atlas/current-task.md && grep -q 'color' .atlas/current-task.md && grep -q 'blue' .atlas/current-task.md" },
    ];
    const branches = (expression: string): [N[], E[], N[]] => [
        [...vars, { id: 'cond', type: 'condition', expression }, { id: 'yes', type: 'script', label: 'yes', command: 'echo "branch=true" >> "$ATLAS_OUTPUT"' }],
        [
            { source: 'cond', target: 'no', kind: 'fail' },
            { source: 'no', target: 'end' },
        ],
        [{ id: 'no', type: 'script', label: 'no', command: 'echo "branch=false" >> "$ATLAS_OUTPUT"' }],
    ];

    test('a Script publishes vars, a later Script and the agent read them, and a true Condition takes its pass edge', async ({ page, request }) => {
        test.setTimeout(120_000);
        const [nodes, extra, ends] = branches('count >= 2');
        const { runId, workflowId } = await runTask(request, 'FES vars true', nodes, extra, ends);
        const r = await done(request, runId);
        expect(r.vars).toMatchObject({ 's1.color': 'blue', color: 'blue', 's1.count': '3', count: '3', branch: 'true', 'yes.branch': 'true' });
        expect(r.vars['no.branch']).toBeUndefined();
        expect(one(`SELECT reason FROM workflow_run_events WHERE workflow_run_id = '${runId}' AND kind = 'condition'`)).toBe('count >= 2 | count = "3" | true');

        await goto(page, `/workflows/${workflowId}/runs/${runId}`);
        await page.getByRole('button', { name: /^Variables · \d+$/ }).click();
        await expect(page.getByText('s1.color', { exact: true })).toBeVisible();
        await expect(page.getByText('yes.branch', { exact: true })).toBeVisible();
    });

    test('a false Condition takes its fail (false) edge', async ({ request }) => {
        test.setTimeout(120_000);
        const [nodes, extra, ends] = branches('color == red');
        const { runId } = await runTask(request, 'FES vars false', nodes, extra, ends);
        const r = await done(request, runId);
        expect(r.vars).toMatchObject({ branch: 'false', 'no.branch': 'false' });
        expect(r.vars['yes.branch']).toBeUndefined();
    });

    test('a Condition on a var nothing set parks missing_var, and the run page says which', async ({ page, request }) => {
        const { runId, workflowId } = await runTask(request, 'FES unset', [{ id: 'cond', type: 'condition', expression: 'release_ready == yes' }], [{ source: 'cond', target: 'end', kind: 'fail' }]);
        const r = await waitRun(request, runId, (x) => x.status, 'waiting_for_owner');
        expect(r.park_reason).toBe('The Condition step "cond" reads `release_ready`, which no earlier step has set.');
        expect(one(`SELECT park_kind FROM workflow_run_events WHERE workflow_run_id = '${runId}' AND park_kind IS NOT NULL ORDER BY id DESC LIMIT 1`)).toBe('missing_var');
        await goto(page, `/workflows/${workflowId}/runs/${runId}`);
        await expect(page.getByText(/reads `?release_ready`?, which no earlier step has set/).first()).toBeVisible();
        await request.post(`${API}/api/workflow-runs/${runId}/stop`);
    });
});

test.describe('HTTP step', () => {
    const at = (path: string) => `http://127.0.0.1:${FAKE_WORKFLOW_HTTP_PORT}${path}`;

    test('a 200 passes, pick sets vars, a {{var}} in the URL is URL-encoded, and a secret header is sent but masked', async ({ page, request }) => {
        const before = seen.length;
        const { runId, workflowId } = await runTask(request, 'FES http ok', [
            { id: 'seg', type: 'script', label: 'seg', command: `printf 'path=a/b?c d#e\\n' >> "$ATLAS_OUTPUT"` },
            {
                id: 'call',
                type: 'http',
                label: 'api',
                http: { method: 'GET', url: at('/ok/{{path}}?q={{path}}'), headers: { 'X-Token': '{{secret:FES_TOKEN}}' }, pick: { id: 'data.id', n: 'data.n', echo: 'data.echo' } },
            },
        ]);
        const r = await done(request, runId);
        expect(r.vars).toMatchObject({ 'api.id': 'abc-123', id: 'abc-123', 'api.n': '5', n: '5' });
        // The server got the secret; the run keeps only its mask.
        const hit = seen.slice(before).find((s) => s.url.startsWith('/ok/'));
        expect(hit).toEqual({ url: '/ok/a%2Fb%3Fc%20d%23e?q=a%2Fb%3Fc%20d%23e', token: SECRET });
        expect(r.vars['echo']).toBe('token was ***');
        expect(JSON.stringify(r)).not.toContain(SECRET);
        expect(gates(runId)).not.toContain(SECRET);
        expect(gates(runId)).toContain('call:pass:GET http://127.0.0.1');

        await goto(page, `/workflows/${workflowId}/runs/${runId}`);
        await expect(page.getByText(/returned 200/).first()).toBeVisible();
        await expect(page.getByText(SECRET)).toHaveCount(0);
    });

    test('a 500 takes the fail edge; with route_on_status off it passes', async ({ request }) => {
        const routed = await runTask(
            request,
            'FES http 500',
            [{ id: 'call', type: 'http', label: 'api', http: { method: 'POST', url: at('/fail'), body: '{"x":1}' } }],
            [
                { source: 'call', target: 'onfail', kind: 'fail' },
                { source: 'onfail', target: 'end' },
            ],
            [{ id: 'onfail', type: 'script', label: 'onfail', command: 'echo "took=fail" >> "$ATLAS_OUTPUT"' }],
        );
        expect((await done(request, routed.runId)).vars).toMatchObject({ took: 'fail' });
        expect(gates(routed.runId)).toContain('call:fail:POST http://127.0.0.1:6086/fail returned 500');

        const always = await runTask(request, 'FES http no routing', [{ id: 'call', type: 'http', label: 'api', http: { method: 'GET', url: at('/fail'), route_on_status: false } }]);
        await done(request, always.runId);
        expect(gates(always.runId)).toContain('call:pass:');
    });

    test('a redirect is not followed: the 302 is the answer and takes the fail edge', async ({ request }) => {
        const before = seen.length;
        const { runId } = await runTask(
            request,
            'FES http redirect',
            [{ id: 'call', type: 'http', label: 'api', http: { method: 'GET', url: at('/redirect') } }],
            [{ source: 'call', target: 'end', kind: 'fail' }],
        );
        await done(request, runId);
        expect(gates(runId)).toContain('returned 302');
        expect(seen.slice(before).map((s) => s.url)).toEqual(['/redirect']);
    });

    test('a request that times out parks the run (no answer is not a failure)', async ({ request }) => {
        const { runId } = await runTask(request, 'FES http slow', [{ id: 'call', type: 'http', label: 'api', http: { method: 'GET', url: at('/slow'), timeout_s: 1 } }], [{ source: 'call', target: 'end', kind: 'fail' }]);
        const r = await waitRun(request, runId, (x) => x.status, 'waiting_for_owner');
        expect(r.park_reason).toBe('GET http://127.0.0.1:6086/slow could not run (the request timed out after 1s), so nothing was checked. This is not a failure: resume the run to retry.');
        await request.post(`${API}/api/workflow-runs/${runId}/stop`);
    });

    test('a secret in the URL is refused when the workflow is saved', async ({ request }) => {
        const res = await request.post(`${API}/api/workflows`, {
            data: {
                name: 'FES secret url',
                project_id: project.id,
                status: 'active',
                input_kind: 'item',
                trigger: 'manual',
                use_worktree: true,
                push_code: false,
                raises_pr: false,
                graph: graphOf(
                    [
                        { id: 'start', type: 'start' },
                        { id: 'call', type: 'http', label: 'api', http: { method: 'GET', url: at('/ok?k={{secret:FES_TOKEN}}') } },
                        { id: 'end', type: 'end' },
                    ],
                    [
                        { source: 'start', target: 'call' },
                        { source: 'call', target: 'end' },
                    ],
                ),
            },
        });
        expect(res.status()).toBe(400);
        expect(JSON.stringify(await res.json())).toContain('Secrets go in a header or the body, never the URL');
    });
});

test.describe('Extract step', () => {
    test('regex, json and xml modes and a glob each set their var', async ({ request }) => {
        const { runId } = await runTask(request, 'FES extract', [
            { id: 'rx', type: 'extract', label: 'rx', extract: { file: 'version.txt', mode: 'regex', pattern: 'version: (\\S+)', var: 'ver' } },
            { id: 'js', type: 'extract', label: 'js', extract: { file: 'package.json', mode: 'json', pattern: 'engines.node', var: 'node' } },
            { id: 'xm', type: 'extract', label: 'xm', extract: { file: 'config/*.xml', mode: 'xml', pattern: 'Version', var: 'xver' } },
            { id: 'gl', type: 'extract', label: 'gl', extract: { file: 'src/**/*.cfg', mode: 'regex', pattern: 'key=(\\w+)', var: 'key' } },
        ]);
        const r = await done(request, runId);
        expect(r.vars).toMatchObject({ 'rx.ver': '1.2.3', ver: '1.2.3', 'js.node': '>=20', node: '>=20', 'xm.xver': '7.8.9', xver: '7.8.9', 'gl.key': 'alpha', key: 'alpha' });
        expect(gates(runId)).toContain('gl:pass:key = alpha (from src/two/b.cfg)');
    });

    test('no match takes the fail edge, and an oversized file is skipped with a clear summary', async ({ page, request }) => {
        const { runId, workflowId } = await runTask(
            request,
            'FES extract miss',
            [
                { id: 'miss', type: 'extract', label: 'miss', extract: { file: 'version.txt', mode: 'regex', pattern: 'release: (\\S+)', var: 'rel' } },
                { id: 'big', type: 'extract', label: 'big', extract: { file: 'big/*.json', mode: 'json', pattern: 'version', var: 'bigver' } },
            ],
            [
                { source: 'miss', target: 'onmiss', kind: 'fail' },
                { source: 'onmiss', target: 'big' },
                { source: 'big', target: 'end', kind: 'fail' },
            ],
            [{ id: 'onmiss', type: 'script', label: 'onmiss', command: 'echo "missed=yes" >> "$ATLAS_OUTPUT"' }],
        );
        const r = await done(request, runId);
        expect(r.vars).toMatchObject({ missed: 'yes' });
        expect(r.vars['bigver']).toBeUndefined();
        expect(gates(runId)).toContain('miss:fail:no regex match for release: (\\S+) in 1 file');
        expect(gates(runId)).toContain('big:fail:skipped 1 file over 1 MiB');
        await goto(page, `/workflows/${workflowId}/runs/${runId}`);
        await expect(page.getByText('skipped 1 file over 1 MiB')).toBeVisible();
        // The run's own record of each check is the same.
        expect((await getRun(request, runId)).status).toBe('completed');
    });
});
