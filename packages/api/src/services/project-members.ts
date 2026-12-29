// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import type { Req } from '../http/app.js';
import type { IProjectMember, ProjectRole } from '@atlas/shared';
import { db } from '../db/kysely-client.js';
import { ApiError } from '../utils/errors.js';
import { auditFrom } from './audit.js';
import { refreshStreamScopes } from './sse-streams.js';
import { broadcastSSE } from '../routes/events.js';

/** Someone's project or team grants changed: re-scope their live events, and
 *  have their open tabs refetch who they are, so menus and controls follow. */
export async function accessChanged(userId: string): Promise<void> {
    await refreshStreamScopes(userId);
    broadcastSSE({ type: 'me_changed' }, { userId });
}

// `project_members`: who holds which role on a project. Org
// admins are not listed here; they hold `admin` on every project implicitly.

function memberQuery() {
    return db
        .selectFrom('project_members as m')
        .innerJoin('users as u', 'u.id', 'm.user_id')
        .select(['m.project_id', 'm.user_id', 'm.role', 'u.display_name', 'u.email', 'u.accent_color', 'u.status']);
}

function toMember(r: {
    project_id: string;
    user_id: string;
    role: string;
    display_name: string;
    email: string;
    accent_color: string;
    status: 'active' | 'deactivated';
}, teamId: string | null = null): IProjectMember {
    return { ...r, role: r.role as ProjectRole, team_id: teamId };
}

export const projectMembersService = {
    /** Direct members, then the people who reach the project through its team. */
    async list(projectId: string): Promise<IProjectMember[]> {
        const rows = await memberQuery().where('m.project_id', '=', projectId).orderBy('u.display_name').execute();
        const viaTeam = await db
            .selectFrom('projects as p')
            .innerJoin('team_members as tm', 'tm.team_id', 'p.team_id')
            .innerJoin('users as u', 'u.id', 'tm.user_id')
            .select(['p.id as project_id', 'tm.user_id', 'tm.role', 'tm.team_id', 'u.display_name', 'u.email', 'u.accent_color', 'u.status'])
            .where('p.id', '=', projectId)
            .orderBy('u.display_name')
            .execute();
        return [...rows.map((r) => toMember(r)), ...viaTeam.map(({ team_id, ...r }) => toMember(r, team_id))];
    },

    async get(projectId: string, userId: string): Promise<IProjectMember | undefined> {
        const row = await memberQuery().where('m.project_id', '=', projectId).where('m.user_id', '=', userId).executeTakeFirst();
        return row ? toMember(row) : undefined;
    },

    async add(req: Req, projectId: string, userId: string, role: ProjectRole): Promise<IProjectMember> {
        const user = await db.selectFrom('users').select('status').where('id', '=', userId).executeTakeFirst();
        if (!user || user.status !== 'active') throw new ApiError('validation_error', 'No active user with that id', 400);
        if (await this.get(projectId, userId)) throw new ApiError('conflict', 'Already a member of this project', 409);
        await db.insertInto('project_members').values({ project_id: projectId, user_id: userId, role }).execute();
        await auditFrom(req, 'member.add', { type: 'project', id: projectId }, { user_id: userId, role });
        await accessChanged(userId);
        return (await this.get(projectId, userId)) as IProjectMember;
    },

    async update(req: Req, projectId: string, userId: string, role: ProjectRole): Promise<IProjectMember> {
        const before = await this.get(projectId, userId);
        if (!before) throw new ApiError('not_found', 'Not a member of this project', 404);
        await db
            .updateTable('project_members')
            .set({ role })
            .where('project_id', '=', projectId)
            .where('user_id', '=', userId)
            .execute();
        await auditFrom(req, 'member.update', { type: 'project', id: projectId }, { user_id: userId, from: before.role, to: role });
        await accessChanged(userId);
        return { ...before, role };
    },

    async remove(req: Req, projectId: string, userId: string): Promise<void> {
        const before = await this.get(projectId, userId);
        if (!before) throw new ApiError('not_found', 'Not a member of this project', 404);
        await db.deleteFrom('project_members').where('project_id', '=', projectId).where('user_id', '=', userId).execute();
        await auditFrom(req, 'member.remove', { type: 'project', id: projectId }, { user_id: userId, role: before.role });
        await accessChanged(userId);
    },
};
