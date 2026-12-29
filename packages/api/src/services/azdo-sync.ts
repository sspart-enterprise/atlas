// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import type { IAzdoConnection, IAzdoProject, IAzdoQueryTestResult, IAzdoSource, IAzdoSyncResult, IAzdoUserQuery, IssueStatus } from '@atlas/shared';
import { sql } from 'kysely';
import { db } from '../db/kysely-client.js';
import { ApiError } from '../utils/errors.js';
import {
    type AzWorkItem,
    type AzdoCreds,
    type WorkItemQuery,
    connectionData,
    getWorkItems,
    listAreas as azListAreas,
    listProjects as azListProjects,
    listStates as azListStates,
    listWorkItems,
    postComment,
    queryWorkItemIds,
    setState,
    workItemUrl,
    workItemWhere,
} from './azdo-api.js';
import { externalLinks } from './external-links.js';
import { sendExternalForEach } from './external-notifications.js';
import { ISSUE_POLL_MINUTES, composeImported, emptyResult, errMsg, ownerEligible, sameFailure, stopsPass, summarize } from './issue-bridge.js';
import { notificationsService } from './notifications.js';
import { accessToken } from './oauth-connections.js';
import { projectReposService } from './project-repos.js';
import { tasksService } from './tasks.js';
import { type TrackerBridge, assertTaskWorkflow, milestoneLine, taskPullRequests, trackerLock } from './tracker-common.js';
import { type IUserQueryRow, expandPersonal, ownersOf, userQueries } from './tracker-personal.js';
import { open, seal } from './user-preferences.js';
import { workflowsService } from './workflows.js';

// Azure DevOps Boards bridge (ADR 0054): a copy of the Linear bridge (ADR 0046),
// not the issue-bridge engine. One org PAT, an Azure project + area path +
// types + repos per source, work items keyed by their org-wide id, and named
// states instead of state types. Differences from Linear are marked.

const MAX_SOURCES_PER_PROJECT = 20;
const NOT_CONNECTED = 'An org admin has to connect Azure DevOps first';
const EVENT_TYPE = 'azdo_sync';
const FAILURE_KEY = 'azdo.sync_failed';
/** States that end a work item in the standard processes; a source adds its own done state. */
const FINISHED = ['Closed', 'Done', 'Removed'];
const NOT_CONNECTED_SKIP = 'Source skipped: Azure DevOps is not connected.';
const CONNECT_AZDO = 'Connect Azure DevOps in Settings → Connections to sync your query.';
/** A comment Azure DevOps keeps refusing is given up after this many passes; a deleted work item at once. */
const MAX_PUSH_TRIES = 5;

const finishedStates = (s: Pick<IAzdoSource, 'done_state'>) => [...new Set([...FINISHED, s.done_state])];
const isFinished = (s: Pick<IAzdoSource, 'done_state'>, state: string) => finishedStates(s).some((f) => f.toLowerCase() === state.toLowerCase());
const ref = (id: number) => `AB#${id}`;

// ── The org's token ──────────────────────────────────────────────────────────

/** The org's URL and token, or null when none is set. The token never leaves the server except toward Azure DevOps. */
async function orgCreds(): Promise<AzdoCreds | null> {
    const row = await db.selectFrom('org_settings').select(['azdo_token_enc', 'azdo_org_url']).where('id', '=', 1).executeTakeFirst();
    const token = open(row?.azdo_token_enc ?? null);
    return token && row?.azdo_org_url ? { orgUrl: row.azdo_org_url, token } : null;
}

async function requireCreds(): Promise<AzdoCreds> {
    const c = await orgCreds();
    if (!c) throw new ApiError('conflict', NOT_CONNECTED, 409);
    return c;
}

/** A member's own OAuth token on the org (personal sources), or null when they haven't connected Azure DevOps. */
async function memberCreds(orgUrl: string, userId: string): Promise<AzdoCreds | null> {
    const token = await accessToken(userId, 'azure_devops');
    return token ? { orgUrl, token, bearer: true } : null;
}

async function connection(): Promise<IAzdoConnection> {
    const row = await db.selectFrom('org_settings').select(['azdo_token_enc', 'azdo_org_url', 'azdo_key_owner']).where('id', '=', 1).executeTakeFirst();
    return {
        configured: !!row?.azdo_token_enc,
        org_url: row?.azdo_token_enc ? row.azdo_org_url : null,
        key_owner_name: row?.azdo_token_enc ? row.azdo_key_owner : null,
    };
}

