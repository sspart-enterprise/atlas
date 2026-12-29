// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { test, expect } from '@playwright/test';
import { goto } from '../helpers/nav.js';
import { sql } from '../helpers/db.js';

// OpenCode on the web (ADR 0048): the model registry card with its seeded
// provider/model id, OpenCode in an agent's CLI picker (model jumps to its
// default), and an OpenCode run's reply, shell command and "—" cost. The run
// row holds the spike's real stream (packages/api/src/services/__fixtures__/
// opencode-run.jsonl); the fake `opencode` binary is runner-e2e.

const RUN_ID = 'e2e-opencode-run';
const STREAM = readFileSync(resolve('packages/api/src/services/__fixtures__/opencode-run.jsonl'), 'utf8');

test.afterAll(() => {
    sql(`DELETE FROM agent_runs WHERE id = '${RUN_ID}'`);
});

test('the model registry has an OpenCode card with the seeded model', async ({ page }) => {
    await goto(page, '/admin/models');
    await expect(page.getByText('cli · opencode')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Edit ollama/qwen2.5:7b' })).toBeVisible();
});

test("an agent's CLI picker offers opencode and jumps to its default model", async ({ page }) => {
    await goto(page, '/agents/agent-po-writer');
    await page.getByRole('combobox', { name: 'CLI' }).click();
    await page.getByRole('option', { name: 'opencode', exact: true }).click();
    await expect(page.getByRole('combobox', { name: 'CLI' })).toContainText('opencode');
    await expect(page.getByRole('combobox', { name: 'Model' })).toContainText('ollama/qwen2.5:7b');
    // Not saved: the seeded agent stays on its own CLI.
});

test('an OpenCode run shows its reply, its shell command and no dollar cost', async ({ page }) => {
    const lit = STREAM.replace(/'/g, "''");
    sql(
        `INSERT INTO agent_runs (id, agent_id, status, cli, model, prompt_snapshot, output_text, outcome_kind, input_tokens, output_tokens, cache_creation_tokens, cache_read_tokens, total_cost_usd, created_at, started_at, completed_at) ` +
            `VALUES ('${RUN_ID}', 'agent-po-writer', 'completed', 'opencode', 'ollama/qwen2.5:7b', 'Write hello.txt, list the files, then say done.', '${lit}', 'done', 4092, 241, 0, 8, NULL, now() - interval '730 days', now() - interval '730 days', now() - interval '730 days')`,
    );
    await goto(page, `/agents/agent-po-writer/runs/${RUN_ID}`);
    await expect(page.getByText(/It seems like the tool responded with file names/).first()).toBeVisible();
    await expect(page.getByRole('log', { name: 'Run events' }).getByRole('button')).toHaveCount(8);
    await page.getByRole('button', { name: '4 tool_use' }).click();
    await expect(page.getByText(/"command": "ls"/)).toBeVisible();
    await expect(page.getByText('Cost').locator('xpath=following-sibling::*[1]')).toHaveText('—');
});
