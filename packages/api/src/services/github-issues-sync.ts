import type { IGithubIssueSource } from '@atlas/shared';
import { db } from '../db/kysely-client.js';
import { ApiError } from '../utils/errors.js';
import { credentialsService } from './credentials.js';
import { ghRequest } from './github-issues-api.js';
import { githubRepoSlug } from './github-host.js';
import { projectReposService } from './project-repos.js';
import { assertTaskWorkflow } from './tracker-common.js';

// GitHub Issues bridge (Wave 4b). A source = one project repo + the labels an
// issue must all carry; it syncs with the repo's own credential and its
// creator owns the Tasks it imports.

const MAX_SOURCES_PER_PROJECT = 20;

function sourceQuery() {
    return db
        .selectFrom('github_issue_sources as s')
        .leftJoin('users as u', 'u.id', 's.owner_user_id')
        .select([
            's.id',
            's.project_id',
            's.repo_id',
            's.labels',
            's.workflow_id',
            's.owner_user_id',
            'u.display_name as owner_name',
            's.last_sync_at',
            's.last_sync_ok',
            's.last_sync_message',
        ])
        .orderBy('s.id', 'asc');
}

type SourceRow = Awaited<ReturnType<ReturnType<typeof sourceQuery>['executeTakeFirstOrThrow']>>;

const toSource = (r: SourceRow): IGithubIssueSource => ({
    ...r,
    last_sync_at: r.last_sync_at ? new Date(r.last_sync_at).toISOString() : null,
});

async function listSources(projectId: string): Promise<IGithubIssueSource[]> {
    return (await sourceQuery().where('s.project_id', '=', projectId).execute()).map(toSource);
}

async function getSource(id: number): Promise<IGithubIssueSource> {
    return toSource(await sourceQuery().where('s.id', '=', id).executeTakeFirstOrThrow());
}

async function createSource(
    userId: string,
    projectId: string,
    input: { repo_id: string; labels: string[]; workflow_id: string | null },
): Promise<IGithubIssueSource> {
    const repo = (await projectReposService.list(projectId)).find((r) => r.id === input.repo_id);
    if (!repo) throw new ApiError('validation_error', `Repo ${input.repo_id} is not in this project`, 400);
    const slug = githubRepoSlug(repo.git_url);
    if (!slug) throw new ApiError('validation_error', `${repo.name} is not a GitHub repo`, 400);
    if (!repo.credential_id) {
        throw new ApiError('conflict', `Attach a GitHub credential to ${repo.name} on the Repos tab first`, 409);
    }
    if (input.workflow_id) await assertTaskWorkflow(projectId, input.workflow_id);
    const existing = await db
        .selectFrom('github_issue_sources')
        .select((eb) => eb.fn.countAll().as('n'))
        .where('project_id', '=', projectId)
        .executeTakeFirst();
    if (Number(existing?.n) >= MAX_SOURCES_PER_PROJECT) {
        throw new ApiError('conflict', `A project holds at most ${MAX_SOURCES_PER_PROJECT} GitHub Issues sources`, 409);
    }
    // One cheap probe so a credential that cannot see the repo's issues fails
    // here, not at the next poll. Unreachable or rate limited: save anyway
    // (the sync reports it).
    try {
        const token = await credentialsService.getToken(repo.credential_id);
        await ghRequest(token, 'GET', `/repos/${slug}/issues?per_page=1`);
    } catch (err) {
        if (err instanceof ApiError && (err.kind === 'credentials_invalid' || err.kind === 'not_found')) {
            throw new ApiError(
                'validation_error',
                `GitHub refused ${slug} with this repo's credential. It needs read and write access to Issues.`,
                400,
            );
        }
    }
    const row = await db
        .insertInto('github_issue_sources')
        .values({
            project_id: projectId,
            repo_id: repo.id,
            labels: JSON.stringify(input.labels),
            workflow_id: input.workflow_id,
            owner_user_id: userId,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
    return getSource(row.id);
}

async function updateSource(
    projectId: string,
    id: number,
    patch: { labels?: string[] | undefined; workflow_id?: string | null | undefined },
): Promise<IGithubIssueSource | null> {
    if (!Number.isSafeInteger(id)) return null;
    if (patch.workflow_id) await assertTaskWorkflow(projectId, patch.workflow_id);
    if (patch.labels === undefined && patch.workflow_id === undefined) {
        const same = await sourceQuery().where('s.id', '=', id).where('s.project_id', '=', projectId).executeTakeFirst();
        return same ? toSource(same) : null;
    }
    const row = await db
        .updateTable('github_issue_sources')
        .set({
            ...(patch.labels !== undefined ? { labels: JSON.stringify(patch.labels) } : {}),
            ...(patch.workflow_id !== undefined ? { workflow_id: patch.workflow_id } : {}),
        })
        .where('id', '=', id)
        .where('project_id', '=', projectId)
        .returning('id')
        .executeTakeFirst();
    return row ? getSource(row.id) : null;
}

async function deleteSource(projectId: string, id: number): Promise<boolean> {
    if (!Number.isSafeInteger(id)) return false;
    const res = await db
        .deleteFrom('github_issue_sources')
        .where('id', '=', id)
        .where('project_id', '=', projectId)
        .executeTakeFirst();
    return res.numDeletedRows > 0n;
}

export const githubIssuesSync = { listSources, createSource, updateSource, deleteSource };
