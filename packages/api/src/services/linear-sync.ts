// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import type { ILinearConnection, ILinearQueryTestResult, ILinearSource, ILinearSyncResult, ILinearTeam, ILinearUserQuery, IssueStatus } from '@atlas/shared';
import { sql } from 'kysely';
import { db } from '../db/kysely-client.js';
import { ApiError } from '../utils/errors.js';
import { externalLinks } from './external-links.js';
import { sendExternalForEach } from './external-notifications.js';
import { ISSUE_POLL_MINUTES, composeImported, emptyResult, errMsg, ownerEligible, sameFailure, stopsPass, summarize } from './issue-bridge.js';
import {
    type IssueQuery,
    type LnComment,
    type LnIssue,
    bearer,
    firstCompletedState,
    isBearer,
    issueFilter,
    listComments,
    listIssues,
    listTeams as lnListTeams,
    moveIssue,
    postComment,
    viewer,
} from './linear-api.js';
import { notificationsService } from './notifications.js';
import { accessToken } from './oauth-connections.js';
import { projectReposService } from './project-repos.js';
import { tasksService } from './tasks.js';
import { type TrackerBridge, assertTaskWorkflow, milestoneLine, taskPullRequests, trackerLock } from './tracker-common.js';
import { type IUserQueryRow, expandPersonal, ownersOf, userQueries } from './tracker-personal.js';
import { open, seal } from './user-preferences.js';
import { workflowsService } from './workflows.js';

// Linear bridge (Wave 10, ADR 0046). Not on the issue-bridge engine (F1): one
// org key instead of a repo credential, a team + repos instead of one repo, a
// UUID key whose identifier changes, and state types instead of open/closed.
// It follows issue-bridge.ts's structure and wording wherever the rules agree.

const MAX_SOURCES_PER_PROJECT = 20;
const NOT_CONNECTED = 'An org admin has to connect Linear first';
const EVENT_TYPE = 'linear_sync';
const FAILURE_KEY = 'linear.sync_failed';
/** State types that end an issue: never imported, and followed to Draft once. */
const FINISHED = ['completed', 'canceled'];
const NOT_CONNECTED_SKIP = 'Source skipped: Linear is not connected.';
const CONNECT_LINEAR = 'Connect Linear in Settings → Connections to sync your filter.';
/** How far a filter test pages before it reports "250+": Linear has no cheap count. */
const TEST_MAX = 250;
/** A comment Linear keeps refusing is given up after this many passes (M3); a deleted issue is given up at once. */
const MAX_PUSH_TRIES = 5;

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

