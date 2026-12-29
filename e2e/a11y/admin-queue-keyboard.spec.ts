// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { chmodSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, expect, type APIRequestContext, type Locator, type Page } from '@playwright/test';
import { API, apiPost, chainGraph } from '../helpers/api.js';
import { one, sql } from '../helpers/db.js';
import { caps, connectRunner, registerRunner, type FakeRunner } from '../helpers/fake-runner.js';
import { goto } from '../helpers/nav.js';
import { createProject, deleteProject, gitFixture, insertRepo } from '../helpers/projects.js';

// Keyboard-only use of the Wave 11 surfaces (style of settings-keyboard.spec.ts):
// the Admin hub's tabs, the Admin dialogs (open with Enter, focus held for six
// Tabs, Escape closes and focus returns to the opener), the Queue's project
// filter and row actions, Get started's Hide, the runner page's Re-check and the
// setup test dialog. Every control reached shows a focus ring. Prefix KBQ.

let runner: FakeRunner | undefined;
let projectId = '';
const QUEUED_WF = `E2E keyboard queued ${Date.now()}`;

/** The focused element draws an outline or a box shadow, or sits in a focused MUI input. */
async function expectFocusRing(page: Page) {
    const ring = await page.evaluate(() => {
        const el = document.activeElement as HTMLElement | null;
        if (!el || el === document.body) return 'nothing focused';
        // MUI inputs and selects draw their ring on the wrapper's outline border (.Mui-focused).
        if (el.closest('.Mui-focused')) return 'ok';
        const s = getComputedStyle(el);
        return s.outlineStyle !== 'none' && s.outlineWidth !== '0px' ? 'ok' : s.boxShadow !== 'none' ? 'ok' : `${el.tagName} ${el.getAttribute('aria-label') ?? el.textContent?.slice(0, 40)}`;
    });
    expect(ring, 'the focused control has a visible focus indicator').toBe('ok');
}

async function dialogRoundTrip(page: Page, opener: Locator) {
    await opener.focus();
    await page.keyboard.press('Enter');
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    for (let i = 0; i < 6; i++) {
        await page.keyboard.press('Tab');
        expect(await page.evaluate(() => Boolean(document.activeElement?.closest('[role="dialog"]'))), `Tab ${i + 1} stays in the dialog`).toBe(true);
    }
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(opener).toBeFocused();
    await expectFocusRing(page);
}

/** Tab forward up to `max` times, returning the accessible text of each control reached. */
async function tabThrough(page: Page, max: number): Promise<string[]> {
    const seen: string[] = [];
    for (let i = 0; i < max; i++) {
        await page.keyboard.press('Tab');
        seen.push(await page.evaluate(() => {
            const el = document.activeElement as HTMLElement | null;
            return (el?.getAttribute('aria-label') ?? el?.textContent ?? '').trim();
        }));
    }
    return seen;
}

async function cleanup(request: APIRequestContext) {
    for (const [id] of sql(`SELECT id FROM projects WHERE issue_key_prefix = 'KBQ'`)) {
        for (const [wf] of sql(`SELECT id FROM workflows WHERE project_id = '${id}'`)) {
            // Their agent runs too: analytics-base-seed.spec.ts, next in the run, wants none left.
            sql(`DELETE FROM agent_runs WHERE workflow_run_id IN (SELECT id FROM workflow_runs WHERE workflow_id = '${wf}')`);
            sql(`DELETE FROM workflow_runs WHERE workflow_id = '${wf}'`);
            await request.delete(`${API}/api/workflows/${wf}`);
        }
        await deleteProject(request, id ?? '');
    }
}

test.describe.configure({ mode: 'serial' });

test.beforeAll(async ({ request }) => {
    test.setTimeout(120_000);
    await cleanup(request);
    runner = await connectRunner(await registerRunner(request, `e2e-kbd-${Date.now().toString(36)}`), caps({ tools: { node: 'v22.11.0' } }));
    const project = await createProject(request, 'Keyboard Queue', 'KBQ', 'Keyboard specs');
    projectId = project.id;
    // A parked run (its push refused by the server hook), so the Queue has an Open run link.
    const { origin, clone } = gitFixture('kbq');
    const hook = join(origin, 'hooks', 'pre-receive');
    writeFileSync(hook, '#!/bin/sh\necho "KBQ: refused" >&2\nexit 1\n');
    chmodSync(hook, 0o755);
    insertRepo(project.id, { id: `kbq-repo-${Date.now()}`, name: 'kbq', git_path: clone, git_url: 'https://github.com/atlas-e2e/kbq.git' });
    const base = { project_id: project.id, input_kind: 'item', trigger: 'manual', use_worktree: true, raises_pr: false, graph: chainGraph({ type: 'agent', agent_id: 'agent-po-writer' }) };
    const parkedWf = await apiPost<{ id: string }>(request, '/api/workflows', { ...base, name: `E2E keyboard parked ${Date.now()}`, status: 'active', push_code: true });
    const parked = await apiPost<{ id: string }>(request, '/api/tasks', { project_id: project.id, title: 'Parked by the hook' });
    expect((await request.put(`${API}/api/items/${parked.id}/workflow`, { data: { workflow_id: parkedWf.id } })).status()).toBeLessThan(300);
    const { run_id: runId } = await apiPost<{ run_id: string }>(request, `/api/workflows/${parkedWf.id}/runs`, { item_id: parked.id });
    await expect.poll(() => one(`SELECT status FROM workflow_runs WHERE id = '${runId}'`), { timeout: 60_000 }).toBe('waiting_for_owner');
    // An inactive workflow holds its ready Task in Queued, with Start now.
    const queuedWf = await apiPost<{ id: string }>(request, '/api/workflows', { ...base, name: QUEUED_WF, status: 'inactive', push_code: false });
    const queued = await apiPost<{ id: string }>(request, '/api/tasks', { project_id: project.id, title: 'Waiting in line' });
    expect((await request.patch(`${API}/api/tasks/${queued.id}/status`, { data: { status: 'ready' } })).status()).toBeLessThan(300);
    expect((await request.put(`${API}/api/items/${queued.id}/workflow`, { data: { workflow_id: queuedWf.id } })).status()).toBeLessThan(300);
});

