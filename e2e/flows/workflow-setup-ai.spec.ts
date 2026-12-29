// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { test, expect, type APIRequestContext } from '@playwright/test';
import { execFileSync, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { dropAndCreateDb, E2E_ADMIN, E2E_AUTH_STATE, migrate, seed, startApi, waitForUrl } from '../global-setup.js';
import { chainGraph } from '../helpers/api.js';
import { goto } from '../helpers/nav.js';
import { one, sql } from '../helpers/db.js';

// PS40 — a project setup script inside a WORKFLOW run. The runner only runs
// setup on the real-CLI path (`ATLAS_AI_ENABLED=true`), which the main e2e API
// never takes, so this spec starts a second API with AI on: its own port, MCP
// port, DB and fixture clone, and a fake `claude` first on its PATH
// (fixtures/fake-claude-print) so no real CLI or credits are ever touched.

const DB = 'atlas_e2e_ai';
const PORT = 6002;
const AI = `http://127.0.0.1:${PORT}`;
const ROOT = new URL('../..', import.meta.url).pathname;
const LOGS = join(ROOT, 'e2e-logs');
const FIX_DIR = join(tmpdir(), 'atlas-e2e-ai-fixtures');
const CLONE = join(FIX_DIR, 'project');
const CLI_LOG = join(LOGS, 'fake-claude-print.log');
const SETUP_OUT = join(FIX_DIR, 'setup-ran.txt');
// The AI stack's own seed (run-seed.ts with E2E_FIXTURE_DIR).
const PROJECT = 'e2e-terminal-project';
const AGENT = 'agent-po-writer';

const q = (query: string) => sql(query, DB);
const q1 = (query: string) => one(query, DB);

test.describe.configure({ mode: 'serial' });
test.skip(process.platform === 'win32', 'the fake claude is a POSIX shell script');

let api: ChildProcess | undefined;
let workflowId = '';

async function post<T>(request: APIRequestContext, path: string, data: unknown): Promise<T> {
    const res = await request.post(`${AI}${path}`, { data });
    expect(res.status(), `POST ${path}: ${await res.text()}`).toBeLessThan(300);
    return (await res.json()) as T;
}

/** A Task on the AI stack with the two-step workflow picked and started; returns the workflow run id. */
async function startRun(request: APIRequestContext, title: string): Promise<{ taskId: string; runId: string }> {
    const task = await post<{ id: string }>(request, '/api/tasks', { project_id: PROJECT, title });
    const picked = await request.put(`${AI}/api/items/${task.id}/workflow`, { data: { workflow_id: workflowId } });
    expect(picked.status(), await picked.text()).toBeLessThan(300);
    const { run_id } = await post<{ run_id: string }>(request, `/api/workflows/${workflowId}/runs`, { item_id: task.id });
    lastRunId = run_id;
    return { taskId: task.id, runId: run_id };
}
let lastRunId = '';

const runStatus = (runId: string) => q1(`SELECT status FROM workflow_runs WHERE id = '${runId}'`);
const setSetup = (request: APIRequestContext, body: string) =>
    request.patch(`${AI}/api/projects/${PROJECT}/repos/${PROJECT}`, { data: { setup_sh_body: body } });

test.beforeAll(async ({ request }) => {
    test.setTimeout(240_000);
    rmSync(CLI_LOG, { force: true });
    await dropAndCreateDb(DB);
    await migrate(DB);
    await seed(DB, FIX_DIR);
    // Cookies are per host, not port: the main stack's session cookie reaches
    // this API too, so give it an admin whose session is that same cookie.
    const cookie = (JSON.parse(readFileSync(E2E_AUTH_STATE, 'utf8')) as { cookies: Array<{ name: string; value: string }> }).cookies.find(
        (c) => c.name === 'atlas_session',
    )?.value;
    if (!cookie) throw new Error('no atlas_session in the e2e auth state');
    const hash = createHash('sha256').update(cookie).digest('hex');
    q(
        `INSERT INTO users (id, email, display_name, org_role) VALUES ('e2e-ai-admin', '${E2E_ADMIN.email}', '${E2E_ADMIN.display_name}', 'admin');` +
            `INSERT INTO sessions (id_hash, user_id, expires_at) VALUES ('${hash}', 'e2e-ai-admin', now() + interval '1 day')`,
    );
    process.env['E2E_FAKE_CLAUDE_LOG'] = CLI_LOG;
    api = startApi({
        port: PORT,
        mcpPort: 6012,
        dbName: DB,
        aiEnabled: true,
        dataDir: join(LOGS, 'data-ai'),
        extraPath: join(ROOT, 'e2e', 'fixtures', 'fake-claude-print'),
        logName: 'api-ai.log',
    });
    delete process.env['E2E_FAKE_CLAUDE_LOG'];
    await waitForUrl(`${AI}/api/health`, 'AI-on api', 120_000);
    const settings = await (await request.get(`${AI}/api/settings`)).json();
    expect(JSON.stringify(settings)).toMatch(/"ai_enabled":\s*true/);
    // The fake CLI's outcome is a bare `done`; PO Writer's checklist gate
    // would park it. This DB belongs to this spec alone.
    q(`DELETE FROM agent_checklists WHERE agent_id = '${AGENT}'`);
    workflowId = (
        await post<{ id: string }>(request, '/api/workflows', {
            name: 'E2E setup in a workflow',
            project_id: PROJECT,
            status: 'active',
            input_kind: 'item',
            trigger: 'manual',
            use_worktree: true,
            push_code: false,
            raises_pr: false,
            graph: chainGraph({ type: 'agent', agent_id: AGENT }, { type: 'agent', agent_id: AGENT }),
        })
    ).id;
});

test.afterAll(async () => {
    if (api?.pid) {
        try {
            process.kill(-api.pid, 'SIGTERM');
            await new Promise((r) => setTimeout(r, 1500));
            process.kill(-api.pid, 'SIGKILL');
        } catch {
            /* already gone */
        }
    }
    try {
        execFileSync('docker', ['exec', 'atlas-postgres', 'psql', '-U', 'atlas', '-d', 'postgres', '-c', `DROP DATABASE IF EXISTS ${DB} WITH (FORCE);`], { stdio: 'pipe' });
    } catch {
        /* the next run drops it first anyway */
    }
    rmSync(FIX_DIR, { recursive: true, force: true });
});

test.afterEach(async ({ request }) => {
    // A Task holds the project's one repo while its run is live (one Task per repo, ADR 0029),
    // so the next test's start needs this run over.
    if (lastRunId && !/^(completed|failed|cancelled)$/.test(runStatus(lastRunId))) {
        await request.post(`${AI}/api/workflow-runs/${lastRunId}/stop`);
        await expect.poll(() => runStatus(lastRunId), { timeout: 30_000 }).toMatch(/^(completed|failed|cancelled)$/);
    }
    rmSync(CLI_LOG, { force: true });
    rmSync(SETUP_OUT, { force: true });
});

test('a failing setup script parks the workflow run (setup_failed), never starts the CLI, and tells the Owner', async ({ page, request }) => {
    const set = await setSetup(request, 'echo "installing deps"\necho "npm ERR! peer conflict" >&2\nexit 7');
    expect(set.status(), await set.text()).toBeLessThan(300);
    const { taskId, runId } = await startRun(request, 'E2E setup fails');

    await expect.poll(() => runStatus(runId), { timeout: 60_000, intervals: [500] }).toBe('waiting_for_owner');
    const [run] = q(`SELECT parked_node_id, park_reason, setup_done FROM workflow_runs WHERE id = '${runId}'`);
    expect(run).toEqual(['step-0', 'Project setup script failed', 'f']);
    const steps = q(`SELECT status, replace(setup_output_text, E'\n', ' \| ') FROM agent_runs WHERE workflow_run_id = '${runId}'`);
    expect(steps).toHaveLength(1);
    expect(steps[0]?.[0]).toBe('setup_failed');
    expect(steps[0]?.[1]).toContain('npm ERR! peer conflict');
    expect(q1(`SELECT park_kind FROM workflow_run_events WHERE workflow_run_id = '${runId}' AND kind = 'parked'`)).toBe('setup_failed');
    // The CLI never ran, and the second step never started.
    expect(existsSync(CLI_LOG)).toBe(false);

    // The Owner hears about it: a needs-you `workflow.failed` notification and
    // a Workflow comment on the Task.
    await expect
        .poll(() => q1(`SELECT event_type || ' ' || kind || ' ' || coalesce(external_event_key, '') FROM notifications WHERE item_id = '${taskId}' ORDER BY id DESC LIMIT 1`), { timeout: 15_000 })
        .toBe('workflow_run needs_you workflow.failed');
    expect(q1(`SELECT message FROM notifications WHERE item_id = '${taskId}' ORDER BY id DESC LIMIT 1`)).toContain('Project setup script failed');
    expect(q1(`SELECT replace(body, E'\n', ' ') FROM comments WHERE item_id = '${taskId}' ORDER BY created_at DESC LIMIT 1`)).toContain(
        'is waiting for you: Project setup script failed',
    );

    // And the Task page says so: the web under test talks to the AI stack for
    // this one page (SSE is cut; the page reads on load).
    await page.route(/127\.0\.0\.1:6001\/api\/|:6010\/api\//, async (route) => {
        const req = route.request();
        if (req.url().includes('/api/events')) return route.abort();
        const res = await request.fetch(req.url().replace(/^https?:\/\/[^/]+/, AI), {
            method: req.method(),
            headers: req.headers(),
            data: req.postDataBuffer() ?? undefined,
        });
        await route.fulfill({ status: res.status(), headers: res.headers(), body: await res.body() }).catch(() => {
            /* the page moved on */
        });
    });
    await goto(page, `/tasks/${taskId}`);
    await expect(page.getByText('is waiting for you: Project setup script failed').first()).toBeVisible();
    await page.unrouteAll({ behavior: 'ignoreErrors' });
});

