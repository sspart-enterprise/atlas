// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { test, expect } from '@playwright/test';
import { goto } from '../helpers/nav.js';
import { sql } from '../helpers/db.js';

// Gemini CLI on the web (Wave 10): the model registry card with its two seeded
// models, Gemini in an agent's CLI picker (model jumps to its default), and a
// Gemini run's reply, shell command and dollar estimate on the run page. The
// run row holds the captured stream (packages/api/src/services/__fixtures__/
// gemini-stream.jsonl); the fake `gemini` binary and a live run are runner-e2e.

const RUN_ID = 'e2e-gemini-run';
const STREAM = readFileSync(resolve('packages/api/src/services/__fixtures__/gemini-stream.jsonl'), 'utf8');

test.afterAll(() => {
    sql(`DELETE FROM agent_runs WHERE id = '${RUN_ID}'`);
});

test('the model registry has a Gemini CLI card with the seeded models', async ({ page }) => {
    await goto(page, '/admin/models');
    await expect(page.getByText('Gemini CLI', { exact: true })).toBeVisible();
    await expect(page.getByText('cli · gemini')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Edit gemini-2.5-pro' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Edit gemini-3.5-flash' })).toBeVisible();
});

test("an agent's CLI picker offers gemini and jumps to its default model", async ({ page }) => {
    await goto(page, '/agents/agent-po-writer');
    await page.getByRole('combobox', { name: 'CLI' }).click();
    await page.getByRole('option', { name: 'gemini', exact: true }).click();
    await expect(page.getByRole('combobox', { name: 'CLI' })).toContainText('gemini');
    await expect(page.getByRole('combobox', { name: 'Model' })).toContainText('gemini-2.5-pro');
    // Not saved: the seeded agent stays on its own CLI.
});

test("a Gemini run shows its reply, its shell command and the dollar estimate", async ({ page }) => {
    const lit = STREAM.replace(/'/g, "''");
    sql(
        `INSERT INTO agent_runs (id, agent_id, status, cli, model, prompt_snapshot, output_text, outcome_kind, input_tokens, output_tokens, cache_creation_tokens, cache_read_tokens, total_cost_usd, created_at, started_at, completed_at) ` +
            `VALUES ('${RUN_ID}', 'agent-po-writer', 'completed', 'gemini', 'gemini-2.5-pro', 'Write hello.txt, list the files, then say done.', '${lit}', 'done', 600, 300, 0, 400, 0.0038, now() - interval '730 days', now() - interval '730 days', now() - interval '730 days')`,
    );
    await goto(page, `/agents/agent-po-writer/runs/${RUN_ID}`);
    await expect(page.getByText('Wrote hello.txt; done.').first()).toBeVisible();
    await expect(page.getByRole('log', { name: 'Run events' }).getByRole('button')).toHaveCount(10);
    await page.getByRole('button', { name: '6 tool_use' }).click();
    await expect(page.getByText(/"command": "ls"/)).toBeVisible();
    await expect(page.getByText('$0.0038')).toBeVisible();
});
