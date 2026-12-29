// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { randomBytes } from 'node:crypto';
import { test, expect } from '@playwright/test';
import { API, apiPost } from '../helpers/api.js';
import { goto } from '../helpers/nav.js';
import { retire, seedPerson, signedInAs } from '../helpers/team.js';

// ADR 0058: a member sees their own work only; an org admin sees everyone's,
// each Task named by its owner. The member is seeded with a session
// (helpers/team.ts says why), on the seeded project (a Task needs a repo).

const PROJECT_ID = 'e2e-terminal-project';

test.describe('Work scope', () => {
    test('a member sees only their Task and gets 404 for the admin’s; the admin sees both, named by owner', async ({ page, browser, request }) => {
        const suffix = randomBytes(2).toString('hex');
        const member = seedPerson(`Wes${suffix}`);
        try {
            await apiPost(request, `/api/projects/${PROJECT_ID}/members`, { user_id: member.id, role: 'member' });
            const mine = await apiPost<{ id: string }>(request, '/api/tasks', { project_id: PROJECT_ID, title: `Admin task ${suffix}` });

            const ctx = await signedInAs(browser, member);
            const memberPage = await ctx.newPage();
            const res = await ctx.request.post(`${API}/api/tasks`, { data: { project_id: PROJECT_ID, title: `Member task ${suffix}` } });
            expect(res.status(), await res.text()).toBeLessThan(300);
            const theirs = ((await res.json()) as { id: string }).id;

            await goto(memberPage, '/tasks');
            await expect(memberPage.getByText(`Member task ${suffix}`)).toBeVisible();
            await expect(memberPage.getByText(`Admin task ${suffix}`)).toHaveCount(0);
            expect((await ctx.request.get(`${API}/api/tasks/${mine.id}`)).status()).toBe(404);
            // Plain goto: the helper fails on the 404 this check expects.
            await memberPage.goto(`/tasks/${mine.id}`);
            await expect(memberPage.getByText('Task not found')).toBeVisible();
            await ctx.close();

            await goto(page, '/tasks');
            await expect(page.getByText(`Admin task ${suffix}`)).toBeVisible();
            const row = page.getByRole('row').filter({ hasText: new RegExp(`${theirs}(?!\\d)`) });
            await expect(row).toContainText(`Wes${suffix}`);
        } finally {
            retire(member);
        }
    });
});
