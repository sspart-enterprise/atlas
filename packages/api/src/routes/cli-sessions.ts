// 2026-06-22 - Terminal v1.
//
// REST + WebSocket surface for PTY-backed Claude Code sessions. The route
// handler owns DB lifecycle transitions; the in-memory PTY lives in
// `services/cli-session-host.ts`. Worktree provisioning + finalize re-use
// `ensureWorktree({item:null,branch})` + `cleanupWorktreeAfterPush({itemId:null,...})`
// from the existing worktree-orchestrator (no new exports needed).

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { auditFrom } from '../services/audit.js';
import type { WebSocket } from '@fastify/websocket';
import type { ItemType } from '../db/types.js';
import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { stat as fsStat } from 'node:fs/promises';
import { basename, isAbsolute, resolve as resolvePath } from 'node:path';
import { z } from 'zod';
import {
    type ICliSession,
    type CliSessionPreflightStopResponse,
    type CliSessionStopResponse,
    type CliSessionUnstagedFile,
    type CliSessionDiffScopeName,
    CliSessionCreateSchema,
    CliSessionStandaloneCreateSchema,
    DEFAULT_MODEL_BY_CLI,
    asAgentCli,
    CLI_DIALECT,
} from '@atlas/shared';
import { db } from '../db/kysely-client.js';
import { requireOrgAdmin, requireUser } from '../services/principal.js';
import { assertLicenseWritable } from '../services/license.js';
import { assertWithinBudget } from '../services/budgets.js';
import { credentialsService } from '../services/credentials.js';
import { projectsService } from '../services/projects.js';
import { projectReposService } from '../services/project-repos.js';
import {
    ensureWorktree,
    pushWorktree,
    cleanupWorktreeAfterPush,
    WorktreeProvisioningError,
} from '../services/worktree-orchestrator.js';
import {
    startSession as hostStartSession,
    resumeSession as hostResumeSession,
    pauseSession as hostPauseSession,
    killSessionPty as hostKillSessionPty,
    attachWebSocket as hostAttachWebSocket,
    CliSessionSpawnError,
} from '../services/cli-session-host.js';
import { safeFileName } from '../services/transcript-search.js';
import { ingestTranscript } from '../services/cli-transcript-ingest.js';
import { stageCliWorktree } from '../services/worktree-stage.js';
import { runProjectSetup } from '../services/project-setup-runner.js';
import {
    buildGitAuth,
    cleanupGitConfig,
    GitAuthUnavailableError,
    type GitAuth,
} from '../services/git-credentials.js';

// Wrap buildGitAuth so transient github_app mint failures (network
// hiccups on token refresh) degrade to a null auth env rather than
// throwing through the route handler. Local `git commit`, session
// lifecycle, and worktree probing all still work under null auth;
// only push/PR need credentialed access and they surface their own
// auth error paths. A credential of another provider degrades the same way:
// its token stays out of the PTY, and the session start (ensureWorktree)
// and the Stop push (pushWorktree) each report the mismatch.
async function safeBuildGitAuth(
    ...args: Parameters<typeof buildGitAuth>
): Promise<GitAuth | null> {
    try {
        return await buildGitAuth(...args);
    } catch (err) {
        if (err instanceof GitAuthUnavailableError || err instanceof CredentialMismatchError) {
            // eslint-disable-next-line no-console
            console.warn(err.message);
            return null;
        }
        throw err;
    }
}
import { gitInvokeEnv } from '../services/git-env.js';
import {
    getWorktreeDiffSummary,
    getWorktreeFilePatch,
    WorktreeDiffError,
} from '../services/worktree-diff.js';
import { externalLinks } from '../services/external-links.js';
import { prProviderFor, providerFor } from '../services/git-providers/index.js';
import { CredentialMismatchError } from '../services/git-providers/provider-id.js';
import { broadcastSSE } from './events.js';
import { cliSessionScope } from '../services/sse-streams.js';
import { executionMode } from '../services/runner-exec.js';
import { runWorktreeGit } from '../services/worktree-diff.js';
import { attachViewer } from '../services/terminal-relay.js';
import { replicaState } from '../services/replica.js';
import {
    createSessionOnRunner,
    createStandaloneOnRunner,
    killOnRunner,
    notifyPrOpenFailed,
    pauseOnRunner,
    resumeOnRunner,
    stopOnRunner,
    withSessionGit,
} from '../services/cli-sessions-remote.js';

const exec = promisify(execFile);

// CreateBodySchema lives in @atlas/shared as `CliSessionCreateSchema` so the
// web client and this route validate against the same shape. See the import
// above. The model default is also shared via DEFAULT_CLI_MODEL.

const StopBodySchema = z.object({
    files_to_stage: z.array(z.string().min(1)).default([]),
    commit_message: z.string().max(2_000).optional(),
    // Defaults true so every pre-existing caller (web client, MCP, tests)
    // keeps the auto-PR behaviour without sending the field. Affirmative
    // rather than `skip_pr` so the default reads as `true` at the call site.
    open_pull_request: z.boolean().default(true),
});

// Query params arrive as strings, hence `coerce` on the numeric one. `path`
// is validated structurally inside the service (normalizeRelPath) and then
// checked for membership in the scope's changed-file set — that membership
// check, not this schema, is what stops the endpoint being an arbitrary-file
// reader of the worktree.
const DiffFileQuerySchema = z.object({
    path: z.string().min(1).max(1024),
    scope: z.enum(['uncommitted', 'committed']),
    context: z.coerce.number().int().min(0).max(25).default(3),
});

// ── Helpers ────────────────────────────────────────────────────────────────

function shortId(): string {
    /* v8 ignore next */
    return randomUUID().split('-')[0] ?? 'xxxxxxxx';
}

function defaultBranchName(prefix: string): string {
    return `${prefix}/terminal/${shortId()}`;
}

function defaultTitle(sessionId: string): string {
    return `Session ${sessionId.slice(0, 8)}`;
}

/**
 * A STANDALONE session is one the Owner opened directly on a folder of their
 * choosing: no project, no Atlas-provisioned worktree, no `.atlas/` staging.
 *
 * This is the single discriminator for that whole mode, and it gates the
 * destructive half of the lifecycle. `cleanupWorktreeAfterPush` deletes the
 * directory it is pointed at — correct for a worktree Atlas created, and data
 * loss for a folder the Owner picked. Nothing on the finalize path may run
 * without checking this first.
 */
function isStandalone(session: Pick<ICliSession, 'project_id'>): boolean {
    return session.project_id === null;
}

/**
 * The review endpoints (preflight-stop, diff, diff/file) exist to feed the
 * Stop modal, which is the gate before Atlas commits + pushes + opens a PR.
 * A standalone session does none of that, so there is nothing to review and
 * the callers are told so explicitly rather than being handed a diff of the
 * Owner's own working tree that no button acts on.
 */
function replyStandaloneConflict(reply: FastifyReply): FastifyReply {
    return reply.status(409).send({
        error: 'standalone sessions have no worktree to review',
        kind: 'conflict',
        details: { code: 'standalone_session' },
    });
}

