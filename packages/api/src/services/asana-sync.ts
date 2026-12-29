// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import type {
    IAsanaConnection,
    IAsanaProject,
    IAsanaQueryTestResult,
    IAsanaSource,
    IAsanaSyncResult,
    IAsanaUserFilter,
    IAsanaUserQuery,
    IssueStatus,
} from '@atlas/shared';
import { sql } from 'kysely';
import { db } from '../db/kysely-client.js';
import { ApiError } from '../utils/errors.js';
import { type AsTask, completeTask, listProjects as asListProjects, listSections as asListSections, listTasks, me, postStory } from './asana-api.js';
import { externalLinks } from './external-links.js';
import { sendExternalForEach } from './external-notifications.js';
import { ISSUE_POLL_MINUTES, composeImported, emptyResult, errMsg, ownerEligible, sameFailure, stopsPass, summarize } from './issue-bridge.js';
import { notificationsService } from './notifications.js';
import { accessToken, connectedAccount } from './oauth-connections.js';
import { projectReposService } from './project-repos.js';
import { tasksService } from './tasks.js';
import { type TrackerBridge, assertTaskWorkflow, milestoneLine, taskPullRequests, trackerLock } from './tracker-common.js';
import { type IUserQueryRow, expandPersonal, ownersOf, userQueries } from './tracker-personal.js';
import { open, seal } from './user-preferences.js';
import { workflowsService } from './workflows.js';

// Asana bridge (ADR 0053), a copy of the Linear bridge (ADR 0046) with Asana's
// shapes: an org token + workspace, an Asana project (+ section, tags) per
// source, tasks keyed by gid, `completed` instead of state types. Not on the
// issue-bridge engine, for Linear's reasons.

const MAX_SOURCES_PER_PROJECT = 20;
const NOT_CONNECTED = 'An org admin has to connect Asana first';
const EVENT_TYPE = 'asana_sync';
const FAILURE_KEY = 'asana.sync_failed';
const NOT_CONNECTED_SKIP = 'Source skipped: Asana is not connected.';
const CONNECT_ASANA = 'Connect Asana in Settings → Connections to sync your query.';
/** A comment Asana keeps refusing is given up after this many passes; a deleted task is given up at once. */
const MAX_PUSH_TRIES = 5;

// ── The org's token ──────────────────────────────────────────────────────────

/** The org's Asana token and workspace, or null when none is set. The token never leaves the server except toward Asana. */
async function orgToken(): Promise<{ token: string; workspaceGid: string | null } | null> {
    const row = await db.selectFrom('org_settings').select(['asana_token_enc', 'asana_workspace_gid']).where('id', '=', 1).executeTakeFirst();
    const token = open(row?.asana_token_enc ?? null);
    return token ? { token, workspaceGid: row?.asana_workspace_gid ?? null } : null;
}

async function requireToken(): Promise<string> {
    const t = await orgToken();
    if (!t) throw new ApiError('conflict', NOT_CONNECTED, 409);
    return t.token;
}

/** A member's own OAuth token and Asana user gid (personal sources), or null when they haven't connected Asana. */
async function memberAuth(userId: string): Promise<{ token: string; gid: string | null } | null> {
    const token = await accessToken(userId, 'asana');
    return token ? { token, gid: (await connectedAccount(userId, 'asana'))?.account_id ?? null } : null;
}

async function connection(): Promise<IAsanaConnection> {
    const row = await db
        .selectFrom('org_settings')
        .select(['asana_token_enc', 'asana_workspace_name', 'asana_key_owner'])
        .where('id', '=', 1)
        .executeTakeFirst();
    return {
        configured: !!row?.asana_token_enc,
        workspace_name: row?.asana_token_enc ? row.asana_workspace_name : null,
        key_owner_name: row?.asana_token_enc ? row.asana_key_owner : null,
    };
}

/**
 * Probe the token, pick its workspace, then seal it. Unlike Linear an unreachable Asana saves nothing: without
 * the workspace gid the token could list no projects.
 */
