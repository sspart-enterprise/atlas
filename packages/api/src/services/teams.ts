// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { randomUUID } from 'node:crypto';
import type { Req } from '../http/app.js';
import type { Transaction } from 'kysely';
import type { ITeam, ITeamDetail, ProjectRole } from '@atlas/shared';
import { db } from '../db/kysely-client.js';
import type { DB } from '../db/types.js';
import { ApiError } from '../utils/errors.js';
import { appLog } from './app-log.js';
import { auditFrom, writeAudit } from './audit.js';
import { accessChanged } from './project-members.js';

// Teams: people with a role, and the projects (`projects.team_id`) that inherit
// it. The effective project role is computed by the `project_access` view.

/** A unique violation on name or idp_group, as the 409 the admin sees; anything else is rethrown. */
function conflictOr(err: unknown): never {
    const { code, constraint } = err as { code?: string; constraint?: string };
    if (code === '23505' && constraint === 'teams_idp_group_key') {
        throw new ApiError('conflict', 'Another team is already mapped to that group', 409);
    }
    if (code === '23505') throw new ApiError('conflict', 'A team with that name already exists', 409);
    /* v8 ignore next */
    throw err;
}

/** A SCIM group write's transaction; `after` runs once it has committed. */
export interface IIdpTx {
    trx: Transaction<DB>;
    after: Array<() => Promise<void>>;
}

interface ITeamInput {
    name: string;
    /** Omitted = unchanged (update) or none (create); null = cleared. */
    idp_group?: string | null | undefined;
}

async function teamOr404(id: string): Promise<ITeam> {
    const row = await db.selectFrom('teams').selectAll().where('id', '=', id).executeTakeFirst();
    if (!row) throw new ApiError('not_found', 'Team not found', 404);
    return row;
}

