// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { test, expect } from '@playwright/test';
import { goto } from '../helpers/nav.js';

// PromptPreviewDialog opens from "Preview prompt" inside RunNowDialog
// (Agent Detail → "Run now"). It calls POST /api/agents/:id/compile-prompt,
// which compiles only — nothing is queued. We never click the dialog's
// "Run now", and fail the test if a run is triggered anyway.

test.describe('PromptPreviewDialog', () => {
    test('Preview prompt compiles and shows the prompt without starting a run', async ({ page }) => {
        const runRequests: string[] = [];
        page.on('request', (r) => {
            if (r.method() === 'POST' && /\/api\/.*run/i.test(r.url()) && !/compile-prompt/.test(r.url())) {
                runRequests.push(r.url());
            }
        });

        await goto(page, '/agents/agent-po-writer');
        await page.getByRole('button', { name: 'Run now' }).first().click();
        const runDialog = page.getByRole('dialog', { name: /^Run / });
        await expect(runDialog).toBeVisible();

        const compiled = page.waitForResponse(
            (r) => r.url().includes('/api/agents/agent-po-writer/compile-prompt') && r.request().method() === 'POST',
        );
        await runDialog.getByRole('button', { name: 'Preview prompt' }).click();
        expect((await compiled).status()).toBe(200);

        const preview = page.getByRole('dialog', { name: 'Prompt preview' });
        await expect(preview).toBeVisible();
        await expect(preview.getByText('Nothing was queued or written')).toBeVisible();
        await expect(preview.getByText(/freedom run · no item/)).toBeVisible();

        await page.keyboard.press('Escape');
        await expect(preview).toBeHidden();
        await expect(runDialog).toBeVisible();
        await runDialog.getByRole('button', { name: 'Cancel' }).click();
        await expect(runDialog).toBeHidden();
        expect(runRequests).toEqual([]);
    });
});
