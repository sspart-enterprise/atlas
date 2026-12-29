// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { test, expect } from '@playwright/test';
import { API, E2E_ORIGIN_URL, apiPost } from '../helpers/api.js';
import { one, sql } from '../helpers/db.js';
import { startFakeSamlIdp, type FakeSamlIdp } from '../helpers/fake-saml-idp.js';
import { resetSso, ssoPerson } from '../helpers/sso.js';

// SAML 2.0 sign-in end to end (Wave 7, ADR 0043): the admin configures SAML
// on Admin → SSO from the fake IdP's metadata (6097); a signed-out browser
// follows Sign in with SSO through the IdP's signed response to the ACS and
// lands on / signed in, in the team mapped to its IdP group.
// Grace exists beforehand with no password (ssoPerson), so SAML links her by
// email rather than creating her.

const EMAIL = 'grace@e2e.atlas';
let idp: FakeSamlIdp;
let teamId = '';
let graceId = '';

test.describe.configure({ mode: 'serial' });

test.beforeAll(async ({ request }) => {
    resetSso();
    graceId = ssoPerson(EMAIL, 'Grace');
    teamId = (await apiPost<{ id: string }>(request, '/api/admin/teams', { name: 'Platform', idp_group: 'engineering' })).id;
    idp = await startFakeSamlIdp({ nameId: 'grace-1', email: EMAIL, name: 'Grace Hopper', groups: ['engineering'] });
});

test.afterAll(async ({ request }) => {
    await idp?.close();
    resetSso();
    if (teamId) await request.delete(`${API}/api/admin/teams/${teamId}`);
    // audit_log keeps its rows, so Grace is retired rather than deleted; her email is freed for a re-run.
    if (graceId) sql(`DELETE FROM sessions WHERE user_id = '${graceId}'; UPDATE users SET status = 'deactivated', email = id || '@retired.e2e', saml_subject = NULL WHERE id = '${graceId}'`);
});

test('the admin switches Admin → SSO to SAML 2.0 from the IdP metadata', async ({ page }) => {
    await page.goto('/admin/sso', { waitUntil: 'load' });
    await page.getByRole('group', { name: 'Protocol' }).getByRole('button', { name: 'SAML 2.0' }).click();
    await expect(page.getByRole('textbox', { name: 'ACS URL' })).toHaveValue(`${E2E_ORIGIN_URL}/api/auth/saml/acs`);
    const form = page.locator('form').filter({ has: page.getByLabel('Identity provider metadata') });
    await form.getByLabel('Identity provider metadata').fill(idp.metadataXml);
    await form.getByLabel(/Allowed domains/).fill('e2e.atlas');
    await form.getByLabel(/Admin group/).fill('atlas-admins');
    await form.getByRole('button', { name: 'Save' }).click();
    await expect(page.getByText('Single sign-on saved.')).toBeVisible();
    await expect(page.getByTestId('saml-cert')).toHaveCount(1);
    expect(one(`SELECT sso_protocol FROM org_settings WHERE id = 1`)).toBe('saml');
});

test('Sign in with SSO goes through the IdP and lands on / in the mapped team', async ({ browser }) => {
    const ctx = await browser.newContext({ storageState: { cookies: [], origins: [] } });
    try {
        const page = await ctx.newPage();
        await page.goto('/login', { waitUntil: 'load' });
        const sso = page.getByRole('link', { name: 'Sign in with SSO' });
        await expect(sso).toHaveAttribute('href', '/api/auth/saml/start');
        await sso.click();
        await page.waitForURL(`${E2E_ORIGIN_URL}/`, { timeout: 30_000 });
        await expect(page.getByTestId('nav-item-dashboard')).toBeVisible();

        // From the page: the session cookie is Secure, which ctx.request does not send over http.
        const me = await page.evaluate(async () => {
            const r = await fetch('/api/auth/me');
            return { status: r.status, email: ((await r.json()) as { email?: string }).email };
        });
        expect(me).toEqual({ status: 200, email: EMAIL });
    } finally {
        await ctx.close();
    }

    expect(one(`SELECT saml_subject FROM users WHERE id = '${graceId}'`)).toBe(`${idp.metadataXml.match(/entityID="([^"]+)"/)?.[1]} grace-1`);
    expect(
        one(`SELECT t.name FROM team_members m JOIN teams t ON t.id = m.team_id JOIN users u ON u.id = m.user_id WHERE u.email = '${EMAIL}'`),
    ).toBe('Platform');
    expect(one(`SELECT count(*) FROM audit_log WHERE action = 'auth.login' AND user_id = '${graceId}' AND detail->>'method' = 'saml'`)).toBe('1');
});