async function setToken(token: string, workspaceGid?: string): Promise<IAsanaConnection> {
    let who: Awaited<ReturnType<typeof me>>;
    try {
        who = await me(token);
    } catch (err) {
        if (err instanceof ApiError && err.kind === 'credentials_invalid') throw new ApiError('validation_error', 'Asana refused this token', 400);
        throw err;
    }
    const ws = workspaceGid ? who.workspaces.find((w) => w.gid === workspaceGid) : who.workspaces[0];
    if (!ws) {
        throw new ApiError('validation_error', workspaceGid ? `This token has no Asana workspace ${workspaceGid}` : 'This token has no Asana workspace', 400);
    }
    await db
        .updateTable('org_settings')
        .set({ asana_token_enc: seal(token), asana_workspace_gid: ws.gid, asana_workspace_name: ws.name, asana_key_owner: who.key_owner_name })
        .where('id', '=', 1)
        .execute();
    return connection();
}

/** Sources stay; each pass skips them until a token is set again. */
async function clearToken(): Promise<void> {
    await db
        .updateTable('org_settings')
        .set({ asana_token_enc: null, asana_workspace_gid: null, asana_workspace_name: null, asana_key_owner: null })
        .where('id', '=', 1)
        .execute();
}

async function requireWorkspace(): Promise<{ token: string; workspaceGid: string }> {
    const t = await orgToken();
    if (!t) throw new ApiError('conflict', NOT_CONNECTED, 409);
    if (!t.workspaceGid) throw new ApiError('conflict', 'Reconnect Asana: no workspace is known for its token', 409);
    return { token: t.token, workspaceGid: t.workspaceGid };
}

/** The workspace's unarchived projects (the Add source dialog). */
async function listProjects(): Promise<IAsanaProject[]> {
    const { token, workspaceGid } = await requireWorkspace();
    return asListProjects(token, workspaceGid);
}

async function listSections(asanaProjectGid: string): Promise<IAsanaProject[]> {
    return asListSections(await requireToken(), asanaProjectGid);
}

// ── Sources ──────────────────────────────────────────────────────────────────

