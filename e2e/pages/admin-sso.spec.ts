import { test, expect } from '@playwright/test';
import { API } from '../helpers/api.js';
import { one, sql } from '../helpers/db.js';

// Atlas Enterprise Admin → SSO: the OIDC provider form saves through
// PUT /api/admin/sso, keeps the secret write-only and writes sso.update.
// The e2e install has no SSO; the spec puts that back when it is done so
// the login page other specs see is unchanged.

test.describe('Admin → SSO', () => {
    test.afterEach(() => {
        sql(
            `UPDATE org_settings SET oidc_issuer = NULL, oidc_client_id = NULL, oidc_client_secret_enc = NULL, oidc_allowed_domains = '{}', oidc_admin_group = NULL, oidc_groups_scope = DEFAULT, oidc_groups_claim = DEFAULT WHERE id = 1`
        );
    });

    test('saves the provider from the sidenav page; the secret never comes back', async ({ page, request }) => {
        await page.goto('/', { waitUntil: 'load' });
        await page.getByTestId('nav-item-admin').click();
        await page.getByRole('tab', { name: 'SSO' }).click();
        await expect(page).toHaveURL(/\/admin\/sso$/);

        await page.getByLabel(/Issuer URL/).fill('https://idp.e2e.example');
        await page.getByLabel(/Client ID/).fill('atlas-e2e');
        await page.getByLabel(/Client secret/).fill('e2e-client-secret');
        await page.getByLabel(/Allowed domains/).fill('e2e.atlas, example.org');
        await page.getByLabel(/Admin group/).fill('atlas-admins');
        await page.getByRole('button', { name: 'Save' }).click();
        await expect(page.getByText('Single sign-on saved.')).toBeVisible();
        await expect(page.getByLabel(/Client secret/)).toHaveValue('');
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
        await page.getByLabel(/Issuer URL/).fill('https://idp.e2e.example');
        await page.getByLabel(/Client ID/).fill('atlas-e2e');
        await page.getByLabel(/Client secret/).fill('e2e-client-secret');
        await page.getByLabel(/Allowed domains/).fill('e2e.atlas');
        await page.getByLabel(/Admin group/).fill('atlas-admins');
        await page.getByLabel(/Groups claim/).fill('roles');
        await page.getByLabel(/Extra scope/).fill('');
        await page.getByRole('button', { name: 'Save' }).click();
        await expect(page.getByText('Single sign-on saved.')).toBeVisible();

        await page.reload({ waitUntil: 'load' });
        await expect(page.getByLabel(/Groups claim/)).toHaveValue('roles');
        await expect(page.getByLabel(/Extra scope/)).toHaveValue('');
    });
});