export const teamsService = {
    /** Every team by name: for pickers, open to every member (no people, no projects, no IdP group). */
    async list(): Promise<ITeam[]> {
        const rows = await db.selectFrom('teams').select(['id', 'name', 'created_at']).orderBy('name').execute();
        return rows.map((r) => ({ ...r, idp_group: null }));
    },

    /** Admin → Teams: every team with its people and projects. */
    async listDetail(): Promise<ITeamDetail[]> {
        const [teams, members, projects] = await Promise.all([
            db.selectFrom('teams').selectAll().orderBy('name').execute(),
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

    async create(req: Req, input: ITeamInput): Promise<ITeam> {
        const id = randomUUID();
        const idp_group = input.idp_group ?? null;
        await db.insertInto('teams').values({ id, name: input.name, idp_group }).execute().catch(conflictOr);
        await auditFrom(req, 'team.create', { type: 'team', id }, { name: input.name, ...(idp_group ? { idp_group } : {}) });
        return teamOr404(id);
    },

    async update(req: Req, id: string, input: ITeamInput): Promise<ITeam> {
        const before = await teamOr404(id);
        const idp_group = input.idp_group === undefined ? before.idp_group : input.idp_group;
        await db.updateTable('teams').set({ name: input.name, idp_group }).where('id', '=', id).execute().catch(conflictOr);
        await auditFrom(
            req,
            'team.update',
            { type: 'team', id },
            {
                from: before.name,
                to: input.name,
                ...(idp_group !== before.idp_group ? { idp_group: { from: before.idp_group, to: idp_group } } : {}),
            }
        );
        return teamOr404(id);
    },

    /**
     * SSO sign-in: make the person's membership of every team mapped to an IdP
     * group match `groups` (decision 7). Joins as member; an existing member's
     * role is left alone; teams without a group are never touched. Audited as
     * System. Returns whether any membership changed.
     */
    async syncIdpTeams(userId: string, groups: readonly string[], trx: Transaction<DB>): Promise<boolean> {
        const list = [...groups];
        const mapped = await trx.selectFrom('teams').select(['id', 'idp_group']).where('idp_group', 'is not', null).execute();
        const groupOf = new Map(mapped.map((t) => [t.id, t.idp_group]));
        const added = list.length
            ? await trx
                  .insertInto('team_members')
                  .columns(['team_id', 'user_id', 'role'])
                  .expression((eb) =>
                      eb
                          .selectFrom('teams')
                          .select(['id', eb.val(userId).as('user_id'), eb.val('member').as('role')])
                          .where('idp_group', 'in', list)
                  )
                  .onConflict((oc) => oc.columns(['team_id', 'user_id']).doNothing())
                  .returning('team_id')
                  .execute()
            : [];
        const removed = await trx
            .deleteFrom('team_members')
            .where('user_id', '=', userId)
            .where('team_id', 'in', (eb) => {
                const q = eb.selectFrom('teams').select('id').where('idp_group', 'is not', null);
                return list.length ? q.where('idp_group', 'not in', list) : q;
            })
            .returning(['team_id', 'role'])
            .execute();
        for (const a of added) {
            await writeAudit(
                {
                    user_id: null,
                    action: 'team.member.add',
                    target_type: 'team',
                    target_id: a.team_id,
                    detail: {
                        user_id: userId,
                        role: 'member',
                        via: 'sso',
                        group: groupOf.get(a.team_id),
                    },
                },
                trx
            );
        }
        for (const r of removed) {
            await writeAudit(
                {
                    user_id: null,
                    action: 'team.member.remove',
                    target_type: 'team',
                    target_id: r.team_id,
                    detail: {
                        user_id: userId,
                        role: r.role,
                        via: 'sso',
                        group: groupOf.get(r.team_id),
                    },
                },
                trx
            );
        }
        return added.length + removed.length > 0;
    },

    /** Its projects stay (team_id → null); its people lose what the team gave them. */
    async delete(req: Req, id: string): Promise<void> {
        const team = await teamOr404(id);
        const people = await db.selectFrom('team_members').select('user_id').where('team_id', '=', id).execute();
        await db.deleteFrom('teams').where('id', '=', id).execute();
        await auditFrom(req, 'team.delete', { type: 'team', id }, { name: team.name });
        await Promise.all(people.map((p) => accessChanged(p.user_id)));
    },

    /** Add a person or change their role. */
    async setMember(req: Req, teamId: string, userId: string, role: ProjectRole): Promise<void> {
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
        await accessChanged(userId);
    },

    async removeMember(req: Req, teamId: string, userId: string): Promise<void> {
        const gone = await db
            .deleteFrom('team_members')
            .where('team_id', '=', teamId)
            .where('user_id', '=', userId)
            .returning('role')
            .executeTakeFirst();
        if (!gone) throw new ApiError('not_found', 'Not a member of this team', 404);
        await auditFrom(req, 'team.member.remove', { type: 'team', id: teamId }, { user_id: userId, role: gone.role });
        await accessChanged(userId);
    },

    /**
     * SCIM Groups: add people as `member` (an existing member's role stays).
     * Only password-less accounts: a break-glass or unknown id is skipped
     * (decision 13, F11) and logged once at warn (decision 17). With `tx`, the
     * writes join that transaction and the audit and SSE refresh are queued in
     * `tx.after` to run once it has committed.
     */
    async addIdpMembers(req: Req, teamId: string, userIds: readonly string[], tx?: IIdpTx): Promise<void> {
        const ids = [...new Set(userIds)];
        if (ids.length === 0) return;
        const q = tx?.trx ?? db;
        const team = await q.selectFrom('teams').selectAll().where('id', '=', teamId).executeTakeFirst();
        if (!team) throw new ApiError('not_found', 'Team not found', 404);
        const added = await q
            .insertInto('team_members')
            .columns(['team_id', 'user_id', 'role'])
            .expression((eb) =>
                eb
                    .selectFrom('users')
                    .select([eb.val(teamId).as('team_id'), 'id', eb.val('member').as('role')])
                    .where('id', 'in', ids)
                    .where('password_hash', 'is', null)
            )
            .onConflict((oc) => oc.columns(['team_id', 'user_id']).doNothing())
            .returning('user_id')
            .execute();
        const effects = async () => {
            for (const a of added) {
                await auditFrom(
                    req,
                    'team.member.add',
                    { type: 'team', id: teamId },
                    { user_id: a.user_id, role: 'member', group: team.idp_group }
                );
                await accessChanged(a.user_id);
            }
        };
        if (tx) tx.after.push(effects);
        else await effects();
        const done = new Set(added.map((a) => a.user_id));
        const rest = ids.filter((i) => !done.has(i));
        if (rest.length > 0) {
            const known = await q
                .selectFrom('team_members')
                .select('user_id')
                .where('team_id', '=', teamId)
                .where('user_id', 'in', rest)
                .execute();
            const skipped = rest.filter((i) => !known.some((k) => k.user_id === i));
            if (skipped.length > 0)
                appLog().warn(`[scim] group ${teamId}: skipped ${skipped.length} id(s) that are not SCIM-visible users`);
        }
    },

    /** SCIM Groups: remove people (password-less accounts only, F11); `tx` as for `addIdpMembers`. */
    async removeIdpMembers(req: Req, teamId: string, userIds: readonly string[], tx?: IIdpTx): Promise<void> {
        const ids = [...new Set(userIds)];
        if (ids.length === 0) return;
        const q = tx?.trx ?? db;
        const team = await q.selectFrom('teams').selectAll().where('id', '=', teamId).executeTakeFirst();
        if (!team) throw new ApiError('not_found', 'Team not found', 404);
        const removed = await q
            .deleteFrom('team_members')
            .where('team_id', '=', teamId)
            .where('user_id', 'in', ids)
            .where('user_id', 'in', (eb) => eb.selectFrom('users').select('id').where('password_hash', 'is', null))
            .returning(['user_id', 'role'])
            .execute();
        const effects = async () => {
            for (const r of removed) {
                await auditFrom(
                    req,
                    'team.member.remove',
                    { type: 'team', id: teamId },
                    { user_id: r.user_id, role: r.role, group: team.idp_group }
                );
                await accessChanged(r.user_id);
            }
        };
        if (tx) tx.after.push(effects);
        else await effects();
    },
};