test.afterAll(async ({ request }) => {
    await runner?.close();
    if (runner?.runnerId) await request.delete(`${API}/api/runners/${runner.runnerId}`);
    await cleanup(request);
});

test('Admin hub: the section tabs move with the arrow keys and open with Enter', async ({ page }) => {
    await goto(page, '/admin/org');
    const tabs = page.getByRole('tablist', { name: 'Admin sections' });
    await tabs.getByRole('tab', { name: 'Org settings' }).focus();
    await expectFocusRing(page);
    // A row of tabs, as in Preferences.
    await page.keyboard.press('ArrowRight');
    await expect(tabs.getByRole('tab', { name: 'Users' })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/\/admin\/users$/);
    await page.keyboard.press('End');
    await expect(tabs.getByRole('tab', { name: 'Audit log' })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/\/admin\/audit$/);
});

test('Admin dialogs: Add user, New team, Add budget, runner Edit', async ({ page }) => {
    await goto(page, '/admin/users');
    await dialogRoundTrip(page, page.getByRole('button', { name: 'Add user' }).first());
    await goto(page, '/admin/teams');
    await dialogRoundTrip(page, page.getByRole('button', { name: 'New team' }).first());
    await goto(page, '/admin/budgets');
    await dialogRoundTrip(page, page.getByRole('button', { name: 'Add budget' }).first());
    await goto(page, '/admin/runners');
    await dialogRoundTrip(page, page.getByRole('row', { name: /e2e-kbd-/ }).getByRole('button', { name: /^Edit/ }));
});

test('Queue: the project filter by keyboard, then Tab reaches each row action', async ({ page }) => {
    await goto(page, '/queue');
    const filter = page.getByRole('combobox', { name: 'Project' });
    await filter.focus();
    await expectFocusRing(page);
    await page.keyboard.press('ArrowDown');
    const option = page.getByRole('option', { name: 'Keyboard Queue' });
    await expect(option).toBeVisible();
    while (!(await option.evaluate((el) => el === document.activeElement))) await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await expect(filter).toContainText('Keyboard Queue');
    await expect(page.getByRole('region', { name: QUEUED_WF, exact: true })).toBeVisible();

    await filter.focus();
    const reached = await tabThrough(page, 40);
    expect(reached).toContain('Open run');
    expect(reached).toContain('Start now');
    expect(reached).toContain(`${QUEUED_WF} active`);
});

test('Get started: Hide is reachable and Enter hides the card', async ({ page }) => {
    await page.addInitScript(() => {
        for (const k of Object.keys(localStorage)) if (k.startsWith('atlas.getStarted.dismissed.')) localStorage.removeItem(k);
    });
    await goto(page, '/');
    const hide = page.getByRole('button', { name: 'Hide the Get started checklist' });
    await hide.focus();
    await expectFocusRing(page);
    await page.keyboard.press('Enter');
    await expect(page.getByRole('region', { name: 'Get started' })).toHaveCount(0);
    await page.evaluate(() => {
        for (const k of Object.keys(localStorage)) if (k.startsWith('atlas.getStarted.dismissed.')) localStorage.removeItem(k);
    });
});

test("the runner page's Re-check is reachable and runs with Enter", async ({ page }) => {
    await goto(page, `/runners/${runner?.runnerId}`);
    await page.getByRole('heading', { level: 1 }).waitFor();
    const reached = await tabThrough(page, 60);
    expect(reached).toContain('Re-check');
    await page.getByRole('button', { name: 'Re-check' }).focus();
    await expectFocusRing(page);
    await page.keyboard.press('Enter');
    await expect(page.getByRole('button', { name: 'Re-check' })).toBeEnabled({ timeout: 20_000 });
});

test('Setup test dialog: Escape returns focus to Test on my runner', async ({ page }) => {
    await goto(page, `/projects/${projectId}?tab=setup`);
    await page.getByRole('button', { name: 'Edit setup scripts for kbq' }).click();
    const opener = page.getByRole('dialog').getByRole('button', { name: 'Test on my runner' });
    await opener.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('dialog', { name: 'Test kbq setup on my runner' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog', { name: 'Test kbq setup on my runner' })).toHaveCount(0);
    await expect(opener).toBeFocused();
});
