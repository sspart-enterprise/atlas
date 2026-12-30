// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { test, expect } from '@playwright/test';
import { API } from '../helpers/api.js';
import { RUNNER_PROTOCOL_VERSION } from '../../packages/shared/src/runner-protocol/index.js';
import { rowMenu } from '../helpers/nav.js';

// Atlas Enterprise P3 (My runners): register a runner by device
// code the way `atlas-runner configure` does, approve it in the browser, see
// it come online when its socket says hello, then revoke it.

test.describe('My runners', () => {
    test('device-code registration, online status and revoke', async ({ page, request }) => {
        await page.goto('/', { waitUntil: 'load' });
        await page.getByTestId('nav-item-runners').click();
        await expect(page).toHaveURL(/\/runners$/);
        await expect(page.getByText('Add runner')).toBeVisible();
        await expect(page.getByText(/atlas-runner configure --url/)).toBeVisible();

        // The CLI: no cookie, no Origin.
        const name = `e2e-laptop-${Date.now().toString(36)}`;
        const code = await (await request.post(`${API}/api/runners/device-code`, { data: { name, hostname: 'e2e-box', os: 'linux' }, headers: { cookie: '' } })).json();
        await page.goto(new URL(code.verification_url).pathname + new URL(code.verification_url).search);
        await expect(page.getByText(`“${name}”`)).toBeVisible();
        await page.getByRole('button', { name: 'Connect' }).click();
        await expect(page).toHaveURL(/\/runners$/);
        const row = page.getByRole('row', { name: new RegExp(name) });
        await expect(row.getByText('Offline')).toBeVisible();

        const answer = await (await request.post(`${API}/api/runners/device-code/token`, { data: { device_code: code.device_code }, headers: { cookie: '' } })).json();
        expect(answer.status).toBe('approved');

        // The runner connects: one socket, hello → welcome.
        const ws = new WebSocket(`${API.replace('http', 'ws')}/api/runners/connect`, { headers: { Authorization: `Bearer ${answer.token}` } } as unknown as string[]);
        const welcome = new Promise<string>((resolve) => {
            ws.onmessage = (ev) => resolve(String(ev.data));
        });
        ws.onopen = () =>
            ws.send(
                JSON.stringify({
                    type: 'hello',
                    version: '0.2.0',
                    protocol: RUNNER_PROTOCOL_VERSION,
                    instance: 'e2e',
                    os: 'linux',
                    hostname: 'e2e-box',
                    workspace_path: '/tmp/e2e-runner',
                    capabilities: { claude: true, copilot: false, ollama: true, codex: false, gemini: false, gh: true, glab: false, git: true, versions: {}, logged_in: { gh: true, glab: null, claude: null, codex: null, copilot: null, gemini: null }, simulated: false, arch: 'x64', tools: {}, env_keys: [], env_file: '', probed_at: '', git_identities: [] },
                    live_jobs: [],
                    live_sessions: [],
                }),
            );
        expect(JSON.parse(await welcome)).toMatchObject({ type: 'welcome', name });
        await page.reload();
        await expect(row.getByText('Online')).toBeVisible();
        await expect(row.getByText('claude')).toBeVisible();

        await rowMenu(row, 'Revoke');
        await page.getByRole('dialog').getByRole('button', { name: 'Revoke runner' }).click();
        await expect(row.getByText('Revoked')).toBeVisible();
        ws.close();
    });

    test('an org admin connects a shared runner with a label', async ({ page, request }) => {
        // A headless machine prints this code in its log (decision 9); the admin approves it from any browser.
        const code = await (await request.post(`${API}/api/runners/device-code`, { data: { name: 'build-01', hostname: 'ci-host' }, headers: { cookie: '' } })).json();
        const url = new URL(code.verification_url);
        await page.goto(url.pathname + url.search);
        await expect(page.getByText('“build-01”')).toBeVisible();
        await page.getByRole('checkbox', { name: /Shared runner/ }).check();
        await page.getByRole('textbox', { name: 'Labels' }).fill('linux');
        await page.getByRole('button', { name: 'Connect' }).click();
        await expect(page).toHaveURL(/\/admin\/runners$/);
        const row = page.getByRole('row', { name: /build-01/ });
        await expect(row.getByText('Shared')).toBeVisible();
        await expect(row.getByText('linux')).toBeVisible();
    });
});