/** A member's own OAuth token as a Linear key (personal sources), or null when they haven't connected Linear. */
async function memberKey(userId: string): Promise<string | null> {
    const token = await accessToken(userId, 'linear');
    return token ? bearer(token) : null;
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
            's.personal',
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

/** A team source imports every open issue in the team, so only a personal one (members narrow it) may skip labels. */
function assertScoped(personal: boolean, labels: string[]): void {
    if (!personal && labels.length === 0) throw new ApiError('validation_error', 'Add at least one label, or make the source personal', 400);
}

async function createSource(
    userId: string,
    projectId: string,
    input: { team_id: string; labels: string[]; workflow_id: string | null; repo_ids: string[]; personal?: boolean | undefined },
): Promise<ILinearSource> {
    assertScoped(input.personal ?? false, input.labels);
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
        labels?: string[] | undefined;
        workflow_id?: string | null | undefined;
        repo_ids?: string[] | undefined;
        personal?: boolean | undefined;
    },
): Promise<ILinearSource | null> {
    if (!Number.isSafeInteger(id)) return null;
    if (patch.repo_ids) await assertProjectRepos(projectId, patch.repo_ids);
    if (patch.workflow_id) await assertTaskWorkflow(projectId, patch.workflow_id);
    if (patch.labels !== undefined || patch.personal !== undefined) {
        const cur = await sourceQuery().where('s.id', '=', id).where('s.project_id', '=', projectId).executeTakeFirst();
        if (cur) {
            const was = toSource(cur);
            assertScoped(patch.personal ?? Boolean(was.personal), patch.labels ?? was.labels);
        }
    }
    const set = {
        ...(patch.labels !== undefined ? { labels: JSON.stringify(patch.labels) } : {}),
        ...(patch.workflow_id !== undefined ? { workflow_id: patch.workflow_id } : {}),
        ...(patch.repo_ids !== undefined ? { repo_ids: JSON.stringify(patch.repo_ids) } : {}),
        ...(patch.personal !== undefined ? { personal: patch.personal } : {}),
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

// ── Pull: Linear → Atlas ─────────────────────────────────────────────────────

type IssueRow = NonNullable<Awaited<ReturnType<typeof loadIssueRow>>>;

function loadIssueRow(linearId: string) {
    return db
        .selectFrom('linear_issues as l')
        .leftJoin('items as i', 'i.id', 'l.item_id')
        .selectAll('l')
        .select('i.project_id as item_project_id')
        .where('l.linear_id', '=', linearId)
        .executeTakeFirst();
}

interface Ctx {
    source: ILinearSource;
    key: string;
    result: ILinearSyncResult;
    /** The member whose personal filter this pass runs; null for a team source. */
    importer: string | null;
}

// A guest or an integration (creator null) is not trusted: the label approved the text as it was.
const trustedUser = (u: { guest: boolean } | null) => u !== null && !u.guest;
const taskTitle = (issue: LnIssue) => `[${issue.identifier}] ${issue.title}`.slice(0, 500);

/** The Task description: the issue and its members' comments, minus the ones Atlas posted. Every piece of Linear text is quoted. */
function describe(c: Ctx, issue: LnIssue, comments: LnComment[], posted: readonly string[]): string {
    const mine = new Set(posted);
    return composeImported({
        host: 'Linear',
        ref: issue.identifier,
        url: issue.url,
        repoName: '',
        scope: { label: 'Team', value: c.source.team_name },
        author: issue.creator?.name ?? null,
        labels: issue.labels.nodes.map((l) => l.name),
        body: issue.description,
        comments: comments
            .filter((x) => trustedUser(x.user) && !mine.has(x.id))
            .map((x) => ({ author: x.user?.name ?? null, created_at: x.createdAt, body: x.body })),
    });
}

async function importIssue(c: Ctx, issue: LnIssue): Promise<void> {
    const { source } = c;
    // Fetched before anything is written, so a failure leaves nothing half-made.
    const description = describe(c, issue, await listComments(c.key, issue.id), []);
    const title = taskTitle(issue);
    const labels = issue.labels.nodes.map((l) => l.name);
    const task = await tasksService.create({
        owner_user_id: source.owner_user_id,
        project_id: source.project_id,
        title,
        description,
        priority: 'normal',
        labels: labels.filter((l) => l.length <= 40).slice(0, 20),
        repo_ids: source.repo_ids,
    });
    await db
        .insertInto('linear_issues')
        .values({
            linear_id: issue.id,
            identifier: issue.identifier,
            item_id: task.id,
            source_id: source.id,
            url: issue.url,
            state_type: issue.state.type,
            author_trusted: trustedUser(issue.creator),
            synced_title: title,
            synced_description: description,
            owner_user_id: c.importer,
        })
        .execute();
    await externalLinks.create({ itemId: task.id, linkKind: 'linear_issue', url: issue.url, title: issue.title, externalRef: issue.identifier });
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
    const ref = issue.identifier;
    await notificationsService.create({
        event_type: EVENT_TYPE,
        message: queuedOn ? `${ref} imported as ${task.id} and queued on ${queuedOn}` : `${ref} imported as ${task.id}: pick a workflow for it`,
        kind: queuedOn ? 'update' : 'needs_you',
        issue_type: 'task',
        issue_id: task.id,
        project_id: source.project_id,
        agent_id: null,
    });
}

/** The issue moved team (new identifier, same UUID): keep the row and the Task's link current. */
async function followIdentity(row: IssueRow, issue: LnIssue, itemId: string): Promise<void> {
    if (row.identifier === issue.identifier && row.url === issue.url) return;
    await db.updateTable('linear_issues').set({ identifier: issue.identifier, url: issue.url }).where('id', '=', row.id).execute();
    await db
        .updateTable('item_external_links')
        .set({ external_ref: issue.identifier, url: issue.url })
        .where('item_id', '=', itemId)
        .where('link_kind', '=', 'linear_issue')
        .execute();
}

/** Linear finished it before work started: the Task goes back to Draft. Any other state change is stored only. */
async function followState(row: IssueRow, issue: LnIssue, itemId: string): Promise<void> {
    const type = issue.state.type;
    if (row.state_type === type) return;
    await db.updateTable('linear_issues').set({ state_type: type }).where('id', '=', row.id).execute();
    if (FINISHED.includes(row.state_type) || !FINISHED.includes(type) || row.done_synced_at !== null) return;
    const task = await tasksService.get(itemId);
    if (!task || (task.status !== 'ready' && task.status !== 'draft')) return;
    if (task.status === 'ready') await tasksService.transition(task.id, 'draft', true, null, `Linear: ${type}`);
    await notificationsService.create({
        event_type: EVENT_TYPE,
        message: `${issue.identifier} was ${type} in Linear: ${task.id} moved to Draft`,
        kind: 'update',
        issue_type: 'task',
        issue_id: task.id,
        project_id: task.project_id,
        agent_id: null,
    });
}

/** The text snapshot follows Linear until work starts, unless edited in Atlas. */
async function refreshIssue(c: Ctx, row: IssueRow, issue: LnIssue, itemId: string): Promise<void> {
    if (!row.author_trusted) return;
    const task = await tasksService.get(itemId);
    if (!task || (task.status !== 'draft' && task.status !== 'ready')) return;
    const title = taskTitle(issue);
    const description = describe(c, issue, await listComments(c.key, issue.id), row.posted_comment_ids);
    const patch = {
        ...(task.title === row.synced_title && task.title !== title ? { title } : {}),
        ...(task.description === row.synced_description && task.description !== description ? { description } : {}),
    };
    if (Object.keys(patch).length > 0) {
        await tasksService.update(task.id, patch);
        c.result.updated++;
    }
    if (title !== row.synced_title || description !== row.synced_description) {
        await db.updateTable('linear_issues').set({ synced_title: title, synced_description: description }).where('id', '=', row.id).execute();
    }
}

const scopeOf = (source: ILinearSource, since: string | null, member: string | null = null): IssueQuery => ({
    teamId: source.team_id,
    labels: source.labels,
    since,
    member: member === null ? null : (JSON.parse(member) as Record<string, unknown>),
});
/** Two minutes back from the last good pass's start: clock skew. */
const sinceOf = (watermark: string | Date | null | undefined) => (watermark ? new Date(new Date(watermark).getTime() - 2 * 60_000).toISOString() : null);

/** Why `userId` may not import into the source's project now, or null. */
async function ownerSkip(source: ILinearSource, userId: string | null): Promise<'inactive' | 'ineligible' | null> {
    const owner = userId ? await db.selectFrom('users').select('status').where('id', '=', userId).executeTakeFirst() : undefined;
    if (owner?.status !== 'active') return 'inactive';
    // Its Tasks would run on the owner's runner: someone who lost the project must not get new ones.
    if (!(await ownerEligible({ project_id: source.project_id, owner_user_id: userId }))) return 'ineligible';
    return null;
}

const queries = userQueries('linear_user_queries', 'filter');

/** One source's pull. Returns notes for the sync message; throws when Linear fails. */
async function pullSource(source: ILinearSource, result: ILinearSyncResult): Promise<string[]> {
    if (source.personal) return pullPersonal(source, result);
    const skip = await ownerSkip(source, source.owner_user_id);
    if (skip === 'inactive') return ['Source skipped: its owner is no longer active.'];
    if (skip === 'ineligible') return ['Source skipped: its owner can no longer own Tasks in this project.'];
    const key = await orgKey();
    if (!key) return [NOT_CONNECTED_SKIP];
    // The last complete pass's start, not the last attempt's: an issue finished in Linear during an outage is still listed (M4).
    const mark = await db.selectFrom('linear_sources').select('watermark').where('id', '=', source.id).executeTakeFirst();
    await pullIssues({ source, key, result, importer: null }, scopeOf(source, sinceOf(mark?.watermark)));
    return [];
}

/**
 * A personal source: each member's filter on their own OAuth token, their own watermark and status, Tasks
 * they own. A member who can't sync now is recorded on their query and skipped; only a rate limit stops the pass.
 */
async function pullPersonal(source: ILinearSource, result: ILinearSyncResult): Promise<string[]> {
    // The org key is not used here, but a Disconnect pauses personal sources too, as Azure DevOps's do.
    if (!(await orgKey())) return [NOT_CONNECTED_SKIP];
    let skipped = 0;
    for (const member of expandPersonal([source], await queries.list([source.id]))) {
        const q = member.query as IUserQueryRow; // expandPersonal gives every personal row its query
        const startedAt = new Date();
        const mine = emptyResult();
        try {
            const skip = await ownerSkip(source, q.user_id);
            const key = skip ? null : await memberKey(q.user_id);
            if (!key) {
                await queries.record(q.user_id, source.id, false, skip ? 'Skipped: you can no longer own Tasks in this project.' : CONNECT_LINEAR, startedAt);
                skipped++;
                continue;
            }
            const since = sinceOf(await queries.watermark(q.user_id, source.id));
            await pullIssues({ source: member, key, result: mine, importer: q.user_id }, scopeOf(source, since, q.query));
            await queries.record(q.user_id, source.id, true, summarize(mine), startedAt);
        } catch (err) {
            await queries.record(q.user_id, source.id, false, errMsg(err), startedAt);
            if (err instanceof ApiError && err.kind === 'rate_limited') throw err;
            skipped++;
        } finally {
            for (const k of Object.keys(mine) as (keyof ILinearSyncResult)[]) result[k] += mine[k];
        }
    }
    return skipped > 0 ? [`${skipped} member filter${skipped === 1 ? '' : 's'} skipped; each says why on its My filter row.`] : [];
}

async function pullIssues(c: Ctx, scope: IssueQuery): Promise<void> {
    const { source } = c;
    const { issues } = await listIssues(c.key, scope);
    for (const issue of issues) {
        const row = await loadIssueRow(issue.id);
        if (!row) {
            // Decision 4: triage is not yet accepted work; finished work is not new work.
            if (issue.state.type !== 'triage' && !FINISHED.includes(issue.state.type)) await importIssue(c, issue);
            continue;
        }
        // Task deleted in Atlas: never again.
        if (row.item_id === null) continue;
        // Moved to another team: whichever source lists it now keeps the link current.
        await followIdentity(row, issue, row.item_id);
        // Another source's import: the first source keeps it.
        if (row.source_id !== null && row.source_id !== source.id) continue;
        // One issue is one Task: another member's import of it is theirs to refresh.
        if (c.importer !== null && row.owner_user_id !== null && row.owner_user_id !== c.importer) continue;
        // Its source was deleted (F29): the first source in the Task's project that sees it claims it.
        if (row.source_id === null) {
            if (row.item_project_id !== source.project_id) continue;
            await db.updateTable('linear_issues').set({ source_id: source.id }).where('id', '=', row.id).execute();
        }
        await followState(row, issue, row.item_id);
        await refreshIssue(c, row, issue, row.item_id);
    }
}

/**
 * A successful pass read everything since the watermark, so it moves to the pass's start (an issue updated during
 * a long pass is listed again next time). A failed or skipped pass leaves it (M4, M6).
 * `quiet`: a deliberate Disconnect is shown on the source but notifies nobody (M5).
 */
async function recordSync(
    source: ILinearSource,
    ok: boolean,
    message: string,
    startedAt: Date,
    opts: { quiet?: boolean } = {},
): Promise<void> {
    const text = message.slice(0, 2_000);
    await db
        .updateTable('linear_sources')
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
        message: `Linear sync failed for ${source.team_name}: ${text}`,
        event_key: FAILURE_KEY,
        kind: 'needs_you',
        agent_id: null,
        link_url: `/projects/${source.project_id}?tab=jira`,
        // An owner who left (or lost the project) can't act on it: the project's admins can.
        ...(ownerCanAct ? { user_id: source.owner_user_id } : { project_id: source.project_id }),
    });
    await sendExternalForEach(n, FAILURE_KEY).catch(() => {
        /* outward delivery is best-effort; the row and the log carry it */
    });
}

