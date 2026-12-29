// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { test, expect } from '@playwright/test';
import { goto } from '../helpers/nav.js';
import { API, apiGet, chainGraph, createWorkflow } from '../helpers/api.js';

// Builder: an edit saved, then reloaded, is the same graph the API returns.

type Graph = { nodes: Array<{ id: string; type: string; command?: string }>; edges: Array<{ source: string; target: string; kind: string }> };

test.describe('Workflow builder save → reload', () => {
    let workflowId: string | null = null;

    test.afterAll(async ({ request }) => {
        if (workflowId) await request.delete(`${API}/api/workflows/${workflowId}`);
    });

    test('a step edit survives Save and a reload, and the rest of the graph is unchanged', async ({ page, request }) => {
        const wf = await createWorkflow(request, `E2E builder ${Date.now()}`, chainGraph({ type: 'script', label: 'Lint', command: 'pnpm lint' }));
        workflowId = wf.id;
        const before = (await apiGet<{ graph: Graph }>(request, `/api/workflows/${wf.id}`)).graph;

        await goto(page, `/workflows/${wf.id}`);
        await page.getByTestId('wf-node-step-0').click();
        await page.getByLabel('Command').fill('pnpm lint --max-warnings 0');
        await page.getByRole('button', { name: /Save$/ }).click();
        await expect(page.getByRole('button', { name: /Save$/ })).toBeDisabled();

        await page.reload();
        await page.getByTestId('wf-node-step-0').click();
        await expect(page.getByLabel('Command')).toHaveValue('pnpm lint --max-warnings 0');

        const after = (await apiGet<{ graph: Graph }>(request, `/api/workflows/${wf.id}`)).graph;
        expect(after.nodes.find((n) => n.id === 'step-0')?.command).toBe('pnpm lint --max-warnings 0');
        expect(after.nodes.map((n) => [n.id, n.type])).toEqual(before.nodes.map((n) => [n.id, n.type]));
        expect(after.edges.map((e) => [e.source, e.target, e.kind])).toEqual(before.edges.map((e) => [e.source, e.target, e.kind]));
    });
});
