// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { readFileSync } from 'node:fs';
import { test, expect, type Page } from '@playwright/test';
import { one } from '../helpers/db.js';

// Admin → Audit log (Wave 8): a From/To day range and the Download menu (CSV
// and NDJSON, the table's filters applied). Each export writes an
// audit.export row.

async function download(page: Page, item: 'CSV' | 'JSON (NDJSON)') {
    await page.getByRole('button', { name: 'Download' }).click();
    const done = page.waitForEvent('download');
    await page.getByRole('menuitem', { name: item }).click();
    const d = await done;
    return { name: d.suggestedFilename(), text: readFileSync(await d.path(), 'utf8') };
}

test('From/To today, then Download CSV and JSON; each export is audited', async ({ page }) => {
    await page.goto('/admin/audit', { waitUntil: 'load' });
    // The browser's own today: the range is local days.
    const today = await page.evaluate(() => new Date().toLocaleDateString('en-CA'));
    await page.getByLabel('From').fill(today);
    await page.getByLabel('To').fill(today);
    const table = page.getByRole('table', { name: 'Audit log' });
    await expect(table.getByRole('row').nth(1)).toBeVisible();
    const before = Number(one(`SELECT count(*) FROM audit_log WHERE action = 'audit.export'`));

    const csv = await download(page, 'CSV');
    expect(csv.name).toMatch(/^atlas-audit-\d{4}-\d{2}-\d{2}\.csv$/);
    const rows = csv.text.trim().split('\r\n');
    expect(rows[0]).toBe('created_at,user_id,user_email,action,target_type,target_id,detail,ip');
    expect(rows.length).toBeGreaterThan(1);

    const json = await download(page, 'JSON (NDJSON)');
    expect(json.name).toMatch(/^atlas-audit-\d{4}-\d{2}-\d{2}\.ndjson$/);
    const lines = json.text.trim().split('\n');
    expect(lines.length).toBeGreaterThan(0);
    for (const line of lines) expect(JSON.parse(line)).toHaveProperty('user_email');

    expect(Number(one(`SELECT count(*) FROM audit_log WHERE action = 'audit.export'`))).toBe(before + 2);
    await page.reload({ waitUntil: 'load' });
    await expect(table.getByRole('cell', { name: 'audit.export' }).first()).toBeVisible();
});

test('To before From is refused before any request', async ({ page }) => {
    await page.goto('/admin/audit', { waitUntil: 'load' });
    await page.getByLabel('From').fill('2026-03-02');
    await page.getByLabel('To').fill('2026-03-01');
    await expect(page.getByText('To is before From')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Download' })).toBeDisabled();
});