function rowToSession(row: Record<string, unknown>): ICliSession {
    const cli = asAgentCli(row['cli']);
    const num = (v: unknown): number | null => {
        const n = v === null || v === '' ? NaN : Number(v);
        return Number.isFinite(n) ? n : null;
    };
    return {
        id: String(row['id']),
        // Null on standalone sessions (migration 030) — do NOT String() it,
        // that would turn null into the literal "null".
        project_id: (row['project_id'] as string | null) ?? null,
        repo_id: (row['repo_id'] as string | null) ?? null,
        runner_id: (row['runner_id'] as string | null) ?? null,
        title: String(row['title']),
        status: row['status'] as ICliSession['status'],
        cli,
        worktree_path: (row['worktree_path'] as string | null) ?? null,
        worktree_branch: (row['worktree_branch'] as string | null) ?? null,
        credential_id: (row['credential_id'] as string | null) ?? null,
        /* v8 ignore next */
        claude_session_id: (row['claude_session_id'] as string | null) ?? null,
        model: String(row['model']),
        initial_prompt: (row['initial_prompt'] as string | null) ?? null,
        created_at: String(row['created_at']),
        updated_at: String(row['updated_at']),
        last_active_at: String(row['last_active_at']),
        closed_at: (row['closed_at'] as string | null) ?? null,
        finalize_pr_url: (row['finalize_pr_url'] as string | null) ?? null,
        item_id: (row['item_id'] as string | null) ?? null,
        // PG `double precision` round-trips as a string in some kysely
        // builds depending on the underlying pg driver settings; the
        // `num()` helper above tolerates either shape so the API returns a
        // real number to the UI.
        total_cost_usd: num(row['total_cost_usd']),
        input_tokens: num(row['input_tokens']),
        output_tokens: num(row['output_tokens']),
        cache_creation_tokens: num(row['cache_creation_tokens']),
        cache_read_tokens: num(row['cache_read_tokens']),
    };
}

export async function loadCliSession(id: string): Promise<ICliSession | null> {
    return loadSession(id);
}

/** A session whose PTY and checkout live on a runner. */
function onRunner<T extends ICliSession>(session: T): session is T & { runner_id: string } {
    return !!session.runner_id;
}

/** The review endpoints' git runs on the session's runner when it has one. */
function sessionGit<T>(session: ICliSession, fn: () => Promise<T>): Promise<T> {
    return onRunner(session) ? withSessionGit(session, fn) : fn();
}

async function loadSession(id: string): Promise<ICliSession | null> {
    const row = await db
        .selectFrom('cli_sessions')
        .selectAll()
        .where('id', '=', id)
        .executeTakeFirst();
    return row ? rowToSession(row as never) : null;
}

function emitStatus(session: ICliSession): void {
    broadcastSSE({
        type: 'cli_session_status',
        cliSessionId: session.id,
        cliSessionStatus: session.status,
    }, cliSessionScope(session.id));
}

// `git status --porcelain -z` returns NUL-separated fields. A normal entry is
// one field: 2-char code + space + path. A RENAME or COPY (`R`/`C` in either
// column) spends a SECOND field on the origin path, with no `XY ` prefix —
// and in `-z` mode the order is `to` then `from`, reversed from the human
// format. So this has to be a pointer walk, not a plain `for..of` over the
// split: treating that bare origin path as its own record yields a phantom
// entry whose `code` is the first two characters of the old path, and the
// phantom then shows up as a checkbox in the Stop modal.
async function porcelainUnstaged(worktreePath: string): Promise<CliSessionUnstagedFile[]> {
    try {
        // `--untracked-files=all` (not git's default `normal`, which collapses
        // an untracked directory to a single `dir/` entry). Two reasons:
        // the Stop modal's file list comes from `worktree-diff`, which also
        // uses `all`, and a mismatch would let you tick a file the staging set
        // doesn't contain; and per-file staging out of a brand-new directory
        // is what you want anyway. `git add -- <file>` works either way.
        const res = await runWorktreeGit(worktreePath, ['status', '--porcelain', '-z', '--untracked-files=all']);
        if (res.code !== 0) return [];
        const fields = res.stdout.toString('utf8').split('\0');
        const entries: CliSessionUnstagedFile[] = [];
        for (let i = 0; i < fields.length; i++) {
            const raw = fields[i]!;
            if (raw.length < 4) continue;
            const code = raw.slice(0, 2);
            const path = raw.slice(3);
            // Consume (and discard) the origin-path field that follows a
            // rename/copy. `path` above is already the destination.
            if (code[0] === 'R' || code[0] === 'C' || code[1] === 'R' || code[1] === 'C') i++;
            entries.push({ code, path });
        }
        return entries;
    } catch {
        return [];
    }
}

async function currentBranch(worktreePath: string): Promise<string> {
    const res = await runWorktreeGit(worktreePath, ['rev-parse', '--abbrev-ref', 'HEAD']);
    return res.code === 0 ? res.stdout.toString('utf8').trim() : '';
}

async function commitsAhead(worktreePath: string, branch: string): Promise<number> {
    const res = await runWorktreeGit(worktreePath, ['rev-list', '--count', `origin/${branch}..HEAD`]);
    // Branch may not exist on origin yet -- count local commits since
    // the merge base with the default branch isn't worth chasing here.
    if (res.code !== 0) return 0;
    const n = Number(res.stdout.toString('utf8').trim());
    /* v8 ignore next */
    return Number.isFinite(n) ? n : 0;
}

/**
 * Does HEAD carry commits the repo's base branch lacks? Stop's push gate: a
 * session that changed nothing used to push an empty atlas/terminal/* branch
 * to the remote. Errs towards pushing — a wrong "no" would let the worktree
 * teardown destroy work.
 */
async function hasCommitsBeyondBase(worktreePath: string, base: string): Promise<boolean> {
    try {
        const res = await exec('git', ['-C', worktreePath, 'rev-list', '--count', `origin/${base}..HEAD`], {
            timeout: 15_000,
        });
        return Number(res.stdout.trim()) !== 0;
    } catch {
        return true;
    }
}

// ── Route registration ─────────────────────────────────────────────────────

/** The stream route's pre-upgrade lookup, handed to the (synchronous) socket handler. */
const terminalRunner = new WeakMap<FastifyRequest, string | null>();

