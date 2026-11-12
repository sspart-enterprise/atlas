import type { ILinearConnection, ILinearSource, ILinearTeam } from '@atlas/shared';
import { db } from '../db/kysely-client.js';
import { ApiError } from '../utils/errors.js';
import { listTeams as lnListTeams, viewer } from './linear-api.js';
import { projectReposService } from './project-repos.js';
import { assertTaskWorkflow } from './tracker-common.js';
import { open, seal } from './user-preferences.js';

// Linear bridge (Wave 10, ADR 0046). Not on the issue-bridge engine (F1): one
// org key instead of a repo credential, a team + repos instead of one repo, a
// UUID key whose identifier changes, and state types instead of open/closed.
// It follows issue-bridge.ts's structure and wording wherever the rules agree.

const MAX_SOURCES_PER_PROJECT = 20;
const NOT_CONNECTED = 'An org admin has to connect Linear first';

// ── The org's key ────────────────────────────────────────────────────────────

/** The org's Linear key, or null when none is set. Never leaves the server except toward Linear. */
async function orgKey(): Promise<string | null> {
    const row = await db.selectFrom('org_settings').select('linear_api_key_enc').where('id', '=', 1).executeTakeFirst();
    return open(row?.linear_api_key_enc ?? null);
}

async function requireKey(): Promise<string> {
    const key = await orgKey();
    if (!key) throw new ApiError('conflict', NOT_CONNECTED, 409);
    return key;
}

async function connection(): Promise<ILinearConnection> {
    const row = await db
        .selectFrom('org_settings')
        .select(['linear_api_key_enc', 'linear_workspace', 'linear_key_owner'])
        .where('id', '=', 1)
        .executeTakeFirst();
    return {
        configured: !!row?.linear_api_key_enc,
        workspace_name: row?.linear_api_key_enc ? row.linear_workspace : null,
        key_owner_name: row?.linear_api_key_enc ? row.linear_key_owner : null,
    };
}

/** Probe the key, then seal it. A key Linear refuses is not saved; an unreachable Linear saves it with no names. */
async function setKey(key: string): Promise<ILinearConnection> {
    let names: { workspace_name: string | null; key_owner_name: string | null } = { workspace_name: null, key_owner_name: null };
    try {
        names = await viewer(key);
    } catch (err) {
        if (err instanceof ApiError && err.kind === 'credentials_invalid') throw new ApiError('validation_error', 'Linear refused this API key', 400);
        // Unreachable, rate limited or an odd answer: save it; the next pass reports a bad key.
    }
    await db
        .updateTable('org_settings')
        .set({ linear_api_key_enc: seal(key), linear_workspace: names.workspace_name, linear_key_owner: names.key_owner_name })
        .where('id', '=', 1)
        .execute();
    return connection();
}

/** Sources stay; each pass skips them until a key is set again. */
async function clearKey(): Promise<void> {
    await db
        .updateTable('org_settings')
        .set({ linear_api_key_enc: null, linear_workspace: null, linear_key_owner: null })
        .where('id', '=', 1)
        .execute();
}

/** The teams the org's key can see (the Add source dialog). */
async function listTeams(): Promise<ILinearTeam[]> {
    return lnListTeams(await requireKey());
}

// ── Sources ──────────────────────────────────────────────────────────────────

function sourceQuery() {
    return db
        .selectFrom('linear_sources as s')
        .leftJoin('users as u', 'u.id', 's.owner_user_id')
        .select([
            's.id',
            's.project_id',
            's.team_id',
            's.team_key',
            's.team_name',
            's.labels',
            's.workflow_id',
            's.repo_ids',
            's.owner_user_id',
            'u.display_name as owner_name',
            's.last_sync_at',
            's.last_sync_ok',
            's.last_sync_message',
        ])
        .orderBy('s.id', 'asc');
}

type SourceRow = Awaited<ReturnType<ReturnType<typeof sourceQuery>['executeTakeFirstOrThrow']>>;

