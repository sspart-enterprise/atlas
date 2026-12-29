// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { App } from '../http/app.js';
import { closeTestDb, testDb, truncateAll } from '../../tests/_pg-db.js';
import { insertProject } from '../../tests/_items.js';
import { TEST_ORIGIN, addMember, createTestUser } from '../../tests/_auth.js';
import { buildApp } from '../server.js';
import { notificationsService } from '../services/notifications.js';

// Teams: a person's role on a team reaches every project of that team; the
// effective project role is the higher of the direct and the team grant.

let app: App;
let admin: { cookie: string; user: { id: string } };

beforeAll(async () => {
    app = await buildApp({ logger: false });
    await app.ready();
});
beforeEach(async () => {
    await truncateAll();
    admin = await createTestUser({ org_role: 'admin' });
});
afterAll(async () => {
    await app.close();
    await closeTestDb();
});

type Method = 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
const call = (cookie: string, method: Method, url: string, payload?: object) =>
    app.inject({ method, url, headers: { cookie, origin: TEST_ORIGIN }, ...(payload ? { payload } : {}) });

const audits = (action: string) => testDb.selectFrom('audit_log').selectAll().where('action', '=', action).orderBy('id').execute();

async function teamWith(projectIds: string[], people: Array<[string, 'admin' | 'member' | 'viewer']>): Promise<string> {
    const team = (await call(admin.cookie, 'POST', '/api/admin/teams', { name: `T-${Math.random()}` })).json();
    for (const p of projectIds) {
        expect((await call(admin.cookie, 'PATCH', `/api/projects/${p}`, { team_id: team.id })).statusCode).toBe(200);
    }
    for (const [userId, role] of people) {
        expect((await call(admin.cookie, 'PUT', `/api/admin/teams/${team.id}/members/${userId}`, { role })).statusCode).toBe(204);
    }
    return team.id;
}

const visible = async (cookie: string) =>
    ((await call(cookie, 'GET', '/api/projects')).json() as Array<{ id: string }>).map((p) => p.id).sort();

