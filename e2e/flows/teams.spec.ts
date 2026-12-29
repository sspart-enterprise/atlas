// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { test, expect, type Page } from '@playwright/test';
import { API, apiPost } from '../helpers/api.js';
import { goto, rowMenu } from '../helpers/nav.js';
import { one } from '../helpers/db.js';
import { retire, seedPerson, signedInAs } from '../helpers/team.js';

// Teams in the real UI: the org admin builds a team on Admin → Teams, puts a
// fresh project in it from the project's Members tab, and a person on the team
// (an org member with no direct project role) then reaches that project with
// their team role, and loses it when taken off the team.

async function openMembers(page: Page, projectId: string) {
    const members = page.waitForResponse((r) => r.url().includes(`/api/projects/${projectId}/members`) && r.ok());
    await goto(page, `/projects/${projectId}?tab=members`);
    await members;
    // One render after the response lands (the role decides what shows).
    await page.waitForTimeout(250);
}

test.describe('Teams: access to a group of projects', () => {
    test.describe.configure({ timeout: 120_000 });

    test('an org admin builds a team; its viewer reads the team project, writes nothing, and loses it when removed', async ({ page, browser, request }) => {
        const stamp = `${Date.now()}`.slice(-6);
        const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
        const prefix = Array.from({ length: 3 }, () => letters[Math.floor(Math.random() * 26)]).join('');
        const project = await apiPost<{ id: string; name: string }>(request, '/api/projects', {
            name: `Team project ${stamp}`,
            issue_key_prefix: prefix,
            description: 'made by teams.spec',
        });
        const teamName = `Platform ${stamp}`;
        const tia = seedPerson(`Tia${stamp}`);
        const ctx = await signedInAs(browser, tia);
        try {
            // Before: Tia cannot see the project at all.
            expect((await ctx.request.get(`${API}/api/projects/${project.id}`)).status()).toBe(404);

            // Admin → Teams: create the team and add Tia as a viewer.
            await goto(page, '/admin/teams');
            await page.getByTestId('page-header-actions').getByRole('button', { name: 'New team' }).click();
            await page.getByLabel('Team name', { exact: false }).fill(teamName);
            await page.getByRole('button', { name: 'Create team' }).click();
            const card = page.getByTestId(`team-${teamName}`);
            await expect(card).toBeVisible();
            await card.getByLabel('Person', { exact: true }).click();
            await page.getByRole('option', { name: new RegExp(`Tia${stamp}`) }).click();
            await card.getByLabel('Role', { exact: true }).click();
            await page.getByRole('option', { name: 'Viewer' }).click();
            await card.getByRole('button', { name: 'Add to team' }).click();
            await expect(card.getByText(`Tia${stamp}`, { exact: true })).toBeVisible();
            const teamId = one(`SELECT id FROM teams WHERE name = '${teamName}'`);

            // Project → Members: put the project in the team.
            await openMembers(page, project.id);
            await page.getByLabel('Team', { exact: true }).click();
            await page.getByRole('option', { name: teamName }).click();
            await expect.poll(() => one(`SELECT team_id FROM projects WHERE id = '${project.id}'`)).toBe(teamId);
            await expect(page.getByRole('row', { name: new RegExp(`${tia.id}@e2e.atlas.*via team`) })).toBeVisible();

            // Back on Admin → Teams, the team lists its project.
            await goto(page, '/admin/teams');
            await expect(card.getByRole('link', { name: project.name })).toBeVisible();

            // Tia: the project is on her list with its team, and read-only.
            const tiaPage = await ctx.newPage();
            await goto(tiaPage, '/projects');
            await expect(tiaPage.getByText(project.name).first()).toBeVisible();
            await expect(tiaPage.getByLabel(`Team ${teamName}`).first()).toBeVisible();
            await openMembers(tiaPage, project.id);
            await expect(tiaPage.getByText(`Team: ${teamName}`)).toBeVisible();
            await expect(tiaPage.getByRole('button', { name: 'Add member' })).toHaveCount(0);
            await expect(tiaPage.getByLabel('Team', { exact: true })).toHaveCount(0);
            const write = await ctx.request.post(`${API}/api/tasks`, { data: { project_id: project.id, title: 'By a team viewer' } });
            expect(write.status()).toBe(403);
            expect((await ctx.request.patch(`${API}/api/projects/${project.id}`, { data: { team_id: null } })).status()).toBe(403);

            // Off the team: the project is gone for her.
            await rowMenu(card, 'Remove');
            await expect(card.getByText('No one on this team yet.')).toBeVisible();
            expect((await ctx.request.get(`${API}/api/projects/${project.id}`)).status()).toBe(404);
            const list = (await (await ctx.request.get(`${API}/api/projects`)).json()) as Array<{ id: string }>;
            expect(list.map((p) => p.id)).not.toContain(project.id);

            // Delete the team, confirming first: the project stays, with no team.
            await card.getByRole('button', { name: 'Delete' }).click();
            await page.getByRole('button', { name: 'Delete team' }).click();
            await expect(card).toHaveCount(0);
            expect(one(`SELECT coalesce(team_id, 'none') FROM projects WHERE id = '${project.id}'`)).toBe('none');
        } finally {
            await ctx.close();
            retire(tia);
            await request.delete(`${API}/api/projects/${project.id}`);
            await request.delete(`${API}/api/admin/teams/${one(`SELECT coalesce(max(id), 'none') FROM teams WHERE name = '${teamName}'`)}`);
        }
    });

    test('an org admin maps a team to an IdP group, sees it on the card, and clears it', async ({ page, request }) => {
        const stamp = `${Date.now()}`.slice(-6);
        const teamName = `Synced ${stamp}`;
        const group = `engineering-${stamp}`;
        try {
            await goto(page, '/admin/teams');
            await page.getByTestId('page-header-actions').getByRole('button', { name: 'New team' }).click();
            await page.getByLabel('Team name', { exact: false }).fill(teamName);
            await page.getByLabel('IdP group').fill(group);
            await page.getByRole('button', { name: 'Create team' }).click();
            const card = page.getByTestId(`team-${teamName}`);
            await expect(card.getByTestId('team-idp-group')).toHaveText(`Synced from IdP group ${group}`);
            expect(one(`SELECT idp_group FROM teams WHERE name = '${teamName}'`)).toBe(group);

            await card.getByRole('button', { name: 'Edit' }).click();
            await expect(page.getByRole('heading', { name: 'Edit team' })).toBeVisible();
            await page.getByLabel('IdP group').clear();
            await page.getByRole('button', { name: 'Save' }).click();
            await expect(card.getByTestId('team-idp-group')).toHaveCount(0);
            expect(one(`SELECT coalesce(idp_group, 'none') FROM teams WHERE name = '${teamName}'`)).toBe('none');
        } finally {
            await request.delete(`${API}/api/admin/teams/${one(`SELECT coalesce(max(id), 'none') FROM teams WHERE name = '${teamName}'`)}`);
        }
    });

    test('an org member cannot open Admin → Teams or call the teams admin API', async ({ browser }) => {
        const member = seedPerson('Nope');
        const ctx = await signedInAs(browser, member);
        try {
            const page = await ctx.newPage();
            await goto(page, '/admin/teams');
            await expect(page.getByText(/not found/i).first()).toBeVisible();
            expect((await ctx.request.get(`${API}/api/admin/teams`)).status()).toBe(403);
            expect((await ctx.request.post(`${API}/api/admin/teams`, { data: { name: 'Sneaky' } })).status()).toBe(403);
            expect(one(`SELECT count(*) FROM teams WHERE name = 'Sneaky'`)).toBe('0');
        } finally {
            await ctx.close();
            retire(member);
        }
    });
});
