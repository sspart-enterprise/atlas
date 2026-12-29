// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { test, expect } from '@playwright/test';
import { API } from '../helpers/api.js';
import { caps, connectRunner, registerRunner, type FakeRunner } from '../helpers/fake-runner.js';

// The runner page (Wave 11, /runners/:id): what the runner found on its
// machine, the env file's key names (never values), Re-check asking the runner
// to probe again, and the owner editing its labels.

const NAME = `e2e-detail-${Date.now().toString(36)}`;
let runner: FakeRunner | undefined;

test.afterAll(async ({ request }) => {
    await runner?.close();
    if (runner?.runnerId) await request.delete(`${API}/api/runners/${runner.runnerId}`);
});

test('My runners → the runner page: toolchains, env keys, Re-check, labels', async ({ page, request }) => {
    const token = await registerRunner(request, NAME);
    runner = await connectRunner(
        token,
        caps({
            claude: true,
            versions: { claude: '2.1.0 (Claude Code)' },
            logged_in: { gh: null, glab: null, claude: true, codex: null, copilot: null, gemini: null, opencode: null },
            tools: { java: 'openjdk 21.0.2 2024-01-16', node: 'v22.11.0' },
            env_keys: ['HTTPS_PROXY', 'JAVA_HOME'],
            env_file: '/home/e2e/.config/atlas-runner/env',
        }),
    );

    await page.goto('/runners', { waitUntil: 'load' });
    await page.getByRole('row', { name: new RegExp(NAME) }).getByRole('link', { name: NAME }).click();
    await expect(page).toHaveURL(new RegExp(`/runners/${runner.runnerId}$`));
    await expect(page.getByRole('heading', { level: 1, name: NAME })).toBeVisible();

    const tools = page.getByRole('table', { name: 'Toolchains' });
    await expect(tools.getByRole('row', { name: /^java/ })).toContainText('openjdk 21.0.2');
    await expect(tools.getByRole('row', { name: /^go\b/ })).toContainText('Not found');
    await expect(page.getByRole('table', { name: 'AI CLIs' }).getByRole('row', { name: /Claude/ })).toContainText('Logged in');
    await expect(page.getByText('HTTPS_PROXY', { exact: true })).toBeVisible();
    await expect(page.getByText('JAVA_HOME', { exact: true })).toBeVisible();
    await expect(page.getByText('Values stay on this machine. Atlas only sees the names.')).toBeVisible();

    // The machine gains Go; Re-check asks the runner to probe again.
    runner.capabilities = { ...runner.capabilities, tools: { ...runner.capabilities.tools, go: 'go version go1.23.4 linux/amd64' } };
    await page.getByRole('button', { name: 'Re-check' }).click();
    await expect(tools.getByRole('row', { name: /^go\b/ })).toContainText('go1.23.4', { timeout: 20_000 });
    await expect(page.getByRole('button', { name: 'Re-check' })).toBeEnabled();

    await page.getByRole('button', { name: 'Edit labels' }).click();
    await page.getByRole('textbox', { name: 'Labels' }).fill('gpu');
    await page.getByRole('button', { name: 'Save' }).click();
    await expect(page.getByRole('textbox', { name: 'Labels' })).toHaveCount(0);
    const me = (await (await request.get(`${API}/api/runners/${runner.runnerId}`)).json()) as { labels: string[] };
    expect(me.labels).toEqual(['gpu']);
});
