// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { test, expect } from '@playwright/test';
import { SEEDED_CLOSED_SESSION_ID } from '../fixtures/seed-ids.js';
import { API, apiPost, chainGraph, createTask, createWorkflow } from '../helpers/api.js';
import { goto } from '../helpers/nav.js';
import { one, sql } from '../helpers/db.js';

// Transcript and run-log export (Wave 8 Task 9): a closed Terminal session's
// transcript downloads as JSONL from its history page, and a Task's
// "Export transcripts" zip carries each workflow run's events and checks.

test('a closed session downloads its transcript as JSONL', async ({ page }) => {
    await goto(page, `/terminal/${SEEDED_CLOSED_SESSION_ID}/history`);
    const done = page.waitForEvent('download');
    await page.getByRole('link', { name: 'Download' }).click();
    const d = await done;
    expect(d.suggestedFilename()).toBe(`terminal-${SEEDED_CLOSED_SESSION_ID}.jsonl`);
    const text = readFileSync(await d.path(), 'utf8');
    expect(text).toContain('There is one file: README.md.');
    for (const line of text.trim().split('\n')) JSON.parse(line);
    expect(one(`SELECT count(*) FROM audit_log WHERE action = 'transcript.export' AND target_id = '${SEEDED_CLOSED_SESSION_ID}'`)).toBe('1');
});

test("a Task's export zip carries its workflow run's events and checks", async ({ page, request }) => {
    test.setTimeout(120_000);
    const wf = await createWorkflow(request, `E2E transcript export ${Date.now()}`, chainGraph({ type: 'agent', agent_id: 'agent-po-writer' }));
    const task = await createTask(request, 'Export my run log');
    try {
        expect((await request.put(`${API}/api/items/${task.id}/workflow`, { data: { workflow_id: wf.id } })).status()).toBeLessThan(300);
        const { run_id: runId } = await apiPost<{ run_id: string }>(request, `/api/workflows/${wf.id}/runs`, { item_id: task.id });
        await expect.poll(() => one(`SELECT status FROM workflow_runs WHERE id = '${runId}'`), { timeout: 60_000, intervals: [1_000] }).toBe('completed');

        await goto(page, `/tasks/${task.id}`);
        await page.getByRole('button', { name: 'Task actions' }).click();
        const done = page.waitForEvent('download');
        await page.getByRole('menuitem', { name: 'Export transcripts' }).click();
        const d = await done;
        expect(d.suggestedFilename()).toBe(`${task.id}-transcripts.zip`);
        const names = execFileSync('unzip', ['-Z1', await d.path()], { encoding: 'utf8' }).trim().split('\n');
        expect(names).toEqual(expect.arrayContaining([`run-${runId}-events.json`, `run-${runId}-checks.json`]));
    } finally {
        sql(`DELETE FROM workflow_runs WHERE workflow_id = '${wf.id}'`);
        await request.delete(`${API}/api/workflows/${wf.id}`);
        await request.delete(`${API}/api/tasks/${task.id}`);
    }
});