function sourceQuery() {
    return db
        .selectFrom('asana_sources as s')
        .leftJoin('users as u', 'u.id', 's.owner_user_id')
        .select([
            's.id',
            's.project_id',
            's.asana_project_gid',
            's.asana_project_name',
            's.section_gid',
            's.section_name',
            's.tags',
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

const toSource = (r: SourceRow): IAsanaSource => ({ ...r, last_sync_at: r.last_sync_at ? new Date(r.last_sync_at).toISOString() : null });

async function listSources(projectId: string): Promise<IAsanaSource[]> {
    return (await sourceQuery().where('s.project_id', '=', projectId).execute()).map(toSource);
}

async function getSource(id: number): Promise<IAsanaSource> {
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
    input: {
        asana_project_gid: string;
        section_gid: string | null;
        tags: string[];
        workflow_id: string | null;
        repo_ids: string[];
        personal?: boolean | undefined;
    },
): Promise<IAsanaSource> {
    const { token, workspaceGid } = await requireWorkspace();
    await assertProjectRepos(projectId, input.repo_ids);
    // The names are read from Asana, so an unreachable Asana refuses the source.
    const project = (await asListProjects(token, workspaceGid)).find((p) => p.gid === input.asana_project_gid);
    if (!project) throw new ApiError('validation_error', `Asana has no project ${input.asana_project_gid} in this workspace`, 400);
    let section: IAsanaProject | null = null;
    if (input.section_gid) {
        section = (await asListSections(token, project.gid)).find((s) => s.gid === input.section_gid) ?? null;
        if (!section) throw new ApiError('validation_error', `${project.name} has no section ${input.section_gid}`, 400);
    }
    if (input.workflow_id) await assertTaskWorkflow(projectId, input.workflow_id);
    const existing = await db
        .selectFrom('asana_sources')
        .select((eb) => eb.fn.countAll().as('n'))
        .where('project_id', '=', projectId)
        .executeTakeFirst();
    if (Number(existing?.n) >= MAX_SOURCES_PER_PROJECT) {
        throw new ApiError('conflict', `A project holds at most ${MAX_SOURCES_PER_PROJECT} Asana sources`, 409);
    }
    const row = await db
        .insertInto('asana_sources')
        .values({
            project_id: projectId,
            asana_project_gid: project.gid,
            asana_project_name: project.name,
            section_gid: section?.gid ?? null,
            section_name: section?.name ?? null,
            tags: JSON.stringify(input.tags),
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
    patch: { tags?: string[] | undefined; workflow_id?: string | null | undefined; repo_ids?: string[] | undefined; personal?: boolean | undefined },
): Promise<IAsanaSource | null> {
    if (!Number.isSafeInteger(id)) return null;
    if (patch.repo_ids) await assertProjectRepos(projectId, patch.repo_ids);
    if (patch.workflow_id) await assertTaskWorkflow(projectId, patch.workflow_id);
    const set = {
        ...(patch.tags !== undefined ? { tags: JSON.stringify(patch.tags) } : {}),
        ...(patch.workflow_id !== undefined ? { workflow_id: patch.workflow_id } : {}),
        ...(patch.repo_ids !== undefined ? { repo_ids: JSON.stringify(patch.repo_ids) } : {}),
        ...(patch.personal !== undefined ? { personal: patch.personal } : {}),
    };
    if (Object.keys(set).length === 0) {
        const same = await sourceQuery().where('s.id', '=', id).where('s.project_id', '=', projectId).executeTakeFirst();
        return same ? toSource(same) : null;
    }
    const row = await db.updateTable('asana_sources').set(set).where('id', '=', id).where('project_id', '=', projectId).returning('id').executeTakeFirst();
    return row ? getSource(row.id) : null;
}

async function deleteSource(projectId: string, id: number): Promise<boolean> {
    if (!Number.isSafeInteger(id)) return false;
    const res = await db.deleteFrom('asana_sources').where('id', '=', id).where('project_id', '=', projectId).executeTakeFirst();
    return res.numDeletedRows > 0n;
}

// ── Pull: Asana → Atlas ──────────────────────────────────────────────────────

type TaskRow = NonNullable<Awaited<ReturnType<typeof loadTaskRow>>>;

function loadTaskRow(gid: string) {
    return db
        .selectFrom('asana_tasks as a')
        .leftJoin('items as i', 'i.id', 'a.item_id')
        .selectAll('a')
        .select('i.project_id as item_project_id')
        .where('a.task_gid', '=', gid)
        .executeTakeFirst();
}

interface Ctx {
    source: IAsanaSource;
    token: string;
    result: IAsanaSyncResult;
    /** The member whose personal filter this pass runs; null for a team source. */
    importer: string | null;
}

const taskTitle = (t: AsTask) => t.name.slice(0, 500);
/** How messages name a task: Asana has no short key. */
const ref = (t: AsTask) => `"${t.name.length > 60 ? `${t.name.slice(0, 60)}…` : t.name}"`;

/** In the source's section (if it names one) and carrying every tag (ignoring case). */
function matches(source: IAsanaSource, t: AsTask): boolean {
    if (source.section_gid && !t.memberships.some((m) => m.section?.gid === source.section_gid)) return false;
    const has = new Set(t.tags.map((x) => x.name.toLowerCase()));
    return source.tags.every((tag) => has.has(tag.toLowerCase()));
}

/** A member's filter: every condition it sets holds. `meGid` is their Asana user gid ("me"). */
function matchesFilter(f: IAsanaUserFilter, t: AsTask, meGid: string | null): boolean {
    if (f.assignee === 'me' && (!meGid || t.assignee?.gid !== meGid)) return false;
    const has = new Set(t.tags.map((x) => x.name.toLowerCase()));
    if (!f.tags.every((tag) => has.has(tag.toLowerCase()))) return false;
    const sec = f.section?.toLowerCase();
    return !sec || t.memberships.some((m) => m.section?.gid === f.section || m.section?.name?.toLowerCase() === sec);
}

/** The Task description: the task's notes, quoted. */
function describe(c: Ctx, t: AsTask): string {
    return composeImported({
        host: 'Asana',
        noun: 'task',
        ref: t.name,
        url: t.permalink_url,
        repoName: '',
        scope: { label: 'Project', value: c.source.section_name ? `${c.source.asana_project_name} › ${c.source.section_name}` : c.source.asana_project_name },
        labels: t.tags.map((x) => x.name),
        body: t.notes,
        comments: [],
    });
}

async function importTask(c: Ctx, t: AsTask): Promise<void> {
    const { source } = c;
    const description = describe(c, t);
    const title = taskTitle(t);
    const tags = t.tags.map((x) => x.name);
    const task = await tasksService.create({
        owner_user_id: source.owner_user_id,
        project_id: source.project_id,
        title,
        description,
        priority: 'normal',
        labels: tags.filter((l) => l.length <= 40).slice(0, 20),
        repo_ids: source.repo_ids,
    });
    await db
        .insertInto('asana_tasks')
        .values({
            task_gid: t.gid,
            item_id: task.id,
            source_id: source.id,
            url: t.permalink_url,
            completed: t.completed,
            synced_title: title,
            synced_description: description,
            owner_user_id: c.importer,
        })
        .execute();
    await externalLinks.create({ itemId: task.id, linkKind: 'asana_task', url: t.permalink_url, title: t.name, externalRef: t.gid });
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
        message: queuedOn ? `Asana task ${ref(t)} imported as ${task.id} and queued on ${queuedOn}` : `Asana task ${ref(t)} imported as ${task.id}: pick a workflow for it`,
        kind: queuedOn ? 'update' : 'needs_you',
        issue_type: 'task',
        issue_id: task.id,
        project_id: source.project_id,
        agent_id: null,
    });
}

/** Asana completed it before work started: the Task goes back to Draft. Reopening in Asana is stored only. */
async function followCompleted(row: TaskRow, t: AsTask, itemId: string): Promise<void> {
    if (row.completed === t.completed) return;
    await db.updateTable('asana_tasks').set({ completed: t.completed }).where('id', '=', row.id).execute();
    if (!t.completed || row.done_synced_at !== null) return;
    const task = await tasksService.get(itemId);
    if (!task || (task.status !== 'ready' && task.status !== 'draft')) return;
    if (task.status === 'ready') await tasksService.transition(task.id, 'draft', true, null, 'Asana: completed');
    await notificationsService.create({
        event_type: EVENT_TYPE,
        message: `Asana task ${ref(t)} was completed in Asana: ${task.id} moved to Draft`,
        kind: 'update',
        issue_type: 'task',
        issue_id: task.id,
        project_id: task.project_id,
        agent_id: null,
    });
}

/** The text snapshot follows Asana until work starts, unless edited in Atlas. */
async function refreshTask(c: Ctx, row: TaskRow, t: AsTask, itemId: string): Promise<void> {
    const task = await tasksService.get(itemId);
    if (!task || (task.status !== 'draft' && task.status !== 'ready')) return;
    const title = taskTitle(t);
    const description = describe(c, t);
    const patch = {
        ...(task.title === row.synced_title && task.title !== title ? { title } : {}),
        ...(task.description === row.synced_description && task.description !== description ? { description } : {}),
    };
    if (Object.keys(patch).length > 0) {
        await tasksService.update(task.id, patch);
        c.result.updated++;
    }
    if (title !== row.synced_title || description !== row.synced_description) {
        await db.updateTable('asana_tasks').set({ synced_title: title, synced_description: description }).where('id', '=', row.id).execute();
    }
}

/** Two minutes back from the last good pass's start: clock skew. */
const sinceOf = (watermark: string | Date | null | undefined) => (watermark ? new Date(new Date(watermark).getTime() - 2 * 60_000).toISOString() : null);

/** Why `userId` may not import into the source's project now, or null. */
async function ownerSkip(source: IAsanaSource, userId: string | null): Promise<'inactive' | 'ineligible' | null> {
    const owner = userId ? await db.selectFrom('users').select('status').where('id', '=', userId).executeTakeFirst() : undefined;
    if (owner?.status !== 'active') return 'inactive';
    if (!(await ownerEligible({ project_id: source.project_id, owner_user_id: userId }))) return 'ineligible';
    return null;
}

const queries = userQueries('asana_user_queries', 'filter');
const parseFilter = (text: string) => JSON.parse(text) as IAsanaUserFilter; // stored normalized by SetAsanaUserQuerySchema

/** One source's pull. Returns notes for the sync message; throws when Asana fails. */
async function pullSource(source: IAsanaSource, result: IAsanaSyncResult): Promise<string[]> {
    if (source.personal) return pullPersonal(source, result);
    const skip = await ownerSkip(source, source.owner_user_id);
    if (skip === 'inactive') return ['Source skipped: its owner is no longer active.'];
    if (skip === 'ineligible') return ['Source skipped: its owner can no longer own Tasks in this project.'];
    const t = await orgToken();
    if (!t) return [NOT_CONNECTED_SKIP];
    // The last complete pass's start, not the last attempt's: a task completed during an outage is still listed.
    const mark = await db.selectFrom('asana_sources').select('watermark').where('id', '=', source.id).executeTakeFirst();
    await pullTasks({ source, token: t.token, result, importer: null }, sinceOf(mark?.watermark), () => true);
    return [];
}

/**
 * A personal source: each member's filter on their own OAuth token, their own watermark and status, Tasks
 * they own. A member who can't sync now is recorded on their query and skipped; only a rate limit stops the pass.
 */
async function pullPersonal(source: IAsanaSource, result: IAsanaSyncResult): Promise<string[]> {
    if (!(await orgToken())) return [NOT_CONNECTED_SKIP];
    let skipped = 0;
    for (const member of expandPersonal([source], await queries.list([source.id]))) {
        const q = member.query as IUserQueryRow; // expandPersonal gives every personal row its query
        const startedAt = new Date();
        const mine = emptyResult();
        try {
            const skip = await ownerSkip(source, q.user_id);
            const auth = skip ? null : await memberAuth(q.user_id);
            if (!auth) {
                await queries.record(q.user_id, source.id, false, skip ? 'Skipped: you can no longer own Tasks in this project.' : CONNECT_ASANA, startedAt);
                skipped++;
                continue;
            }
            const filter = parseFilter(q.query);
            const since = sinceOf(await queries.watermark(q.user_id, source.id));
            await pullTasks({ source: member, token: auth.token, result: mine, importer: q.user_id }, since, (t) => matchesFilter(filter, t, auth.gid));
            await queries.record(q.user_id, source.id, true, summarize(mine), startedAt);
        } catch (err) {
            await queries.record(q.user_id, source.id, false, errMsg(err), startedAt);
            if (err instanceof ApiError && err.kind === 'rate_limited') throw err;
            skipped++;
        } finally {
            for (const k of Object.keys(mine) as (keyof IAsanaSyncResult)[]) result[k] += mine[k];
        }
    }
    return skipped > 0 ? [`${skipped} member quer${skipped === 1 ? 'y' : 'ies'} skipped; each says why on its My query row.`] : [];
}

async function pullTasks(c: Ctx, since: string | null, accept: (t: AsTask) => boolean): Promise<void> {
    const { source } = c;
    const tasks = await listTasks(c.token, { projectGid: source.asana_project_gid, since });
    for (const task of tasks) {
        if (!matches(source, task) || !accept(task)) continue;
        const row = await loadTaskRow(task.gid);
        if (!row) {
            // Finished work is not new work.
            if (!task.completed) await importTask(c, task);
            continue;
        }
        // Task deleted in Atlas: never again.
        if (row.item_id === null) continue;
        // Another source's import: the first source keeps it.
        if (row.source_id !== null && row.source_id !== source.id) continue;
        // One task is one Task: another member's import of it is theirs to refresh.
        if (c.importer !== null && row.owner_user_id !== null && row.owner_user_id !== c.importer) continue;
        // Its source was deleted: the first source in the Task's project that sees it claims it.
        if (row.source_id === null) {
            if (row.item_project_id !== source.project_id) continue;
            await db.updateTable('asana_tasks').set({ source_id: source.id }).where('id', '=', row.id).execute();
        }
        await followCompleted(row, task, row.item_id);
        await refreshTask(c, row, task, row.item_id);
    }
}

/** As Linear's: a successful pass moves the watermark to its start; a failed or skipped pass leaves it. */
async function recordSync(
    source: IAsanaSource,
    ok: boolean,
    message: string,
    startedAt: Date,
    opts: { quiet?: boolean } = {},
): Promise<void> {
    const text = message.slice(0, 2_000);
    await db
        .updateTable('asana_sources')
        .set({
            last_sync_at: startedAt.toISOString(),
            last_sync_ok: ok,
            last_sync_message: text,
            ...(ok ? { watermark: startedAt.toISOString() } : {}),
        })
        .where('id', '=', source.id)
        .execute();
    // Notify on a NEW failure only: the same failure every poll would spam.
    if (ok || opts.quiet || sameFailure(source, text)) return;
    const ownerCanAct = await ownerEligible(source);
    const n = await notificationsService.create({
        event_type: EVENT_TYPE,
        message: `Asana sync failed for ${source.asana_project_name}: ${text}`,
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

/** Pull one source and record the outcome on it. Rethrows an Asana failure (a rate limit ends the caller's pass). */
async function syncSource(source: IAsanaSource, result: IAsanaSyncResult): Promise<void> {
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

// ── Push: Atlas → Asana ──────────────────────────────────────────────────────

/** Add a note to one source, once: the next pull's summary replaces it. */
async function noteOnSource(sourceId: number | null, note: string): Promise<void> {
    if (sourceId === null) return;
    await db
        .updateTable('asana_sources')
        .set({ last_sync_message: sql<string>`left(concat_ws(' ', last_sync_message, ${note}::text), 2000)` })
        .where('id', '=', sourceId)
        .where(sql<boolean>`position(${note}::text in coalesce(last_sync_message, '')) = 0`)
        .execute();
}

async function headline(taskId: string, status: Exclude<IssueStatus, 'draft'>, workflowId: string | null, prUrl: string | null): Promise<string> {
    const wf = status === 'ready' && workflowId ? await workflowsService.get(workflowId) : null;
    const line = milestoneLine(status, wf?.name ?? null);
    if (status !== 'in_review' && status !== 'done') return line;
    // Every PR of the Task: an Asana workspace is private, as Linear's is.
    const prs = (await taskPullRequests(taskId, prUrl)).map((p) => (p.pr_state ? `${p.url} (${p.pr_state})` : p.url));
    return prs.length === 0 ? line : `${line} Pull request${prs.length > 1 ? 's' : ''}: ${prs.join(', ')}`;
}

/** Milestone comments for every Task whose status moved since the last post; complete the task at done. */
async function push(projectId: string | null, result: IAsanaSyncResult): Promise<void> {
    const t = await orgToken();
    if (!t) return;
    const token = t.token;
    const rows = await db
        .selectFrom('asana_tasks as g')
        .innerJoin('items as i', 'i.id', 'g.item_id')
        .select([
            'g.id',
            'g.task_gid',
            'g.source_id',
            'g.done_synced_at',
            'g.push_failures',
            'g.owner_user_id',
            'i.id as task_id',
            'i.status',
            'i.pr_url',
            'i.workflow_id',
        ])
        .where((eb) => eb('i.status', 'is distinct from', eb.ref('g.pushed_status')))
        // Finished tasks stay quiet, unless their Task was reopened in Atlas.
        .where((eb) => eb.or([eb('g.done_synced_at', 'is', null), eb('i.status', '!=', 'done')]))
        .$if(projectId !== null, (q) => q.where('i.project_id', '=', projectId as string))
        .orderBy('g.id')
        .execute();
    // A personal import writes as the member who imported it; the org token when they've since disconnected.
    const tokens = new Map<string, string>();
    const tokenOf = async (userId: string | null): Promise<string> => {
        if (userId === null) return token;
        if (!tokens.has(userId)) tokens.set(userId, (await accessToken(userId, 'asana').catch(() => null)) ?? token);
        return tokens.get(userId) ?? token;
    };
    /** A member token Asana refuses (no write scope: connected before Atlas asked for one; or revoked) falls back to the org token. */
    const write = async (mine: string, fn: (t: string) => Promise<unknown>): Promise<void> => {
        try {
            await fn(mine);
        } catch (err) {
            if (mine === token || !(err instanceof ApiError && (err.kind === 'validation_error' || err.kind === 'credentials_invalid'))) throw err;
            await fn(token);
        }
    };
    for (const r of rows) {
        const status = r.status as IssueStatus;
        const mine = await tokenOf(r.owner_user_id);
        // Atlas writes when it acts: a draft posts nothing.
        if (status === 'draft') {
            await db.updateTable('asana_tasks').set({ pushed_status: 'draft' }).where('id', '=', r.id).execute();
            continue;
        }
        const name = `${r.task_id} (Asana task ${r.task_gid})`;
        try {
            const reopened = r.done_synced_at !== null ? 'reopened, ' : '';
            // Asana's `text` is plain: no Markdown bold.
            const text = `Atlas ${r.task_id}: ${reopened}${await headline(r.task_id, status, r.workflow_id, r.pr_url)}`;
            await write(mine, (t) => postStory(t, r.task_gid, text));
            result.comments_posted++;
            await db
                .updateTable('asana_tasks')
                .set({ pushed_status: status, done_synced_at: status === 'done' ? new Date().toISOString() : null, push_failures: 0 })
                .where('id', '=', r.id)
                .execute();
        } catch (err) {
            // Asana refused this row (not an outage, a bad token or a rate limit): a deleted task is given up at
            // once, any other refusal after MAX_PUSH_TRIES passes. Giving up marks this status as pushed.
            const gone = err instanceof ApiError && err.kind === 'not_found';
            const refused = gone || (err instanceof ApiError && err.kind === 'validation_error');
            const giveUp = gone || (refused && r.push_failures + 1 >= MAX_PUSH_TRIES);
            if (refused) {
                await db
                    .updateTable('asana_tasks')
                    .set(giveUp ? { pushed_status: status, push_failures: 0 } : { push_failures: r.push_failures + 1 })
                    .where('id', '=', r.id)
                    .execute();
            }
            await noteOnSource(r.source_id, `Could not comment on ${name}: ${errMsg(err)}${giveUp ? ' (gave up on this update)' : ''}`);
            if (stopsPass(err)) break;
            continue;
        }
        if (status !== 'done') continue;
        // done_synced_at is set, so a failed completion is reported, not retried
        // (retrying would re-post the final comment every tick).
        try {
            await write(mine, (t) => completeTask(t, r.task_gid));
            // Set before the next pull sees it, so the completion is not followed back as a new transition.
            await db.updateTable('asana_tasks').set({ completed: true }).where('id', '=', r.id).execute();
        } catch (err) {
            await noteOnSource(r.source_id, `Could not complete ${name}: ${errMsg(err)}`);
            if (stopsPass(err)) break;
        }
    }
}

// ── A member's own filter on a personal source ───────────────────────────────

async function personalSource(id: number): Promise<IAsanaSource> {
    const row = Number.isSafeInteger(id) ? await sourceQuery().where('s.id', '=', id).executeTakeFirst() : undefined;
    if (!row) throw new ApiError('not_found', 'Source not found', 404);
    if (!row.personal) throw new ApiError('validation_error', 'This source is not personal: its project admins set its scope', 400);
    return toSource(row);
}

const toUserQuery = (r: IUserQueryRow): IAsanaUserQuery => ({
    source_id: r.source_id,
    filter: r.query,
    workflow_id: r.workflow_id,
    last_sync_at: r.last_sync_at,
    last_sync_ok: r.last_sync_ok,
    last_sync_message: r.last_sync_message,
    created_at: r.created_at,
});

/** The source's incomplete tasks the filter matches, listed on the member's own token. */
async function matchingTasks(userId: string, source: IAsanaSource, filterText: string): Promise<AsTask[]> {
    const auth = await memberAuth(userId);
    if (!auth) throw new ApiError('validation_error', CONNECT_ASANA, 400);
    const filter = parseFilter(filterText);
    // ponytail: lists the whole project per test/save; Asana has no server-side filter on a project's tasks.
    const tasks = await listTasks(auth.token, { projectGid: source.asana_project_gid, since: null });
    return tasks.filter((t) => matches(source, t) && matchesFilter(filter, t, auth.gid));
}

/** The source's sections, for the My query section picker. On the org token: the admin already scoped the project. */
async function sourceSections(sourceId: number): Promise<IAsanaProject[]> {
    const source = await personalSource(sourceId);
    return asListSections(await requireToken(), source.asana_project_gid);
}

async function getMyQuery(userId: string, sourceId: number): Promise<IAsanaUserQuery | null> {
    await personalSource(sourceId);
    const r = await queries.get(userId, sourceId);
    return r ? toUserQuery(r) : null;
}

/** `filter` is normalized JSON (SetAsanaUserQuerySchema). `workflowId` undefined keeps the saved choice; null is the source's team workflow. */
async function setMyQuery(userId: string, sourceId: number, filter: string, workflowId?: string | null): Promise<IAsanaUserQuery> {
    const source = await personalSource(sourceId);
    return toUserQuery(await queries.set(userId, source, filter, workflowId, async () => void (await matchingTasks(userId, source, filter))));
}

async function deleteMyQuery(userId: string, sourceId: number): Promise<boolean> {
    await personalSource(sourceId);
    return queries.remove(userId, sourceId);
}

/** What the scope AND this filter (or the saved one) matches now, on the caller's own connection. */
async function testMyQuery(userId: string, sourceId: number, filter: string | undefined): Promise<IAsanaQueryTestResult> {
    const source = await personalSource(sourceId);
    const text = filter ?? (await queries.get(userId, sourceId))?.query;
    if (!text) throw new ApiError('validation_error', 'Enter your query first', 400);
    const found = await matchingTasks(userId, source, text);
    const first = found.slice(0, 10);
    const owners = await ownersOf('asana_tasks', 'task_gid', first.map((t) => t.gid), userId);
    return { count: found.length, tasks: first.map((t) => ({ gid: t.gid, name: t.name, owned_by: owners.get(t.gid) ?? null })) };
}

// ── Orchestration ────────────────────────────────────────────────────────────

const lock = trackerLock('atlas:trackers:asana');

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
                    // Recorded on that source; only a rate limit ends the pull loop.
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
async function syncProject(projectId: string): Promise<IAsanaSyncResult> {
    return lock.exclusive(async () => {
        const sources = await listSources(projectId);
        if (sources.length === 0) throw new ApiError('validation_error', 'Add an Asana source on this project first', 400);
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

export const asanaSync = {
    connection,
    setToken,
    clearToken,
    listProjects,
    listSections,
    listSources,
    createSource,
    updateSource,
    deleteSource,
    sourceSections,
    getMyQuery,
    setMyQuery,
    deleteMyQuery,
    testMyQuery,
    syncProject,
    tick,
} satisfies TrackerBridge & Record<string, unknown>;
