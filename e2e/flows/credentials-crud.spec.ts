// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, expect, type Page } from '@playwright/test';
import { goto } from '../helpers/nav.js';
import { API, apiGet } from '../helpers/api.js';
import { retire, seedPerson, signedInAs } from '../helpers/team.js';

// Git credentials: a PAT's full life — add (with commit identity), edit
// twice, replace + reveal the token, delete — plus the mobile Add FAB.

type Cred = { id: string; label: string; host: string; username: string; scope: string; human_name: string | null; human_email: string | null; token_fingerprint: string | null };
const creds = (request: import('@playwright/test').APIRequestContext) => apiGet<Cred[]>(request, '/api/credentials');

test.afterAll(async ({ request }) => {
    for (const c of await creds(request)) if (c.label.startsWith('e2e-pat')) await request.delete(`${API}/api/credentials/${c.id}`);
});

async function openRowMenu(page: Page, label: string) {
    const row = page.getByText(label, { exact: true }).locator('xpath=ancestor::*[.//button[@aria-label="Credential actions"]][1]');
    await row.getByRole('button', { name: 'Credential actions' }).click();
}

test('PAT: add, edit twice, replace and reveal the token, delete', async ({ page, request }) => {
    await goto(page, '/admin/credentials');
    await page.getByRole('button', { name: /Add credential/ }).first().click();
    await page.getByRole('button', { name: 'Continue' }).click();
    const d = page.getByRole('dialog');
    await d.getByLabel(/^Label/).fill('e2e-pat');
    await d.getByLabel(/^Token/).fill('ghp_e2eFAKEtoken0000000001');
    await d.getByLabel(/Your name/i).fill('E2E Person');
    await d.getByLabel(/Your email/i).fill('e2e@example.com');
    await d.getByRole('button', { name: 'Save credential' }).click();
    await expect(page.getByText('Credential saved')).toBeVisible();
    await page.keyboard.press('Escape');
    const added = (await creds(request)).find((c) => c.label === 'e2e-pat');
    expect(added).toMatchObject({ human_name: 'E2E Person', human_email: 'e2e@example.com' });

    for (const [from, to] of [['e2e-pat', 'e2e-pat-2'], ['e2e-pat-2', 'e2e-pat-3']] as const) {
        await openRowMenu(page, from);
        await page.getByRole('menuitem', { name: 'Edit' }).click();
        await page.getByRole('dialog').getByLabel(/^Label/).fill(to);
        await page.getByRole('dialog').getByLabel(/Repo scope/i).fill(`acme/${to}`);
        await page.getByRole('dialog').getByRole('button', { name: 'Save changes' }).click();
        await expect(page.getByText('Credential saved')).toBeVisible();
        await page.keyboard.press('Escape');
        await expect.poll(async () => (await creds(request)).find((c) => c.label === to)?.scope).toBe(`acme/${to}`);
    }

    await openRowMenu(page, 'e2e-pat-3');
    await page.getByRole('menuitem', { name: 'Edit' }).click();
    await page.getByRole('dialog').getByLabel(/^Token/).fill('ghp_e2eFAKEtoken0000000002');
    await page.getByRole('dialog').getByRole('button', { name: 'Save changes' }).click();
    await expect(page.getByText('Credential saved')).toBeVisible();
    await page.keyboard.press('Escape');
    await openRowMenu(page, 'e2e-pat-3');
    await page.getByRole('menuitem', { name: 'Edit' }).click();
    await page.getByRole('dialog').getByRole('button', { name: /reveal|show/i }).first().click();
    await expect(page.getByRole('dialog').getByLabel(/^Token/)).toHaveValue('ghp_e2eFAKEtoken0000000002');
    await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);

    await openRowMenu(page, 'e2e-pat-3');
    await page.getByRole('menuitem', { name: /Delete credential/ }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Delete' }).click();
    await expect(page.getByText('Credential "e2e-pat-3" deleted')).toBeVisible();
    expect((await creds(request)).some((c) => c.label === 'e2e-pat-3')).toBe(false);
});

test('Add credential is a floating button on phones @mobile', async ({ page }) => {
    await goto(page, '/admin/credentials');
    const fab = page.getByTestId('page-fab').getByRole('button');
    await expect(fab).toBeVisible();
    await expect(fab).toHaveAccessibleName('Add credential');
    await fab.click();
    await expect(page.getByRole('dialog')).toBeVisible();
});

test('PAT form validation and the edit Cancel button', async ({ page, request }) => {
    await goto(page, '/admin/credentials');
    await page.getByRole('button', { name: /Add credential/ }).first().click();
    await page.getByRole('button', { name: 'Continue' }).click();
    const d = page.getByRole('dialog');
    await d.getByRole('button', { name: 'Save credential' }).click();
    await expect(d.getByText('Label is required.')).toBeVisible();
    await d.getByLabel(/^Label/).fill('e2e-pat-v');
    await d.getByLabel(/^Token/).fill('short');
    await d.getByRole('button', { name: 'Save credential' }).click();
    await expect(d.getByText(/valid Personal Access Token/)).toBeVisible();
    await d.getByLabel(/^Token/).fill('ghp_e2eFAKEtoken0000000004');
    await d.getByRole('button', { name: 'Save credential' }).click();
    await expect(page.getByText('Credential saved')).toBeVisible();
    await page.keyboard.press('Escape');

    await openRowMenu(page, 'e2e-pat-v');
    await page.getByRole('menuitem', { name: 'Edit' }).click();
    await page.getByRole('dialog').getByLabel(/^Label/).fill('should-not-save');
    await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    expect((await creds(request)).some((c) => c.label === 'should-not-save')).toBe(false);
});

