// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { randomBytes } from 'node:crypto';
import { test, expect } from '@playwright/test';
import { apiPost } from '../helpers/api.js';
import { one } from '../helpers/db.js';
import { retire, seedPerson } from '../helpers/team.js';

// Atlas Enterprise: a project admin reassigns a Task's owner from the
// Task owner people picker. The picker offers members, never viewers. The
// colleagues are seeded with a session (helpers/team.ts says why).

test.describe('Task owner picker', () => {
    test('the admin hands a Task to a project member; viewers are not offered', async ({ page, request }) => {
        const projectId = 'e2e-terminal-project';
        const suffix = randomBytes(2).toString('hex');
        const member = seedPerson(`Mo${suffix}`).id;
        const viewer = seedPerson(`Vi${suffix}`).id;
        try {
            await apiPost(request, `/api/projects/${projectId}/members`, { user_id: member, role: 'member' });
            await apiPost(request, `/api/projects/${projectId}/members`, { user_id: viewer, role: 'viewer' });
            const task = await apiPost<{ id: string }>(request, '/api/tasks', {
                project_id: projectId,
                title: `Hand-over ${suffix}`,
            });
            await page.goto(`/tasks/${task.id}`, { waitUntil: 'load' });
            await page.getByRole('button', { name: /^Task owner/ }).click();
            await expect(page.getByRole('menuitemradio', { name: `Mo${suffix}` })).toBeVisible();
            await expect(page.getByRole('menuitemradio', { name: `Vi${suffix}` })).toHaveCount(0);
            await page.getByRole('menuitemradio', { name: `Mo${suffix}` }).click();
            await expect(page.getByRole('button', { name: new RegExp(`^Task owner.*Mo${suffix}`) })).toBeVisible();
            expect(one(`SELECT owner_user_id FROM items WHERE id = '${task.id}'`)).toBe(member);
        } finally {
            retire({ id: member }, { id: viewer });
        }
    });
});
