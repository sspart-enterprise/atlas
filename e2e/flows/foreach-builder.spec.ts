// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { test, expect, type APIRequestContext, type Page } from '@playwright/test';
import { goto } from '../helpers/nav.js';
import { API, apiGet } from '../helpers/api.js';
import { one, sql } from '../helpers/db.js';
import { createProject, deleteProject } from '../helpers/projects.js';
import { createWf, graphOf } from '../helpers/foreach.js';

// ADR 0059 in the workflow builder: a loop workflow from /workflows?new=repo,
// the four new palette steps, each inspector (names, the timeout field, bounds,
// headers with blank rows, the expression check, the loop-workflow picker),
// Save + reload, the validation errors client and server side, and the
// "Migrate all repos" template from the marketplace. Project prefixes FEB, FEX.

type Node = { id: string; type: string; label?: string; expression?: string; sub_workflow_id?: string; max_parallel?: number; http?: Record<string, unknown>; extract?: Record<string, unknown>; result?: string };
type Wf = { id: string; name: string; input_kind: string; project_id: string; graph: { nodes: Node[]; edges: Array<{ source: string; target: string; kind: string }> } };

let projectId = '';
let otherProjectId = '';

async function cleanup(request: APIRequestContext) {
    for (const prefix of ['FEB', 'FEX']) {
        for (const [id] of sql(`SELECT id FROM projects WHERE issue_key_prefix = '${prefix}'`)) {
            sql(`DELETE FROM workflow_runs WHERE project_id = '${id}'`);
            for (const [wf] of sql(`SELECT id FROM workflows WHERE project_id = '${id}'`)) await request.delete(`${API}/api/workflows/${wf}`);
            await deleteProject(request, id ?? '');
        }
    }
}

test.beforeAll(async ({ request }) => {
    await cleanup(request);
    projectId = (await createProject(request, 'ForEach Builder', 'FEB')).id;
    otherProjectId = (await createProject(request, 'ForEach Elsewhere', 'FEX')).id;
});

test.afterAll(async ({ request }) => {
    await cleanup(request);
});

const node = (page: Page, id: string) => page.getByTestId(`wf-node-${id}`);
const inspector = (page: Page) => page.getByRole('complementary', { name: 'Inspector' });
const errorsBox = (page: Page) => page.getByTestId('graph-errors');
const saveButton = (page: Page) => page.getByRole('button', { name: /Save$/ });
const getWf = (request: APIRequestContext, id: string) => apiGet<Wf>(request, `/api/workflows/${id}`);

test('a loop workflow from /workflows?new=repo; its palette offers Condition, HTTP and Extract but not For each', async ({ page, request }) => {
    await goto(page, '/workflows?new=repo');
    const dialog = page.getByRole('dialog', { name: 'New workflow' });
    await dialog.getByLabel('Project').click();
    await page.getByRole('option', { name: 'ForEach Builder' }).click();
    await dialog.getByRole('button', { name: 'Create workflow' }).click();
    await page.waitForURL(/\/workflows\/[0-9a-f-]+$/);
    const id = page.url().split('/').pop() ?? '';
    const wf = await getWf(request, id);
    expect(wf).toMatchObject({ input_kind: 'repo', project_id: projectId });
    expect(one(`SELECT trigger FROM workflows WHERE id = '${id}'`)).toBe('manual');

    // A loop workflow runs only from a For-each step: Run now is not offered as if it could start one.
    await expect(page.getByRole('button', { name: 'Run now' })).toBeDisabled();

    const palette = page.getByLabel('Node palette');
    await expect(palette.getByRole('button', { name: 'Add For each repo' })).toHaveCount(0);
    for (const [chip, type] of [
        ['Add Condition', 'condition'],
        ['Add HTTP request', 'http'],
        ['Add Extract', 'extract'],
    ] as const) {
        const before = await page.locator('[data-testid^="wf-node-"]').count();
        await palette.getByRole('button', { name: chip }).click();
        await expect(page.locator('[data-testid^="wf-node-"]')).toHaveCount(before + 1);
        await expect(page.locator(`[data-testid^="wf-node-${type}"]`)).toHaveCount(1);
    }
    // The new steps are unwired: the client refuses the graph before Save, naming why.
    await expect(errorsBox(page)).toContainText('Needs a false (fail) connection');
    await expect(errorsBox(page)).toContainText('Not reachable from Start');
    await expect(saveButton(page)).toBeDisabled();
    await request.delete(`${API}/api/workflows/${id}`);
});

