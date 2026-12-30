// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { readFileSync } from 'node:fs';
import { test, expect, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { SEEDED_CLOSED_SESSION_ID, SEEDED_PAUSED_SESSION_ID, SEEDED_RUN_ID } from '../fixtures/seed-ids.js';
import { API, apiPost, chainGraph, createTask, createWorkflow } from '../helpers/api.js';
import { one, sql } from '../helpers/db.js';
import { caps, connectRunner, registerRunner, type FakeRunner } from '../helpers/fake-runner.js';
import { setThemeMode } from '../helpers/theme.js';

// Wave 11 Task 15: every route in App.tsx, light and dark, has no serious or
// critical axe violation (WCAG 2.0/2.1 A and AA) and exactly one h1. Ids come
// from the seed (fixtures/run-seed.ts) and from rows made here: a fake runner,
// a finished workflow run and a published workflow. Third-party nodes may be
// excluded by selector only, with the library and its upstream issue named;
// colour contrast is never excluded. None are excluded today.

// Route patterns that only redirect (App.tsx `<Navigate>`), so they have no page of their own.
const REDIRECTS = ['/settings/credentials', '/admin/jira', '/admin'];
const PROJECT = 'e2e-terminal-project';

interface Ids {
    runner: string;
    workflow: string;
    run: string;
    published: string;
}

/** One entry per App.tsx route pattern: the URL to open. `signedOut`: opened with no session. */
const ROUTES: Array<{ pattern: string; url: (ids: Ids) => string; signedOut?: boolean }> = [
    { pattern: '/', url: () => '/' },
    { pattern: '/login', url: () => '/login', signedOut: true },
    { pattern: '/setup', url: () => '/setup', signedOut: true },
    { pattern: '*', url: () => '/no-such-page' },
    { pattern: '/about', url: () => '/about' },
    { pattern: '/scratch-pad', url: () => '/scratch-pad' },
    { pattern: '/search', url: () => '/search?q=README' },
    { pattern: '/queue', url: () => '/queue' },
    { pattern: '/reminders', url: () => '/reminders' },
    { pattern: '/chat', url: () => '/chat' },
    { pattern: '/notifications', url: () => '/notifications' },
    { pattern: '/guardrails', url: () => '/guardrails' },
    { pattern: '/settings', url: () => '/settings' },
    { pattern: '/analytics', url: () => '/analytics' },
    { pattern: '/analytics/project/:projectId', url: () => `/analytics/project/${PROJECT}` },
    { pattern: '/analytics/task/:taskId', url: () => '/analytics/task/ETM-1' },
    { pattern: '/projects', url: () => '/projects' },
    { pattern: '/projects/:id', url: () => `/projects/${PROJECT}` },
    { pattern: '/projects/:id/guard-rails', url: () => `/projects/${PROJECT}/guard-rails` },
    { pattern: '/projects/:id/guardrails', url: () => `/projects/${PROJECT}/guardrails` },
    { pattern: '/tasks', url: () => '/tasks' },
    { pattern: '/tasks/new', url: () => '/tasks/new' },
    { pattern: '/tasks/:id', url: () => '/tasks/ETM-1' },
    { pattern: '/sub-tasks/:id', url: () => '/sub-tasks/ETM-2' },
    { pattern: '/terminal', url: () => '/terminal' },
    { pattern: '/terminal/standalone', url: () => '/terminal/standalone' },
    { pattern: '/terminal/layout', url: () => '/terminal/layout' },
    { pattern: '/terminal/:id', url: () => `/terminal/${SEEDED_PAUSED_SESSION_ID}` },
    { pattern: '/terminal/:id/history', url: () => `/terminal/${SEEDED_CLOSED_SESSION_ID}/history` },
    { pattern: '/workflows', url: () => '/workflows' },
    { pattern: '/workflows/:id', url: (i) => `/workflows/${i.workflow}` },
    { pattern: '/workflows/:id/runs/:runId', url: (i) => `/workflows/${i.workflow}/runs/${i.run}` },
    { pattern: '/agents', url: () => '/agents' },
    { pattern: '/agents/:id', url: () => '/agents/agent-po-writer' },
    { pattern: '/agents/:id/runs/:runId', url: () => `/agents/agent-po-writer/runs/${SEEDED_RUN_ID}` },
    { pattern: '/agents/performance', url: () => '/agents/performance' },
    { pattern: '/agents/mcp-tools', url: () => '/agents/mcp-tools' },
    { pattern: '/agents/marketplace', url: () => '/agents/marketplace' },
    { pattern: '/agents/marketplace/:id', url: () => '/agents/marketplace/agent-po-writer' },
    { pattern: '/agents/marketplace/workflows/:templateId', url: () => '/agents/marketplace/workflows/quick' },
    { pattern: '/agents/marketplace/workflows/published/:publishedId', url: (i) => `/agents/marketplace/workflows/published/${i.published}` },
    { pattern: '/runners', url: () => '/runners' },
    { pattern: '/runners/:id', url: (i) => `/runners/${i.runner}` },
    { pattern: '/runners/connect', url: () => '/runners/connect' },
    { pattern: '/admin/org', url: () => '/admin/org' },
    { pattern: '/admin/users', url: () => '/admin/users' },
    { pattern: '/admin/teams', url: () => '/admin/teams' },
    { pattern: '/admin/sso', url: () => '/admin/sso' },
    { pattern: '/admin/email', url: () => '/admin/email' },
    { pattern: '/admin/config-repo', url: () => '/admin/config-repo' },
    { pattern: '/admin/runners', url: () => '/admin/runners' },
    { pattern: '/admin/budgets', url: () => '/admin/budgets' },
    { pattern: '/admin/credentials', url: () => '/admin/credentials' },
    { pattern: '/admin/secrets', url: () => '/admin/secrets' },
    { pattern: '/admin/models', url: () => '/admin/models' },
    { pattern: '/admin/audit', url: () => '/admin/audit' },
    { pattern: '/admin/assistant', url: () => '/admin/assistant' },
    { pattern: '/admin/oauth-apps', url: () => '/admin/oauth-apps' },
];

const ids: Ids = { runner: '', workflow: '', run: '', published: '' };
let runner: FakeRunner | undefined;

test.beforeAll(async ({ request }) => {
    test.setTimeout(120_000);
    runner = await connectRunner(await registerRunner(request, `e2e-a11y-${Date.now().toString(36)}`), caps({ tools: { node: 'v22.11.0' }, env_keys: ['HTTPS_PROXY'] }));
    ids.runner = runner.runnerId;
    const wf = await createWorkflow(request, `E2E a11y ${Date.now()}`, chainGraph({ type: 'agent', agent_id: 'agent-po-writer' }));
    ids.workflow = wf.id;
    const task = await createTask(request, 'A11y sweep run');
    expect((await request.put(`${API}/api/items/${task.id}/workflow`, { data: { workflow_id: wf.id } })).status()).toBeLessThan(300);
    ids.run = (await apiPost<{ run_id: string }>(request, `/api/workflows/${wf.id}/runs`, { item_id: task.id })).run_id;
    await expect.poll(() => one(`SELECT status FROM workflow_runs WHERE id = '${ids.run}'`), { timeout: 60_000 }).toBe('completed');
    ids.published = (await apiPost<{ id: string }>(request, `/api/workflows/${wf.id}/publish`, {})).id;
});

test.afterAll(async ({ request }) => {
    await runner?.close();
    if (ids.runner) await request.delete(`${API}/api/runners/${ids.runner}`);
    if (ids.published) await request.delete(`${API}/api/marketplace/workflows/${ids.published}`);
    if (ids.workflow) {
        const items = sql(`SELECT item_id FROM workflow_runs WHERE workflow_id = '${ids.workflow}'`).map((r) => r[0]);
        // Their agent runs too: analytics-base-seed.spec.ts, next in the run, wants none left.
        sql(`DELETE FROM agent_runs WHERE workflow_run_id IN (SELECT id FROM workflow_runs WHERE workflow_id = '${ids.workflow}')`);
        sql(`DELETE FROM workflow_runs WHERE workflow_id = '${ids.workflow}'`);
        await request.delete(`${API}/api/workflows/${ids.workflow}`);
        for (const id of items) await request.delete(`${API}/api/tasks/${id}`);
    }
});

test('every App.tsx route but the redirects is in ROUTES', () => {
    const app = readFileSync('packages/web/src/App.tsx', 'utf8');
    const paths = [...new Set([...app.matchAll(/path="([^"]+)"/g)].map((m) => m[1]!))].filter((p) => !REDIRECTS.includes(p));
    expect(ROUTES.map((r) => r.pattern).sort()).toEqual(paths.sort());
});

async function sweep(page: Page, url: string) {
    await page.goto(url, { waitUntil: 'load' });
    // Waits for the page's heading, then checks there is only one.
    await expect(page.locator('h1'), `${url}: exactly one h1`).toHaveCount(1, { timeout: 20_000 });
    await page.waitForTimeout(500);
    const { violations } = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
    const bad = violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
    const summary = bad.map((v) => `${v.id} (${v.impact}) ×${v.nodes.length}: ${v.nodes.slice(0, 3).map((n) => n.target.join(' ')).join(' | ')}`);
    expect(summary, `${url}\n${summary.join('\n')}`).toEqual([]);
}

/** NOTICE term 1: the SSPART logo with its name is on the page, uncovered: the pages before sign-in, and Help & About. */
async function expectCredit(page: Page, url: string) {
    const desktop = page.viewportSize()!;
    for (const size of [desktop, { width: 360, height: 740 }, { width: 820, height: 1180 }]) {
        await page.setViewportSize(size);
        const credit = page.getByRole('link', { name: 'from SSPART' });
        // Retried as a whole: a resize moves the page about.
        await expect(async () => {
            await expect(credit).toHaveCount(1);
            const shown = await credit.evaluate((el: HTMLAnchorElement) => {
                el.scrollIntoView({ block: 'nearest' });
                const r = el.querySelector('img')!.getBoundingClientRect();
                return {
                    href: el.getAttribute('href'),
                    whole: r.width > 20 && r.left >= 0 && r.right <= window.innerWidth,
                    uncovered: el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)),
                };
            }, undefined, { timeout: 1000 });
            expect(shown).toEqual({ href: 'https://sspart-enterprise.com', whole: true, uncovered: true });
        }, `${url} at ${size.width}px`).toPass({ timeout: 10_000 });
    }
    await page.setViewportSize(desktop);
}

for (const mode of ['light', 'dark'] as const) {
    test.describe(`every route · ${mode}`, () => {
        for (const r of ROUTES) {
            test(`${r.pattern} (${mode})`, async ({ page, browser }) => {
                if (r.signedOut) {
                    const ctx = await browser.newContext({ storageState: { cookies: [], origins: [] } });
                    try {
                        const p = await ctx.newPage();
                        await setThemeMode(p, mode);
                        await sweep(p, r.url(ids));
                        await expectCredit(p, r.url(ids));
                    } finally {
                        await ctx.close();
                    }
                    return;
                }
                await setThemeMode(page, mode);
                await sweep(page, r.url(ids));
                if (r.pattern === '/about') await expectCredit(page, r.url(ids));
            });
        }
    });
}
