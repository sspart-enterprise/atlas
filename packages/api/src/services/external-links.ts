// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { db } from '../db/kysely-client.js';
import { eventsLog } from './events-log.js';
import { credentialsService } from './credentials.js';
import { broadcastSSE } from '../routes/events.js';
import { itemScope } from './sse-streams.js';
import { CI_MAX_PAGES, combineCi, type CiResult, type GithubCheckRun, type GithubCommitStatus } from './ci-routing.js';
import type { RedPr } from './ci-follow-through.js';
import { callRunner, isRunnerOnline } from './runner-rpc.js';
import { executionMode, userRunner } from './runner-exec.js';
import { gitIdentityFor } from './git-identities.js';
import { hostEnv } from './git-env.js';
import { githubApiBase, parseGithubPrUrl } from './github-host.js';
import { prProviderFor, providerFor, type PrRead } from './git-providers/index.js';
import { projectReposService } from './project-repos.js';
import type { ExternalLinkKind, ExternalPrState, IExternalCiCheck, IItemExternalLink, ILocalRpcResult } from '@atlas/shared';

const execFileP = promisify(execFile);

// Moved to github-host.ts (git-providers/github.ts reads it); re-exported for existing importers.
export { parseGithubPrUrl };

// Best-effort `gh pr view <url> --json title` to capture the PR title at link
// time. Returns null on any failure (gh not installed, no auth, network
// error, malformed JSON). The orchestrator already has `GH_TOKEN` injected
// via the same per-credential env path used by `openPullRequest`; callers
// can pass `extraEnv` to plumb that through.
export async function fetchGithubPrTitle(
    url: string,
    extraEnv: NodeJS.ProcessEnv = {},
): Promise<string | null> {
    if (!parseGithubPrUrl(url)) return null;
    try {
        // execFile (array-form args), NOT exec/execAsync (shell string) —
        // GITHUB_PR_RE allows `?a=$(cmd)` after the PR number, and a shell
        // string would evaluate that as command substitution on POSIX. The
        // array form passes `url` as a single argv[N] with no shell parsing.
        const { stdout } = await execFileP('gh', ['pr', 'view', url, '--json', 'title'], {
            env: { ...hostEnv(), ...extraEnv },
            timeout: 10_000,
            windowsHide: true,
        });
        const parsed = JSON.parse(stdout) as { title?: unknown };
        return typeof parsed.title === 'string' ? parsed.title : null;
    } catch {
        return null;
    }
}

export const GITHUB_HEADERS = (token: string) => ({
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'atlas/external-links',
    Authorization: `Bearer ${token}`,
});

// GET one GitHub REST path as JSON, with its rel="next" path; null on any
// failure (non-2xx, network, timeout, bad JSON). Every GitHub read here is
// best-effort. A next link off githubApiBase() is a failure too: the token
// must only ever go there (github-issues-api.ts nextPath, the same rule).
export async function githubPage(path: string, token: string): Promise<{ body: unknown; next: string | null } | null> {
    try {
        const r = await fetch(`${githubApiBase()}${path}`, {
            headers: GITHUB_HEADERS(token),
            signal: AbortSignal.timeout(10_000),
        });
        if (!r.ok) {
            // Drain so undici releases the socket.
            await r.text().catch(() => '');
            return null;
        }
        const body = (await r.json()) as unknown;
        const link = /<([^>]+)>\s*;\s*rel="next"/.exec(r.headers.get('link') ?? '')?.[1];
        if (link === undefined) return { body, next: null };
        const base = githubApiBase();
        return link.startsWith(`${base}/`) ? { body, next: link.slice(base.length) } : null;
    } catch {
        return null;
    }
}

async function githubGet(path: string, token: string): Promise<unknown> {
    return (await githubPage(path, token))?.body ?? null;
}

// Every page's `key` array of one list read; null when any page fails.
async function githubGetAll(path: string, token: string, key: string): Promise<unknown[] | null> {
    const all: unknown[] = [];
    let next: string | null = path;
    for (let page = 0; next; page++) {
        if (page === CI_MAX_PAGES) return null;
        const r: { body: unknown; next: string | null } | null = await githubPage(next, token);
        if (!r) return null;
        const items = (r.body as Record<string, unknown> | null)?.[key];
        if (Array.isArray(items)) all.push(...(items as unknown[]));
        next = r.next;
    }
    return all;
}