test('a project workflow’s palette adds a For each step', async ({ page, request }) => {
    const wf = await createWf(request, {
        name: 'FEB palette',
        project_id: projectId,
        input_kind: 'none',
        graph: graphOf([{ id: 'start', type: 'start' }, { id: 'end', type: 'end' }], [{ source: 'start', target: 'end' }]),
    });
    await goto(page, `/workflows/${wf.id}`);
    await page.getByLabel('Node palette').getByRole('button', { name: 'Add For each repo' }).click();
    await expect(page.locator('[data-testid^="wf-node-foreach"]')).toHaveCount(1);
    await expect(inspector(page).getByLabel('Loop workflow')).toBeVisible();
    await expect(errorsBox(page)).toContainText('Choose the loop workflow');
    await request.delete(`${API}/api/workflows/${wf.id}`);
});

test.describe('inspectors, Save and reload', () => {
    let loopId = '';
    let itemWfId = '';
    let foreignLoopId = '';
    let wfId = '';

    test.beforeAll(async ({ request }) => {
        const g = graphOf([{ id: 'start', type: 'start' }, { id: 'end', type: 'end' }], [{ source: 'start', target: 'end' }]);
        loopId = (await createWf(request, { name: 'FEB loop', project_id: projectId, input_kind: 'repo', graph: g })).id;
        itemWfId = (await createWf(request, { name: 'FEB per task', project_id: projectId, input_kind: 'item', graph: g })).id;
        foreignLoopId = (await createWf(request, { name: 'FEX loop', project_id: otherProjectId, input_kind: 'repo', graph: g })).id;
        wfId = (
            await createWf(request, {
                name: 'FEB steps',
                project_id: projectId,
                input_kind: 'none',
                graph: graphOf(
                    [
                        { id: 'start', type: 'start' },
                        { id: 'each', type: 'foreach', sub_workflow_id: loopId },
                        { id: 'cond', type: 'condition', expression: 'foreach.each.failed == 0' },
                        { id: 'call', type: 'http', label: 'notify', http: { method: 'GET', url: 'http://127.0.0.1:1/ping' } },
                        { id: 'read', type: 'extract', label: 'read', extract: { file: 'version.txt', mode: 'regex', pattern: '(\\S+)', var: 'v' } },
                        { id: 'end', type: 'end' },
                    ],
                    [
                        { source: 'start', target: 'each' },
                        { source: 'each', target: 'cond' },
                        { source: 'cond', target: 'call' },
                        { source: 'cond', target: 'end', kind: 'fail' },
                        { source: 'call', target: 'read' },
                        { source: 'read', target: 'end' },
                    ],
                ),
            })
        ).id;
    });

    test('each new step is edited in its inspector, saved, and still there after a reload', async ({ page, request }) => {
        await goto(page, `/workflows/${wfId}`);
        const ins = inspector(page);

        // For each: the picker lists only this project's loop workflows.
        await node(page, 'each').click();
        await ins.getByLabel('Loop workflow').click();
        const options = page.getByRole('listbox').getByRole('option');
        await expect(options).toHaveText(['FEB loop']);
        await page.keyboard.press('Escape');
        const max = ins.getByLabel('Max parallel');
        await max.fill('0');
        await expect(ins.getByText('Enter a whole number from 1 to 50; not saved')).toBeVisible();
        await max.fill('51');
        await expect(ins.getByText('Enter a whole number from 1 to 50; not saved')).toBeVisible();
        await max.fill('3');
        await expect(ins.getByText('Repo runs going at once, 1-50 (default 5)')).toBeVisible();

        // Condition: a parse error inline, then a valid expression.
        await node(page, 'cond').click();
        const expr = ins.getByLabel('Expression');
        await expr.fill('count is big');
        await expect(ins.getByText(/^Write the condition as "variable operator value"/)).toBeVisible();
        await expect(errorsBox(page)).toContainText('Write the condition as');
        await expect(saveButton(page)).toBeDisabled();
        await expr.fill('foreach.each.failed <= 1');
        await expect(errorsBox(page)).toHaveCount(0);

        // HTTP: the required name, the timeout cleared and retyped, out of range, headers with a blank row.
        await node(page, 'call').click();
        const name = ins.getByLabel('Name');
        await name.fill('');
        await expect(ins.getByText('Name this step: its label prefixes the variables it sets')).toBeVisible();
        await expect(saveButton(page)).toBeDisabled();
        await name.fill('notify');
        const timeout = ins.getByLabel('Timeout (seconds)');
        await timeout.fill('500');
        await expect(ins.getByText('Enter a whole number from 1 to 300; not saved')).toBeVisible();
        await timeout.fill('');
        await expect(ins.getByText('1-300, default 30')).toBeVisible();
        await timeout.fill('45');
        await ins.getByRole('button', { name: 'Add header' }).click();
        await ins.getByLabel('Header 1', { exact: true }).fill('X-Drop');
        await ins.getByLabel('Header value 1').fill('gone');
        await ins.getByRole('button', { name: 'Add header' }).click();
        // A blank row stays in the list but is not saved.
        await ins.getByRole('button', { name: 'Add header' }).click();
        await ins.getByLabel('Header 3', { exact: true }).fill('X-Keep');
        await ins.getByLabel('Header value 3').fill('{{secret:FEB_TOKEN}}');
        await ins.getByRole('button', { name: 'Remove header 1' }).click();
        await expect(ins.getByLabel('Header 1', { exact: true })).toHaveValue('');
        await expect(ins.getByLabel('Header 2', { exact: true })).toHaveValue('X-Keep');
        await ins.getByLabel('URL').fill('http://127.0.0.1:1/ping/{{repo}}');

        // Extract.
        await node(page, 'read').click();
        await ins.getByLabel('Mode').click();
        await page.getByRole('option', { name: 'xml' }).click();
        await ins.getByLabel('Tag name').fill('Version');
        await ins.getByLabel('Variable name').fill('ver');

        await saveButton(page).click();
        await expect(saveButton(page)).toBeDisabled();
        const saved = await getWf(request, wfId);
        const by = (id: string) => saved.graph.nodes.find((n) => n.id === id);
        expect(by('each')).toMatchObject({ sub_workflow_id: loopId, max_parallel: 3 });
        expect(by('cond')?.expression).toBe('foreach.each.failed <= 1');
        expect(by('call')).toMatchObject({ label: 'notify', http: { method: 'GET', url: 'http://127.0.0.1:1/ping/{{repo}}', timeout_s: 45, headers: { 'X-Keep': '{{secret:FEB_TOKEN}}' } } });
        expect(by('read')?.extract).toEqual({ file: 'version.txt', mode: 'xml', pattern: 'Version', var: 'ver' });

        await page.reload();
        await node(page, 'call').click();
        await expect(ins.getByLabel('Timeout (seconds)')).toHaveValue('45');
        await expect(ins.getByLabel('Header 1', { exact: true })).toHaveValue('X-Keep');
        await expect(ins.getByLabel('Header 2', { exact: true })).toHaveCount(0);
        await node(page, 'each').click();
        await expect(ins.getByLabel('Max parallel')).toHaveValue('3');
        await expect(ins.getByLabel('Loop workflow')).toContainText('FEB loop');
        await node(page, 'cond').click();
        await expect(ins.getByLabel('Expression')).toHaveValue('foreach.each.failed <= 1');

        // A secret typed into the URL is refused before Save.
        await node(page, 'call').click();
        await ins.getByLabel('URL').fill('http://127.0.0.1:1/ping?k={{secret:FEB_TOKEN}}');
        await expect(errorsBox(page)).toContainText('Secrets go in a header or the body, never the URL');
        await expect(saveButton(page)).toBeDisabled();
    });

    test('the server refuses a For-each step that points at a workflow that is not a loop workflow', async ({ request }) => {
        const wf = await getWf(request, wfId);
        for (const [target, message] of [
            [itemWfId, 'Pick a repo workflow for this For-each step'],
            [foreignLoopId, 'The loop workflow belongs to a different project'],
        ] as const) {
            const graph = { ...wf.graph, nodes: wf.graph.nodes.map((n) => (n.id === 'each' ? { ...n, sub_workflow_id: target } : n)) };
            const res = await request.patch(`${API}/api/workflows/${wfId}`, { data: { graph } });
            expect(res.status()).toBe(400);
            expect(JSON.stringify(await res.json())).toContain(message);
        }
    });

    test('a loop workflow that stops being one shows as dangling in the For-each picker', async ({ page, request }) => {
        const res = await request.patch(`${API}/api/workflows/${loopId}`, { data: { input_kind: 'item' } });
        try {
            // A loop workflow's own graph is all the API checks, so the kind change goes through.
            expect(res.ok(), await res.text()).toBe(true);
            await goto(page, `/workflows/${wfId}`);
            await node(page, 'each').click();
            await expect(inspector(page).getByText('This step points at a workflow that is no longer a loop workflow in this project — pick one.')).toBeVisible();
        } finally {
            await request.patch(`${API}/api/workflows/${loopId}`, { data: { input_kind: 'repo' } });
        }
    });
});