/** Probe the token, then seal it. A token Azure DevOps refuses is not saved; an unreachable org saves it with no owner name. */
async function setKey(orgUrl: string, token: string): Promise<IAzdoConnection> {
    let owner: string | null = null;
    try {
        owner = (await connectionData({ orgUrl, token })).key_owner_name;
    } catch (err) {
        if (err instanceof ApiError && err.kind === 'credentials_invalid') throw new ApiError('validation_error', 'Azure DevOps refused this access token', 400);
        // Unreachable, rate limited or an odd answer: save it; the next pass reports a bad token.
    }
    await db
        .updateTable('org_settings')
        .set({ azdo_token_enc: seal(token), azdo_org_url: orgUrl, azdo_key_owner: owner })
        .where('id', '=', 1)
        .execute();
    return connection();
}

/** Sources stay; each pass skips them until a token is set again. */
async function clearKey(): Promise<void> {
    await db.updateTable('org_settings').set({ azdo_token_enc: null, azdo_org_url: null, azdo_key_owner: null }).where('id', '=', 1).execute();
}

// ── Pickers (the Add source dialog) ──────────────────────────────────────────

async function listProjects(): Promise<IAzdoProject[]> {
    return azListProjects(await requireCreds());
}

async function listAreas(azdoProject: string): Promise<string[]> {
    return azListAreas(await requireCreds(), azdoProject);
}

/** The states every one of `types` has, in the first type's order: the done state must exist for each. */
async function listStates(azdoProject: string, types: string[]): Promise<string[]> {
    const c = await requireCreds();
    const lists = await Promise.all(types.map((t) => azListStates(c, azdoProject, t)));
    const [first = [], ...rest] = lists;
    return first.filter((s) => rest.every((l) => l.includes(s)));
}

// ── Sources ──────────────────────────────────────────────────────────────────

function sourceQuery() {
    return db
        .selectFrom('azdo_sources as s')
        .leftJoin('users as u', 'u.id', 's.owner_user_id')
        .select([
            's.id',
            's.project_id',
            's.azdo_project_id',
            's.azdo_project_name',
            's.area_path',
            's.work_item_types',
            's.done_state',
            's.workflow_id',
            's.repo_ids',
            's.owner_user_id',
            'u.display_name as owner_name',
            's.last_sync_at',
            's.last_sync_ok',
            's.last_sync_message',
            's.personal',
        ])
        .orderBy('s.id', 'asc');
}

type SourceRow = Awaited<ReturnType<ReturnType<typeof sourceQuery>['executeTakeFirstOrThrow']>>;

const toSource = (r: SourceRow): IAzdoSource => ({ ...r, last_sync_at: r.last_sync_at ? new Date(r.last_sync_at).toISOString() : null });

async function listSources(projectId: string): Promise<IAzdoSource[]> {
    return (await sourceQuery().where('s.project_id', '=', projectId).execute()).map(toSource);
}

async function getSource(id: number): Promise<IAzdoSource> {
    return toSource(await sourceQuery().where('s.id', '=', id).executeTakeFirstOrThrow());
}

async function assertProjectRepos(projectId: string, repoIds: string[]): Promise<void> {
    const repos = new Set((await projectReposService.list(projectId)).map((r) => r.id));
    for (const id of repoIds) {
        if (!repos.has(id)) throw new ApiError('validation_error', `Repo ${id} is not in this project`, 400);
    }
}

/** Unlike Linear, the area and done state are checked too: a typo would otherwise import nothing, silently. */
async function assertAreaAndState(c: AzdoCreds, azdoProjectId: string, s: { area_path: string; work_item_types: string[]; done_state: string }): Promise<void> {
    const areas = await azListAreas(c, azdoProjectId);
    if (!areas.some((a) => a.toLowerCase() === s.area_path.toLowerCase())) {
        throw new ApiError('validation_error', `Azure DevOps has no area ${s.area_path} in this project`, 400);
    }
    const states = await Promise.all(s.work_item_types.map((t) => azListStates(c, azdoProjectId, t)));
    s.work_item_types.forEach((t, i) => {
        if (!states[i]?.includes(s.done_state)) throw new ApiError('validation_error', `${t} has no state ${s.done_state}`, 400);
    });
}