// Current state of a GitHub PR via the REST API (GET /repos/{o}/{r}/pulls/{n}),
// plus its head commit — the sha CI results hang off (migration 023).
// REST rather than `gh` like fetchGithubPrTitle: this runs on the read path
// against the project credential's token, so it must not depend on a local
// `gh` install or the developer's own `gh auth login`. Null on any failure.
export async function fetchGithubPr(
    url: string,
    token: string,
): Promise<{ state: ExternalPrState; headSha: string | null } | null> {
    const pr = parseGithubPrUrl(url);
    if (!pr) return null;
    const body = (await githubGet(
        `/repos/${encodeURIComponent(pr.owner)}/${encodeURIComponent(pr.repo)}/pulls/${pr.number}`,
        token,
    )) as { state?: unknown; merged_at?: unknown; head?: { sha?: unknown } } | null;
    if (!body) return null;
    const state: ExternalPrState = body.merged_at ? 'merged' : body.state === 'closed' ? 'closed' : 'open';
    return { state, headSha: typeof body.head?.sha === 'string' ? body.head.sha : null };
}

export async function fetchGithubPrState(url: string, token: string): Promise<ExternalPrState | null> {
    return (await fetchGithubPr(url, token))?.state ?? null;
}

/**
 * CI on one commit: check runs (Actions and other apps) and legacy commit
 * statuses, folded by `combineCi`. Null when either lookup failed — half the
 * picture could hide the one red check, so nothing is better than a guess.
 */
export async function fetchGithubCi(url: string, sha: string, token: string): Promise<CiResult | null> {
    const pr = parseGithubPrUrl(url);
    if (!pr) return null;
    const base = `/repos/${encodeURIComponent(pr.owner)}/${encodeURIComponent(pr.repo)}/commits/${encodeURIComponent(sha)}`;
    const [runs, statuses] = await Promise.all([
        githubGetAll(`${base}/check-runs?per_page=100`, token, 'check_runs'),
        githubGetAll(`${base}/status?per_page=100`, token, 'statuses'),
    ]);
    if (!runs || !statuses) return null;
    return combineCi(runs as GithubCheckRun[], statuses as GithubCommitStatus[]);
}

interface GhRollupEntry {
    __typename?: unknown;
    name?: unknown;
    status?: unknown;
    conclusion?: unknown;
    context?: unknown;
    state?: unknown;
    description?: unknown;
}

const lower = (v: unknown) => (typeof v === 'string' ? v.toLowerCase() : v);

/**
 * The same read as fetchGithubPr + fetchGithubCi, through the Task owner's
 * runner and their own `gh` login: in runner mode a repo needs no server
 * credential, because the PR was opened by that `gh`. gh's rollup speaks
 * GraphQL (upper-case enums, EXPECTED), folded here into the REST shapes
 * `combineCi` reads. Null on any failure, like the REST path.
 */
export async function fetchGithubPrViaRunner(runnerId: string, url: string, identity: string | null = null): Promise<PrRead | null> {
    if (!parseGithubPrUrl(url)) return null;
    try {
        const res = await callRunner<ILocalRpcResult>(
            runnerId,
            'local.rpc',
            { op: 'gh.prView', url, fields: ['state', 'headRefOid', 'statusCheckRollup'], identity },
            { timeoutMs: 60_000 },
        );
        const pr = JSON.parse((res as { json: string }).json) as { state?: unknown; headRefOid?: unknown; statusCheckRollup?: unknown };
        const state: ExternalPrState = pr.state === 'MERGED' ? 'merged' : pr.state === 'CLOSED' ? 'closed' : 'open';
        const headSha = typeof pr.headRefOid === 'string' ? pr.headRefOid : null;
        if (state !== 'open') return { state, headSha, ci: null };
        const rollup = (Array.isArray(pr.statusCheckRollup) ? pr.statusCheckRollup : []) as GhRollupEntry[];
        const runs: GithubCheckRun[] = [];
        const statuses: GithubCommitStatus[] = [];
        for (const e of rollup) {
            if (e.__typename === 'StatusContext') {
                statuses.push({ context: e.context, description: e.description, state: e.state === 'EXPECTED' ? 'pending' : lower(e.state) });
            } else {
                runs.push({ name: e.name, status: lower(e.status), conclusion: lower(e.conclusion) });
            }
        }
        return { state, headSha, ci: combineCi(runs, statuses) };
    } catch {
        return null;
    }
}