test.describe('validation errors', () => {
    const base = (nodes: Array<Record<string, unknown> & { id: string; type: string }>, edges: Array<{ source: string; target: string; kind?: 'pass' | 'fail' }>, input_kind = 'item') => ({
        name: 'FEB invalid',
        project_id: projectId,
        status: 'active',
        input_kind,
        trigger: 'manual',
        use_worktree: true,
        push_code: false,
        raises_pr: false,
        graph: graphOf(nodes, edges),
    });

    test('the API refuses a Condition with no fail edge and a skipped End outside a loop workflow', async ({ request }) => {
        const noFail = await request.post(`${API}/api/workflows`, {
            data: base(
                [
                    { id: 'start', type: 'start' },
                    { id: 'cond', type: 'condition', expression: 'x == 1' },
                    { id: 'end', type: 'end' },
                ],
                [
                    { source: 'start', target: 'cond' },
                    { source: 'cond', target: 'end' },
                ],
            ),
        });
        expect(noFail.status()).toBe(400);
        expect(JSON.stringify(await noFail.json())).toContain('Needs a false (fail) connection');

        const skipped = await request.post(`${API}/api/workflows`, {
            data: base(
                [
                    { id: 'start', type: 'start' },
                    { id: 'end', type: 'end', result: 'skipped' },
                ],
                [{ source: 'start', target: 'end' }],
            ),
        });
        expect(skipped.status()).toBe(400);
        expect(JSON.stringify(await skipped.json())).toContain('Only a repo workflow (run by a For-each step) can end as skipped');
    });

    test('in the builder, a skipped End is offered only on a loop workflow and refused once the workflow is not one', async ({ page, request }) => {
        const wf = await createWf(request, {
            name: 'FEB skip end',
            project_id: projectId,
            input_kind: 'repo',
            graph: graphOf([{ id: 'start', type: 'start' }, { id: 'end', type: 'end' }], [{ source: 'start', target: 'end' }]),
        });
        await goto(page, `/workflows/${wf.id}`);
        await node(page, 'end').click();
        await inspector(page).getByLabel('Counts as skipped').check();
        await saveButton(page).click();
        await expect(saveButton(page)).toBeDisabled();
        expect((await getWf(request, wf.id)).graph.nodes.find((n) => n.id === 'end')?.result).toBe('skipped');

        await node(page, 'start').click();
        await inspector(page).getByRole('button', { name: /^Per Task/ }).click();
        await expect(errorsBox(page)).toContainText('Only a repo workflow (run by a For-each step) can end as skipped');
        await expect(saveButton(page)).toBeDisabled();
        // Back to a loop workflow: nothing to fix.
        await inspector(page).getByRole('button', { name: /^Once per repo/ }).click();
        await expect(errorsBox(page)).toHaveCount(0);
        await request.delete(`${API}/api/workflows/${wf.id}`);
    });
});

