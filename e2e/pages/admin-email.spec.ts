// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { test, expect } from '@playwright/test';
import { goto } from '../helpers/nav.js';

// Admin → Email: what the form refuses, and a test email to a mail server
// that is not there says why it failed. (flows/settings-notifications.spec.ts
// covers a test email that arrives.)

test('Admin → Email refuses a bad port, tests only saved settings, and explains a failed test', async ({ page }) => {
    await goto(page, '/admin/email', { allow: [/400 \(Bad Request\)/] });
    const save = page.getByRole('button', { name: 'Save' });
    const port = page.getByRole('spinbutton', { name: 'Port' });
    await page.getByLabel('SMTP host').fill('127.0.0.1');
    await port.fill('99999');
    await page.getByLabel('From address').fill('atlas@e2e.test');
    await expect(save).toBeDisabled();

    // Port 1 on loopback: nothing listens there.
    await port.fill('1');
    await page.getByLabel('Security').click();
    await page.getByRole('option', { name: /^None/ }).click();
    await save.click();
    await expect(page.getByText('Mail server saved')).toBeVisible();

    // An unsaved edit cannot be tested: the test sends with the saved settings.
    await port.fill('2');
    await expect(page.getByRole('button', { name: 'Send test email' })).toBeDisabled();
    await expect(page.getByText('Save first to test these settings.')).toBeVisible();
    await port.fill('1');

    await page.getByRole('button', { name: 'Send test email' }).click();
    await expect(page.getByText(/^Test failed: .*ECONNREFUSED/)).toBeVisible();
});