const PR_STATE_TTL_MS = 5 * 60_000;
// Items with a background refresh already running — a detail page fans out
// several list() calls per render, which would otherwise each hit GitHub.
const refreshing = new Set<string>();

function isStalePr(row: ExternalLinkRow): boolean {
    if (row.link_kind !== 'pull_request') return false;
    if (!row.pr_state_checked_at) return true;
    return Date.now() - new Date(row.pr_state_checked_at).getTime() >= PR_STATE_TTL_MS;
}

// Re-reads each pull_request link's state from GitHub and persists it.
// `onlyStale` limits it to links unchecked for PR_STATE_TTL_MS. No repo
// credential → the Task owner's runner reads it (runner mode), else nothing is
// fetched and pr_state stays null. checked_at is
// stamped even on a failed lookup so a broken link isn't retried per read.
// ADR 0017 — a Task's PRs can live in several repos of its project, each
// with its own credential. Keyed by `owner/repo`, lowercased.
// ADR 0018 — `fallback` is the first repo's credential, used for a PR whose
// remote is not one of the project's repos (the same rule the agents' GH_TOKEN
// follows). Both are per provider (`<provider id>:<slug>`, and the first repo
// of that provider), so a token only ever goes to its own provider's API.
async function repoCredentials(
    projectId: string
): Promise<{ byRepo: Map<string, string>; fallback: Map<string, string | null> }> {
    const repos = await db
        .selectFrom('project_repos as r')
        .leftJoin('credentials as c', 'c.id', 'r.credential_id')
        .select(['r.git_url', 'r.credential_id', 'c.host'])
        .where('r.project_id', '=', projectId)
        .orderBy('r.position', 'asc')
        .orderBy('r.created_at', 'asc')
        .execute();
    const byRepo = new Map<string, string>();
    const fallback = new Map<string, string | null>();
    for (const r of repos) {
        const provider = providerFor(r.git_url);
        const slug = provider.repoSlug(r.git_url);
        // A credential of another provider (stored before the repo gate) lends
        // nothing: its token must not reach this provider's API.
        const credentialId = r.host === provider.id ? r.credential_id : null;
        if (slug && credentialId) byRepo.set(`${provider.id}:${slug}`, credentialId);
        if (!fallback.has(provider.id)) fallback.set(provider.id, credentialId);
    }
    return { byRepo, fallback };
}

