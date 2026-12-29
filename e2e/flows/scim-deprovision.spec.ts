// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { randomBytes } from 'node:crypto';
import { test, expect, request as playwrightRequest, type APIRequestContext } from '@playwright/test';
import { API, E2E_ORIGIN_URL } from '../helpers/api.js';
import { one, sql } from '../helpers/db.js';
import { startFakeSamlIdp, type FakeSamlIdp } from '../helpers/fake-saml-idp.js';
import { scimClient } from '../helpers/scim-client.js';
import { resetSso, ssoPerson } from '../helpers/sso.js';

// SCIM deprovisioning end to end (Wave 7, ADR 0044). The admin makes a SCIM
// token on Admin → SSO; an Entra-shaped client creates Linus and pushes a
// group, Linus signs in through the fake SAML IdP, and Entra's deactivate
// ("False") signs him out at once, revokes his runner and is audited via scim.
// Then Okta's no-path replace does the same for Margaret.
// Both people exist beforehand
// with no password (ssoPerson), as an earlier SSO sign-in leaves them: Entra's
// create adopts Linus by email (M5) and Okta's lookup finds Margaret by email.

const LINUS = 'linus@e2e.atlas';
const LINUS_UPN = 'linus@e2etenant.onmicrosoft.com';
const MARGARET = 'margaret@e2e.atlas';
const GROUP_OID = '0f5c2a1e-7b3d-4c9e-9a10-objectid';

let idp: FakeSamlIdp;
let scim: APIRequestContext;
let secret = '';
let linusId = '';
let margaretId = '';

test.describe.configure({ mode: 'serial' });

test.beforeAll(async ({ request }) => {
    resetSso();
    linusId = ssoPerson(LINUS, 'Linus');
    margaretId = ssoPerson(MARGARET, 'Margaret');
    idp = await startFakeSamlIdp({ nameId: 'linus-1', email: LINUS, name: 'Linus Torvalds', groups: [GROUP_OID] });
    const saml = await request.put(`${API}/api/admin/sso`, {
        data: { protocol: 'saml', idp_metadata_xml: idp.metadataXml, allowed_domains: ['e2e.atlas'], admin_group: 'atlas-admins' },
    });
    expect(saml.status(), await saml.text()).toBe(200);
    // No session cookie: the SCIM token is the only principal.
    scim = await playwrightRequest.newContext({ storageState: { cookies: [], origins: [] } });
});

test.afterAll(async ({ request }) => {
    await idp?.close();
    await scim?.dispose();
    for (const [id] of sql(`SELECT id FROM scim_tokens WHERE label = 'Entra' AND revoked_at IS NULL`)) await request.delete(`${API}/api/admin/scim-tokens/${id}`);
    resetSso();
    for (const [id] of sql(`SELECT id FROM teams WHERE name = 'Platform Eng'`)) await request.delete(`${API}/api/admin/teams/${id}`);
    // audit_log keeps its rows, so the people are retired rather than deleted; their emails are freed for a re-run.
    for (const id of [linusId, margaretId].filter(Boolean)) {
        sql(`UPDATE users SET status = 'deactivated', email = id || '@retired.e2e', saml_subject = NULL, scim_user_name = NULL, scim_external_id = NULL WHERE id = '${id}'`);
    }
});

test('the admin creates a SCIM token on Admin → SSO and sees the secret once', async ({ page }) => {
    await page.goto('/admin/sso', { waitUntil: 'load' });
    await page.getByRole('button', { name: 'New token' }).click();
    const dialog = page.getByRole('dialog', { name: 'New SCIM token' });
    await dialog.getByLabel('Label').fill('Entra');
    await dialog.getByRole('button', { name: 'Create' }).click();
    const token = dialog.getByRole('textbox', { name: 'Token' });
    await expect(token).toHaveValue(/^atsc_[A-Za-z0-9_-]{43}$/);
    secret = await token.inputValue();
    await dialog.getByRole('button', { name: 'Done' }).click();
    const row = page.getByRole('table', { name: 'SCIM tokens' }).getByRole('row', { name: /Entra/ });
    await expect(row).toContainText('Never');
});

test('Entra: create, push a group, sign in by SAML, deactivate → signed out and runner revoked', async ({ browser, page }) => {
    const entra = scimClient(scim, secret, 'entra');
    expect(await entra.findUser(LINUS_UPN)).toHaveLength(0);
    const id = await entra.createUser(LINUS, 'Linus', 'Torvalds', LINUS_UPN);
    expect(id).toBe(linusId);
    expect(await entra.findUser(LINUS_UPN)).toHaveLength(1);
    await entra.pushGroup('Platform Eng', [id], GROUP_OID);
    await page.goto('/admin/teams', { waitUntil: 'load' });
    await expect(page.getByText(`Synced from IdP group ${GROUP_OID}`)).toBeVisible();

    const ctx = await browser.newContext({ storageState: { cookies: [], origins: [] } });
    try {
        const linus = await ctx.newPage();
        await linus.goto('/login', { waitUntil: 'load' });
        await linus.getByRole('link', { name: 'Sign in with SSO' }).click();
        await linus.waitForURL(`${E2E_ORIGIN_URL}/`, { timeout: 30_000 });
        await expect(linus.getByTestId('nav-item-dashboard')).toBeVisible();
        const runnerId = `e2e-scim-runner-${randomBytes(4).toString('hex')}`;
        sql(`INSERT INTO runners (id, user_id, name, token_hash) VALUES ('${runnerId}', '${id}', 'linus-laptop', '${randomBytes(32).toString('hex')}')`);

        await entra.deactivate(id);
        await linus.reload();
        await linus.waitForURL(/\/login/, { timeout: 15_000 });
        expect(one(`SELECT revoked_at IS NOT NULL FROM runners WHERE id = '${runnerId}'`)).toBe('t');
    } finally {
        await ctx.close();
    }

    await page.goto('/admin/users', { waitUntil: 'load' });
    await expect(page.getByRole('row', { name: new RegExp(LINUS) })).toContainText('Deactivated');
    expect(
        one(`SELECT count(*) FROM audit_log WHERE action = 'user.update' AND target_id = '${id}' AND user_id IS NULL AND detail->>'via' = 'scim' AND detail->'status'->>'to' = 'deactivated'`),
    ).toBe('1');
});

test("Okta: the lookup finds the person by email and its no-path replace deactivates them", async ({ page }) => {
    const okta = scimClient(scim, secret, 'okta');
    const found = await okta.findUser(MARGARET);
    expect(found.map((u) => u.id)).toEqual([margaretId]);
    await okta.deactivate(margaretId);

    await page.goto('/admin/users', { waitUntil: 'load' });
    await expect(page.getByRole('row', { name: new RegExp(MARGARET) })).toContainText('Deactivated');
    expect(
        one(`SELECT count(*) FROM audit_log WHERE action = 'user.update' AND target_id = '${margaretId}' AND user_id IS NULL AND detail->>'via' = 'scim'`),
    ).toBe('1');
});