export async function cliSessionsRoutes(app: FastifyInstance): Promise<void> {
    // LIST -- optional ?project_id and ?standalone filters.
    //
    // `standalone` is a server-side filter rather than a client-side one
    // because the 200-row cap is applied here: with both kinds sharing the
    // table, a busy project could push every standalone session off the end
    // of the /terminal/standalone page's list.
    app.get('/api/cli/sessions', async (req: FastifyRequest) => {
        const query = req.query as { project_id?: string; standalone?: string } | undefined;
        const projectId = query?.project_id;
        // Terminal sessions are personal: only the caller's own.
        let q = db.selectFrom('cli_sessions').selectAll().where('user_id', '=', requireUser(req).id);
        if (projectId) q = q.where('project_id', '=', projectId);
        if (query?.standalone === 'true') q = q.where('project_id', 'is', null);
        if (query?.standalone === 'false') q = q.where('project_id', 'is not', null);
        const rows = await q.orderBy('last_active_at', 'desc').limit(200).execute();
        return rows.map((r) => rowToSession(r as never));
    });

    // GET ONE
    app.get('/api/cli/sessions/:id', async (req: FastifyRequest, reply: FastifyReply) => {
        const id = (req.params as { id: string }).id;
        const session = await loadSession(id);
        if (!session) return reply.status(404).send({ error: 'session not found', kind: 'not_found' });
        return session;
    });

    // CREATE -- the hot path.
    app.post('/api/cli/sessions', async (req: FastifyRequest, reply: FastifyReply) => {
        // Users only, checked before any worktree is created.
        const user = requireUser(req);
        // Local mode opens the PTY on the API host itself: org admins only, as for a standalone terminal.
        if (executionMode() !== 'runner') requireOrgAdmin(req);
        assertLicenseWritable();
        const body = CliSessionCreateSchema.parse(req.body);
        await assertWithinBudget({ userId: user.id, projectId: body.project_id });
        const project = await projectsService.get(body.project_id);
        if (!project) return reply.status(404).send({ error: 'project not found', kind: 'not_found' });
        // ADR 0018 — a session is checked out on one repo of the project. With
        // a single repo the caller can leave it out; with several it must pick.
        const repos = await projectReposService.list(body.project_id);
        const repo = body.repo_id
            ? repos.find((r) => r.id === body.repo_id)
            : repos.length === 1
              ? repos[0]
              : undefined;
        if (!repo) {
            return reply.status(400).send({
                error:
                    repos.length === 0
                        ? 'project has no repos; add one before opening a terminal'
                        : body.repo_id
                          ? 'repo_id is not a repo of this project'
                          : 'repo_id is required when the project has several repos',
                kind: 'validation_error',
            });
        }
        // Validate the optional item link BEFORE we touch git -- a stale
        // item id should fail fast, not strand a worktree. We also pull
        // `type` so stageCliWorktree can render the right item snapshot
        // shape in `.atlas/current-task.md`.
        const itemId = body.item_id ?? null;
        let itemType: ItemType | null = null;
        if (itemId) {
            const itemRow = await db
                .selectFrom('items')
                .select(['id', 'project_id', 'type'])
                .where('id', '=', itemId)
                .executeTakeFirst();
            if (!itemRow) {
                return reply
                    .status(404)
                    .send({ error: `item not found: ${itemId}`, kind: 'not_found' });
            }
            if (itemRow.project_id !== project.id) {
                return reply
                    .status(400)
                    .send({
                        error: 'item belongs to a different project',
                        kind: 'validation_error',
                    });
            }
            itemType = itemRow.type;
        }

        const sessionId = randomUUID();
        const cli = body.cli;
        // Both `claude` and `copilot` accept `--session-id <uuid>` on start
        // and `--resume <uuid>` to rejoin, so we mint a Atlas UUID for
        // either CLI and persist it in `claude_session_id` (column name
        // predates copilot support; semantically it's "the UUID we passed
        // to the CLI's --session-id flag").
        const cliSessionId = randomUUID();
        const branchName = body.branch_name && body.branch_name.length > 0 ? body.branch_name : defaultBranchName(project.branch_prefix);
        /* v8 ignore next */
        const title = body.title && body.title.length > 0 ? body.title : defaultTitle(sessionId);
        const defaultModel = DEFAULT_MODEL_BY_CLI[cli];
        const model = body.model && body.model.length > 0 ? body.model : defaultModel;
        let initialPrompt: string | null = body.initial_prompt ?? null;

        // In runner mode the checkout, staging, setup and PTY are the caller's runner's.
        if (executionMode() === 'runner') {
            return createSessionOnRunner(reply, {
                userId: user.id,
                runnerId: body.runner_id,
                project,
                repo,
                itemId,
                itemType,
                sessionId,
                cliSessionId,
                cli,
                branch: branchName,
                title,
                model,
                initialPrompt,
            });
        }

        // Local mode works in the server's own clone; a linked repo has none (runner mode clones on the runner, above).
        if (!repo.git_path) {
            return reply.status(409).send({
                error: `${repo.name} has no clone on the server (it is linked). Terminals for it open on a runner: set ATLAS_EXECUTION=runner.`,
                kind: 'conflict',
            });
        }

        // Provision the worktree FIRST so we don't insert a row with no
        // worktree_path if provisioning fails. The cli_sessions_one_active_per_
        // project_branch index would otherwise lock the (project, branch) slot
        // even on a failed start.
        let worktreePath: string;
        try {
            const result = await ensureWorktree({
                item: null,
                branch: branchName,
                repo: {
                    id: repo.id,
                    git_path: repo.git_path,
                    credential_id: repo.credential_id,
                    default_branch: repo.default_branch,
                    git_url: repo.git_url,
                },
                pushUpstream: false,
            });
            worktreePath = result.path;
        } catch (err) {
            if (err instanceof WorktreeProvisioningError) {
                return reply
                    .status(400)
                    .send({ error: err.message, kind: 'validation_error', details: { code: err.code, ...err.details } });
            }
            throw err;
        }

        // All ground-rules + per-session context staging goes through the
        // shared `stageCliWorktree` helper (same call agent-runner makes).
        // Writes:
        //   - `.atlas/constitution.md` + `.atlas/scripts/{bash,powershell}/*`
        //   - `.atlas/templates/<filename>`
        //   - `.claude/commands/atlas-<slug>.md` + `.github/prompts/atlas-<slug>.prompt.md`
        //     for every agent so the user can invoke them inside the PTY.
        //   - `.atlas/current-task.md` when item or initialPrompt is set
        //     (item snapshot + optional "User's initial prompt" section).
        // SKIPS (no flags passed):
        //   - `.atlas/handoff.md` (routing-only — agent-runner sets includeHandoff)
        //   - `~/.copilot/agents/atlas-<runId>.md` (only for `--agent` agent runs)
        let stageResult: Awaited<ReturnType<typeof stageCliWorktree>>;
        try {
            stageResult = await stageCliWorktree({
                worktreePath,
                projectId: project.id,
                ...(itemId && itemType ? { item: { type: itemType, id: itemId } } : {}),
                ...(initialPrompt && initialPrompt.trim().length > 0
                    ? { userPrompt: initialPrompt }
                    : {}),
            });
        } catch (err) {
            await cleanupWorktreeAfterPush({
                itemId: null,
                projectId: repo.id,
                repoGitPath: repo.git_path,
                worktreePath,
                branch: branchName,
                credentialId: repo.credential_id,
                gitUrl: repo.git_url,
            }).catch(() => { /* best-effort */ });
            return reply.status(500).send({
                error: `worktree staging failed: ${(err as Error).message}`,
                kind: 'internal_error',
            });
        }

        // When current-task.md was written, swap the user's literal prompt
        // for a single-line PTY auto-prompt pointing the CLI at the file.
        // The slash-command preambles also nudge the CLI to read it on its
        // first turn, but this auto-line gives the user a working entry
        // point even when they don't immediately type `/atlas-<slug>`.
        if (stageResult.currentTaskPath) {
            initialPrompt = 'Read `.atlas/current-task.md` for the full task context, then begin.';
        }

        // Run the project's setup script INSIDE the worktree, before we
        // insert the DB row. Agent-runner does the same thing per-run
        // (project-setup-runner.ts). For terminals the session id doubles
        // as the per-run tag for the tmp script naming. No-ops when the
        // project has no setup_sh_body / setup_ps1_body.
        const setupResult = await runProjectSetup({
            projectId: project.id,
            repoId: repo.id,
            worktreePath,
            runId: sessionId,
        });
        if (!setupResult.ok) {
            await cleanupWorktreeAfterPush({
                itemId: null,
                projectId: repo.id,
                repoGitPath: repo.git_path,
                worktreePath,
                branch: branchName,
                credentialId: repo.credential_id,
                gitUrl: repo.git_url,
            }).catch(() => { /* best-effort */ });
            return reply.status(400).send({
                /* v8 ignore next */
                error: `project setup script failed: ${setupResult.output ?? setupResult.kind ?? 'unknown'}`,
                kind: 'project_setup_failed',
            });
        }

        // Build the per-session tmp git config so `git push` inside the
        // PTY inherits the project's credential via GIT_CONFIG_GLOBAL.
        // Returns null when the project has no credential — the host then
        // skips the env var and the user can still run read-only git.
        // Lifecycle: host owns cleanup on pause / kill / unexpected exit.
        // The plaintext token is exposed alongside so `gh` (used inside
        // the PTY for `gh pr create` etc.) picks up the same identity
        // via GH_TOKEN / GITHUB_TOKEN — without it, `gh` falls back to
        // the developer's own `gh auth login` and PR authorship regresses.
        //
        // A github_app credential can throw `GitAuthUnavailableError` on
        // transient GitHub 5xx during lazy mint; degrade to no-auth so
        // the session can still start (git commit is local, git push
        // will surface its own auth error) rather than 500-ing.
        const gitAuth = await safeBuildGitAuth(repo.credential_id, repo.git_url);
        const gitConfigPath = gitAuth?.configPath ?? null;
        const ghToken = gitAuth?.ghToken ?? null;

        // Insert the row. If this throws (e.g. unique-constraint race on
        // cli_sessions_one_active_per_project_branch, DB pool exhaustion),
        // the tmp git config directory returned by buildGitAuth would
        // orphan in /tmp forever — nothing else cleans it up because the
        // host session was never started. Clean the tmp dir on failure
        // and re-throw so Fastify converts to a 500. See finding
        // cli-sessions.ts:406 in the 2026-07-03 audit.
        try {
            await db
                .insertInto('cli_sessions')
                .values({
                    id: sessionId,
                    user_id: user.id,
                    project_id: project.id,
                    repo_id: repo.id,
                    title,
                    status: 'active',
                    cli,
                    worktree_path: worktreePath,
                    worktree_branch: branchName,
                    claude_session_id: cliSessionId,
                    model,
                    initial_prompt: initialPrompt,
                    item_id: itemId,
                })
                .execute();
        } catch (err) {
            cleanupGitConfig(gitAuth?.configDir ?? null);
            throw err;
        }

        try {
            hostStartSession({
                sessionId,
                cli,
                worktreePath,
                cliSessionId,
                model,
                initialPrompt: initialPrompt ?? undefined,
                gitConfigPath,
                ghToken,
            });
        } catch (err) {
            /* v8 ignore next */
            const reason = err instanceof CliSessionSpawnError ? err.kind : 'pty_failed';
            await db
                .updateTable('cli_sessions')
                .set({
                    status: 'errored',
                    updated_at: new Date().toISOString(),
                    // A finished session: its spend lands in the window it ended in (`finishedSession`).
                    closed_at: new Date().toISOString(),
                })
                .where('id', '=', sessionId)
                .execute();
            // Best-effort transcript snapshot — if the CLI managed to write
            // anything before crashing, capture it for the history page.
            // AWAITED so the row's transcript_jsonl is populated before the
            // route returns and the client opens the history view. The
            // `worktreePath` override is defense-in-depth; the resolver
            // would also find the path on the row (we no longer null it).
            try {
                await ingestTranscript(sessionId, { worktreePath });
            } catch (err) {
                req.log.warn(
                    { err, sessionId },
                    'transcript ingest failed on errored spawn',
                );
            }
            // PTY spawn failed -- roll back the worktree so the next session
            // on the same branch isn't blocked by stale on-disk state. The
            // host's catch block already unlinked the tmp git config when
            // the spawn threw, so no additional cleanup needed here.
            await cleanupWorktreeAfterPush({
                itemId: null,
                projectId: repo.id,
                repoGitPath: repo.git_path,
                worktreePath,
                branch: branchName,
                credentialId: repo.credential_id,
                gitUrl: repo.git_url,
            }).catch(() => { /* best-effort */ });
            return reply.status(500).send({
                error: `PTY spawn failed: ${(err as Error).message}`,
                kind: reason === 'binary_missing' ? 'cli_not_installed' : 'internal_error',
            });
        }

        // Inserted above, in this request.
        const created = (await loadSession(sessionId))!;
        emitStatus(created);
        return reply.status(201).send(created);
    });

    // CREATE STANDALONE -- a PTY on a folder the Owner picked. No project, no
    // worktree, no `.atlas/` staging, no setup script, and no commit/push/PR
    // on the way out. The row shares the `cli_sessions` table (and therefore
    // the PTY host, the WS stream, transcript ingest and cost accounting)
    // purely by storing the folder in `worktree_path` — the column means "the
    // session's cwd", and a null `worktree_branch` is what says Atlas does
    // not own that directory.
    //
    // Deliberately a separate route from the one above rather than a flag on
    // it: the payloads have disjoint required fields, and the project path is
    // the one with a destructive finalize step, so it should be impossible to
    // reach by accident from here.
    //
    // On a runner the folder is on the caller's own machine. In local mode it
    // is an arbitrary path on the API host with a process spawned there, so
    // only an org admin may do that.
    app.post(
        '/api/cli/sessions/standalone',
        async (req: FastifyRequest, reply: FastifyReply) => {
            const user = requireUser(req);
            assertLicenseWritable();
            const body = CliSessionStandaloneCreateSchema.parse(req.body);
            await assertWithinBudget({ userId: user.id, projectId: null });

            // The folder is on the caller's runner, picked through its `local.rpc`;
            // the runner validates it. Its own git login applies, so no credential is used.
            if (executionMode() === 'runner') {
                return createStandaloneOnRunner(reply, {
                    userId: user.id,
                    runnerId: body.runner_id,
                    sessionId: randomUUID(),
                    cliSessionId: randomUUID(),
                    cli: body.cli,
                    model: body.model && body.model.length > 0 ? body.model : DEFAULT_MODEL_BY_CLI[body.cli],
                    initialPrompt: body.initial_prompt ?? null,
                    folder: body.folder_path.trim(),
                    title: body.title,
                });
            }

            // Trust boundary. `resolve()` alone is not enough — it would
            // happily turn a relative path into one rooted at the API
            // process's cwd, which is not what the caller asked for. Require
            // absolute first, then normalise (collapsing any `..`).
            requireOrgAdmin(req);
            const rawPath = body.folder_path.trim();
            if (!isAbsolute(rawPath)) {
                return reply.status(400).send({
                    error: 'folder_path must be an absolute path',
                    kind: 'validation_error',
                });
            }
            const folderPath = resolvePath(rawPath);
            try {
                const st = await fsStat(folderPath);
                if (!st.isDirectory()) {
                    return reply.status(400).send({
                        error: `folder_path is not a directory: ${folderPath}`,
                        kind: 'validation_error',
                    });
                }
            } catch {
                return reply.status(400).send({
                    error: `folder not found: ${folderPath}`,
                    kind: 'validation_error',
                });
            }

            // Fail fast on a stale credential id rather than silently
            // spawning a PTY with no auth — the user would only find out at
            // their first push.
            const credentialId = body.credential_id ?? null;
            if (credentialId && !(await credentialsService.get(credentialId))) {
                return reply.status(404).send({
                    error: `credential not found: ${credentialId}`,
                    kind: 'not_found',
                });
            }

            const sessionId = randomUUID();
            const cliSessionId = randomUUID();
            const cli = body.cli;
            const model = body.model && body.model.length > 0 ? body.model : DEFAULT_MODEL_BY_CLI[cli];
            // `basename` is empty for a filesystem root, hence the fallback.
            const title =
                body.title && body.title.length > 0
                    ? body.title
                    : basename(folderPath) || defaultTitle(sessionId);
            const initialPrompt = body.initial_prompt ?? null;

            // Same tmp-git-config lifecycle as the project path: the host
            // owns cleanup on pause / kill / unexpected exit. A github_app
            // credential can throw on a transient mint failure; degrade to
            // no auth so the session still starts.
            const gitAuth = await safeBuildGitAuth(credentialId);

            try {
                await db
                    .insertInto('cli_sessions')
                    .values({
                        id: sessionId,
                        user_id: user.id,
                        project_id: null,
                        title,
                        status: 'active',
                        cli,
                        worktree_path: folderPath,
                        worktree_branch: null,
                        credential_id: credentialId,
                        claude_session_id: cliSessionId,
                        model,
                        initial_prompt: initialPrompt,
                        item_id: null,
                    })
                    .execute();
            } catch (err) {
                // Nothing else would unlink the tmp dir — the host session
                // was never started. Mirrors the project path.
                cleanupGitConfig(gitAuth?.configDir ?? null);
                throw err;
            }

            try {
                hostStartSession({
                    sessionId,
                    cli,
                    worktreePath: folderPath,
                    cliSessionId,
                    model,
                    initialPrompt: initialPrompt ?? undefined,
                    gitConfigPath: gitAuth?.configPath ?? null,
                    ghToken: gitAuth?.ghToken ?? null,
                });
            } catch (err) {
                /* v8 ignore next */
                const reason = err instanceof CliSessionSpawnError ? err.kind : 'pty_failed';
                await db
                    .updateTable('cli_sessions')
                    .set({ status: 'errored', updated_at: new Date().toISOString(), closed_at: new Date().toISOString() })
                    .where('id', '=', sessionId)
                    .execute();
                try {
                    await ingestTranscript(sessionId, { worktreePath: folderPath });
                } catch (ingestErr) {
                    req.log.warn(
                        { err: ingestErr, sessionId },
                        'transcript ingest failed on errored standalone spawn',
                    );
                }
                // No worktree rollback here, unlike the project path: the
                // directory belongs to the Owner and Atlas created nothing
                // inside it.
                return reply.status(500).send({
                    error: `PTY spawn failed: ${(err as Error).message}`,
                    kind: reason === 'binary_missing' ? 'cli_not_installed' : 'internal_error',
                });
            }

            const created = (await loadSession(sessionId))!;
            emitStatus(created);
            return reply.status(201).send(created);
        },
    );

    // PAUSE
    app.post('/api/cli/sessions/:id/pause', async (req: FastifyRequest, reply: FastifyReply) => {
        const id = (req.params as { id: string }).id;
        const session = await loadSession(id);
        if (!session) return reply.status(404).send({ error: 'session not found', kind: 'not_found' });
        if (session.status !== 'active') {
            return reply.status(409).send({ error: `cannot pause session in status ${session.status}`, kind: 'conflict' });
        }
        if (onRunner(session)) await pauseOnRunner(session);
        else hostPauseSession(id);
        await db
            .updateTable('cli_sessions')
            .set({ status: 'paused', updated_at: new Date().toISOString(), last_active_at: new Date().toISOString() })
            .where('id', '=', id)
            .execute();
        // The row was just updated in place.
        const updated = (await loadSession(id))!;
        emitStatus(updated);
        return updated;
    });

    // RESUME
    app.post('/api/cli/sessions/:id/resume', async (req: FastifyRequest, reply: FastifyReply) => {
        assertLicenseWritable();
        const id = (req.params as { id: string }).id;
        const session = await loadSession(id);
        if (!session) return reply.status(404).send({ error: 'session not found', kind: 'not_found' });
        if (session.status !== 'paused') {
            return reply.status(409).send({ error: `cannot resume session in status ${session.status}`, kind: 'conflict' });
        }
        // A terminal has no end, so a paused one is new work (decision 3).
        const owner = await db.selectFrom('cli_sessions').select('user_id').where('id', '=', id).executeTakeFirstOrThrow();
        await assertWithinBudget({ userId: owner.user_id, projectId: session.project_id });
        if (!session.worktree_path || !session.claude_session_id) {
            return reply
                .status(409)
                .send({ error: 'session has no worktree_path / claude_session_id; cannot resume', kind: 'conflict' });
        }
        if (onRunner(session)) {
            return resumeOnRunner(
                reply,
                { ...session, worktree_path: session.worktree_path, claude_session_id: session.claude_session_id },
                requireUser(req).id,
            );
        }
        // Refresh ground-rules + slash-command bodies + current-task.md
        // in case anything changed since the session was paused. The
        // helper is idempotent (overwrites every file). We intentionally
        // do NOT re-run `runProjectSetup` on resume — it executes shell
        // code and is one-shot per worktree.
        //
        // Skipped entirely for standalone sessions: nothing was staged into
        // that folder at create time, and re-staging on resume would write
        // `.atlas/` into the Owner's repo behind their back.
        const standalone = isStandalone(session);
        if (!standalone) {
            let resumeItemType: ItemType | null = null;
            if (session.item_id) {
                const itemRow = await db
                    .selectFrom('items')
                    .select(['type'])
                    .where('id', '=', session.item_id)
                    .executeTakeFirst();
                /* v8 ignore next */
                resumeItemType = itemRow?.type ?? null;
            }
            try {
                await stageCliWorktree({
                    worktreePath: session.worktree_path,
                    // reason: `isStandalone` above already proved this is
                    // non-null; TS can't narrow through the helper call.
                    projectId: session.project_id as string,
                    ...(session.item_id && resumeItemType
                        ? { item: { type: resumeItemType, id: session.item_id } }
                        : {}),
                    ...(session.initial_prompt && session.initial_prompt.trim().length > 0
                        ? { userPrompt: session.initial_prompt }
                        : {}),
                });
            } catch (err) {
                return reply.status(500).send({
                    error: `worktree re-staging failed: ${(err as Error).message}`,
                    kind: 'internal_error',
                });
            }
        }
        // Build a fresh tmp git config — the previous one was unlinked
        // when the session paused (and wouldn't have survived an API
        // restart anyway). Host owns cleanup on the next pause / kill.
        // See the equivalent block in the start path for why ghToken is
        // threaded alongside gitConfigPath.
        //
        // A standalone session carries its own credential on the row; a
        // project session resolves the project's. `session.credential_id`
        // wins either way so the Owner's explicit pick is never silently
        // replaced by a project default.
        const sessionRepo = session.repo_id ? await projectReposService.get(session.repo_id) : null;
        const resumeCredentialId = session.credential_id ?? sessionRepo?.credential_id ?? null;
        // A standalone session has no repo to match its credential against.
        const gitAuthResume = sessionRepo
            ? await safeBuildGitAuth(resumeCredentialId, sessionRepo.git_url)
            : await safeBuildGitAuth(resumeCredentialId);
        const gitConfigPath = gitAuthResume?.configPath ?? null;
        const ghToken = gitAuthResume?.ghToken ?? null;
        try {
            hostResumeSession({
                sessionId: id,
                cli: session.cli,
                worktreePath: session.worktree_path,
                cliSessionId: session.claude_session_id,
                model: session.model,
                gitConfigPath,
                ghToken,
            });
        } catch (err) {
            return reply.status(500).send({
                error: `PTY resume failed: ${(err as Error).message}`,
                kind: err instanceof CliSessionSpawnError && err.kind === 'binary_missing' ? 'cli_not_installed' : 'internal_error',
            });
        }
        await db
            .updateTable('cli_sessions')
            .set({ status: 'active', updated_at: new Date().toISOString(), last_active_at: new Date().toISOString() })
            .where('id', '=', id)
            .execute();
        // The row was just updated in place.
        const updated = (await loadSession(id))!;
        emitStatus(updated);
        return updated;
    });

    // PREFLIGHT STOP -- read-only inspection of the worktree state.
    app.post('/api/cli/sessions/:id/preflight-stop', async (req: FastifyRequest, reply: FastifyReply) => {
        const id = (req.params as { id: string }).id;
        const session = await loadSession(id);
        if (!session) return reply.status(404).send({ error: 'session not found', kind: 'not_found' });
        if (!session.worktree_path) {
            return reply.status(409).send({ error: 'session has no worktree_path', kind: 'conflict' });
        }
        if (isStandalone(session)) return replyStandaloneConflict(reply);
        const worktreePath = session.worktree_path;
        return sessionGit(session, async () => {
            const [unstaged, branch] = await Promise.all([porcelainUnstaged(worktreePath), currentBranch(worktreePath)]);
            const ahead = branch ? await commitsAhead(worktreePath, branch) : 0;
            const body: CliSessionPreflightStopResponse = {
                unstaged,
                current_branch: branch,
                ahead_of_remote: ahead,
            };
            return body;
        });
    });

    // DIFF SUMMARY -- per-file change list for both review scopes.
    //
    // GET (unlike preflight-stop's POST) because it is a pure read: it needs
    // no write-gate token, and TanStack Query caches it naturally. Kept
    // separate from preflight-stop so a session touching hundreds of files
    // doesn't bloat the modal's first paint, and so the patch bodies below
    // can be fetched lazily one file at a time.
    app.get('/api/cli/sessions/:id/diff', async (req: FastifyRequest, reply: FastifyReply) => {
        const id = (req.params as { id: string }).id;
        const session = await loadSession(id);
        if (!session) return reply.status(404).send({ error: 'session not found', kind: 'not_found' });
        if (!session.worktree_path) {
            return reply.status(409).send({ error: 'session has no worktree_path', kind: 'conflict' });
        }
        if (isStandalone(session)) return replyStandaloneConflict(reply);
        const diffRepo = session.repo_id ? await projectReposService.get(session.repo_id) : null;
        const diffPath = session.worktree_path;
        try {
            return await sessionGit(session, () =>
                getWorktreeDiffSummary({
                    worktreePath: diffPath,
                    defaultBranch: diffRepo?.default_branch ?? null,
                }),
            );
        } catch (err) {
            if (err instanceof WorktreeDiffError) {
                return reply
                    .status(409)
                    .send({ error: err.message, kind: 'conflict', details: { code: err.code } });
            }
            throw err;
        }
    });

    // DIFF FILE -- one file's unified patch, on demand.
    app.get('/api/cli/sessions/:id/diff/file', async (req: FastifyRequest, reply: FastifyReply) => {
        const id = (req.params as { id: string }).id;
        const session = await loadSession(id);
        if (!session) return reply.status(404).send({ error: 'session not found', kind: 'not_found' });
        if (!session.worktree_path) {
            return reply.status(409).send({ error: 'session has no worktree_path', kind: 'conflict' });
        }
        if (isStandalone(session)) return replyStandaloneConflict(reply);
        const q = DiffFileQuerySchema.parse(req.query);
        const fileRepo = session.repo_id ? await projectReposService.get(session.repo_id) : null;
        const filePath = session.worktree_path;
        try {
            const patch = await sessionGit(session, () =>
                getWorktreeFilePatch({
                    worktreePath: filePath,
                    defaultBranch: fileRepo?.default_branch ?? null,
                    scope: q.scope as CliSessionDiffScopeName,
                    path: q.path,
                    context: q.context,
                }),
            );
            if (!patch) {
                return reply
                    .status(404)
                    .send({ error: 'path not changed in this scope', kind: 'not_found' });
            }
            return patch;
        } catch (err) {
            if (err instanceof WorktreeDiffError) {
                const invalid = err.code === 'invalid_path';
                return reply.status(invalid ? 400 : 409).send({
                    error: err.message,
                    kind: invalid ? 'validation_error' : 'conflict',
                    details: { code: err.code },
                });
            }
            throw err;
        }
    });

    // STOP -- the smart finalize. Optional commit + push + worktree teardown.
    app.post('/api/cli/sessions/:id/stop', async (req: FastifyRequest, reply: FastifyReply) => {
        const id = (req.params as { id: string }).id;
        const body = StopBodySchema.parse(req.body);
        const session = await loadSession(id);
        if (!session) return reply.status(404).send({ error: 'session not found', kind: 'not_found' });
        if (session.status === 'closed') {
            return reply.status(409).send({ error: 'session already closed', kind: 'conflict' });
        }
        if (onRunner(session)) return stopOnRunner(req, reply, session, body);

        // STANDALONE: kill the PTY, capture the spend, mark closed. Nothing
        // else. The directory belongs to the Owner — Atlas neither created it
        // nor wrote anything into it, so there is no branch to push, no PR to
        // open, and above all nothing to tear down. Reaching
        // `cleanupWorktreeAfterPush` here would delete a real repository.
        //
        // This must stay ABOVE the worktree_branch guard below. That guard
        // would already reject a standalone row (null branch), but with a
        // 409 that leaves the session stuck `active` with a live PTY and no
        // way to close it from the UI.
        if (isStandalone(session)) {
            hostKillSessionPty(id);
            const closedAt = new Date().toISOString();
            await db
                .updateTable('cli_sessions')
                .set({ status: 'closed', closed_at: closedAt, updated_at: closedAt })
                .where('id', '=', id)
                .execute();
            const closed = (await loadSession(id))!;
            emitStatus(closed);
            broadcastSSE({
                type: 'cli_session_closed',
                cliSessionId: closed.id,
                cliSessionFinalizePrUrl: null,
            }, cliSessionScope(closed.id));
            // Awaited for the same reason as the project path: the history
            // page is opened straight after Stop and reads this column.
            try {
                await ingestTranscript(id, { worktreePath: session.worktree_path });
            } catch (err) {
                req.log.warn(
                    { err, sessionId: id },
                    'transcript ingest failed on standalone session close',
                );
            }
            const standaloneResp: CliSessionStopResponse = {
                /* v8 ignore next */
                session: (await loadSession(id)) ?? session,
                pushed: false,
                committed: false,
                finalize_pr_url: null,
            };
            return standaloneResp;
        }

        if (!session.worktree_path || !session.worktree_branch) {
            return reply
                .status(409)
                .send({ error: 'session has no worktree_path / worktree_branch', kind: 'conflict' });
        }
        if (body.files_to_stage.length > 0 && (!body.commit_message || body.commit_message.trim().length === 0)) {
            return reply
                .status(400)
                .send({ error: 'commit_message required when files_to_stage is non-empty', kind: 'validation_error' });
        }

        // Release any open file handles on the worktree before git work.
        hostKillSessionPty(id);

        const worktreePath = session.worktree_path;
        const branch = session.worktree_branch;
        let committed = false;
        let pushed = false;
        let finalizePrUrl: string | null = null;

        // Resolve the project up front — we need its credential to build
        // the git auth env so the `git commit` below runs with the App's
        // `[user]` block (see `buildGitAuth` → `[user]` section) instead
        // of picking up the developer's `~/.gitconfig`. Without this, PRs
        // opened by the bot still end up with commits authored by the
        // developer, which regresses the whole point of the App identity.
        // ADR 0018 — the push, the PR base and the teardown all belong to the
        // repo the session was checked out on, not to the project.
        const stopRepo = session.repo_id ? await projectReposService.get(session.repo_id) : null;
        const finalizeAuth = stopRepo
            ? await safeBuildGitAuth(session.credential_id ?? stopRepo.credential_id, stopRepo.git_url)
            : null;
        const finalizeEnv = gitInvokeEnv(
            finalizeAuth?.configPath ?? null,
            finalizeAuth?.ghToken ?? null,
        );

        try {
            if (body.files_to_stage.length > 0) {
                try {
                    await exec(
                        'git',
                        ['-C', worktreePath, 'add', '--', ...body.files_to_stage],
                        { timeout: 60_000, env: finalizeEnv },
                    );
                    // -c core.hooksPath=.husky/_ matches the documented workaround
                    // for spawning Husky's pre-commit hook on Windows.
                    //
                    // Human-attribution trailer is threaded via `--trailer`
                    // (not the prepare-commit-msg hook) because the -c above
                    // is HIGHEST-priority git config and would clobber the
                    // `core.hooksPath` our GIT_CONFIG_GLOBAL sets. Explicit
                    // `--trailer` can't be overridden. When the credential
                    // has no human_name/human_email set, no trailer is added
                    // and the commit falls back to bot-only attribution
                    // (matches the pre-migration-025 behaviour).
                    const commitArgs: string[] = [
                        '-c',
                        'core.hooksPath=.husky/_',
                        '-C',
                        worktreePath,
                        'commit',
                        '-m',
                        // Checked non-empty above whenever there are files to stage.
                        body.commit_message!,
                    ];
                    if (finalizeAuth?.humanName && finalizeAuth.humanEmail) {
                        commitArgs.push(
                            '--trailer',
                            `Co-Authored-By: ${finalizeAuth.humanName} <${finalizeAuth.humanEmail}>`,
                        );
                    }
                    await exec('git', commitArgs, { timeout: 60_000, env: finalizeEnv });
                    committed = true;
                } catch (err) {
                    return reply.status(500).send({
                        error: `git add/commit failed: ${(err as Error).message}`,
                        kind: 'internal_error',
                    });
                }
            }

            // Push the branch — but only when there is something to ship.
            if (
                stopRepo &&
                stopRepo.git_path &&
                (committed || (await hasCommitsBeyondBase(worktreePath, stopRepo.default_branch || 'main')))
            ) {
                const pushResult = await pushWorktree(worktreePath, branch, stopRepo.credential_id, stopRepo.id);
            pushed = pushResult.pushed;
            // pushResult.error is non-fatal here -- worktree teardown still runs
            // so we don't leak dirs. Logged, so a refused credential (another
            // provider's) or a rejected push is not silent.
            if (pushResult.error) req.log.warn({ sessionId: id, error: pushResult.error }, 'push failed on session stop');

            // 2026-06-22 — Auto-raise the PR when there's something to ship.
            // Idempotent: openPullRequest handles the "PR already exists"
            // case by returning its URL. We treat any PR-side failure as
            // non-fatal -- the branch is on origin either way and the user
            // can open one manually.
            //
            // 2026-08-04 — two changes here:
            //
            // 1. `open_pull_request: false` opts out entirely. The Owner
            //    often commits + pushes + opens their own PR from inside the
            //    PTY, and an unwanted second PR on top of that is noise. The
            //    push above still runs regardless: `cleanupWorktreeAfterPush`
            //    below deletes the worktree, so not pushing would lose work.
            //
            // 2. `alreadyUpToDate` now counts as "something to ship". The
            //    original comment claimed this gate fired on "pushed OR a
            //    previous push already landed work", but the condition was a
            //    bare `if (pushed)` — and pushWorktreeInner returns
            //    `pushed: false` when git says "Everything up-to-date"
            //    (worktree-orchestrator.ts). So a session whose commits were
            //    pushed from the PTY silently got no PR. The gate now matches
            //    what the comment always said it did.
            // A host with no pull-request support in Atlas stops at the push.
            const prs = providerFor(stopRepo.git_url).pr;
            if (prs && body.open_pull_request && (pushResult.pushed || pushResult.alreadyUpToDate)) {
                const prResult = await prs.open({
                    worktreePath,
                    branch,
                    /* v8 ignore next */
                    base: stopRepo.default_branch || 'main',
                    title: `Terminal: ${session.title}`,
                    body:
                        `Created from Atlas Terminal session \`${session.id}\`.\n\n` +
                        (session.item_id ? `Linked item: \`${session.item_id}\`\n\n` : '') +
                        (body.commit_message ? `Commit message:\n\n> ${body.commit_message}\n\n` : '') +
                        `Branch: \`${branch}\``,
                    credentialId: stopRepo.credential_id,
                    projectId: stopRepo.id,
                    gitUrl: stopRepo.git_url,
                });
                finalizePrUrl = prResult.url;
                if (!finalizePrUrl) await notifyPrOpenFailed(requireUser(req).id, stopRepo.name, prs.noun, prResult.error);

                // Record the PR as an item_external_links row so every PR
                // ever opened against the item is listed in the UI (the old
                // path wrote `items.pr_url` once and refused to overwrite).
                // externalLinks.create is idempotent on (item_id, url): two
                // sessions finishing on the same branch produce the same URL
                // and collapse to a single row.
                if (session.item_id && finalizePrUrl) {
                    try {
                        const hit = prProviderFor(finalizePrUrl);
                        const title = hit ? await hit.provider.pr.title(finalizePrUrl).catch(() => null) : null;
                        await externalLinks.create({
                            itemId: session.item_id,
                            url: finalizePrUrl,
                            linkKind: 'pull_request',
                            title,
                            /* v8 ignore next */
                            externalRef: hit?.ref.number ?? null,
                            createdByRunId: null,
                        });
                        /* v8 ignore next */
                    } catch {
                        // Persistence is best-effort here; the URL is also
                        // captured on cli_sessions.finalize_pr_url below.
                    }
                }
            }
            }
        } finally {
            // Always clean up the temp git config so we don't leak files
            // on the tmp partition. The token/config were single-use for
            // this finalize call — the PTY has its own copy.
            cleanupGitConfig(finalizeAuth?.configPath ?? null);
        }

        // Mark the session closed and notify subscribers NOW, before the
        // potentially-slow worktree cleanup. On Windows, `git worktree remove`
        // can block for several minutes while antivirus/Defender releases
        // file handles. Blocking the HTTP response on cleanup means the UI
        // stays in "paused" for those minutes; moving the DB write first lets
        // the client show "closed" immediately while cleanup runs in the
        // background. itemId:null on the cleanup call means Step 3
        // (items.worktree_path NULL) is skipped — the session row (not the
        // item row) owns worktree_path here.
        //
        // We deliberately KEEP `worktree_path` on the row. The unique partial
        // index `cli_sessions_one_active_per_project_branch` filters to
        // `status IN ('active','paused')`, so a closed row never competes
        // for the (project, branch) slot. The path is purely informational
        // post-close — resume is gated on `status === 'paused'` so a stale
        // path on a closed row can't cause an operation against a deleted
        // dir. Preserving it lets the lazy `GET /transcript` endpoint
        // recompute the on-disk file path (`~/.claude/projects/<encoded-cwd>/
        // <claude_session_id>.jsonl`) when the cached `transcript_jsonl`
        // is empty for any reason.
        await db
            .updateTable('cli_sessions')
            .set({
                status: 'closed',
                closed_at: new Date().toISOString(),
                updated_at: new Date().toISOString(),
                finalize_pr_url: finalizePrUrl,
            })
            .where('id', '=', id)
            .execute();
        const updated = (await loadSession(id))!;
        emitStatus(updated);
        broadcastSSE({
            type: 'cli_session_closed',
            cliSessionId: updated.id,
            cliSessionFinalizePrUrl: updated.finalize_pr_url,
        }, cliSessionScope(updated.id));

        // Fire-and-forget worktree cleanup so the HTTP response returns
        // immediately. The cleanup can take up to ~10 min on Windows when
        // file handles are busy; the session is already marked closed so
        // the user is unblocked. Warnings are logged but not surfaced to
        // the client — the user can always manually delete a stranded dir.
        void cleanupWorktreeAfterPush({
            itemId: null,
            projectId: stopRepo?.id ?? (session.project_id as string),
            /* v8 ignore next */
            repoGitPath: stopRepo?.git_path ?? '',
            worktreePath,
            branch,
            ...(stopRepo ? { credentialId: stopRepo.credential_id, gitUrl: stopRepo.git_url } : { credentialId: null, gitUrl: null }),
        })
            .then(({ warnings }) => {
                if (warnings.length) req.log.warn({ sessionId: id, warnings }, 'worktree cleanup warnings after session close');
            })
            .catch((err: unknown) => {
                req.log.warn({ err, sessionId: id }, 'worktree cleanup failed after session close');
            });
        // Copy the CLI's on-disk JSONL into our DB so the history page has
        // a durable copy even if the user later wipes ~/.claude or
        // ~/.copilot. AWAITED — without this, opening the history page
        // immediately after Stop hit empty content because the lazy GET
        // ran before the fire-and-forget ingest landed. Typical cost is
        // ~100-500 ms (10 MB cap); the worktree cleanup above is what we
        // keep off the hot path, not this.
        //
        // We pass the local `worktreePath` as a defense-in-depth override.
        // The UPDATE above no longer nulls cli_sessions.worktree_path, so
        // the resolver would read it from the row regardless; the explicit
        // override just keeps this call self-contained against any future
        // schema change.
        try {
            await ingestTranscript(id, { worktreePath });
        } catch (err) {
            req.log.warn(
                { err, sessionId: id },
                'transcript ingest failed on session close',
            );
        }
        const respBody: CliSessionStopResponse = {
            /* v8 ignore next */
            session: updated ?? session,
            pushed,
            committed,
            finalize_pr_url: finalizePrUrl,
        };
        return respBody;
    });

    // TRANSCRIPT — returns the persisted JSONL from the CLI's state dir.
    // Only available for `closed`/`errored` sessions (active/paused → 409,
    // matching the "history is only for stopped sessions" rule). The handler
    // lazily ingests when the column is still NULL — covers pre-existing
    // closed rows and any close-side hook miss.
    app.get('/api/cli/sessions/:id/transcript', async (req: FastifyRequest, reply: FastifyReply) => {
        const id = (req.params as { id: string }).id;
        const session = await loadSession(id);
        if (!session) {
            return reply.status(404).send({ error: 'session not found', kind: 'not_found' });
        }
        if (session.status === 'active' || session.status === 'paused') {
            return reply.status(409).send({
                error: 'transcript only available after a session is closed or errored',
                kind: 'session_still_live',
            });
        }
        const row = await db
            .selectFrom('cli_sessions')
            .select(['transcript_jsonl', 'transcript_ingested_at'])
            .where('id', '=', id)
            .executeTakeFirst();
        const result = row?.transcript_jsonl
            ? {
                  jsonl_content: row.transcript_jsonl,
                  /* v8 ignore next */
                  ingested_at: (row.transcript_ingested_at as string | null) ?? null,
                  source: CLI_DIALECT[asAgentCli(session.cli)],
              }
            : await ingestTranscript(id);
        if (!result) {
            return reply.status(404).send({ error: 'session not found', kind: 'not_found' });
        }
        if ((req.query as { download?: string }).download !== '1') return result;
        // Same content GET serves (stored or just ingested); access is the route's ownCliSession rule.
        const body = result.jsonl_content;
        if (!body) return reply.status(404).send({ error: 'transcript unavailable', kind: 'not_found' });
        await auditFrom(req, 'transcript.export', { type: 'cli_session', id }, { bytes: Buffer.byteLength(body) });
        return reply
            .header('content-type', 'application/x-ndjson; charset=utf-8')
            .header('content-disposition', `attachment; filename="terminal-${safeFileName(id)}.jsonl"`)
            .send(body);
    });

    // DELETE -- destructive; intended for tests / cleanup. If the session is
    // still attached, we kill the PTY first.
    app.delete('/api/cli/sessions/:id', async (req: FastifyRequest, reply: FastifyReply) => {
        const id = (req.params as { id: string }).id;
        const session = await loadSession(id);
        if (!session) return reply.status(404).send({ error: 'session not found', kind: 'not_found' });
        if (onRunner(session)) await killOnRunner(session);
        else hostKillSessionPty(id);
        await db.deleteFrom('cli_sessions').where('id', '=', id).execute();
        await auditFrom(req, 'cli_session.delete', { type: 'cli_session', id });
        return reply.status(204).send();
    });

    // WEBSOCKET -- live PTY byte stream. Terminal data is binary in both
    // directions; TEXT frames are control envelopes. On attach the host
    // sends a `{cmd:"ptyInfo"}` text frame (carrying the Windows PTY
    // backend so the browser xterm can enable ConPTY-compatible
    // semantics), then replays a serialized screen snapshot (clean VT
    // stream from the server-side headless mirror), then forwards raw PTY
    // bytes live. Geometry is PINNED to the shared TERMINAL_COLS/ROWS on
    // both ends — there is no resize path. A `{cmd:"resize"}` envelope
    // from a stale client is consumed and dropped (never typed into the
    // shell) -- see cli-session-host.
    //
    // Auth: the global principal hook already demanded a session and a
    // same-origin upgrade (a WebSocket is not covered by CORS, so a foreign
    // page could otherwise type into the PTY). adds ownership:
    // only the user who started the session may attach. Checked before the
    // upgrade so a refusal is a plain HTTP 403/404.
    app.get(
        '/api/cli/sessions/:id/stream',
        {
            websocket: true,
            preValidation: async (req, reply) => {
                // Draining: refused before the upgrade, so the browser reconnects through the balancer to a live replica.
                if (replicaState() === 'draining') return reply.code(503).send({ error: 'draining' });
                const { id } = req.params as { id: string };
                const row = await db.selectFrom('cli_sessions').select(['user_id', 'runner_id']).where('id', '=', id).executeTakeFirst();
                if (!row) return reply.status(404).send({ error: 'Session not found', kind: 'not_found' });
                if (req.principal?.kind !== 'user' || row.user_id !== req.principal.user.id) {
                    return reply.status(403).send({ error: 'Not your terminal session', kind: 'forbidden' });
                }
                terminalRunner.set(req, row.runner_id);
            },
        },
        (sock: WebSocket, req: FastifyRequest) => {
            const id = (req.params as { id: string }).id;
            // A runner-pinned PTY is relayed browser ↔ server ↔ runner.
            const runnerId = terminalRunner.get(req);
            if (runnerId) {
                attachViewer(id, runnerId, sock as never);
                return;
            }
            const attached = hostAttachWebSocket(id, sock as never);
            if (!attached) {
                try {
                    // Buffer, not string: text frames are control envelopes,
                    // so a human-readable notice must ride a binary frame.
                    sock.send(Buffer.from('session not live; reconnect after Resume\r\n', 'utf8'));
                /* v8 ignore next */
                } catch {
                    /* best-effort */
                }
                try {
                    sock.close();
                /* v8 ignore next */
                } catch {
                    /* best-effort */
                }
            }
        },
    );
}