async function syncPrStates(itemId: string, onlyStale: boolean): Promise<void> {
    const item = await db
        .selectFrom('items')
        .select(['items.type', 'items.project_id', 'items.owner_user_id'])
        .where('items.id', '=', itemId)
        .executeTakeFirst();
    if (!item) return;
    const rows = await db
        .selectFrom('item_external_links')
        .selectAll()
        .where('item_id', '=', itemId)
        .where('link_kind', '=', 'pull_request')
        .execute();
    const due = onlyStale ? rows.filter(isStalePr) : rows;
    if (due.length === 0) return;
    const { byRepo, fallback } = await repoCredentials(item.project_id);
    const tokens = new Map<string, string | null>();
    const tokenFor = async (hit: NonNullable<ReturnType<typeof prProviderFor>>): Promise<string | null> => {
        const credentialId = byRepo.get(`${hit.provider.id}:${hit.ref.slug}`) ?? fallback.get(hit.provider.id) ?? null;
        if (!credentialId) return null;
        if (!tokens.has(credentialId)) {
            tokens.set(credentialId, await credentialsService.getToken(credentialId).catch(() => null));
        }
        return tokens.get(credentialId) ?? null;
    };
    // No credential: in runner mode the owner's runner reads it with their
    // `gh`; failing that, the runner that ran the Task's latest run reads it
    // with its own, when that runner is a shared one. Neither → the link is
    // left unchecked and the next tick retries. (A URL no provider parses is
    // different: stamped as a failed lookup, re-checked after PR_STATE_TTL_MS.)
    let runner: Promise<string | null> | null = null;
    const prRunner = () =>
        (runner ??=
            executionMode() === 'runner'
                ? userRunner(item.owner_user_id).catch(async () => {
                      const last = await db
                          .selectFrom('workflow_runs as wr')
                          .leftJoin('runners as r', 'r.id', 'wr.runner_id')
                          .select(['wr.runner_id', 'r.user_id'])
                          .where('wr.item_id', '=', itemId)
                          .where('wr.parent_workflow_run_id', 'is', null)
                          .orderBy('wr.started_at', 'desc')
                          .limit(1)
                          .executeTakeFirst();
                      // Never another person's personal runner: their `gh` would act for someone else's Task.
                      return last?.runner_id && last.user_id === null && isRunnerOnline(last.runner_id) ? last.runner_id : null;
                  }).catch(() => null)
                : Promise.resolve(null));
    let changed = false;
    let newlyMerged = false;
    const red: RedPr[] = [];
    for (const row of due) {
        // A URL no provider parses is a failed lookup: stamped, never read.
        const hit = prProviderFor(row.url);
        let pr: PrRead | null = null;
        const token = hit && (await tokenFor(hit));
        if (hit && token) {
            pr = await hit.provider.pr.read(row.url, token);
        } else if (hit) {
            const runnerId = await prRunner();
            if (!runnerId) continue;
            pr = await hit.provider.pr.readViaRunner(runnerId, row.url, await gitIdentityFor(item.owner_user_id, item.project_id));
        }
        const state = pr?.state ?? null;
        const ci = pr?.ci ?? null;
        const now = new Date().toISOString();
        await db
            .updateTable('item_external_links')
            .set({
                pr_state_checked_at: now,
                ...(state ? { pr_state: state } : {}),
                ...(ci
                    ? {
                          ci_state: ci.state,
                          ci_head_sha: pr?.headSha ?? null,
                          ci_summary: JSON.stringify(ci.failing),
                          ci_checked_at: now,
                      }
                    : {}),
            })
            .where('id', '=', row.id)
            .execute();
        if (state && state !== row.pr_state) changed = true;
        if (ci && ci.state !== row.ci_state) changed = true;
        if (state === 'merged' && row.pr_state !== 'merged') newlyMerged = true;
        // Cheap pre-filter; the full decision (status, cap, live run) is
        // ci-routing's, made once per red PR below.
        if (ci?.state === 'failure' && pr?.headSha && pr.headSha !== row.ci_handled_sha) {
            red.push({ linkId: Number(row.id), url: row.url, headSha: pr.headSha, handledSha: row.ci_handled_sha, failing: ci.failing });
        }
    }
    if (red.length > 0 && item.type === 'task') {
        // Dynamic: ci-follow-through imports workflow-engine, which imports
        // this module. Best-effort — polling must never throw on it.
        try {
            const { followThroughRedCi } = await import('./ci-follow-through.js');
            for (const pr of red) await followThroughRedCi(itemId, pr);
        } catch {
            /* the chip still shows red; the next new sha tries again */
        }
    }
    // One PR per repo (ADR 0017): the Task closes once the last of them merges.
    // A pushed branch (a generic repo, ADR 0042) has no merge Atlas can see,
    // so it counts as unmerged: the Owner marks that Task done.
    if (newlyMerged && item.type === 'task') {
        const unmerged = await db
            .selectFrom('item_external_links')
            .select('id')
            .where('item_id', '=', itemId)
            .where('link_kind', 'in', ['pull_request', 'branch'])
            .where((eb) => eb.or([eb('pr_state', 'is', null), eb('pr_state', '!=', 'merged')]))
            .executeTakeFirst();
        if (!unmerged && !(await worksOnPushOnlyRepo(itemId))) await closeMergedTask(itemId);
    }
    // counts_changed is what the item detail + list queries already refetch on.
    if (changed) broadcastSSE({ type: 'counts_changed', issueType: item.type, issueId: itemId }, itemScope(itemId));
}

