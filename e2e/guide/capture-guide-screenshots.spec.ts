// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { test, expect, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { goto } from '../helpers/nav.js';
import { caps, connectRunner, registerRunner } from '../helpers/fake-runner.js';
import { setThemeMode } from '../helpers/theme.js';
import { buildWorkflowGraph } from '../../packages/shared/src/workflows/index.js';
import { AUTH_STATE } from './people.js';

// The generator for every image in docs/guide/images.
//
// It photographs the GUIDE stack, not the e2e one: real agent runs on an
// isolated database, so no image shows the SIMULATED chip, canned run output,
// or the Owner's own projects. Bring it up and fill it first:
//
//   pnpm guide:stack up
//   pnpm guide:populate        # real runs — spends tokens
//   pnpm guide:capture
//   pnpm guide:stack drop
//
// Gated behind GUIDE=1 so `pnpm e2e` never rewrites tracked binaries.
//
// FULL PAGE. Content scrolls inside the app shell's own box (App.tsx
// `scrollRef`), not the document, so Playwright's `fullPage` only ever sees one
// viewport. `shoot` grows the viewport to fit that box instead, so every image
// is the whole window — sidebar, top bar and all of the page — and the
// virtualised lists render every row because they are all "on screen".
//
// SIGNED IN. Every page needs a session (Atlas Enterprise P0); a capture that
// lands on /login or /setup fails `assertSignedIn`, because the failure mode is
// a plausible-looking wrong image rather than an error. The sign-in page itself
// is captured from a fresh, cookie-less context.

const OUT = join(process.cwd(), 'docs', 'guide', 'images');
const WIDTH = 1440;
// Tall enough for the whole sidenav, so a page that fits never grows.
const BASE_HEIGHT = 960;
// A page taller than this is a list that never ends; the guide wants its top.
const MAX_HEIGHT = 4200;
const API = 'http://127.0.0.1:6001';
const PROJECT = 'acme-notes';

const enabled = process.env['GUIDE'] === '1';

/**
 * Let the shell's scroll box (the widest element that scrolls vertically) and
 * every ancestor grow to their content, so the DOCUMENT scrolls and `fullPage`
 * sees all of it. Only heights change: a box as tall as its content has nothing
 * to scroll, and leaving `overflow` alone keeps a wide board (kanban) scrolling
 * sideways inside the page instead of widening the whole window. Each keeps its on-screen height as a minimum, so a
 * fill-the-window page (builder canvas, terminal) keeps its real size instead
 * of being stretched the way a taller viewport stretches it. `__guideUndo` puts it back.
 */
async function unclip(page: Page): Promise<void> {
    await page.evaluate(() => {
        let box: HTMLElement | null = null;
        for (const el of Array.from(document.querySelectorAll<HTMLElement>('body *'))) {
            const oy = getComputedStyle(el).overflowY;
            if (oy !== 'auto' && oy !== 'scroll') continue;
            if (el.clientWidth < 700 || el.clientHeight < 300) continue;
            if (!box || el.clientWidth > box.clientWidth) box = el;
        }
        const saved: Array<[HTMLElement, string]> = [];
        for (let el: HTMLElement | null = box; el; el = el.parentElement) {
            saved.push([el, el.style.cssText]);
            el.style.minHeight = `${el.clientHeight}px`;
            el.style.height = 'auto';
            el.style.maxHeight = 'none';
        }
        // Sticky and fixed bits pin to the OLD viewport and would land
        // mid-image: a sticky side card flows in place, and a fixed footer
        // (Guard-rails' save bar) anchors to the bottom of its page instead,
        // which already reserves room for it.
        if (box) {
            for (const el of Array.from(box.querySelectorAll<HTMLElement>('*'))) {
                const pos = getComputedStyle(el).position;
                if (pos !== 'sticky' && pos !== 'fixed') continue;
                saved.push([el, el.style.cssText]);
                el.style.position = pos === 'sticky' ? 'static' : 'absolute';
            }
        }
        (window as unknown as { __guideUndo: () => void }).__guideUndo = () => {
            for (const [el, css] of saved) el.style.cssText = css;
        };
    });
}

/**
 * `window`: photograph the window as-is. For a dialog — its backdrop is fixed
 * to the viewport, so a page grown past it would show a half-dimmed image.
 */
