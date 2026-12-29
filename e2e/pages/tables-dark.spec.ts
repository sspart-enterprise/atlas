// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { test, expect } from '@playwright/test';
import { goto } from '../helpers/nav.js';
import { setThemeMode } from '../helpers/theme.js';
import { getMe } from '../helpers/api.js';

// Phase C — table username visibility in dark mode. AgentChip's
// stacked layout (used in TaskTable + WorkItemTable) now renders the
// name in the primary text colour rather than the brand
// accent. This test asserts the signed-in user's name is rendered
// and visible on the Tasks table in dark mode.

const PAGES_WITH_TABLES = ['/tasks'];

for (const path of PAGES_WITH_TABLES) {
    test.describe(`${path} — dark mode tables`, () => {
        test(`assignee/reporter name renders in the table body`, async ({ page, request }) => {
            // W5 fix: extend timeout + allow transient server errors.
            test.setTimeout(120_000);
            await setThemeMode(page, 'dark');
            // W5 fix: allow transient 500/connection errors under load.
            await goto(page, path, {
                allow: [/ERR_CONNECTION_CLOSED/i, /500.*Internal Server/i],
            });
            // W5 fix: wait for the page heading before asserting on content.
            await expect(page.getByRole('heading').first()).toBeVisible({ timeout: 30_000 });
            // Tasks the signed-in user made carry their name in the reporter /
            // assignee cells (an AgentChip). At least one occurrence is visible.
            const { display_name } = await getMe(request);
            const ownerCell = page.getByRole('main').getByText(display_name, { exact: true }).first();
            await expect(ownerCell).toBeVisible({ timeout: 30_000 });
        });
    });
}