/** True when one of the Task's repos has no PRs in Atlas, so its merge is never seen (and its branch may carry no link). */
async function worksOnPushOnlyRepo(taskId: string): Promise<boolean> {
    const task = await db.selectFrom('items').select(['project_id', 'repo_ids']).where('id', '=', taskId).executeTakeFirstOrThrow();
    const repos = await projectReposService.forTask(task);
    return repos.some((r) => providerFor(r.git_url).pr === null);
}

/**
 * A Task's PR merged: the Owner accepted the branch, so the Task and the
 * sub-tasks it was reviewed with close. A sub-task still open (not reviewed)
 * keeps the Task open for the Owner to decide.
 */
async function closeMergedTask(taskId: string): Promise<void> {
    // Dynamic import: tasks.ts → items.ts is a heavy graph this module
    // otherwise doesn't need, and it keeps external-links free of cycles.
    const { tasksService } = await import('./tasks.js');
    const task = await tasksService.get(taskId);
    if (task?.status !== 'in_review') return;
    await tasksService.closeReviewedSubtasks(taskId, 'pr_merged');
    const open = await db
        .selectFrom('items')
        .select('id')
        .where('parent_id', '=', taskId)
        .where('status', '!=', 'done')
        .executeTakeFirst();
    if (!open) await tasksService.transition(taskId, 'done', false, null, 'pr_merged');
}

interface CreateInput {
    itemId: string;
    url: string;
    linkKind: ExternalLinkKind;
    title?: string | null;
    externalRef?: string | null;
    createdByRunId?: string | null;
    actorAgentId?: string | null;
}

async function recordExternalLinkEvent(
    eventType: 'link_created' | 'link_deleted',
    itemId: string,
    linkKind: ExternalLinkKind,
    url: string,
    actorAgentId: string | null = null,
): Promise<void> {
    await eventsLog.record({
        item_id: itemId,
        event_type: eventType,
        actor_agent_id: actorAgentId,
        field: 'external_link',
        to_value: url,
        detail: `${linkKind} → ${url}`,
    });
}