async function shoot(page: Page, name: string, mode: 'page' | 'window' = 'page'): Promise<void> {
    await page.mouse.move(0, 0);
    await expect(page.getByText('SIMULATED', { exact: true }), `${name} shows the SIMULATED chip`).toHaveCount(0);
    if (mode === 'window') {
        await page.screenshot({ path: join(OUT, `${name}.png`) });
        return;
    }
    await unclip(page);
    // Virtualised lists render the rows that are now "on screen".
    await page.waitForTimeout(600);
    const height = await page.evaluate(() => document.documentElement.scrollHeight);
    await page.screenshot({
        path: join(OUT, `${name}.png`),
        fullPage: true,
        clip: { x: 0, y: 0, width: WIDTH, height: Math.min(height, MAX_HEIGHT) },
    });
    await page.evaluate(() => (window as unknown as { __guideUndo: () => void }).__guideUndo());
}

/** Settle async content so a capture never catches a skeleton mid-swap. */
async function settle(page: Page): Promise<void> {
    await page.waitForTimeout(1200);
}

async function assertSignedIn(page: Page, name: string): Promise<void> {
    expect(new URL(page.url()).pathname, `${name} captured the sign-in redirect, not its page`).not.toMatch(/^\/(login|setup)/);
}

async function open(page: Page, path: string, name: string, ready?: (p: Page) => Promise<void>): Promise<void> {
    await goto(page, path, { allow: [/ERR_ABORTED/, /Failed to load resource/] });
    await assertSignedIn(page, name);
    if (ready) await ready(page);
    await settle(page);
}

async function capture(page: Page, path: string, name: string, ready?: (p: Page) => Promise<void>): Promise<void> {
    await open(page, path, name, ready);
    await shoot(page, name);
}

const text = (t: string | RegExp) => async (p: Page) => {
    await expect(p.getByText(t).first()).toBeVisible({ timeout: 15_000 });
};

/** One statement on the guide database only, past the trigger that restamps updated_at. */
function sql(statement: string): void {
    execFileSync('docker', ['exec', 'atlas-postgres', 'psql', '-U', 'atlas', '-d', 'atlas_guide', '-qc', `SET session_replication_role = replica; ${statement}`]);
}

async function api<T>(page: Page, path: string): Promise<T> {
    const res = await page.request.get(`${API}${path}`);
    expect(res.ok(), `GET ${path}`).toBe(true);
    return (await res.json()) as T;
}

type Wf = { id: string; name: string; project_id: string | null; input_kind?: string };
type Agent = { id: string; name: string };
type Run = { id: string; workflow_id: string; status: string };

