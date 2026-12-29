// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { test, expect, type APIRequestContext } from '@playwright/test';
import { API, apiPost } from '../helpers/api.js';
import { one } from '../helpers/db.js';
import { retire, seedPerson, signedInAs } from '../helpers/team.js';

// Atlas Enterprise P2: two people, one shared project. User A
// (the e2e admin) creates a Task; user B is a viewer, who sees only their own
// work (ADR 0058): A's Task is not found for B and the API refuses B's queue.
// B is seeded with a live session (helpers/team.ts says why).

async function privateProject(request: APIRequestContext): Promise<string> {
    const prefix = `V${String.fromCharCode(65 + Math.floor(Math.random() * 26))}${String.fromCharCode(65 + Math.floor(Math.random() * 26))}`;
    const project = await apiPost<{ id: string }>(request, '/api/projects', { name: `Private ${prefix}`, issue_key_prefix: prefix });
    return project.id;
}

test.describe('Team model: a viewer on a shared project', () => {
    test('user A creates a Task; viewer B does not see it and cannot queue it', async ({ request, browser }) => {
        // A: a project with a workflow and a Task (the seeded project has both ready).
        const projectId = 'e2e-terminal-project';
        const wf = await apiPost<{ id: string; name: string }>(request, '/api/workflows', {
            name: `Viewer gate ${Date.now()}`,
            project_id: projectId,
            status: 'active',
            input_kind: 'item',
            trigger: 'manual',
            use_worktree: false,
            push_code: false,
            raises_pr: false,
            graph: {
                nodes: [
                    { id: 'start', type: 'start', position: { x: 0, y: 0 } },
                    { id: 'end', type: 'end', position: { x: 0, y: 130 } },
                ],
                edges: [{ id: 'e', source: 'start', target: 'end', kind: 'pass' }],
            },
        });
        const task = await apiPost<{ id: string; owner_user_id: string }>(request, '/api/tasks', {
            project_id: projectId,
            title: 'Shared Task from A',
        });
        const me = await (await request.get(`${API}/api/auth/me`)).json();
        expect(task.owner_user_id).toBe(me.id);

        const b = seedPerson('Bea');
        try {
            await apiPost(request, `/api/projects/${projectId}/members`, { user_id: b.id, role: 'viewer' });

            const ctx = await signedInAs(browser, b);
            const page = await ctx.newPage();
            // ADR 0058: a viewer sees their own work only, so A's Task is not there for B.
            await page.goto(`/tasks/${task.id}`, { waitUntil: 'load' });
            await expect(page.getByText('Task not found')).toBeVisible();
            expect((await ctx.request.get(`${API}/api/tasks/${task.id}`)).status()).toBe(404);

            // And the server refuses the queue itself (the viewer role, or the work scope).
            const queued = await ctx.request.put(`${API}/api/items/${task.id}/workflow`, { data: { workflow_id: wf.id } });
            expect([403, 404]).toContain(queued.status());
            expect(one(`SELECT coalesce(workflow_id, '') FROM items WHERE id = '${task.id}'`)).toBe('');

            // A project B is not on does not exist for B.
            const other = await privateProject(request);
            const hidden = await ctx.request.get(`${API}/api/projects/${other}`);
            expect(hidden.status()).toBe(404);
            const list = (await (await ctx.request.get(`${API}/api/projects`)).json()) as Array<{ id: string }>;
            expect(list.map((p) => p.id)).toEqual([projectId]);
            await ctx.close();
        } finally {
            retire(b);
        }
    });
});