test('Migrate all repos from the marketplace creates both workflows, linked', async ({ page, request }) => {
    await goto(page, '/agents/marketplace/workflows/migrate-all-repos');
    await expect(page.getByRole('heading', { level: 1, name: 'Migrate all repos' })).toBeVisible();
    await page.getByRole('button', { name: 'Use in a project' }).click();
    const dialog = page.getByRole('dialog', { name: 'New workflow' });
    await dialog.getByLabel('Project').click();
    await page.getByRole('option', { name: 'ForEach Builder' }).click();
    await expect(dialog.getByRole('radio', { name: 'Migrate all repos' })).toHaveAttribute('aria-checked', 'true');
    await dialog.getByRole('button', { name: 'Create workflow' }).click();
    await page.waitForURL(/\/workflows\/[0-9a-f-]+$/);
    const parent = await getWf(request, page.url().split('/').pop() ?? '');
    expect(parent).toMatchObject({ name: 'Migrate all repos', input_kind: 'none', project_id: projectId });
    const each = parent.graph.nodes.find((n) => n.type === 'foreach');
    const loop = await getWf(request, each?.sub_workflow_id ?? '');
    expect(loop).toMatchObject({ name: 'Migrate one repo', input_kind: 'repo', project_id: projectId });
    expect(loop.graph.nodes.map((n) => n.id).sort()).toEqual(['build', 'end', 'end-skipped', 'filter', 'migrate', 'start']);
    expect(loop.graph.nodes.find((n) => n.id === 'end-skipped')?.result).toBe('skipped');
    // The Coder it names is installed with it.
    expect(one(`SELECT count(*) FROM agents WHERE id = 'agent-coder'`)).toBe('1');

    // The For-each step opens on its loop workflow.
    await node(page, each?.id ?? '').click();
    await expect(inspector(page).getByLabel('Loop workflow')).toContainText('Migrate one repo');
    await inspector(page).getByRole('link', { name: 'Open Migrate one repo' }).click();
    await page.waitForURL(new RegExp(`/workflows/${loop.id}$`));
    await expect(node(page, 'end-skipped')).toBeVisible();
});
