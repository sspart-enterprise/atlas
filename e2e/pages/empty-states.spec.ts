// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { test, expect } from '@playwright/test';
import { goto } from '../helpers/nav.js';
import { retire, seedPerson, signedInAs, type Person } from '../helpers/team.js';

// Empty states (Wave 11 Task 14): a fresh member with no projects, runners or
// sessions sees each page's empty state, its title, and its one action.

let member: Person | undefined;
test.afterAll(() => {
    if (member) retire(member);
});

const PAGES: Array<{ path: string; title: string; action: { role: 'button' | 'link'; name: string } }> = [
    { path: '/tasks', title: 'No projects yet', action: { role: 'button', name: 'Projects' } },
    { path: '/runners', title: 'No runners yet', action: { role: 'button', name: 'Copy install commands' } },
    { path: '/terminal', title: 'No sessions yet', action: { role: 'button', name: 'New session' } },
    { path: '/terminal/standalone', title: 'No standalone terminals yet', action: { role: 'button', name: 'New terminal' } },
    { path: '/notifications?tab=in-app', title: 'Nothing here', action: { role: 'link', name: 'Notification settings' } },
];

test('a fresh member sees each empty state with its action', async ({ browser }) => {
    member = seedPerson('Newcomer');
    const ctx = await signedInAs(browser, member);
    try {
        const page = await ctx.newPage();
        for (const p of PAGES) {
            await goto(page, p.path);
            const title = page.getByText(p.title, { exact: true });
            await expect(title, p.path).toBeVisible();
            await expect(page.getByRole(p.action.role, { name: p.action.name, exact: true }), p.path).toBeVisible();
        }
        // Tasks: a member is sent to Projects, not offered New project.
        await goto(page, '/tasks');
        await page.getByRole('button', { name: 'Projects', exact: true }).click();
        await expect(page).toHaveURL(/\/projects$/);
        // In-app notifications: the action goes to the notification settings.
        await goto(page, '/notifications?tab=in-app');
        await page.getByRole('link', { name: 'Notification settings' }).click();
        await expect(page).toHaveURL(/\/settings\?tab=notifications$/);
    } finally {
        await ctx.close();
    }
});