test('GitHub App: a wrong file set and a corrupt key are refused before anything is saved', async ({ page, request }) => {
    const dir = mkdtempSync(join(tmpdir(), 'e2e-bot-'));
    writeFileSync(join(dir, 'app-config.json'), JSON.stringify({ id: 1, slug: 'e2e-bad' }));
    writeFileSync(join(dir, 'bad.pem'), '-----BEGIN RSA PRIVATE KEY-----\nnot-a-key\n-----END RSA PRIVATE KEY-----\n');
    await goto(page, '/admin/credentials', { allow: [/400 \(Bad Request\)/] });
    await page.getByRole('button', { name: /Add credential/ }).first().click();
    await page.getByRole('radio', { name: /GitHub App/i }).click();
    await page.getByRole('button', { name: 'Continue' }).click();
    const d = page.getByRole('dialog');
    await d.getByLabel(/^Label/).fill('e2e-app');
    await d.getByLabel(/Installation owner/i).fill('acme');
    // The files are read in the browser; one alone is refused there.
    await d.getByLabel('App files').setInputFiles([join(dir, 'bad.pem')]);
    await expect(d.getByText('Choose exactly two files: app-config.json and the .pem private key.')).toBeVisible();
    await d.getByLabel('App files').setInputFiles([join(dir, 'app-config.json'), join(dir, 'bad.pem')]);
    await d.getByRole('button', { name: 'Verify & save' }).click();
    await expect(page.getByText(/not a valid private key/)).toBeVisible();
    expect((await creds(request)).some((c) => c.label === 'e2e-app')).toBe(false);
    rmSync(dir, { recursive: true, force: true });
});

test('credentials are cards on phones: label and actions reachable without sideways scroll @mobile', async ({ page, request }) => {
    await request.post(`${API}/api/credentials`, { data: { label: 'e2e-pat-card', kind: 'pat', token: 'ghp_e2eFAKEtoken0000000006' } });
    await goto(page, '/admin/credentials');
    const menu = page.getByRole('button', { name: 'Credential actions' }).first();
    const box = await menu.boundingBox();
    expect(box!.x + box!.width).toBeLessThanOrEqual(page.viewportSize()!.width);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
});

test('adds a GitLab access token and a generic credential; the table names each provider; neither can be revealed by a member', async ({ page, request, browser }) => {
    const add = async (host: 'GitLab' | 'Generic git', label: string, token: string, username?: string) => {
        await page.getByRole('button', { name: /Add credential/ }).first().click();
        await page.getByRole('button', { name: 'Continue' }).click();
        const d = page.getByRole('dialog');
        await d.getByRole('combobox', { name: 'Host' }).click();
        await page.getByRole('option', { name: host }).click();
        await d.getByLabel(/^Label/).fill(label);
        if (username) await d.getByLabel(/^Username/).fill(username);
        await d.getByLabel(/^Token/).fill(token);
        await d.getByRole('button', { name: 'Save credential' }).click();
        await expect(page.getByText(`as ${host} · ${label}.`)).toBeVisible();
        await page.keyboard.press('Escape');
    };
    await goto(page, '/admin/credentials');
    await add('GitLab', 'e2e-pat-gl', 'glpat-e2eFAKEtoken000001');
    await add('Generic git', 'e2e-pat-generic', 'e2eFAKEpassword0001', 'ci-bot');

    const all = await creds(request);
    const gl = all.find((c) => c.label === 'e2e-pat-gl')!;
    const generic = all.find((c) => c.label === 'e2e-pat-generic')!;
    expect(gl).toMatchObject({ host: 'gitlab', username: 'oauth2' });
    expect(gl.token_fingerprint).toMatch(/^glpat_•+0001$/);
    expect(generic).toMatchObject({ host: 'generic', username: 'ci-bot' });
    for (const [label, provider] of [['e2e-pat-gl', 'GitLab'], ['e2e-pat-generic', 'Generic git']] as const) {
        const row = page.getByText(label, { exact: true }).locator('xpath=ancestor::*[.//button[@aria-label="Credential actions"]][1]');
        await expect(row.getByText(provider, { exact: true })).toBeVisible();
    }

    const member = seedPerson('CredPeek');
    const ctx = await signedInAs(browser, member);
    try {
        for (const c of [gl, generic]) {
            const res = await ctx.request.get(`${API}/api/credentials/${c.id}/token`);
            expect(res.status()).toBe(403);
            expect(await res.text()).not.toContain('e2eFAKE');
        }
    } finally {
        await ctx.close();
        retire(member);
    }
});
