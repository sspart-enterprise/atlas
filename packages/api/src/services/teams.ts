import { randomUUID } from 'node:crypto';
import type { FastifyRequest } from 'fastify';
import type { ITeam, ITeamDetail, ProjectRole } from '@atlas/shared';
import { db } from '../db/kysely-client.js';
import { ApiError } from '../utils/errors.js';
import { auditFrom } from './audit.js';
import { refreshStreamScopes } from './sse-streams.js';

// Teams: people with a role, and the projects (`projects.team_id`) that inherit
// it. The effective project role is computed by the `project_access` view.

const isUniqueViolation = (err: unknown) => (err as { code?: string }).code === '23505';

async function teamOr404(id: string): Promise<ITeam> {
    const row = await db.selectFrom('teams').selectAll().where('id', '=', id).executeTakeFirst();
    if (!row) throw new ApiError('not_found', 'Team not found', 404);
    return row;
}

export const teamsService = {
    /** Every team by name: for pickers (no people, no projects). */
    async list(): Promise<ITeam[]> {
        return db.selectFrom('teams').selectAll().orderBy('name').execute();
    },

    /** Admin → Teams: every team with its people and projects. */
    async listDetail(): Promise<ITeamDetail[]> {
        const [teams, members, projects] = await Promise.all([
            this.list(),
            db
                .selectFrom('team_members as tm')
                .innerJoin('users as u', 'u.id', 'tm.user_id')
                .select(['tm.team_id', 'tm.user_id', 'tm.role', 'u.display_name', 'u.email', 'u.status'])
                .orderBy('u.display_name')
                .execute(),
            db.selectFrom('projects').select(['id', 'name', 'team_id']).where('team_id', 'is not', null).orderBy('name').execute(),
        ]);
        return teams.map((t) => ({
            ...t,
            members: members.filter((m) => m.team_id === t.id),
            projects: projects.filter((p) => p.team_id === t.id).map(({ id, name }) => ({ id, name })),
        }));
    },

    async create(req: FastifyRequest, name: string): Promise<ITeam> {
        const id = randomUUID();
        try {
            await db.insertInto('teams').values({ id, name }).execute();
        } catch (err) {
            if (isUniqueViolation(err)) throw new ApiError('conflict', 'A team with that name already exists', 409);
            /* v8 ignore next */
            throw err;
        }
        await auditFrom(req, 'team.create', { type: 'team', id }, { name });
        return teamOr404(id);
    },

    async rename(req: FastifyRequest, id: string, name: string): Promise<ITeam> {
        const before = await teamOr404(id);
        try {
            await db.updateTable('teams').set({ name }).where('id', '=', id).execute();
        } catch (err) {
            if (isUniqueViolation(err)) throw new ApiError('conflict', 'A team with that name already exists', 409);
            /* v8 ignore next */
            throw err;
        }
        await auditFrom(req, 'team.update', { type: 'team', id }, { from: before.name, to: name });
        return teamOr404(id);
    },

    /** Its projects stay (team_id → null); its people lose what the team gave them. */
    async delete(req: FastifyRequest, id: string): Promise<void> {
        const team = await teamOr404(id);
        const people = await db.selectFrom('team_members').select('user_id').where('team_id', '=', id).execute();
        await db.deleteFrom('teams').where('id', '=', id).execute();
        await auditFrom(req, 'team.delete', { type: 'team', id }, { name: team.name });
        await Promise.all(people.map((p) => refreshStreamScopes(p.user_id)));
    },

    /** Add a person or change their role. */
    async setMember(req: FastifyRequest, teamId: string, userId: string, role: ProjectRole): Promise<void> {
        await teamOr404(teamId);
        const user = await db.selectFrom('users').select('status').where('id', '=', userId).executeTakeFirst();
        if (!user || user.status !== 'active') throw new ApiError('validation_error', 'No active user with that id', 400);
        const before = await db
            .selectFrom('team_members')
            .select('role')
            .where('team_id', '=', teamId)
            .where('user_id', '=', userId)
            .executeTakeFirst();
        await db
            .insertInto('team_members')
            .values({ team_id: teamId, user_id: userId, role })
            .onConflict((oc) => oc.columns(['team_id', 'user_id']).doUpdateSet({ role }))
            .execute();
        if (before) {
            await auditFrom(req, 'team.member.update', { type: 'team', id: teamId }, { user_id: userId, from: before.role, to: role });
        } else {
            await auditFrom(req, 'team.member.add', { type: 'team', id: teamId }, { user_id: userId, role });
        }
        await refreshStreamScopes(userId);
    },

    async removeMember(req: FastifyRequest, teamId: string, userId: string): Promise<void> {
        const gone = await db
            .deleteFrom('team_members')
            .where('team_id', '=', teamId)
            .where('user_id', '=', userId)
            .returning('role')
            .executeTakeFirst();
        if (!gone) throw new ApiError('not_found', 'Not a member of this team', 404);
        await auditFrom(req, 'team.member.remove', { type: 'team', id: teamId }, { user_id: userId, role: gone.role });
        await refreshStreamScopes(userId);
    },
};
