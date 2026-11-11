import { test, expect, type APIRequestContext, type Page } from '@playwright/test';
import { API, apiGet, apiPost, chainGraph } from '../helpers/api.js';
import { goto } from '../helpers/nav.js';
import { one } from '../helpers/db.js';
import { retire, seedPerson, signedInAs, type Person } from '../helpers/team.js';

// Atlas Enterprise P2, the team model in the real UI.
// Four people on the seeded project: the e2e org admin (A, who owns the
// Task whose run is parked), a project admin (P), a project member (M) and a
// viewer (V); P, M and V are org members. Each signs in in their own browser
// context. Every control a role lacks is hidden, not greyed, and the API
// answers the forbidden write itself with 403. A workflow Start → Owner → End
// parks at once, which gives every test a live run to try to stop.

const PROJECT_ID = 'e2e-terminal-project';

interface Team {
    wf: { id: string; name: string };
    task: { id: string; title: string };
    runId: string;
    people: Person[];
}

async function parkedRunOn(request: APIRequestContext, wfId: string, itemId: string): Promise<string> {
    const queued = await request.put(`${API}/api/items/${itemId}/workflow`, { data: { workflow_id: wfId } });
    expect(queued.status(), await queued.text()).toBeLessThan(300);
    const { run_id } = await apiPost<{ run_id: string }>(request, `/api/workflows/${wfId}/runs`, { item_id: itemId });
    await expect
        .poll(async () => (await apiGet<{ status: string }>(request, `/api/workflow-runs/${run_id}`)).status, { timeout: 30_000 })
        .toBe('waiting_for_owner');
    return run_id;
}

/** A's workflow and A's Task with a parked run; `roles` join the project. */
async function team(request: APIRequestContext, roles: Array<[string, 'admin' | 'member' | 'viewer']>): Promise<Team & { as: Record<string, Person> }> {
    const stamp = `${Date.now()}`.slice(-6);
    const wf = await apiPost<{ id: string; name: string }>(request, '/api/workflows', {
        name: `Team gate ${stamp}`,
        project_id: PROJECT_ID,
        status: 'active',
        input_kind: 'item',
        trigger: 'manual',
        use_worktree: false,
        push_code: false,
        raises_pr: false,
        max_parallel_runs: 5,
        graph: chainGraph({ type: 'owner' }),
    });
    const task = await apiPost<{ id: string; title: string }>(request, '/api/tasks', { project_id: PROJECT_ID, title: `A's Task ${stamp}` });
    const runId = await parkedRunOn(request, wf.id, task.id);
    const as: Record<string, Person> = {};
    for (const [name, role] of roles) {
        as[name] = seedPerson(`${name}${stamp}`);
        await apiPost(request, `/api/projects/${PROJECT_ID}/members`, { user_id: as[name].id, role });
    }
    return { wf, task, runId, people: Object.values(as), as };
}

async function cleanUp(request: APIRequestContext, t: Team) {
    retire(...t.people);
    // Leave no parked run behind for later specs' queue and dashboard counts.
    await request.post(`${API}/api/workflow-runs/${t.runId}/stop`);
    await request.patch(`${API}/api/workflows/${t.wf.id}`, { data: { status: 'inactive' } });
}

const runPath = (t: Team, runId = t.runId) => `/workflows/${t.wf.id}/runs/${runId}`;

/**
 * Load `path` and wait until the caller's project role is known: controls a
 * role lacks are hidden while the members list loads, so an "absent" check
 * made before it arrives would prove nothing. (`networkidle` never fires: the
 * shell keeps an SSE stream open.)
 */
async function openAsRole(page: Page, path: string) {
    const roles = page.waitForResponse((r) => r.url().includes(`/api/projects/${PROJECT_ID}/members`) && r.ok());
    await goto(page, path);
    await roles;
    // One render after the response lands.
    await page.waitForTimeout(250);
}