test.describe('@guide capture the user-guide screenshots', () => {
    test.skip(!enabled, 'set GUIDE=1 to regenerate docs/guide/images');
    test.use({ viewport: { width: WIDTH, height: BASE_HEIGHT }, storageState: AUTH_STATE, timezoneId: 'Asia/Singapore', locale: 'en-GB' });

    // The seeded runs that are still open started weeks ago by the history's clock; show them as today's work.
    test.beforeAll(() => {
        sql(`UPDATE workflow_runs r SET started_at = now() - n.k * interval '23 minutes' FROM (SELECT id, row_number() OVER (ORDER BY id) AS k FROM workflow_runs WHERE status IN ('running', 'waiting_for_owner') AND id LIKE 'an-%') n WHERE r.id = n.id`);
        sql(`UPDATE items i SET started_at = r.started_at, updated_at = r.started_at FROM workflow_runs r WHERE (r.item_id = i.id OR r.item_id = i.parent_id) AND r.id LIKE 'an-%' AND r.status IN ('running', 'waiting_for_owner') AND i.status = 'in_progress'`);
        // The sample trackers have no account behind them, and agent-test Tasks would fill the first page of every list.
        sql(`DELETE FROM notifications WHERE message LIKE '%sync failed%' OR item_id LIKE 'TST-%' OR message LIKE 'Add a licence%'`);
        sql(`UPDATE items SET updated_at = now() - interval '20 days', created_at = now() - interval '20 days' WHERE id LIKE 'TST-%'`);
    });
    test.setTimeout(180_000);

    test.beforeAll(() => {
        mkdirSync(OUT, { recursive: true });
    });

    test('dashboard', async ({ page }) => {
        await capture(page, '/', 'doc-03-dashboard', text(/awaiting you/i));
    });

    test('credentials', async ({ page }) => {
        await capture(page, '/admin/credentials', 'doc-04-credentials', text('Acme GitHub (bot)'));
        await page.getByRole('button', { name: /add credential/i }).first().click();
        await expect(page.getByRole('dialog')).toBeVisible();
        await settle(page);
        await shoot(page, 'doc-05-credential-modal', 'window');
    });

    test('projects', async ({ page }) => {
        await capture(page, '/projects', 'doc-06-projects', text('Acme Notes'));
        await page.getByRole('button', { name: /new project/i }).first().click();
        await expect(page.getByRole('dialog')).toBeVisible();
        await settle(page);
        await shoot(page, 'doc-07-new-project', 'window');
        await capture(page, `/projects/${PROJECT}?tab=overview`, 'doc-08-project-overview', text('Acme Notes'));
        await capture(page, `/projects/${PROJECT}?tab=repos`, 'doc-09-project-repos', text('notes-web'));
        await capture(page, `/projects/${PROJECT}?tab=setup`, 'doc-10-project-setup', text(/default workflow/i));
        await capture(page, `/projects/${PROJECT}?tab=jira`, 'doc-38-project-jira');
        await capture(page, `/projects/${PROJECT}?tab=members`, 'doc-59-project-members', text('Priya Nair'));
        await capture(page, '/projects/an-store?tab=tasks', 'doc-60-project-tasks');
        await capture(page, `/projects/${PROJECT}?tab=guardrails`, 'doc-49-project-guardrails');
    });

    test('settings', async ({ page }) => {
        await capture(page, '/settings?tab=profile', 'doc-50-settings-profile', text('Alex Rivera'));
        await capture(page, '/admin/secrets', 'doc-11-settings-secrets', text('2 secrets'));
        await capture(page, '/admin/models', 'doc-52-settings-models');
        await capture(page, '/settings?tab=notifications', 'doc-53-settings-notifications');
        await capture(page, '/settings?tab=jira', 'doc-39-settings-jira');
        await capture(page, '/about', 'doc-54-settings-help');
    });

    test('marketplace and mcp tools', async ({ page }) => {
        await capture(page, '/agents/marketplace?tab=agents', 'doc-12-marketplace');
        await capture(page, '/agents/marketplace?tab=workflows', 'doc-13-marketplace-workflows', text(/quick change/i));
        await capture(page, '/agents/marketplace/workflows/delivery', 'doc-14-marketplace-delivery');
        await capture(page, '/agents/mcp-tools', 'doc-55-mcp-tools');
    });

    test('agents', async ({ page }) => {
        await capture(page, '/agents', 'doc-15-agents', text('Code Reviewer'));
        const agents = await api<Agent[]>(page, '/api/agents');
        const reviewer = agents.find((a) => a.name === 'Code Reviewer') ?? agents[0];
        expect(reviewer, 'no agents installed — run populate-guide.ts').toBeTruthy();
        const coder = agents.find((a) => a.name === 'Coder') ?? reviewer;
        // Safe: asserted truthy just above.
        const r = reviewer!;
        await capture(page, `/agents/${coder!.id}?tab=overview`, 'doc-16-agent-overview');
        await capture(page, `/agents/${coder!.id}?tab=prompt`, 'doc-17-agent-prompt');
        // Real results differ from run to run; the page is the same whichever agent qualified.
        const verdicts = await api<Array<{ agent_id: string; verdict: string }>>(page, '/api/agent-qualification');
        const qualified = agents.find((a) => verdicts.some((v) => v.agent_id === a.id && v.verdict === 'qualified'));
        await capture(page, `/agents/${(qualified ?? r).id}?tab=tests`, 'doc-18-agent-tests');
        await capture(page, `/agents/${coder!.id}?tab=performance`, 'doc-19-agent-performance');
        await capture(page, `/agents/${coder!.id}?tab=runs`, 'doc-20-agent-runs');
        await capture(page, '/agents/performance?days=30', 'doc-22-fleet-performance');
        const runs = await api<Array<{ id: string; agent_id: string }>>(page, `/api/run?agent_id=${coder!.id}`);
        if (runs[0]) await capture(page, `/agents/${coder!.id}/runs/${runs[0].id}`, 'doc-21-agent-run');
    });

    test('workflows', async ({ page }) => {
        await capture(page, '/workflows', 'doc-23-workflows', text(/quick change/i));
        const wfs = await api<Wf[]>(page, '/api/workflows');
        const delivery = wfs.find((w) => w.project_id === PROJECT && /delivery/i.test(w.name));
        const quick = wfs.find((w) => w.project_id === PROJECT && /quick/i.test(w.name));
        expect(delivery && quick, 'workflows missing — run populate-guide.ts').toBeTruthy();
        await capture(page, `/workflows/${delivery!.id}?tab=builder`, 'doc-24-workflow-builder', text('PO Writer'));
        await capture(page, `/workflows/${quick!.id}?tab=runs`, 'doc-25-workflow-runs');
        await capture(page, `/workflows/${quick!.id}?tab=evals`, 'doc-26-workflow-evals');
        const runs = await api<Run[]>(page, '/api/items/ACM-1/workflow-runs');
        expect(runs[0], 'ACM-1 has no run').toBeTruthy();
        await capture(page, `/workflows/${runs[0]!.workflow_id}/runs/${runs[0]!.id}`, 'doc-27-workflow-run');
    });

    test('a workflow over every repo', async ({ page }) => {
        const make = async (body: Record<string, unknown>) => {
            const res = await page.request.post(`${API}/api/workflows`, { data: { project_id: PROJECT, ...body } });
            expect(res.ok(), await res.text()).toBe(true);
            return ((await res.json()) as { id: string }).id;
        };
        for (const w of await api<Array<{ id: string; name: string }>>(page, `/api/workflows?project_id=${PROJECT}`)) {
            if (/licence/i.test(w.name)) await page.request.delete(`${API}/api/workflows/${w.id}`);
        }
        // Scripts only: this run spends no tokens. notes-web gets a file first, so one repo is skipped.
        const one = await make({
            name: 'Add a licence to one repo', input_kind: 'repo', push_code: false, raises_pr: false,
            graph: buildWorkflowGraph([
                { extract: { file: 'package.json', mode: 'json', pattern: 'name', var: 'package' }, label: 'Read name' },
                { condition: "package != 'notes-web'", else_step: 'skip' },
                { script: 'echo "MIT License" > LICENSE && echo "status=added" >> "$ATLAS_OUTPUT"', label: 'Add file' },
                { script: 'npm test', label: 'Tests' },
            ], 'repo'),
        });
        const all = await make({ name: 'Add a licence to every repo', input_kind: 'none', graph: buildWorkflowGraph([{ foreach: one, label: 'Every repo', max_parallel: 2 }], 'none') });
        await capture(page, `/workflows/${one}?tab=builder`, 'doc-80-workflow-steps', text('Read name'));
        const started = await page.request.post(`${API}/api/workflows/${all}/runs`, { data: {} });
        expect(started.ok(), await started.text()).toBe(true);
        const { run_id: id } = (await started.json()) as { run_id: string };
        await expect.poll(async () => (await api<{ status: string }>(page, `/api/workflow-runs/${id}`)).status, { timeout: 90_000 }).toBe('completed');
        await capture(page, `/workflows/${all}/runs/${id}`, 'doc-81-workflow-foreach');
    });

    test('tasks', async ({ page }) => {
        await open(page, '/tasks/new', 'doc-28-task-new');
        await page.getByPlaceholder(/refund automation/i).fill('Add a dark theme to notes-web');
        await page
            .getByPlaceholder(/refunds today/i)
            .fill('notes-web is light-only. Follow the OS setting via prefers-color-scheme; no toggle needed yet.');
        await page.getByRole('combobox', { name: /project/i }).click();
        await page.getByRole('option', { name: 'Acme Notes' }).click();
        await settle(page);
        await shoot(page, 'doc-28-task-new');
        await capture(page, '/tasks', 'doc-29-tasks', text('Storefront'));
        await page.locator('button[value="kanban"]').click();
        await settle(page);
        await shoot(page, 'doc-30-tasks-kanban');
        await page.locator('button[value="table"]').click();
        await capture(page, '/tasks/ACM-1', 'doc-31-task-detail', text('Filter notes by tag'));
        await capture(page, '/tasks/ACM-3', 'doc-32-task-waiting', text('Show the note count'));
    });

    // Real Claude sessions, driven the way the Owner drives one. Not via the
    // API's `initial_prompt`: in a fresh worktree Claude first asks whether to
    // trust the folder (defaulting to "No, exit"), the auto-typed prompt lands
    // on that dialog, and the session ends with no transcript. So: open it,
    // pick "Yes, I trust this folder", then ask.
    async function drive(page: Page, id: string, name: string, prompt: string): Promise<void> {
        await open(page, `/terminal/${id}`, name);
        const xterm = page.locator('.xterm').first();
        await expect(xterm).toBeVisible({ timeout: 60_000 });
        await page.waitForTimeout(8_000);
        await xterm.click();
        await page.keyboard.press('ArrowDown');
        await page.keyboard.press('Enter');
        await page.waitForTimeout(5_000);
        await page.keyboard.type(prompt);
        await page.keyboard.press('Enter');
        await page.waitForTimeout(40_000);
    }

    async function stop(page: Page, id: string): Promise<void> {
        await page.request.post(`${API}/api/cli/sessions/${id}/stop`, {
            data: { files_to_stage: [], open_pull_request: false },
        });
    }

    test('terminal sessions (real)', async ({ page }) => {
        test.setTimeout(400_000);
        // Each capture run makes its own sessions; drop earlier runs' so the
        // Terminal and Standalone pages show one set, not a pile of copies.
        const prior = await api<Array<{ id: string; project_id: string | null }>>(page, '/api/cli/sessions');
        // The seeded history's own sessions (an-*) stay.
        for (const s of prior.filter((p) => p.project_id === PROJECT)) await page.request.delete(`${API}/api/cli/sessions/${s.id}`);
        const res = await page.request.post(`${API}/api/cli/sessions`, {
            data: { project_id: PROJECT, repo_id: 'acme-notes-web', title: 'Explore notes-web', cli: 'claude' },
        });
        expect(res.status(), await res.text()).toBeLessThan(300);
        const { id } = (await res.json()) as { id: string };
        await drive(
            page,
            id,
            'doc-34-terminal-session',
            'In three short bullets: what does this repo do, and how is it tested? Do not change any files.',
        );
        await shoot(page, 'doc-34-terminal-session');
        // The multi-pane layout with the live session connected in a pane.
        await open(page, '/terminal/layout', 'doc-35-terminal-layout');
        await page.getByRole('button', { name: /connect/i }).first().click();
        await page.getByRole('menuitem', { name: /explore notes-web/i }).first().click();
        await page.waitForTimeout(4_000);
        await shoot(page, 'doc-35-terminal-layout');
        await stop(page, id);
        await open(page, `/terminal/${id}/history`, 'doc-36-terminal-history');
        await page.getByText(/in three short bullets/i).first().click();
        await settle(page);
        await shoot(page, 'doc-36-terminal-history');
    });

    test('standalone session (real)', async ({ page }) => {
        test.setTimeout(200_000);
        for (const s of await api<Array<{ id: string }>>(page, '/api/cli/sessions?standalone=true')) await page.request.delete(`${API}/api/cli/sessions/${s.id}`);
        const folder = '/tmp/atlas-guide/scratch/release-notes';
        const sa = await page.request.post(`${API}/api/cli/sessions/standalone`, {
            data: { folder_path: folder, title: 'Release notes', cli: 'claude' },
        });
        expect(sa.status(), await sa.text()).toBeLessThan(300);
        const standalone = (await sa.json()) as { id: string };
        await drive(page, standalone.id, 'doc-37-terminal-standalone', 'Summarise CHANGELOG.md in one sentence. Do not change any files.');
        await stop(page, standalone.id);
    });

    test('terminals', async ({ page }) => {
        await capture(page, '/terminal', 'doc-33-terminal');
        await capture(page, '/terminal/standalone', 'doc-37-terminal-standalone');
    });

    test('queue, search, analytics', async ({ page }) => {
        await capture(page, '/queue', 'doc-40-queue');
        await capture(page, '/search?q=notes', 'doc-41-search', text('Filter notes by tag'));
        await page.getByRole('button', { name: /^query$/i }).first().click();
        const jql = page.getByPlaceholder(/type = "task"/i);
        await jql.fill('status = "Done"');
        await jql.press('Enter');
        // Escape leaves the autocomplete open; clicking away closes it.
        await page.getByRole('heading', { name: 'Search' }).first().click();
        await settle(page);
        await shoot(page, 'doc-42-search-query');
        await capture(page, '/analytics', 'doc-43-analytics');
        await capture(page, '/analytics?tab=delivery', 'doc-61-analytics-delivery');
        await capture(page, '/analytics?tab=workflows', 'doc-62-analytics-workflows');
        await capture(page, '/analytics?tab=spend', 'doc-63-analytics-spend');
        await capture(page, '/analytics/project/an-store', 'doc-44-analytics-project');
    });

    test('reminders, scratch pad, notifications, guard-rails', async ({ page }) => {
        await capture(page, '/reminders', 'doc-45-reminders', text('Review open pull requests'));
        await capture(page, '/scratch-pad', 'doc-46-scratch-pad', text('Release checklist'));
        await capture(page, '/notifications?tab=in-app', 'doc-47-notifications');
        await capture(page, '/guardrails', 'doc-48-guardrails', text(/env files/i));
    });

    test('assistant chat', async ({ page }) => {
        await open(page, '/chat', 'doc-64-chat');
        await page.getByText('This week in Billing').first().click();
        await expect(page.getByText(/tomorrow at 09:00/i).first()).toBeVisible();
        await settle(page);
        await shoot(page, 'doc-64-chat', 'window');
    });

    test('runners', async ({ page }) => {
        for (const r of await api<Array<{ id: string }>>(page, '/api/runners')) await page.request.delete(`${API}/api/runners/${r.id}`);
        const tools = { node: '24.21.0', java: '21.0.5', docker: '28.3.2', python: '3.13.1' };
        const ready = { claude: true, copilot: true, gh: true, tools, versions: { claude: '2.1.357', copilot: '1.4.0', gh: '2.83.1', git: '2.52.0' } };
        const signedIn = { gh: true, glab: null, claude: true, codex: null, copilot: true, gemini: null, opencode: null };
        const mac = await connectRunner(await registerRunner(page.request, 'alex-macbook'), caps({ ...ready, arch: 'arm64', logged_in: signedIn }), { os: 'darwin', hostname: 'alex-macbook.local', workspace_path: '/Users/alex/atlas' });
        const linux = await connectRunner(await registerRunner(page.request, 'build-server'), caps({ ...ready, logged_in: signedIn }), { os: 'linux', hostname: 'build-01.acme.example', workspace_path: '/srv/atlas' });
        try {
            await capture(page, '/runners', 'doc-65-runners', text('alex-macbook'));
            await capture(page, `/runners/${mac.runnerId}`, 'doc-66-runner-detail', text('alex-macbook'));
            await capture(page, '/admin/runners', 'doc-67-admin-runners', text('build-server'));
        } finally {
            await mac.close();
            await linux.close();
        }
    });

    test('admin', async ({ page }) => {
        await capture(page, '/admin/users', 'doc-68-admin-people', text('Priya Nair'));
        await capture(page, '/admin/teams', 'doc-69-admin-teams', text('Storefront'));
        await capture(page, '/admin/sso', 'doc-70-admin-sso');
        await capture(page, '/admin/budgets', 'doc-71-admin-budgets');
        await capture(page, '/admin/audit', 'doc-72-admin-audit');
        await capture(page, '/admin/assistant', 'doc-73-admin-assistant');
        await capture(page, '/admin/config-repo', 'doc-74-admin-config-repo');
        await capture(page, '/settings?tab=connections', 'doc-75-connections');
        await capture(page, '/admin/org', 'doc-76-admin-org');
    });

    test('on a phone', async ({ page }) => {
        await page.setViewportSize({ width: 390, height: 844 });
        for (const [path, name] of [['/', 'doc-77-phone-dashboard'], ['/tasks', 'doc-78-phone-tasks'], ['/tasks/ACM-1', 'doc-79-phone-task']] as const) {
            await open(page, path, name);
            await shoot(page, name, 'window');
        }
    });

    test('shortcuts and 404', async ({ page }) => {
        await open(page, '/', 'doc-56-shortcuts');
        await page.keyboard.press('?');
        await expect(page.getByRole('dialog')).toBeVisible();
        await settle(page);
        await shoot(page, 'doc-56-shortcuts', 'window');
        await capture(page, '/no-such-page', 'doc-57-not-found', text(/page not found/i));
    });

    test('agents in dark mode', async ({ page }) => {
        await setThemeMode(page, 'dark');
        await capture(page, '/agents', 'doc-58-agents-dark', text('Code Reviewer'));
    });

    // First-run onboarding is gone: the first screen is now sign-in.
    test('sign in', async ({ browser }) => {
        const ctx = await browser.newContext({ baseURL: test.info().project.use.baseURL ?? 'http://127.0.0.1:6010', storageState: { cookies: [], origins: [] }, viewport: { width: WIDTH, height: BASE_HEIGHT } });
        const page = await ctx.newPage();
        await page.goto('/login');
        await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible();
        await settle(page);
        await shoot(page, 'doc-01-sign-in', 'window');
        await ctx.close();
    });
});
