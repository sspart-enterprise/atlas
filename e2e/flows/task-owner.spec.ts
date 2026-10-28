import { randomBytes, createHash } from 'node:crypto';
import { test, expect } from '@playwright/test';
import { apiPost } from '../helpers/api.js';
import { one, sql } from '../helpers/db.js';

// Atlas Enterprise §5.1/§9: a project admin reassigns a Task's owner from the
// Task owner people picker. The picker offers members, never viewers. The
// e2e install is unlicensed (one seat), so the colleagues are seeded straight
// into the DB, as in team-viewer.spec.ts.

function seedPerson(name: string): string {
    const id = `e2e-${name.toLowerCase()}-${randomBytes(4).toString('hex')}`;
    const hash = createHash('sha256').update(randomBytes(24)).digest('hex');
    sql(
        `INSERT INTO users (id, email, display_name, org_role) VALUES ('${id}', '${id}@e2e.atlas', '${name}', 'member');` +
            `INSERT INTO sessions (id_hash, user_id, expires_at) VALUES ('${hash}', '${id}', now() + interval '1 day')`
    );
    return id;
}

test.describe('Task owner picker', () => {
    test('the admin hands a Task to a project member; viewers are not offered', async ({ page, request }) => {
        const projectId = 'e2e-terminal-project';
        const suffix = randomBytes(2).toString('hex');
        const member = seedPerson(`Mo${suffix}`);
        const viewer = seedPerson(`Vi${suffix}`);
        await apiPost(request, `/api/projects/${projectId}/members`, { user_id: member, role: 'member' });
        await apiPost(request, `/api/projects/${projectId}/members`, { user_id: viewer, role: 'viewer' });
        const task = await apiPost<{ id: string }>(request, '/api/tasks', {
            project_id: projectId,
            title: `Hand-over ${suffix}`,
        });

        try {
            await page.goto(`/tasks/${task.id}`, { waitUntil: 'load' });
            await page.getByRole('button', { name: /^Task owner/ }).click();
            await expect(page.getByRole('menuitem', { name: `Mo${suffix}` })).toBeVisible();
            await expect(page.getByRole('menuitem', { name: `Vi${suffix}` })).toHaveCount(0);
            await page.getByRole('menuitem', { name: `Mo${suffix}` }).click();
            await expect(page.getByRole('button', { name: new RegExp(`^Task owner.*Mo${suffix}`) })).toBeVisible();
            expect(one(`SELECT owner_user_id FROM items WHERE id = '${task.id}'`)).toBe(member);
        } finally {
            // Hand the seats back: later specs read the install's seat count.
            sql(`UPDATE users SET status = 'deactivated' WHERE id IN ('${member}', '${viewer}')`);
        }
    });
});