describe('Admin → Teams CRUD', () => {
    it('creates, renames, lists with people and projects, and deletes; every change is audited', async () => {
        await insertProject('p1', 'PRO');
        const ann = await createTestUser({ display_name: 'Ann' });
        const created = await call(admin.cookie, 'POST', '/api/admin/teams', { name: 'Platform' });
        expect(created.statusCode).toBe(201);
        const id = created.json().id;
        expect((await call(admin.cookie, 'POST', '/api/admin/teams', { name: 'Platform' })).statusCode).toBe(409);
        expect((await call(admin.cookie, 'POST', '/api/admin/teams', { name: ' ' })).statusCode).toBe(400);

        expect((await call(admin.cookie, 'PATCH', `/api/admin/teams/${id}`, { name: 'Core' })).json().name).toBe('Core');
        expect((await call(admin.cookie, 'PATCH', '/api/admin/teams/nope', { name: 'X' })).statusCode).toBe(404);
        await call(admin.cookie, 'PUT', `/api/admin/teams/${id}/members/${ann.user.id}`, { role: 'viewer' });
        await call(admin.cookie, 'PUT', `/api/admin/teams/${id}/members/${ann.user.id}`, { role: 'member' });
        expect((await call(admin.cookie, 'PUT', `/api/admin/teams/${id}/members/ghost`, { role: 'member' })).statusCode).toBe(400);
        const patched = await call(admin.cookie, 'PATCH', '/api/projects/p1', { team_id: id });
        expect(patched.json()).toMatchObject({ team_id: id, team_name: 'Core' });

        const [team] = (await call(admin.cookie, 'GET', '/api/admin/teams')).json();
        expect(team).toMatchObject({ id, name: 'Core', projects: [{ id: 'p1', name: expect.any(String) }] });
        expect(team.members).toEqual([expect.objectContaining({ user_id: ann.user.id, role: 'member', display_name: 'Ann' })]);
        expect((await call(ann.cookie, 'GET', '/api/teams')).json()).toEqual([expect.objectContaining({ id, name: 'Core' })]);

        expect((await call(admin.cookie, 'DELETE', `/api/admin/teams/${id}/members/${ann.user.id}`)).statusCode).toBe(204);
        expect((await call(admin.cookie, 'DELETE', `/api/admin/teams/${id}/members/${ann.user.id}`)).statusCode).toBe(404);
        expect((await call(admin.cookie, 'DELETE', `/api/admin/teams/${id}`)).statusCode).toBe(204);
        expect((await call(admin.cookie, 'DELETE', `/api/admin/teams/${id}`)).statusCode).toBe(404);
        expect((await call(admin.cookie, 'GET', '/api/projects/p1')).json().team_id).toBeNull();

        for (const a of ['team.create', 'team.update', 'team.member.add', 'team.member.update', 'team.member.remove', 'team.delete', 'project.team']) {
            expect(await audits(a), a).toHaveLength(1);
        }
    });

    it('sets, changes and clears a team’s IdP group; a duplicate is 409', async () => {
        const post = (payload: object) => call(admin.cookie, 'POST', '/api/admin/teams', payload);
        const patch = (id: string, payload: object) => call(admin.cookie, 'PATCH', `/api/admin/teams/${id}`, payload);
        const a = (await post({ name: 'A', idp_group: ' engineering ' })).json();
        expect(a.idp_group).toBe('engineering');
        expect((await post({ name: 'Z' })).json().idp_group).toBeNull();
        const dup = await post({ name: 'B', idp_group: 'engineering' });
        expect(dup.statusCode).toBe(409);
        expect(dup.json().error).toBe('Another team is already mapped to that group');
        expect((await post({ name: 'A', idp_group: 'other' })).json().error).toBe('A team with that name already exists');
        expect((await patch(a.id, { name: 'A' })).json().idp_group).toBe('engineering');
        const z = (await call(admin.cookie, 'GET', '/api/admin/teams')).json().find((t: { name: string }) => t.name === 'Z');
        expect((await patch(z.id, { name: 'Z', idp_group: 'engineering' })).json().error).toBe('Another team is already mapped to that group');
        // The picker list is for every member: no IdP group names there, only on Admin → Teams.
        const member = await createTestUser();
        expect((await call(member.cookie, 'GET', '/api/teams')).json().map((t: { idp_group: unknown }) => t.idp_group)).toEqual([null, null]);
        expect((await call(admin.cookie, 'GET', '/api/admin/teams')).json().map((t: { idp_group: unknown }) => t.idp_group)).toEqual(['engineering', null]);
        expect((await patch(a.id, { name: 'A', idp_group: null })).json().idp_group).toBeNull();
        expect((await post({ name: 'C', idp_group: '' })).statusCode).toBe(400);
        const updates = await audits('team.update');
        expect(updates.map((u) => u.detail)).toEqual([
            { from: 'A', to: 'A' },
            { from: 'A', to: 'A', idp_group: { from: 'engineering', to: null } },
        ]);
        expect((await audits('team.create')).map((c) => c.detail)).toContainEqual({ name: 'A', idp_group: 'engineering' });
    });

    it('is org admins only', async () => {
        const bob = await createTestUser();
        expect((await call(bob.cookie, 'GET', '/api/admin/teams')).statusCode).toBe(403);
        expect((await call(bob.cookie, 'POST', '/api/admin/teams', { name: 'Mine' })).statusCode).toBe(403);
        const id = (await call(admin.cookie, 'POST', '/api/admin/teams', { name: 'T' })).json().id;
        expect((await call(bob.cookie, 'PATCH', `/api/admin/teams/${id}`, { name: 'X' })).statusCode).toBe(403);
        expect((await call(bob.cookie, 'DELETE', `/api/admin/teams/${id}`)).statusCode).toBe(403);
        expect((await call(bob.cookie, 'PUT', `/api/admin/teams/${id}/members/${bob.user.id}`, { role: 'admin' })).statusCode).toBe(403);
        expect((await call(bob.cookie, 'DELETE', `/api/admin/teams/${id}/members/${bob.user.id}`)).statusCode).toBe(403);
    });

    it('lets a project admin move the project into a team, and refuses an unknown team', async () => {
        await insertProject('p1', 'PRO');
        const pa = await createTestUser();
        await addMember('p1', pa.user.id, 'admin');
        const id = (await call(admin.cookie, 'POST', '/api/admin/teams', { name: 'T' })).json().id;
        expect((await call(pa.cookie, 'PATCH', '/api/projects/p1', { team_id: 'nope' })).statusCode).toBe(400);
        expect((await call(pa.cookie, 'PATCH', '/api/projects/p1', { team_id: id })).json().team_id).toBe(id);
        expect((await call(pa.cookie, 'PATCH', '/api/projects/p1', { team_id: null })).json().team_id).toBeNull();
    });
});