/** Pull one source and record the outcome on it. Rethrows a Linear failure (a rate limit ends the caller's pass). */
async function syncSource(source: ILinearSource, result: ILinearSyncResult): Promise<void> {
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

// ── Push: Atlas → Linear ─────────────────────────────────────────────────────

/** Add a note to one source, once: the next pull's summary replaces it. */
async function noteOnSource(sourceId: number | null, note: string): Promise<void> {
    if (sourceId === null) return;
    await db
        .updateTable('linear_sources')
        .set({ last_sync_message: sql<string>`left(concat_ws(' ', last_sync_message, ${note}::text), 2000)` })
        .where('id', '=', sourceId)
        .where(sql<boolean>`position(${note}::text in coalesce(last_sync_message, '')) = 0`)
        .execute();
}

async function headline(taskId: string, status: Exclude<IssueStatus, 'draft'>, workflowId: string | null, prUrl: string | null): Promise<string> {
    const wf = status === 'ready' && workflowId ? await workflowsService.get(workflowId) : null;
    const line = milestoneLine(status, wf?.name ?? null);
    if (status !== 'in_review' && status !== 'done') return line;
    // Every PR of the Task: a Linear workspace is private, so no own-repo filter (Decision 8).
    const prs = (await taskPullRequests(taskId, prUrl)).map((p) => (p.pr_state ? `${p.url} (${p.pr_state})` : p.url));
    return prs.length === 0 ? line : `${line} Pull request${prs.length > 1 ? 's' : ''}: ${prs.join(', ')}`;
}

/** Milestone comments for every Task whose status moved since the last post; move the issue to done at done. */
async function push(projectId: string | null, result: ILinearSyncResult): Promise<void> {
    const key = await orgKey();
    if (!key) return;
    const rows = await db
        .selectFrom('linear_issues as g')
        .innerJoin('items as i', 'i.id', 'g.item_id')
        .leftJoin('linear_sources as s', 's.id', 'g.source_id')
        .select([
            'g.id',
            'g.linear_id',
            'g.identifier',
            'g.source_id',
            'g.posted_comment_ids',
            'g.done_synced_at',
            'g.push_failures',
            'g.owner_user_id',
            's.team_id',
            's.team_name',
            'i.id as task_id',
            'i.status',
            'i.pr_url',
            'i.workflow_id',
        ])
        .where((eb) => eb('i.status', 'is distinct from', eb.ref('g.pushed_status')))
        // Finished issues stay quiet, unless their Task was reopened in Atlas.
        .where((eb) => eb.or([eb('g.done_synced_at', 'is', null), eb('i.status', '!=', 'done')]))
        .$if(projectId !== null, (q) => q.where('i.project_id', '=', projectId as string))
        .orderBy('g.id')
        .execute();
    const doneStates = new Map<string, string | null>();
    // A personal import posts as the member who imported it; the org key when they've since disconnected.
    const keys = new Map<string, string>();
    const keyOf = async (userId: string | null): Promise<string> => {
        if (userId === null) return key;
        if (!keys.has(userId)) keys.set(userId, (await memberKey(userId).catch(() => null)) ?? key);
        return keys.get(userId) ?? key;
    };
    for (const r of rows) {
        const status = r.status as IssueStatus;
        const k = await keyOf(r.owner_user_id);
        // One member's refused token stops only their rows, not the pass.
        const stops = (err: unknown) => stopsPass(err) && !(isBearer(k) && err instanceof ApiError && err.kind === 'credentials_invalid');
        // Atlas writes when it acts (Jira's G-013): a draft posts nothing.
        if (status === 'draft') {
            await db.updateTable('linear_issues').set({ pushed_status: 'draft' }).where('id', '=', r.id).execute();
            continue;
        }
        try {
            const reopened = r.done_synced_at !== null ? 'reopened, ' : '';
            const body = `**Atlas ${r.task_id}**: ${reopened}${await headline(r.task_id, status, r.workflow_id, r.pr_url)}`;
            const commentId = await postComment(k, r.linear_id, body);
            result.comments_posted++;
            await db
                .updateTable('linear_issues')
                .set({
                    posted_comment_ids: JSON.stringify([...r.posted_comment_ids, commentId]),
                    pushed_status: status,
                    done_synced_at: status === 'done' ? new Date().toISOString() : null,
                    push_failures: 0,
                })
                .where('id', '=', r.id)
                .execute();
        } catch (err) {
            // Linear refused this row (not an outage, a bad key or a rate limit): a deleted issue is given up
            // at once, any other refusal after MAX_PUSH_TRIES passes. Giving up marks this status as pushed,
            // so the Task's next status change tries once more.
            const gone = err instanceof ApiError && err.kind === 'not_found';
            const refused = gone || (err instanceof ApiError && err.kind === 'validation_error');
            const giveUp = gone || (refused && r.push_failures + 1 >= MAX_PUSH_TRIES);
            if (refused) {
                await db
                    .updateTable('linear_issues')
                    .set(giveUp ? { pushed_status: status, push_failures: 0 } : { push_failures: r.push_failures + 1 })
                    .where('id', '=', r.id)
                    .execute();
            }
            await noteOnSource(r.source_id, `Could not comment on ${r.identifier}: ${errMsg(err)}${giveUp ? ' (gave up on this update)' : ''}`);
            if (stops(err)) break;
            continue;
        }
        // ponytail: the source's team names the done state; an issue moved to another team (or orphaned) is not moved. Store the issue's team if that matters.
        if (status !== 'done' || !r.team_id) continue;
        // done_synced_at is set, so a failed move is reported, not retried
        // (retrying would re-post the final comment every tick).
        try {
            if (!doneStates.has(r.team_id)) doneStates.set(r.team_id, await firstCompletedState(k, r.team_id));
            const stateId = doneStates.get(r.team_id);
            if (!stateId) {
                await noteOnSource(r.source_id, `No completed state in ${r.team_name ?? r.team_id}`);
                continue;
            }
            await moveIssue(k, r.linear_id, stateId);
            // Set before the next pull sees it, so the move is not followed back as a new transition.
            await db.updateTable('linear_issues').set({ state_type: 'completed' }).where('id', '=', r.id).execute();
        } catch (err) {
            await noteOnSource(r.source_id, `Could not move ${r.identifier} to done: ${errMsg(err)}`);
            if (stops(err)) break;
        }
    }
}

// ── A member's own filter on a personal source ───────────────────────────────

async function personalSource(id: number): Promise<ILinearSource> {
    const row = Number.isSafeInteger(id) ? await sourceQuery().where('s.id', '=', id).executeTakeFirst() : undefined;
    if (!row) throw new ApiError('not_found', 'Source not found', 404);
    if (!row.personal) throw new ApiError('validation_error', 'This source is not personal: its project admins set its scope', 400);
    return toSource(row);
}

const toUserQuery = (r: IUserQueryRow): ILinearUserQuery => ({
    source_id: r.source_id,
    filter: r.query,
    workflow_id: r.workflow_id,
    last_sync_at: r.last_sync_at,
    last_sync_ok: r.last_sync_ok,
    last_sync_message: r.last_sync_message,
    created_at: r.created_at,
});

/** Runs the scope AND the filter on the member's token; Linear's own complaint comes back as a 400. */
async function matching(userId: string, source: ILinearSource, filter: string, max: number): Promise<{ issues: LnIssue[]; more: boolean }> {
    await requireKey();
    const key = await memberKey(userId);
    if (!key) throw new ApiError('validation_error', CONNECT_LINEAR, 400);
    try {
        return await listIssues(key, scopeOf(source, null, filter), max);
    } catch (err) {
        if (err instanceof ApiError && err.kind === 'validation_error') {
            throw new ApiError('validation_error', `Linear rejects this filter: ${err.message.replace(/^Linear: /, '')}`, 400);
        }
        throw err;
    }
}

async function getMyQuery(userId: string, sourceId: number): Promise<ILinearUserQuery | null> {
    await personalSource(sourceId);
    const r = await queries.get(userId, sourceId);
    return r ? toUserQuery(r) : null;
}

/** `workflowId` undefined keeps the saved choice; null is the source's team workflow. */
async function setMyQuery(userId: string, sourceId: number, filter: string, workflowId?: string | null): Promise<ILinearUserQuery> {
    const source = await personalSource(sourceId);
    return toUserQuery(await queries.set(userId, source, filter, workflowId, async () => void (await matching(userId, source, filter, 1))));
}

async function deleteMyQuery(userId: string, sourceId: number): Promise<boolean> {
    await personalSource(sourceId);
    return queries.remove(userId, sourceId);
}

/** What the scope AND this filter (or the saved one) matches now, on the caller's own connection. */
async function testMyQuery(userId: string, sourceId: number, filter: string | undefined): Promise<ILinearQueryTestResult> {
    const source = await personalSource(sourceId);
    const f = filter ?? (await queries.get(userId, sourceId))?.query;
    if (!f) throw new ApiError('validation_error', 'Enter your filter first', 400);
    const { issues, more } = await matching(userId, source, f, TEST_MAX);
    const first = issues.slice(0, 10);
    const owners = await ownersOf('linear_issues', 'linear_id', first.map((i) => i.id), userId);
    return {
        filter: JSON.stringify(issueFilter(scopeOf(source, null, f))),
        count: issues.length,
        count_capped: more,
        items: first.map((i) => ({ id: i.id, identifier: i.identifier, title: i.title, owned_by: owners.get(i.id) ?? null })),
    };
}

// ── Orchestration ────────────────────────────────────────────────────────────

const lock = trackerLock('atlas:trackers:linear');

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
async function syncProject(projectId: string): Promise<ILinearSyncResult> {
    return lock.exclusive(async () => {
        // Read under the lock: a tick that just ran has updated each source's last sync.
        const sources = await listSources(projectId);
        if (sources.length === 0) throw new ApiError('validation_error', 'Add a Linear source on this project first', 400);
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

export const linearSync = {
    connection,
    setKey,
    clearKey,
    listTeams,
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