async function createSource(
    userId: string,
    projectId: string,
    input: {
        azdo_project_id: string;
        area_path: string;
        work_item_types: string[];
        done_state: string;
        workflow_id: string | null;
        repo_ids: string[];
        personal?: boolean | undefined;
    },
): Promise<IAzdoSource> {
    const c = await requireCreds();
    await assertProjectRepos(projectId, input.repo_ids);
    const project = (await azListProjects(c)).find((p) => p.id === input.azdo_project_id);
    if (!project) throw new ApiError('validation_error', `Azure DevOps has no project ${input.azdo_project_id} for this token`, 400);
    await assertAreaAndState(c, project.id, input);
    if (input.workflow_id) await assertTaskWorkflow(projectId, input.workflow_id);
    const existing = await db
        .selectFrom('azdo_sources')
        .select((eb) => eb.fn.countAll().as('n'))
        .where('project_id', '=', projectId)
        .executeTakeFirst();
    if (Number(existing?.n) >= MAX_SOURCES_PER_PROJECT) {
        throw new ApiError('conflict', `A project holds at most ${MAX_SOURCES_PER_PROJECT} Azure DevOps sources`, 409);
    }
    const row = await db
        .insertInto('azdo_sources')
        .values({
            project_id: projectId,
            azdo_project_id: project.id,
            azdo_project_name: project.name,
            area_path: input.area_path,
            work_item_types: JSON.stringify(input.work_item_types),
            done_state: input.done_state,
            workflow_id: input.workflow_id,
            repo_ids: JSON.stringify(input.repo_ids),
            owner_user_id: userId,
            personal: input.personal ?? false,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
    return getSource(row.id);
}

async function updateSource(
    projectId: string,
    id: number,
    patch: {
        area_path?: string | undefined;
        work_item_types?: string[] | undefined;
        done_state?: string | undefined;
        workflow_id?: string | null | undefined;
        repo_ids?: string[] | undefined;
        personal?: boolean | undefined;
    },
): Promise<IAzdoSource | null> {
    if (!Number.isSafeInteger(id)) return null;
    const current = await sourceQuery().where('s.id', '=', id).where('s.project_id', '=', projectId).executeTakeFirst();
    if (!current) return null;
    if (patch.repo_ids) await assertProjectRepos(projectId, patch.repo_ids);
    if (patch.area_path !== undefined || patch.work_item_types !== undefined || patch.done_state !== undefined) {
        await assertAreaAndState(await requireCreds(), current.azdo_project_id, {
            area_path: patch.area_path ?? current.area_path,
            work_item_types: patch.work_item_types ?? current.work_item_types,
            done_state: patch.done_state ?? current.done_state,
        });
    }
    if (patch.workflow_id) await assertTaskWorkflow(projectId, patch.workflow_id);
    const set = {
        ...(patch.area_path !== undefined ? { area_path: patch.area_path } : {}),
        ...(patch.work_item_types !== undefined ? { work_item_types: JSON.stringify(patch.work_item_types) } : {}),
        ...(patch.done_state !== undefined ? { done_state: patch.done_state } : {}),
        ...(patch.workflow_id !== undefined ? { workflow_id: patch.workflow_id } : {}),
        ...(patch.repo_ids !== undefined ? { repo_ids: JSON.stringify(patch.repo_ids) } : {}),
        ...(patch.personal !== undefined ? { personal: patch.personal } : {}),
    };
    if (Object.keys(set).length === 0) return toSource(current);
    const row = await db.updateTable('azdo_sources').set(set).where('id', '=', id).where('project_id', '=', projectId).returning('id').executeTakeFirst();
    return row ? getSource(row.id) : null;
}

async function deleteSource(projectId: string, id: number): Promise<boolean> {
    if (!Number.isSafeInteger(id)) return false;
    const res = await db.deleteFrom('azdo_sources').where('id', '=', id).where('project_id', '=', projectId).executeTakeFirst();
    return res.numDeletedRows > 0n;
}

// ── Pull: Azure DevOps → Atlas ───────────────────────────────────────────────

type IssueRow = NonNullable<Awaited<ReturnType<typeof loadIssueRow>>>;

function loadIssueRow(workItemId: number) {
    return db
        .selectFrom('azdo_issues as a')
        .leftJoin('items as i', 'i.id', 'a.item_id')
        .selectAll('a')
        .select('i.project_id as item_project_id')
        .where('a.work_item_id', '=', workItemId)
        .executeTakeFirst();
}

interface Ctx {
    source: IAzdoSource;
    creds: AzdoCreds;
    result: IAzdoSyncResult;
    /** The member whose personal query this pass runs; null for a team source. */
    importer: string | null;
}

const taskTitle = (w: AzWorkItem) => `[${ref(w.id)}] ${w.title}`.slice(0, 500);
const urlOf = (c: Ctx, w: AzWorkItem) => workItemUrl(c.creds.orgUrl, w.team_project, w.id);

// Unlike Linear: no guest flag and no comment import. Everyone who can write under the area is an org member,
// and the area + type is the approval; the description is the only text read, and it is quoted.
function describe(c: Ctx, w: AzWorkItem): string {
    return composeImported({
        host: 'Azure DevOps',
        ref: ref(w.id),
        url: urlOf(c, w),
        repoName: '',
        scope: { label: 'Area', value: c.source.area_path },
        author: w.created_by,
        labels: w.type ? [w.type] : [],
        body: w.description,
        comments: [],
    });
}

async function importItem(c: Ctx, w: AzWorkItem): Promise<void> {
    const { source } = c;
    const description = describe(c, w);
    const title = taskTitle(w);
    const url = urlOf(c, w);
    const task = await tasksService.create({
        owner_user_id: source.owner_user_id,
        project_id: source.project_id,
        title,
        description,
        priority: 'normal',
        labels: w.type && w.type.length <= 40 ? [w.type] : [],
        repo_ids: source.repo_ids,
    });
    await db
        .insertInto('azdo_issues')
        .values({
            work_item_id: w.id,
            team_project: w.team_project,
            item_id: task.id,
            source_id: source.id,
            url,
            state: w.state,
            synced_title: title,
            synced_description: description,
            owner_user_id: c.importer,
        })
        .execute();
    await externalLinks.create({ itemId: task.id, linkKind: 'azdo_work_item', url, title: w.title, externalRef: ref(w.id) });
    c.result.imported++;

    let queuedOn: string | null = null;
    if (source.workflow_id) {
        try {
            await workflowsService.setItemWorkflow(task.id, source.workflow_id);
            queuedOn = (await workflowsService.get(source.workflow_id))?.name ?? null;
        } catch {
            /* the source went stale (workflow deleted/changed): fall through to "pick one" */
        }
    }
    if (queuedOn) c.result.queued++;
    else c.result.needs_workflow++;
    await notificationsService.create({
        event_type: EVENT_TYPE,
        message: queuedOn ? `${ref(w.id)} imported as ${task.id} and queued on ${queuedOn}` : `${ref(w.id)} imported as ${task.id}: pick a workflow for it`,
        kind: queuedOn ? 'update' : 'needs_you',
        issue_type: 'task',
        issue_id: task.id,
        project_id: source.project_id,
        agent_id: null,
    });
}

/** The work item moved to another Azure project (same id): keep the row and the Task's link current. */
async function followIdentity(c: Ctx, row: IssueRow, w: AzWorkItem, itemId: string): Promise<void> {
    const url = urlOf(c, w);
    if (row.team_project === w.team_project && row.url === url) return;
    await db.updateTable('azdo_issues').set({ team_project: w.team_project, url }).where('id', '=', row.id).execute();
    await db.updateTable('item_external_links').set({ url }).where('item_id', '=', itemId).where('link_kind', '=', 'azdo_work_item').execute();
}

/** Azure DevOps finished it before work started: the Task goes back to Draft. Any other state change is stored only. */
async function followState(c: Ctx, row: IssueRow, w: AzWorkItem, itemId: string): Promise<void> {
    if (row.state === w.state) return;
    await db.updateTable('azdo_issues').set({ state: w.state }).where('id', '=', row.id).execute();
    if (isFinished(c.source, row.state) || !isFinished(c.source, w.state) || row.done_synced_at !== null) return;
    const task = await tasksService.get(itemId);
    if (!task || (task.status !== 'ready' && task.status !== 'draft')) return;
    if (task.status === 'ready') await tasksService.transition(task.id, 'draft', true, null, `Azure DevOps: ${w.state}`);
    await notificationsService.create({
        event_type: EVENT_TYPE,
        message: `${ref(w.id)} was moved to ${w.state} in Azure DevOps: ${task.id} moved to Draft`,
        kind: 'update',
        issue_type: 'task',
        issue_id: task.id,
        project_id: task.project_id,
        agent_id: null,
    });
}

/** The text snapshot follows Azure DevOps until work starts, unless edited in Atlas. */
async function refreshItem(c: Ctx, row: IssueRow, w: AzWorkItem, itemId: string): Promise<void> {
    const task = await tasksService.get(itemId);
    if (!task || (task.status !== 'draft' && task.status !== 'ready')) return;
    const title = taskTitle(w);
    const description = describe(c, w);
    const patch = {
        ...(task.title === row.synced_title && task.title !== title ? { title } : {}),
        ...(task.description === row.synced_description && task.description !== description ? { description } : {}),
    };
    if (Object.keys(patch).length > 0) {
        await tasksService.update(task.id, patch);
        c.result.updated++;
    }
    if (title !== row.synced_title || description !== row.synced_description) {
        await db.updateTable('azdo_issues').set({ synced_title: title, synced_description: description }).where('id', '=', row.id).execute();
    }
}

const scopeOf = (source: IAzdoSource, since: string | null, clause: string | null = null): WorkItemQuery => ({
    areaPath: source.area_path,
    types: source.work_item_types,
    finished: finishedStates(source),
    since,
    clause,
});
/** Two minutes back from the last good pass's start: clock skew and Azure's indexing lag. */
const sinceOf = (watermark: string | Date | null | undefined) => (watermark ? new Date(new Date(watermark).getTime() - 2 * 60_000).toISOString() : null);

/** Why `userId` may not import into the source's project now, or null. */
async function ownerSkip(source: IAzdoSource, userId: string | null): Promise<'inactive' | 'ineligible' | null> {
    const owner = userId ? await db.selectFrom('users').select('status').where('id', '=', userId).executeTakeFirst() : undefined;
    if (owner?.status !== 'active') return 'inactive';
    if (!(await ownerEligible({ project_id: source.project_id, owner_user_id: userId }))) return 'ineligible';
    return null;
}

const queries = userQueries('azdo_user_queries', 'wiql');

/** One source's pull. Returns notes for the sync message; throws when Azure DevOps fails. */
async function pullSource(source: IAzdoSource, result: IAzdoSyncResult): Promise<string[]> {
    if (source.personal) return pullPersonal(source, result);
    const skip = await ownerSkip(source, source.owner_user_id);
    if (skip === 'inactive') return ['Source skipped: its owner is no longer active.'];
    if (skip === 'ineligible') return ['Source skipped: its owner can no longer own Tasks in this project.'];
    const creds = await orgCreds();
    if (!creds) return [NOT_CONNECTED_SKIP];
    const mark = await db.selectFrom('azdo_sources').select('watermark').where('id', '=', source.id).executeTakeFirst();
    await pullItems({ source, creds, result, importer: null }, scopeOf(source, sinceOf(mark?.watermark)));
    return [];
}

/**
 * A personal source: each member's clause on their own OAuth token, their own watermark and status, Tasks
 * they own. A member who can't sync now is recorded on their query and skipped; only a rate limit stops the pass.
 */
async function pullPersonal(source: IAzdoSource, result: IAzdoSyncResult): Promise<string[]> {
    const org = await orgCreds();
    if (!org) return [NOT_CONNECTED_SKIP];
    let skipped = 0;
    for (const member of expandPersonal([source], await queries.list([source.id]))) {
        const q = member.query as IUserQueryRow; // expandPersonal gives every personal row its query
        const startedAt = new Date();
        const mine = emptyResult();
        try {
            const skip = await ownerSkip(source, q.user_id);
            const creds = skip ? null : await memberCreds(org.orgUrl, q.user_id);
            if (!creds) {
                await queries.record(q.user_id, source.id, false, skip ? 'Skipped: you can no longer own Tasks in this project.' : CONNECT_AZDO, startedAt);
                skipped++;
                continue;
            }
            const since = sinceOf(await queries.watermark(q.user_id, source.id));
            await pullItems({ source: member, creds, result: mine, importer: q.user_id }, scopeOf(source, since, q.query));
            await queries.record(q.user_id, source.id, true, summarize(mine), startedAt);
        } catch (err) {
            await queries.record(q.user_id, source.id, false, errMsg(err), startedAt);
            if (err instanceof ApiError && err.kind === 'rate_limited') throw err;
            skipped++;
        } finally {
            for (const k of Object.keys(mine) as (keyof IAzdoSyncResult)[]) result[k] += mine[k];
        }
    }
    return skipped > 0 ? [`${skipped} member quer${skipped === 1 ? 'y' : 'ies'} skipped; each says why on its My query row.`] : [];
}

async function pullItems(c: Ctx, scope: WorkItemQuery): Promise<void> {
    const { source } = c;
    const items = await listWorkItems(c.creds, source.azdo_project_id, scope);
    for (const w of items) {
        const row = await loadIssueRow(w.id);
        if (!row) {
            if (!isFinished(source, w.state)) await importItem(c, w);
            continue;
        }
        if (row.item_id === null) continue;
        await followIdentity(c, row, w, row.item_id);
        if (row.source_id !== null && row.source_id !== source.id) continue;
        // One work item is one Task: another member's import of it is theirs to refresh.
        if (c.importer !== null && row.owner_user_id !== null && row.owner_user_id !== c.importer) continue;
        if (row.source_id === null) {
            if (row.item_project_id !== source.project_id) continue;
            await db.updateTable('azdo_issues').set({ source_id: source.id }).where('id', '=', row.id).execute();
        }
        await followState(c, row, w, row.item_id);
        await refreshItem(c, row, w, row.item_id);
    }
}

/** As Linear's: the watermark moves to a successful pass's start; `quiet` (a deliberate Disconnect) notifies nobody. */
async function recordSync(source: IAzdoSource, ok: boolean, message: string, startedAt: Date, opts: { quiet?: boolean } = {}): Promise<void> {
    const text = message.slice(0, 2_000);
    await db
        .updateTable('azdo_sources')
        .set({
            last_sync_at: startedAt.toISOString(),
            last_sync_ok: ok,
            last_sync_message: text,
            ...(ok ? { watermark: startedAt.toISOString() } : {}),
        })
        .where('id', '=', source.id)
        .execute();
    if (ok || opts.quiet || sameFailure(source, text)) return;
    const ownerCanAct = await ownerEligible(source);
    const n = await notificationsService.create({
        event_type: EVENT_TYPE,
        message: `Azure DevOps sync failed for ${source.area_path}: ${text}`,
        event_key: FAILURE_KEY,
        kind: 'needs_you',
        agent_id: null,
        link_url: `/projects/${source.project_id}?tab=jira`,
        ...(ownerCanAct ? { user_id: source.owner_user_id } : { project_id: source.project_id }),
    });
    await sendExternalForEach(n, FAILURE_KEY).catch(() => {
        /* outward delivery is best-effort; the row and the log carry it */
    });
}

async function syncSource(source: IAzdoSource, result: IAzdoSyncResult): Promise<void> {
    const startedAt = new Date();
    try {
        const notes = await pullSource(source, result);
        const skipped = notes.some((n) => n.startsWith('Source skipped'));
        await recordSync(source, !skipped, skipped ? notes.join(' ') : [summarize(result), ...notes].join(' '), startedAt, {
            quiet: notes.includes(NOT_CONNECTED_SKIP),
        });
    } catch (err) {
        await recordSync(source, false, errMsg(err), startedAt);
        throw err;
    }
}

// ── Push: Atlas → Azure DevOps ───────────────────────────────────────────────

async function noteOnSource(sourceId: number | null, note: string): Promise<void> {
    if (sourceId === null) return;
    await db
        .updateTable('azdo_sources')
        .set({ last_sync_message: sql<string>`left(concat_ws(' ', last_sync_message, ${note}::text), 2000)` })
        .where('id', '=', sourceId)
        .where(sql<boolean>`position(${note}::text in coalesce(last_sync_message, '')) = 0`)
        .execute();
}

const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

async function headline(taskId: string, status: Exclude<IssueStatus, 'draft'>, workflowId: string | null, prUrl: string | null): Promise<string> {
    const wf = status === 'ready' && workflowId ? await workflowsService.get(workflowId) : null;
    const line = milestoneLine(status, wf?.name ?? null);
    if (status !== 'in_review' && status !== 'done') return line;
    const prs = (await taskPullRequests(taskId, prUrl)).map((p) => (p.pr_state ? `${p.url} (${p.pr_state})` : p.url));
    return prs.length === 0 ? line : `${line} Pull request${prs.length > 1 ? 's' : ''}: ${prs.join(', ')}`;
}

/** Milestone comments for every Task whose status moved since the last post; set the done state at done. */
async function push(projectId: string | null, result: IAzdoSyncResult): Promise<void> {
    const creds = await orgCreds();
    if (!creds) return;
    const rows = await db
        .selectFrom('azdo_issues as g')
        .innerJoin('items as i', 'i.id', 'g.item_id')
        .leftJoin('azdo_sources as s', 's.id', 'g.source_id')
        .select([
            'g.id',
            'g.work_item_id',
            'g.team_project',
            'g.source_id',
            'g.done_synced_at',
            'g.push_failures',
            'g.owner_user_id',
            's.done_state',
            'i.id as task_id',
            'i.status',
            'i.pr_url',
            'i.workflow_id',
        ])
        .where((eb) => eb('i.status', 'is distinct from', eb.ref('g.pushed_status')))
        .where((eb) => eb.or([eb('g.done_synced_at', 'is', null), eb('i.status', '!=', 'done')]))
        .$if(projectId !== null, (q) => q.where('i.project_id', '=', projectId as string))
        .orderBy('g.id')
        .execute();
    // A personal import posts as the member who imported it; the org token when they've since disconnected.
    const tokens = new Map<string, AzdoCreds>();
    const credsOf = async (userId: string | null): Promise<AzdoCreds> => {
        if (userId === null) return creds;
        if (!tokens.has(userId)) tokens.set(userId, (await memberCreds(creds.orgUrl, userId).catch(() => null)) ?? creds);
        return tokens.get(userId) ?? creds;
    };
    for (const r of rows) {
        const status = r.status as IssueStatus;
        const label = ref(r.work_item_id);
        const c = await credsOf(r.owner_user_id);
        // One member's refused token stops only their rows, not the pass.
        const stops = (err: unknown) => stopsPass(err) && !(c.bearer && err instanceof ApiError && err.kind === 'credentials_invalid');
        if (status === 'draft') {
            await db.updateTable('azdo_issues').set({ pushed_status: 'draft' }).where('id', '=', r.id).execute();
            continue;
        }
        try {
            const reopened = r.done_synced_at !== null ? 'reopened, ' : '';
            // Azure DevOps comments are HTML.
            const body = `<b>Atlas ${escapeHtml(r.task_id)}</b>: ${escapeHtml(`${reopened}${await headline(r.task_id, status, r.workflow_id, r.pr_url)}`)}`;
            await postComment(c, r.team_project, r.work_item_id, body);
            result.comments_posted++;
            await db
                .updateTable('azdo_issues')
                .set({ pushed_status: status, done_synced_at: status === 'done' ? new Date().toISOString() : null, push_failures: 0 })
                .where('id', '=', r.id)
                .execute();
        } catch (err) {
            const gone = err instanceof ApiError && err.kind === 'not_found';
            const refused = gone || (err instanceof ApiError && err.kind === 'validation_error');
            const giveUp = gone || (refused && r.push_failures + 1 >= MAX_PUSH_TRIES);
            if (refused) {
                await db
                    .updateTable('azdo_issues')
                    .set(giveUp ? { pushed_status: status, push_failures: 0 } : { push_failures: r.push_failures + 1 })
                    .where('id', '=', r.id)
                    .execute();
            }
            await noteOnSource(r.source_id, `Could not comment on ${label}: ${errMsg(err)}${giveUp ? ' (gave up on this update)' : ''}`);
            if (stops(err)) break;
            continue;
        }
        // An orphaned row has no source, so no done state: it gets the comment only.
        if (status !== 'done' || !r.done_state) continue;
        // done_synced_at is set, so a failed move is reported, not retried (retrying would re-post the final comment).
        try {
            await setState(c, r.work_item_id, r.done_state);
            // Set before the next pull sees it, so the move is not followed back as a new transition.
            await db.updateTable('azdo_issues').set({ state: r.done_state }).where('id', '=', r.id).execute();
        } catch (err) {
            await noteOnSource(r.source_id, `Could not move ${label} to ${r.done_state}: ${errMsg(err)}`);
            if (stops(err)) break;
        }
    }
}

// ── A member's own query on a personal source ────────────────────────────────

async function personalSource(id: number): Promise<IAzdoSource> {
    const row = Number.isSafeInteger(id) ? await sourceQuery().where('s.id', '=', id).executeTakeFirst() : undefined;
    if (!row) throw new ApiError('not_found', 'Source not found', 404);
    if (!row.personal) throw new ApiError('validation_error', 'This source is not personal: its project admins set its scope', 400);
    return toSource(row);
}

const toUserQuery = (r: IUserQueryRow): IAzdoUserQuery => ({
    source_id: r.source_id,
    wiql: r.query,
    workflow_id: r.workflow_id,
    last_sync_at: r.last_sync_at,
    last_sync_ok: r.last_sync_ok,
    last_sync_message: r.last_sync_message,
    created_at: r.created_at,
});

async function requireMemberCreds(userId: string): Promise<AzdoCreds> {
    const c = await memberCreds((await requireCreds()).orgUrl, userId);
    if (!c) throw new ApiError('validation_error', CONNECT_AZDO, 400);
    return c;
}

/** Runs the scope AND the clause on the member's token; Azure's own complaint comes back as a 400. */
async function matchingIds(userId: string, source: IAzdoSource, clause: string, top?: number): Promise<number[]> {
    const c = await requireMemberCreds(userId);
    try {
        return await queryWorkItemIds(c, source.azdo_project_id, scopeOf(source, null, clause), top);
    } catch (err) {
        if (err instanceof ApiError && err.kind === 'validation_error') {
            throw new ApiError('validation_error', `Azure DevOps rejects this query: ${err.message.replace(/^Azure DevOps: /, '')}`, 400);
        }
        throw err;
    }
}

async function getMyQuery(userId: string, sourceId: number): Promise<IAzdoUserQuery | null> {
    await personalSource(sourceId);
    const r = await queries.get(userId, sourceId);
    return r ? toUserQuery(r) : null;
}

/** `workflowId` undefined keeps the saved choice; null is the source's team workflow. */
async function setMyQuery(userId: string, sourceId: number, wiql: string, workflowId?: string | null): Promise<IAzdoUserQuery> {
    const source = await personalSource(sourceId);
    return toUserQuery(await queries.set(userId, source, wiql, workflowId, async () => void (await matchingIds(userId, source, wiql, 1))));
}

async function deleteMyQuery(userId: string, sourceId: number): Promise<boolean> {
    await personalSource(sourceId);
    return queries.remove(userId, sourceId);
}

/** What the scope AND this clause (or the saved one) matches now, on the caller's own connection. */
async function testMyQuery(userId: string, sourceId: number, wiql: string | undefined): Promise<IAzdoQueryTestResult> {
    const source = await personalSource(sourceId);
    const clause = wiql ?? (await queries.get(userId, sourceId))?.query;
    if (!clause) throw new ApiError('validation_error', 'Enter your query first', 400);
    const ids = await matchingIds(userId, source, clause);
    const first = ids.slice(0, 10);
    const [items, owners] = await Promise.all([getWorkItems(await requireMemberCreds(userId), first), ownersOf('azdo_issues', 'work_item_id', first, userId)]);
    return {
        wiql: workItemWhere(scopeOf(source, null, clause)),
        count: ids.length,
        items: items.map((w) => ({ id: w.id, title: w.title, owned_by: owners.get(String(w.id)) ?? null })),
    };
}

// ── Orchestration ────────────────────────────────────────────────────────────

const lock = trackerLock('atlas:trackers:azdo');

/** The scheduler's minute tick: pull the sources that are due, then push. Never throws. */
async function tick(now: Date = new Date()): Promise<void> {
    try {
        await lock.tick(async () => {
            const due = (await sourceQuery().execute())
                .map(toSource)
                .filter((s) => !s.last_sync_at || now.getTime() - Date.parse(s.last_sync_at) >= ISSUE_POLL_MINUTES * 60_000);
            const result = emptyResult();
            for (const source of due) {
                try {
                    await syncSource(source, result);
                } catch (err) {
                    if (err instanceof ApiError && err.kind === 'rate_limited') break;
                }
            }
            await push(null, result);
        });
    } catch {
        // Errors are recorded on the sources; the scheduler must keep going.
    }
}

/** A project's "Sync now": pull every source now, then push that project's Tasks. */
async function syncProject(projectId: string): Promise<IAzdoSyncResult> {
    return lock.exclusive(async () => {
        const sources = await listSources(projectId);
        if (sources.length === 0) throw new ApiError('validation_error', 'Add an Azure DevOps source on this project first', 400);
        const result = emptyResult();
        let failure: unknown = null;
        let synced = 0;
        for (const source of sources) {
            try {
                await syncSource(source, result);
                synced++;
            } catch (err) {
                failure ??= err;
                if (err instanceof ApiError && err.kind === 'rate_limited') break;
            }
        }
        await push(projectId, result);
        if (synced === 0) throw failure;
        return result;
    });
}

export const azdoSync = {
    connection,
    setKey,
    clearKey,
    listProjects,
    listAreas,
    listStates,
    listSources,
    createSource,
    updateSource,
    deleteSource,
    getMyQuery,
    setMyQuery,
    deleteMyQuery,
    testMyQuery,
    syncProject,
    tick,
} satisfies TrackerBridge & Record<string, unknown>;
