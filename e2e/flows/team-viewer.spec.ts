import { randomBytes, createHash } from 'node:crypto';
import { test, expect, type APIRequestContext, type Browser } from '@playwright/test';
import { API, apiPost } from '../helpers/api.js';
import { one, sql } from '../helpers/db.js';

// Atlas Enterprise P2 (spec §5.1, §12): two people, one shared project. User A
// (the e2e admin) creates a Task; user B is a viewer and cannot queue it: the
// Workflow control is read-only for B and the API refuses B's write with 403.
// The e2e install is unlicensed (one seat), so B is seeded straight into the
// DB with a live session rather than through Admin → Users.

async function seedPerson(name: string): Promise<{ id: string; token: string }> {
    const id = `e2e-${name.toLowerCase()}-${randomBytes(4).toString('hex')}`;
    const token = randomBytes(24).toString('base64url');
    const hash = createHash('sha256').update(token).digest('hex');
    sql(
        `INSERT INTO users (id, email, display_name, org_role) VALUES ('${id}', '${id}@e2e.atlas', '${name}', 'member');` +
            `INSERT INTO sessions (id_hash, user_id, expires_at) VALUES ('${hash}', '${id}', now() + interval '1 day')`,
    );
    return { id, token };
}

async function signedInAs(browser: Browser, token: string) {
    return browser.newContext({
        storageState: {
            cookies: [
                { name: 'atlas_session', value: token, domain: '127.0.0.1', path: '/', expires: -1, httpOnly: true, secure: false, sameSite: 'Lax' },
            ],
            origins: [],
        },
        extraHTTPHeaders: { Origin: 'http://127.0.0.1:6010' },
    });
}

async function privateProject(request: APIRequestContext): Promise<string> {
    const prefix = `V${String.fromCharCode(65 + Math.floor(Math.random() * 26))}${String.fromCharCode(65 + Math.floor(Math.random() * 26))}`;
    const project = await apiPost<{ id: string }>(request, '/api/projects', { name: `Private ${prefix}`, issue_key_prefix: prefix });
    return project.id;
}

test.describe('Team model: a viewer on a shared project', () => {
    test('user A creates a Task; viewer B sees it but cannot queue it', async ({ request, browser }) => {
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

        const b = await seedPerson('Bea');
        await apiPost(request, `/api/projects/${projectId}/members`, { user_id: b.id, role: 'viewer' });

        const ctx = await signedInAs(browser, b.token);
        const page = await ctx.newPage();
        await page.goto(`/tasks/${task.id}`, { waitUntil: 'load' });
        await expect(page.getByText('Shared Task from A').first()).toBeVisible();
        // The Workflow row is read-only for a viewer: no picker, no Start now.
        await expect(page.getByRole('combobox', { name: 'Workflow' })).toHaveCount(0);
        await expect(page.getByRole('button', { name: 'Start now' })).toHaveCount(0);
        await expect(page.getByRole('button', { name: 'Add sub-task' })).toHaveCount(0);

        // And the server refuses the queue itself.
        const queued = await ctx.request.put(`${API}/api/items/${task.id}/workflow`, { data: { workflow_id: wf.id } });
        expect(queued.status()).toBe(403);
        expect(one(`SELECT coalesce(workflow_id, '') FROM items WHERE id = '${task.id}'`)).toBe('');

        // A project B is not on does not exist for B.
        const other = await privateProject(request);
        const hidden = await ctx.request.get(`${API}/api/projects/${other}`);
        expect(hidden.status()).toBe(404);
        const list = (await (await ctx.request.get(`${API}/api/projects`)).json()) as Array<{ id: string }>;
        expect(list.map((p) => p.id)).toEqual([projectId]);
        await ctx.close();
        // Hand the seat back: later specs read the install's seat count.
        sql(`UPDATE users SET status = 'deactivated' WHERE id = '${b.id}'`);
    });
});