async function openTask(page: Page, id: string, title: string) {
    await openAsRole(page, `/tasks/${id}`);
    await expect(page.getByText(title).first()).toBeVisible();
}

async function openRun(page: Page, path: string) {
    await openAsRole(page, path);
    await expect(page.getByText(/Reply on the item to continue/).first()).toBeVisible();
}

test.describe('Team model: what each role sees and may do', () => {
    test.describe.configure({ timeout: 120_000 });

    test('an org member gets Not found on every Admin page and 403 from the admin API', async ({ browser }) => {
        const member = seedPerson('Plain');
        const ctx = await signedInAs(browser, member);
        try {
            const page = await ctx.newPage();
            await goto(page, '/');
            await expect(page.getByTestId('nav-item-settings')).toBeVisible();
            await expect(page.locator('[data-testid^="nav-item-admin"]')).toHaveCount(0);
            for (const path of [
                '/admin/org',
                '/admin/users',
                '/admin/teams',
                '/admin/sso',
                '/admin/runners',
                '/admin/credentials',
                '/admin/secrets',
                '/admin/models',
                '/admin/audit',
                '/admin/license',
            ]) {
                await goto(page, path);
                await expect(page.getByText(/not found/i).first(), path).toBeVisible();
            }

            for (const [method, path, data] of [
                ['get', '/api/admin/users', undefined],
                ['post', '/api/admin/users', { email: 'sneaky@e2e.atlas', display_name: 'Sneaky' }],
                ['get', '/api/admin/audit', undefined],
                ['post', '/api/admin/teams', { name: 'Sneaky team' }],
                ['patch', '/api/settings', { org_name: 'Hijacked' }],
                ['put', '/api/admin/sso', { issuer: 'https://evil.example', client_id: 'x', allowed_domains: ['evil.example'], admin_group: 'g' }],
                ['put', '/api/environment-secrets', { secrets: [] }],
            ] as const) {
                const res = await ctx.request[method](`${API}${path}`, data ? { data } : {});
                expect(res.status(), `${method.toUpperCase()} ${path}`).toBe(403);
            }
            expect(one(`SELECT org_name FROM org_settings WHERE id = 1`)).toBe('E2E Org');
        } finally {
            await ctx.close();
            retire(member);
        }
    });

    test('a project viewer reads everything and can write nothing', async ({ browser, request }) => {
        const t = await team(request, [['Vic', 'viewer']]);
        const ctx = await signedInAs(browser, t.as['Vic']!);
        try {
            const page = await ctx.newPage();
            await openAsRole(page, '/tasks');
            await expect(page.getByText(t.task.title).first()).toBeVisible();
            await expect(page.getByRole('button', { name: 'New task' })).toHaveCount(0);

            await openTask(page, t.task.id, t.task.title);
            await expect(page.getByPlaceholder('Comment on this item…')).toHaveCount(0);
            await expect(page.getByRole('button', { name: 'Edit title' })).toHaveCount(0);
            await expect(page.getByRole('button', { name: /^Status/ })).toHaveCount(0);
            await expect(page.getByRole('button', { name: /^Task owner/ })).toHaveCount(0);
            await expect(page.getByRole('combobox', { name: 'Workflow' })).toHaveCount(0);
            await expect(page.getByRole('button', { name: 'Start now' })).toHaveCount(0);

            await openRun(page, runPath(t));
            await expect(page.getByRole('button', { name: 'Stop' })).toHaveCount(0);
            await expect(page.getByRole('button', { name: 'Resume' })).toHaveCount(0);

            await openAsRole(page, `/workflows/${t.wf.id}`);
            await expect(page.getByRole('heading', { name: t.wf.name })).toBeVisible();
            await expect(page.getByRole('button', { name: 'Save' })).toHaveCount(0);
            await expect(page.getByRole('button', { name: 'Run now' })).toHaveCount(0);
            await expect(page.getByRole('button', { name: 'Tidy up' })).toHaveCount(0);

            const r = ctx.request;
            const refused: Array<[string, Promise<{ status(): number }>]> = [
                ['create a Task', r.post(`${API}/api/tasks`, { data: { project_id: PROJECT_ID, title: 'By a viewer' } })],
                ['edit a Task', r.patch(`${API}/api/tasks/${t.task.id}`, { data: { title: 'Renamed by a viewer' } })],
                ['comment', r.post(`${API}/api/comments`, { data: { issue_type: 'task', issue_id: t.task.id, body: 'From a viewer' } })],
                ['queue a Task', r.put(`${API}/api/items/${t.task.id}/workflow`, { data: { workflow_id: null } })],
                ['start a run', r.post(`${API}/api/workflows/${t.wf.id}/runs`, { data: { item_id: t.task.id } })],
                ['stop a run', r.post(`${API}/api/workflow-runs/${t.runId}/stop`)],
                ['edit the workflow', r.patch(`${API}/api/workflows/${t.wf.id}`, { data: { name: 'Hijacked' } })],
            ];
            for (const [what, call] of refused) expect((await call).status(), what).toBe(403);
            expect(one(`SELECT title FROM items WHERE id = '${t.task.id}'`)).toBe(t.task.title);
            // The park itself posts a comment; none may be the viewer's.
            expect(one(`SELECT count(*) FROM comments WHERE item_id = '${t.task.id}' AND author_user_id = '${t.as['Vic']!.id}'`)).toBe('0');
            expect(one(`SELECT status FROM workflow_runs WHERE id = '${t.runId}'`)).toBe('waiting_for_owner');
        } finally {
            await ctx.close();
            await cleanUp(request, t);
        }
    });

    test('a project member works their own Task but cannot reassign or stop someone else’s', async ({ browser, request }) => {
        const t = await team(request, [['Mel', 'member']]);
        const mel = t.as['Mel']!;
        const ctx = await signedInAs(browser, mel);
        try {
            const page = await ctx.newPage();
            // "Needs you" is the caller's own: A's parked Task is not Mel's.
            await goto(page, '/');
            await expect(page.getByText('Nothing needs you.')).toBeVisible();

            // Someone else's Task: comment yes; owner, Start and Stop no.
            await openTask(page, t.task.id, t.task.title);
            await expect(page.getByPlaceholder('Comment on this item…')).toBeVisible();
            await expect(page.getByRole('button', { name: /^Task owner/ })).toHaveCount(0);
            await expect(page.getByRole('button', { name: 'Start now' })).toHaveCount(0);
            await openRun(page, runPath(t));
            await expect(page.getByRole('button', { name: 'Stop' })).toHaveCount(0);
            await expect(page.getByRole('button', { name: 'Resume' })).toHaveCount(0);
            const stop = await ctx.request.post(`${API}/api/workflow-runs/${t.runId}/stop`);
            expect(stop.status()).toBe(403);
            const reassign = await ctx.request.patch(`${API}/api/tasks/${t.task.id}`, { data: { owner_user_id: mel.id } });
            expect(reassign.status()).toBe(403);
            expect(one(`SELECT status FROM workflow_runs WHERE id = '${t.runId}'`)).toBe('waiting_for_owner');
            expect(one(`SELECT owner_user_id FROM items WHERE id = '${t.task.id}'`)).not.toBe(mel.id);

            // The workflow builder is read-only for a non-admin.
            await openAsRole(page, `/workflows/${t.wf.id}`);
            await expect(page.getByRole('heading', { name: t.wf.name })).toBeVisible();
            await expect(page.getByRole('button', { name: 'Save' })).toHaveCount(0);
            await expect(page.getByRole('button', { name: 'Tidy up' })).toHaveCount(0);
            expect((await ctx.request.patch(`${API}/api/workflows/${t.wf.id}`, { data: { name: 'Hijacked' } })).status()).toBe(403);

            // A's parked Task holds the project's one repo (one Task per repo, ADR 0029;
            // a Task with no repo_ids holds the first repo), so A stops it before Mel starts hers.
            await request.post(`${API}/api/workflow-runs/${t.runId}/stop`);
            await expect.poll(() => one(`SELECT status FROM workflow_runs WHERE id = '${t.runId}'`), { timeout: 30_000 }).toBe('cancelled');

            // Mel's own Task, created in the UI: comment, queue, start, stop.
            await goto(page, `/tasks/new?project=${PROJECT_ID}`);
            const title = `Mel's Task ${Date.now()}`;
            await page.getByLabel('Title').fill(title);
            await page.getByLabel('Description').fill('made by team-roles.spec');
            await page.getByRole('button', { name: 'Save as draft' }).click();
            await expect(page).toHaveURL(/\/tasks\/[A-Z]+-\d+$/);
            const myTask = /\/tasks\/([A-Z]+-\d+)$/.exec(page.url())![1]!;
            expect(one(`SELECT owner_user_id FROM items WHERE id = '${myTask}'`)).toBe(mel.id);

            await page.getByPlaceholder('Comment on this item…').fill('Mel was here');
            await page.getByRole('button', { name: 'Post' }).click();
            await expect(page.getByText('Mel was here')).toBeVisible();

            await page.getByRole('combobox', { name: 'Workflow' }).click();
            await page.getByRole('option', { name: t.wf.name }).click();
            await page.getByRole('button', { name: 'Start now' }).click();
            await expect
                .poll(() => one(`SELECT status FROM workflow_runs WHERE item_id = '${myTask}' ORDER BY started_at DESC LIMIT 1`), { timeout: 30_000 })
                .toBe('waiting_for_owner');
            const myRun = one(`SELECT id FROM workflow_runs WHERE item_id = '${myTask}' ORDER BY started_at DESC LIMIT 1`);

            await goto(page, '/');
            await expect(page.getByText('1 thing needs you.')).toBeVisible();

            await openRun(page, runPath(t, myRun));
            await page.getByRole('button', { name: 'Stop' }).click();
            await expect.poll(() => one(`SELECT status FROM workflow_runs WHERE id = '${myRun}'`), { timeout: 30_000 }).toBe('cancelled');
        } finally {
            await ctx.close();
            await cleanUp(request, t);
        }
    });

    test('a project admin reassigns and stops a run on someone else’s Task', async ({ browser, request }) => {
        const t = await team(request, [['Pam', 'admin'], ['Moe', 'member']]);
        const ctx = await signedInAs(browser, t.as['Pam']!);
        try {
            const page = await ctx.newPage();
            // A project admin's "Needs you" is still only their own Tasks.
            await goto(page, '/');
            await expect(page.getByText('Nothing needs you.')).toBeVisible();

            await openTask(page, t.task.id, t.task.title);
            await page.getByRole('button', { name: /^Task owner/ }).click();
            await page.getByRole('menuitem', { name: t.as['Moe']!.name }).click();
            await expect(page.getByRole('button', { name: new RegExp(`^Task owner.*${t.as['Moe']!.name}`) })).toBeVisible();
            expect(one(`SELECT owner_user_id FROM items WHERE id = '${t.task.id}'`)).toBe(t.as['Moe']!.id);

            await openRun(page, runPath(t));
            await expect(page.getByRole('button', { name: 'Resume' })).toBeVisible();
            await page.getByRole('button', { name: 'Stop' }).click();
            await expect.poll(() => one(`SELECT status FROM workflow_runs WHERE id = '${t.runId}'`), { timeout: 30_000 }).toBe('cancelled');
            await expect(page.getByRole('button', { name: 'Stop' })).toHaveCount(0);
            // Pam is not an org admin: the Admin pages stay hidden.
            await expect(page.locator('[data-testid^="nav-item-admin"]')).toHaveCount(0);
        } finally {
            await ctx.close();
            await cleanUp(request, t);
        }
    });
});