test('a passing setup runs once, in the run\'s worktree, before the first step; the next step reuses it; deleting the Task removes the kept worktree', async ({ request }) => {
    const set = await setSetup(request, `pwd >> "${SETUP_OUT}"`);
    expect(set.status(), await set.text()).toBeLessThan(300);
    const { taskId, runId } = await startRun(request, 'E2E setup passes');

    await expect.poll(() => runStatus(runId), { timeout: 90_000, intervals: [500] }).not.toMatch(/^(queued|running)$/);
    // A park names its reason, so a failure here says why.
    expect(q(`SELECT status, coalesce(park_reason, '-') FROM workflow_runs WHERE id = '${runId}'`)[0]).toEqual(['completed', '-']);
    expect(q1(`SELECT setup_done FROM workflow_runs WHERE id = '${runId}'`)).toBe('t');
    expect(q(`SELECT status FROM agent_runs WHERE workflow_run_id = '${runId}' ORDER BY started_at`).map((r) => r[0])).toEqual([
        'completed',
        'completed',
    ]);

    const setupCwds = readFileSync(SETUP_OUT, 'utf8').trim().split('\n');
    const cliCwds = readFileSync(CLI_LOG, 'utf8').trim().split('\n');
    // Setup ran exactly once, not per step…
    expect(setupCwds).toHaveLength(1);
    // …in a worktree (not the repo's own clone), the same one both CLI steps used.
    expect(setupCwds[0]).not.toBe(CLONE);
    expect(setupCwds[0]).toContain('/worktrees/');
    const inWorktree = cliCwds.filter((c) => c.includes('/worktrees/'));
    expect(inWorktree).toEqual([setupCwds[0], setupCwds[0]]);
    // The other CLI calls are the agent-memory refresh after each completed
    // step (agent-memory.ts), which runs from the workspace folder.
    expect(cliCwds.filter((c) => !c.includes('/worktrees/')).every((c) => c.endsWith('/atlas-e2e'))).toBe(true);

    // push_code is false, so the worktree and its branch are the only copy of
    // the work: the finished run keeps both (workflow-engine.ts `deliver`).
    const wt = setupCwds[0] ?? '';
    expect(existsSync(wt)).toBe(true);
    const porcelain = execFileSync('git', ['-C', CLONE, 'worktree', 'list', '--porcelain'], { encoding: 'utf8' });
    const entry = porcelain.split('\n\n').find((e) => realpathSync(wt) === realpathSync(e.match(/^worktree (.+)$/m)?.[1] ?? '/'));
    expect(entry, porcelain).toMatch(/^branch refs\/heads\/.+$/m);
    const branch = entry?.match(/^branch refs\/heads\/(.+)$/m)?.[1] ?? '';

    // Deleting the Task removes that checkout and its branch (tasksService.delete).
    const del = await request.delete(`${AI}/api/tasks/${taskId}`);
    expect(del.status()).toBe(204);
    await expect.poll(() => existsSync(wt), { timeout: 30_000 }).toBe(false);
    const after = execFileSync('git', ['-C', CLONE, 'branch', '--format=%(refname:short)'], { encoding: 'utf8' });
    expect(after.split('\n')).not.toContain(branch);
    expect(existsSync(join(CLONE, 'README.md'))).toBe(true);
});
