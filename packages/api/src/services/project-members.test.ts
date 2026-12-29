// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('../routes/events.js', () => ({ broadcastSSE: vi.fn() }));
import { broadcastSSE } from '../routes/events.js';
import { closeTestDb, testDb, truncateAll } from '../../tests/_pg-db.js';
import { insertProject } from '../../tests/_items.js';
import { createUser } from './users.js';
import { projectMembersService } from './project-members.js';
import { teamsService } from './teams.js';

const req = { log: { error: vi.fn() }, principal: null, ip: null } as never;

beforeEach(async () => {
    await truncateAll();
    await insertProject('p1');
});
afterAll(async () => {
    await closeTestDb();
});

// Project and team grants decide which projects a person sees and what they
// may do there; their open tabs refetch on me_changed instead of keeping a
// role they no longer hold until a reload.
describe('a change to someone’s project access tells their tabs', () => {
    const told = (userId: string) => expect(broadcastSSE).toHaveBeenCalledWith({ type: 'me_changed' }, { userId });

    it('on a project member add, role change and removal', async () => {
        const bob = await createUser({ email: 'bob@x.io', display_name: 'Bob', org_role: 'member' });
        for (const step of [
            () => projectMembersService.add(req, 'p1', bob.id, 'admin'),
            () => projectMembersService.update(req, 'p1', bob.id, 'viewer'),
            () => projectMembersService.remove(req, 'p1', bob.id),
        ]) {
            vi.mocked(broadcastSSE).mockClear();
            await step();
            told(bob.id);
        }
    });

    it('on a team member add and removal', async () => {
        const bob = await createUser({ email: 'bob@x.io', display_name: 'Bob', org_role: 'member' });
        const team = await teamsService.create(req, { name: 'Platform' } as never);
        vi.mocked(broadcastSSE).mockClear();
        await teamsService.setMember(req, team.id, bob.id, 'member');
        told(bob.id);
        vi.mocked(broadcastSSE).mockClear();
        await teamsService.removeMember(req, team.id, bob.id);
        told(bob.id);
    });
});

describe('project member changes that cannot apply', () => {
    it('refuses an unknown or deactivated person, a second add, and a change or removal of a non-member', async () => {
        const bob = await createUser({ email: 'bob@x.io', display_name: 'Bob', org_role: 'member' });
        await expect(projectMembersService.add(req, 'p1', 'no-such-user', 'member')).rejects.toMatchObject({ status: 400, message: 'No active user with that id' });
        await projectMembersService.add(req, 'p1', bob.id, 'member');
        await expect(projectMembersService.add(req, 'p1', bob.id, 'admin')).rejects.toMatchObject({ status: 409 });
        await projectMembersService.remove(req, 'p1', bob.id);
        await expect(projectMembersService.update(req, 'p1', bob.id, 'admin')).rejects.toMatchObject({ status: 404 });
        await expect(projectMembersService.remove(req, 'p1', bob.id)).rejects.toMatchObject({ status: 404 });
        vi.mocked(broadcastSSE).mockClear();
        await testDb.updateTable('users').set({ status: 'deactivated' } as never).where('id', '=', bob.id).execute();
        await expect(projectMembersService.add(req, 'p1', bob.id, 'member')).rejects.toMatchObject({ status: 400 });
        expect(broadcastSSE).not.toHaveBeenCalled();
    });
});
