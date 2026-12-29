// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { test, expect, type Page } from '@playwright/test';
import { API } from '../helpers/api.js';
import { one } from '../helpers/db.js';
import { resetSso } from '../helpers/sso.js';

// Atlas Enterprise Admin → SSO: the OIDC provider form saves through
// PUT /api/admin/sso, keeps the secret write-only and writes sso.update.
// The e2e install has no SSO; the spec puts that back when it is done so
// the login page other specs see is unchanged.

// Both protocol forms stay mounted (Wave 7, 82a2acfc "toggle keeps input"; the other one hidden),
// so fields are found inside the OIDC form.
const oidc = (page: Page) => page.locator('form').filter({ has: page.getByLabel(/Issuer URL/) });

test.describe('Admin → SSO', () => {
    // Also the SAML columns and sso_protocol (Wave 7): saml-login.spec.ts switches the protocol.
    test.afterEach(() => resetSso());

    test('saves the provider from the sidenav page; the secret never comes back', async ({ page, request }) => {
        await page.goto('/', { waitUntil: 'load' });
        await page.getByTestId('nav-item-admin').click();
        await page.getByRole('tab', { name: 'SSO' }).click();
        await expect(page).toHaveURL(/\/admin\/sso$/);

        await oidc(page).getByLabel(/Issuer URL/).fill('https://idp.e2e.example');
        await oidc(page).getByLabel(/Client ID/).fill('atlas-e2e');
        await oidc(page).getByLabel(/Client secret/).fill('e2e-client-secret');
        await oidc(page).getByLabel(/Allowed domains/).fill('e2e.atlas, example.org');
        await oidc(page).getByLabel(/Admin group/).fill('atlas-admins');
        await oidc(page).getByRole('button', { name: 'Save' }).click();
        await expect(page.getByText('Single sign-on saved.')).toBeVisible();
        await expect(oidc(page).getByLabel(/Client secret/)).toHaveValue('');
        await expect(page.getByText(/A secret is saved/)).toBeVisible();

        const org = await (await request.get(`${API}/api/settings`)).json();
        expect(org).toMatchObject({
            oidc_issuer: 'https://idp.e2e.example',
            oidc_client_id: 'atlas-e2e',
            oidc_client_secret_set: true,
            oidc_allowed_domains: ['e2e.atlas', 'example.org'],
            oidc_admin_group: 'atlas-admins',
        });
        expect(JSON.stringify(org)).not.toContain('e2e-client-secret');
        expect(Number(one(`SELECT count(*) FROM audit_log WHERE action = 'sso.update'`))).toBeGreaterThan(0);
    });

    test('saves the groups claim and the extra scope', async ({ page }) => {
        await page.goto('/admin/sso', { waitUntil: 'load' });
        await oidc(page).getByLabel(/Issuer URL/).fill('https://idp.e2e.example');
        await oidc(page).getByLabel(/Client ID/).fill('atlas-e2e');
        await oidc(page).getByLabel(/Client secret/).fill('e2e-client-secret');
        await oidc(page).getByLabel(/Allowed domains/).fill('e2e.atlas');
        await oidc(page).getByLabel(/Admin group/).fill('atlas-admins');
        await oidc(page).getByLabel(/Groups claim/).fill('roles');
        await oidc(page).getByLabel(/Extra scope/).fill('');
        await oidc(page).getByRole('button', { name: 'Save' }).click();
        await expect(page.getByText('Single sign-on saved.')).toBeVisible();

        await page.reload({ waitUntil: 'load' });
        await expect(oidc(page).getByLabel(/Groups claim/)).toHaveValue('roles');
        await expect(oidc(page).getByLabel(/Extra scope/)).toHaveValue('');
    });
});