const toSource = (r: SourceRow): ILinearSource => ({ ...r, last_sync_at: r.last_sync_at ? new Date(r.last_sync_at).toISOString() : null });

async function listSources(projectId: string): Promise<ILinearSource[]> {
    return (await sourceQuery().where('s.project_id', '=', projectId).execute()).map(toSource);
}

async function getSource(id: number): Promise<ILinearSource> {
    return toSource(await sourceQuery().where('s.id', '=', id).executeTakeFirstOrThrow());
}

async function assertProjectRepos(projectId: string, repoIds: string[]): Promise<void> {
    const repos = new Set((await projectReposService.list(projectId)).map((r) => r.id));
    for (const id of repoIds) {
        if (!repos.has(id)) throw new ApiError('validation_error', `Repo ${id} is not in this project`, 400);
    }
}

async function createSource(
    userId: string,
    projectId: string,
    input: { team_id: string; labels: string[]; workflow_id: string | null; repo_ids: string[] },
): Promise<ILinearSource> {
    const key = await requireKey();
    await assertProjectRepos(projectId, input.repo_ids);
    // Unlike GitHub, an unreachable Linear refuses the source: the team's key and name cannot be read.
    const team = (await lnListTeams(key)).find((t) => t.id === input.team_id);
    if (!team) throw new ApiError('validation_error', `Linear has no team ${input.team_id} for this key`, 400);
    if (input.workflow_id) await assertTaskWorkflow(projectId, input.workflow_id);
    const existing = await db
        .selectFrom('linear_sources')
        .select((eb) => eb.fn.countAll().as('n'))
        .where('project_id', '=', projectId)
        .executeTakeFirst();
    if (Number(existing?.n) >= MAX_SOURCES_PER_PROJECT) {
        throw new ApiError('conflict', `A project holds at most ${MAX_SOURCES_PER_PROJECT} Linear sources`, 409);
    }
    const row = await db
        .insertInto('linear_sources')
        .values({
            project_id: projectId,
            team_id: team.id,
            team_key: team.key,
            team_name: team.name,
            labels: JSON.stringify(input.labels),
            workflow_id: input.workflow_id,
            repo_ids: JSON.stringify(input.repo_ids),
            owner_user_id: userId,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
    return getSource(row.id);
}

async function updateSource(
    projectId: string,
    id: number,
    patch: { labels?: string[] | undefined; workflow_id?: string | null | undefined; repo_ids?: string[] | undefined },
): Promise<ILinearSource | null> {
    if (!Number.isSafeInteger(id)) return null;
    if (patch.repo_ids) await assertProjectRepos(projectId, patch.repo_ids);
    if (patch.workflow_id) await assertTaskWorkflow(projectId, patch.workflow_id);
    const set = {
        ...(patch.labels !== undefined ? { labels: JSON.stringify(patch.labels) } : {}),
        ...(patch.workflow_id !== undefined ? { workflow_id: patch.workflow_id } : {}),
        ...(patch.repo_ids !== undefined ? { repo_ids: JSON.stringify(patch.repo_ids) } : {}),
    };
    if (Object.keys(set).length === 0) {
        const same = await sourceQuery().where('s.id', '=', id).where('s.project_id', '=', projectId).executeTakeFirst();
        return same ? toSource(same) : null;
    }
    const row = await db.updateTable('linear_sources').set(set).where('id', '=', id).where('project_id', '=', projectId).returning('id').executeTakeFirst();
    return row ? getSource(row.id) : null;
}

async function deleteSource(projectId: string, id: number): Promise<boolean> {
    if (!Number.isSafeInteger(id)) return false;
    const res = await db.deleteFrom('linear_sources').where('id', '=', id).where('project_id', '=', projectId).executeTakeFirst();
    return res.numDeletedRows > 0n;
}

export const linearSync = { connection, setKey, clearKey, listTeams, listSources, createSource, updateSource, deleteSource };