export const externalLinks = {
    /** All external links attached to an item, newest first. */
    async list(itemId: string): Promise<IItemExternalLink[]> {
        const rows = await db
            .selectFrom('item_external_links')
            .selectAll()
            .where('item_id', '=', itemId)
            .orderBy('created_at', 'desc')
            .orderBy('id', 'desc')
            .execute();
        if (rows.some(isStalePr) && !refreshing.has(itemId)) {
            refreshing.add(itemId);
            void syncPrStates(itemId, true)
                .catch(() => undefined)
                .finally(() => refreshing.delete(itemId));
        }
        return rows.map(rowToShared);
    },

    /**
     * Scheduler tick: re-checks (TTL-limited) the PRs of Tasks in review, so
     * a merged PR closes its Task even if nobody opens the Task page.
     */
    async syncReviewedTaskPrs(): Promise<void> {
        const rows = await db
            .selectFrom('item_external_links as l')
            .innerJoin('items as i', 'i.id', 'l.item_id')
            .select('l.item_id')
            .distinct()
            .where('l.link_kind', '=', 'pull_request')
            .where('i.type', '=', 'task')
            .where('i.status', '=', 'in_review')
            .where((eb) => eb.or([eb('l.pr_state', 'is', null), eb('l.pr_state', '=', 'open')]))
            .execute();
        for (const { item_id } of rows) {
            if (refreshing.has(item_id)) continue;
            refreshing.add(item_id);
            try {
                await syncPrStates(item_id, true);
            } finally {
                refreshing.delete(item_id);
            }
        }
    },

    /** Synchronously re-check every PR link on the item, then return the fresh list. */
    async refreshPrStates(itemId: string): Promise<IItemExternalLink[]> {
        await syncPrStates(itemId, false);
        return this.list(itemId);
    },

    /**
     * Insert or return the existing row keyed by (item_id, url). The
     * orchestrator hits the alreadyExists branch of `openPullRequest` on
     * every retry against the same branch, so this MUST be idempotent.
     */
    async create(input: CreateInput): Promise<IItemExternalLink> {
        const inserted = await db
            .insertInto('item_external_links')
            .values({
                item_id: input.itemId,
                link_kind: input.linkKind,
                url: input.url,
                title: input.title ?? null,
                external_ref: input.externalRef ?? null,
                created_by_run_id: input.createdByRunId ?? null,
            })
            .onConflict((oc) => oc.columns(['item_id', 'url']).doNothing())
            .returningAll()
            .executeTakeFirst();
        if (inserted) {
            await recordExternalLinkEvent(
                'link_created',
                input.itemId,
                input.linkKind,
                input.url,
                input.actorAgentId ?? null,
            );
            return rowToShared(inserted);
        }
        // Duplicate: load the existing row so the caller gets the canonical id.
        const existing = await db
            .selectFrom('item_external_links')
            .selectAll()
            .where('item_id', '=', input.itemId)
            .where('url', '=', input.url)
            .executeTakeFirst();
        // Defensive TOCTOU guard: `existing` is only undefined if another
        // transaction deletes the row between the failed (onConflict
        // doNothing) insert and this select — a genuine race that isn't
        // reproducible in a single-threaded unit test without mocking the
        // Kysely query builder.
        /* v8 ignore next 4 */
        if (!existing) {
            throw new Error(
                `external_links.create: insert collided but row not found (item=${input.itemId} url=${input.url})`,
            );
        }
        return rowToShared(existing);
    },

    async delete(linkId: number): Promise<void> {
        const row = await db
            .selectFrom('item_external_links')
            .select(['item_id', 'link_kind', 'url'])
            .where('id', '=', linkId)
            .executeTakeFirst();
        await db.deleteFrom('item_external_links').where('id', '=', linkId).execute();
        if (row) {
            // items.pr_url is a separate column the workflow engine writes; without
            // this the detail page keeps rendering a PR the Owner just unlinked.
            if (row.link_kind === 'pull_request') {
                await db
                    .updateTable('items')
                    .set({ pr_url: null })
                    .where('id', '=', row.item_id)
                    .where('pr_url', '=', row.url)
                    .execute();
            }
            await recordExternalLinkEvent(
                'link_deleted',
                row.item_id,
                row.link_kind as ExternalLinkKind,
                row.url,
            );
        }
    },
};

interface ExternalLinkRow {
    id: number;
    item_id: string;
    link_kind: string;
    url: string;
    title: string | null;
    external_ref: string | null;
    created_at: string | Date;
    created_by_run_id: string | null;
    pr_state: ExternalPrState | null;
    pr_state_checked_at: string | Date | null;
    ci_state: 'pending' | 'success' | 'failure' | null;
    ci_summary: IExternalCiCheck[] | null;
    ci_handled_sha: string | null;
}

function rowToShared(row: ExternalLinkRow): IItemExternalLink {
    return {
        // bigserial round-trips as a string through node-postgres; coerce to
        // the shared `number` type so the wire shape matches IItemExternalLink.
        // The already-a-number arm is defensive typing for a
        // differently-configured driver and is unreachable against the real
        // Postgres connection used in tests.
        /* v8 ignore next */
        id: typeof row.id === 'string' ? Number(row.id) : row.id,
        item_id: row.item_id,
        link_kind: row.link_kind as ExternalLinkKind,
        url: row.url,
        title: row.title,
        external_ref: row.external_ref,
        // node-postgres/Kysely always deserializes `timestamptz` columns as
        // JS `Date` objects with this driver config — the string arm is
        // defensive typing for a differently-configured driver and is
        // unreachable against the real Postgres connection used in tests.
        /* v8 ignore next 3 */
        created_at:
            row.created_at instanceof Date
                ? row.created_at.toISOString()
                : (row.created_at as string),
        created_by_run_id: row.created_by_run_id,
        pr_state: row.pr_state,
        ci_state: row.ci_state,
        ci_failing_checks: row.ci_summary ?? [],
    };
}
