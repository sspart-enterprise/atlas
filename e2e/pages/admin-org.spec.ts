// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { test, expect } from '@playwright/test';
import { API } from '../helpers/api.js';
import { goto } from '../helpers/nav.js';
import { one, sql } from '../helpers/db.js';
import { retire, seedPerson, signedInAs } from '../helpers/team.js';

// Atlas Enterprise Admin → Org settings: the org name and the scheduling
// timezone, saved through PATCH /api/settings and audited as org.update. The
// spec puts the e2e org back afterwards (global-setup: 'E2E Org', UTC) so the
// login page and the scheduler other specs see are unchanged.

test.describe('Admin → Org settings', () => {
    test.afterEach(() => {
        sql(`UPDATE org_settings SET org_name = 'E2E Org', scheduling_timezone = 'UTC' WHERE id = 1`);
    });

    test('an org admin renames the org and moves the scheduling clock from the sidenav page', async ({ page, request }) => {
        const audited = Number(one(`SELECT count(*) FROM audit_log WHERE action = 'org.update'`));
        await goto(page, '/');
        // The Admin hub opens on Org settings.
        await page.getByTestId('nav-item-admin').click();
        await expect(page).toHaveURL(/\/admin\/org$/);
        await expect(page.getByRole('heading', { name: 'Org settings' })).toBeVisible();

        const name = page.getByLabel(/Organisation name/);
        await expect(name).toHaveValue('E2E Org');
        await expect(page.getByLabel(/Scheduling timezone/)).toHaveValue('UTC');
        await expect(page.getByRole('button', { name: 'Save' })).toBeDisabled();
        // SSO keeps its own page.
        await expect(page.getByLabel(/Issuer/)).toHaveCount(0);

        await name.fill('E2E Org Renamed');
        const tz = page.getByLabel(/Scheduling timezone/);
        await tz.fill('Europe/Lond');
        await page.getByRole('option', { name: 'Europe/London' }).click();
        await page.getByRole('button', { name: 'Save' }).click();
        await expect(page.getByText('Org settings saved.')).toBeVisible();
        await expect(page.getByRole('button', { name: 'Save' })).toBeDisabled();

        const org = await (await request.get(`${API}/api/settings`)).json();
        expect(org).toMatchObject({ org_name: 'E2E Org Renamed', scheduling_timezone: 'Europe/London' });
        expect(Number(one(`SELECT count(*) FROM audit_log WHERE action = 'org.update'`))).toBe(audited + 1);
        const detail = JSON.parse(one(`SELECT detail FROM audit_log WHERE action = 'org.update' ORDER BY created_at DESC LIMIT 1`));
        expect(detail).toEqual({
            org_name: { from: 'E2E Org', to: 'E2E Org Renamed' },
            scheduling_timezone: { from: 'UTC', to: 'Europe/London' },
        });

        // Survives a reload: the page reads the saved values back.
        await page.reload({ waitUntil: 'load' });
        await expect(page.getByLabel(/Organisation name/)).toHaveValue('E2E Org Renamed');
        await expect(page.getByLabel(/Scheduling timezone/)).toHaveValue('Europe/London');
    });

    test('the API refuses an unknown time zone (a schedule on it would never fire)', async ({ request }) => {
        // The picker offers only real zones, so drive the refusal through the API.
        const res = await request.patch(`${API}/api/settings`, { data: { scheduling_timezone: 'Mars/Olympus_Mons' } });
        expect(res.status()).toBe(400);
        expect(one(`SELECT scheduling_timezone FROM org_settings WHERE id = 1`)).toBe('UTC');
    });

    test('the phone menu lists it for an org admin', async ({ page }) => {
        await page.setViewportSize({ width: 390, height: 844 });
        await goto(page, '/');
        await page.getByRole('button', { name: 'Open navigation' }).click();
        await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Admin' }).click();
        await expect(page).toHaveURL(/\/admin\/org$/);
        await expect(page.getByLabel(/Organisation name/)).toBeVisible();
    });

    test('an org member gets Not found, no Admin entry, and a 403 from the API', async ({ browser }) => {
        const member = seedPerson('Orgmember');
        const ctx = await signedInAs(browser, member);
        try {
            const page = await ctx.newPage();
            await goto(page, '/admin/org');
            await expect(page.getByText(/not found/i).first()).toBeVisible();
            await expect(page.getByLabel(/Organisation name/)).toHaveCount(0);
            await expect(page.getByTestId('nav-item-admin')).toHaveCount(0);

            const res = await ctx.request.patch(`${API}/api/settings`, { data: { org_name: 'Hijacked' } });
            expect(res.status()).toBe(403);
            expect(one(`SELECT org_name FROM org_settings WHERE id = 1`)).toBe('E2E Org');
        } finally {
            await ctx.close();
            retire(member);
        }
    });
});