describe('access through a team', () => {
    it('a team member sees exactly the team projects, and loses them when removed', async () => {
        await insertProject('p1', 'PRO');
        await insertProject('p2', 'PRT');
        await insertProject('p3', 'PRX');
        const ann = await createTestUser();
        const team = await teamWith(['p1', 'p2'], [[ann.user.id, 'member']]);
        expect(await visible(ann.cookie)).toEqual(['p1', 'p2']);
        expect((await call(ann.cookie, 'GET', '/api/projects/p1')).statusCode).toBe(200);
        expect((await call(ann.cookie, 'GET', '/api/projects/p3')).statusCode).toBe(404);
        const members = (await call(ann.cookie, 'GET', '/api/projects/p1/members')).json();
        expect(members).toEqual([expect.objectContaining({ user_id: ann.user.id, role: 'member', team_id: team })]);

        await call(admin.cookie, 'DELETE', `/api/admin/teams/${team}/members/${ann.user.id}`);
        expect(await visible(ann.cookie)).toEqual([]);
        expect((await call(ann.cookie, 'GET', '/api/projects/p1')).statusCode).toBe(404);
    });

    it('taking a project out of the team revokes it too', async () => {
        await insertProject('p1', 'PRO');
        const ann = await createTestUser();
        await teamWith(['p1'], [[ann.user.id, 'viewer']]);
        expect(await visible(ann.cookie)).toEqual(['p1']);
        await call(admin.cookie, 'PATCH', '/api/projects/p1', { team_id: null });
        expect(await visible(ann.cookie)).toEqual([]);
    });

    it('a team viewer reads but cannot write', async () => {
        await insertProject('p1', 'PRO');
        const vic = await createTestUser();
        await teamWith(['p1'], [[vic.user.id, 'viewer']]);
        expect((await call(vic.cookie, 'GET', '/api/projects/p1')).statusCode).toBe(200);
        expect((await call(vic.cookie, 'POST', '/api/tasks', { project_id: 'p1', title: 'T' })).statusCode).toBe(403);
        expect((await call(vic.cookie, 'PATCH', '/api/projects/p1', { name: 'X' })).statusCode).toBe(403);
    });

    it('the higher of the direct and the team role wins', async () => {
        await insertProject('p1', 'PRO');
        const ann = await createTestUser();
        const bob = await createTestUser();
        await addMember('p1', ann.user.id, 'viewer');
        await addMember('p1', bob.user.id, 'admin');
        await teamWith(['p1'], [[ann.user.id, 'member'], [bob.user.id, 'viewer']]);
        expect((await call(ann.cookie, 'POST', '/api/tasks', { project_id: 'p1', title: 'T' })).statusCode).toBe(201);
        expect((await call(ann.cookie, 'PATCH', '/api/projects/p1', { name: 'X' })).statusCode).toBe(403);
        expect((await call(bob.cookie, 'PATCH', '/api/projects/p1', { name: 'Y' })).statusCode).toBe(200);
        // A direct grant alone still works.
        const cat = await createTestUser();
        await addMember('p1', cat.user.id, 'member');
        expect(await visible(cat.cookie)).toEqual(['p1']);
    });

    it('a team admin counts as a project admin for notifications', async () => {
        await insertProject('p1', 'PRO');
        const tad = await createTestUser();
        await teamWith(['p1'], [[tad.user.id, 'admin']]);
        await notificationsService.create({ event_type: 'x', message: 'm', project_id: 'p1' });
        expect(await notificationsService.countUnread(tad.user.id)).toBe(1);
        expect(await notificationsService.countUnread(admin.user.id)).toBe(0);
    });
});
