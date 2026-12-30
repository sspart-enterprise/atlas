// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import type { Reply, Req } from '../http/app.js';
import {
    type CliSessionStopResponse,
    type ICliSession,
    type IGitOpResult,
    type IProjectRepo,
    type IRunnerCheckoutRef,
    type ICheckoutPrepareResult,
    type ITerminalJobPayload,
    type ITerminalJobResult,
} from '@atlas/shared';
import { withCredit } from './credit.js';
import type { ItemType } from '../db/types.js';
import { db } from '../db/kysely-client.js';
import { broadcastSSE } from '../routes/events.js';
import { cliSessionScope } from './sse-streams.js';
import { callRunner, isRunnerOnline, runnerInfo } from './runner-rpc.js';
import { runnerOfflineError, secretValues, toRunnerRepo, userRunner } from './runner-exec.js';
import { stageBundle } from './agent-runner-remote.js';
import { redactSecretValues, setupScriptFor } from './project-setup-runner.js';
import { mintSessionToken } from './run-token.js';
import { ingestTranscript } from './cli-transcript-ingest.js';
import { projectReposService } from './project-repos.js';
import { externalLinks } from './external-links.js';
import { notificationsService } from './notifications.js';
import { opensOnServer, prProviderFor, providerFor } from './git-providers/index.js';
import { withRemoteGit, type RemoteGit } from './worktree-diff.js';

// The runner branch of every `/api/cli/sessions` route (`terminal`).
// A session with `cli_sessions.runner_id` set lives on that runner: its
// checkout is made by `checkout.prepare`, its `.atlas/` staging travels
// as a bundle, its PTY is the runner's, and every git step of the Stop
// review and finalize is a `git.op` there, with the user's own git.

/** What the create route has already validated and decided. */
export interface IRemoteCreate {
    userId: string;
    runnerId: string | undefined;
    project: { id: string };
    repo: IProjectRepo;
    itemId: string | null;
    itemType: ItemType | null;
    sessionId: string;
    cliSessionId: string;
    cli: ICliSession['cli'];
    branch: string;
    title: string;
    model: string;
    initialPrompt: string | null;
}

async function sessionRef(runnerId: string, sessionId: string, repo: IProjectRepo, branch: string): Promise<IRunnerCheckoutRef> {
    return { run_id: sessionId, repos: [await toRunnerRepo(repo, runnerId)], branch };
}

async function idleMs(userId: string): Promise<number> {
    const row = await db.selectFrom('users').select('terminal_idle_notify_seconds').where('id', '=', userId).executeTakeFirst();
    const secs = Number(row?.terminal_idle_notify_seconds);
    return Number.isFinite(secs) && secs > 0 ? secs * 1000 : 300_000;
}

function emitStatus(id: string, status: ICliSession['status']): void {
    broadcastSSE({ type: 'cli_session_status', cliSessionId: id, cliSessionStatus: status }, cliSessionScope(id));
}

function remoteGit(runnerId: string, ref: IRunnerCheckoutRef, repoId: string, sessionId: string): RemoteGit {
    return async (args) => {
        const r = await callRunner<IGitOpResult>(runnerId, 'git.op', { ...ref, repo_id: repoId, op: 'exec', args }, { cliSessionId: sessionId, timeoutMs: 180_000 });
        return { code: r.code ?? -1, stdout: Buffer.from(r.stdout_b64 ?? '', 'base64'), stderr: r.stderr ?? '' };
    };
}

function cleanup(runnerId: string, ref: IRunnerCheckoutRef, repoId: string): void {
    void callRunner(runnerId, 'git.op', { ...ref, repo_id: repoId, op: 'cleanup' }).catch(() => undefined);
}

async function staging(projectId: string, itemId: string | null, itemType: ItemType | null, prompt: string | null) {
    return stageBundle({
        projectId,
        ...(itemId && itemType ? { item: { type: itemType, id: itemId } } : {}),
        ...(prompt?.trim() ? { userPrompt: prompt } : {}),
    });
}

/** POST /api/cli/sessions on the caller's runner. */
export async function createSessionOnRunner(reply: Reply, c: IRemoteCreate): Promise<Reply> {
    const runnerId = await userRunner(c.userId, c.runnerId);
    const ref = await sessionRef(runnerId, c.sessionId, c.repo, c.branch);
    let prepared: ICheckoutPrepareResult;
    try {
        prepared = await callRunner<ICheckoutPrepareResult>(runnerId, 'checkout.prepare', { ...ref, push_upstream: false, commit_message: null });
    } catch (err) {
        return reply.status(400).send({ error: (err as Error).message, kind: 'validation_error' });
    }
    const staged = await staging(c.project.id, c.itemId, c.itemType, c.initialPrompt);
    const initialPrompt = staged.currentTask ? 'Read `.atlas/current-task.md` for the full task context, then begin.' : c.initialPrompt;
    const setup = await setupScriptFor(c.project.id, c.repo.id, runnerInfo(runnerId)?.os === 'win32');
    if (!setup.ok) {
        cleanup(runnerId, ref, c.repo.id);
        return reply.status(400).send({ error: `project setup script failed: ${setup.output ?? setup.kind}`, kind: 'project_setup_failed' });
    }
    await db
        .insertInto('cli_sessions')
        .values({
            id: c.sessionId,
            user_id: c.userId,
            project_id: c.project.id,
            repo_id: c.repo.id,
            runner_id: runnerId,
            title: c.title,
            status: 'active',
            cli: c.cli,
            worktree_path: prepared.cwd,
            worktree_branch: c.branch,
            claude_session_id: c.cliSessionId,
            model: c.model,
            initial_prompt: initialPrompt,
            item_id: c.itemId,
        })
        .execute();
    const payload: ITerminalJobPayload = {
        action: 'start',
        session_id: c.sessionId,
        cli: c.cli,
        model: c.model,
        cli_session_id: c.cliSessionId,
        checkout: ref,
        folder: null,
        bundle: staged.bundle,
        setup: setup.script ? [{ repo_id: c.repo.id, script: setup.script }] : [],
        // Only what the script substitutes; never the full secret set (ADR 0036).
        redact: setup.referenced,
        initial_prompt: initialPrompt,
        session_token: mintSessionToken({ session_id: c.sessionId, user_id: c.userId, project_id: c.project.id }),
        idle_ms: await idleMs(c.userId),
    };
    try {
        await callRunner<ITerminalJobResult>(runnerId, 'terminal', payload, { cliSessionId: c.sessionId });
    } catch (err) {
        // The runner masked only what it was sent; mask with every secret, or say nothing of the output.
        const raw = (err as Error).message;
        const mask = await secretValues(c.project.id).catch(() => null);
        const message = mask ? redactSecretValues(raw, mask) : raw.startsWith('project setup script failed') ? 'project setup script failed' : 'the terminal could not start';
        cleanup(runnerId, ref, c.repo.id);
        if (message.startsWith('project setup script failed')) {
            await db.deleteFrom('cli_sessions').where('id', '=', c.sessionId).execute();
            return reply.status(400).send({ error: message, kind: 'project_setup_failed' });
        }
        await db.updateTable('cli_sessions').set({ status: 'errored', updated_at: new Date().toISOString(), closed_at: new Date().toISOString() }).where('id', '=', c.sessionId).execute();
        return reply.status(500).send({ error: message, kind: /not on PATH/.test(message) ? 'cli_not_installed' : 'internal_error' });
    }
    emitStatus(c.sessionId, 'active');
    return reply.status(201).send(await loadRow(c.sessionId));
}

/** POST /api/cli/sessions/standalone on a folder of the caller's runner. */
export async function createStandaloneOnRunner(
    reply: Reply,
    c: Pick<IRemoteCreate, 'userId' | 'runnerId' | 'sessionId' | 'cliSessionId' | 'cli' | 'model' | 'initialPrompt'> & { folder: string; title: string | undefined },
): Promise<Reply> {
    const runnerId = await userRunner(c.userId, c.runnerId);
    const title = c.title || c.folder.split(/[\\/]/).filter(Boolean).pop() || `Session ${c.sessionId.slice(0, 8)}`;
    await db
        .insertInto('cli_sessions')
        .values({
            id: c.sessionId,
            user_id: c.userId,
            project_id: null,
            runner_id: runnerId,
            title,
            status: 'active',
            cli: c.cli,
            worktree_path: c.folder,
            worktree_branch: null,
            claude_session_id: c.cliSessionId,
            model: c.model,
            initial_prompt: c.initialPrompt,
            item_id: null,
        })
        .execute();
    let result: ITerminalJobResult;
    try {
        result = await callRunner<ITerminalJobResult>(
            runnerId,
            'terminal',
            {
                action: 'start',
                session_id: c.sessionId,
                cli: c.cli,
                model: c.model,
                cli_session_id: c.cliSessionId,
                checkout: null,
                folder: c.folder,
                bundle: {},
                setup: [],
                redact: [],
                initial_prompt: c.initialPrompt,
                session_token: mintSessionToken({ session_id: c.sessionId, user_id: c.userId, project_id: null }),
                idle_ms: await idleMs(c.userId),
            } satisfies ITerminalJobPayload,
            { cliSessionId: c.sessionId },
        );
    } catch (err) {
        const message = (err as Error).message;
        // The runner validates the folder (absolute, exists, a directory): that is the caller's mistake.
        if (/^folder|folder_path/.test(message)) {
            await db.deleteFrom('cli_sessions').where('id', '=', c.sessionId).execute();
            return reply.status(400).send({ error: message, kind: 'validation_error' });
        }
        await db.updateTable('cli_sessions').set({ status: 'errored', updated_at: new Date().toISOString(), closed_at: new Date().toISOString() }).where('id', '=', c.sessionId).execute();
        return reply.status(500).send({ error: message, kind: /not on PATH/.test(message) ? 'cli_not_installed' : 'internal_error' });
    }
    if (result.cwd) await db.updateTable('cli_sessions').set({ worktree_path: result.cwd }).where('id', '=', c.sessionId).execute();
    emitStatus(c.sessionId, 'active');
    return reply.status(201).send(await loadRow(c.sessionId));
}

async function loadRow(id: string): Promise<Record<string, unknown>> {
    const { loadCliSession } = await import('../routes/cli-sessions.js');
    return (await loadCliSession(id)) as unknown as Record<string, unknown>;
}

/** Pause: kill the runner's PTY. An offline runner's PTY is out of reach; the row is paused either way. */
export async function pauseOnRunner(session: Pick<ICliSession, 'id'> & { runner_id: string }): Promise<void> {
    if (!isRunnerOnline(session.runner_id)) return;
    await callRunner(session.runner_id, 'terminal', { action: 'pause', session_id: session.id } satisfies ITerminalJobPayload, { cliSessionId: session.id }).catch(() => undefined);
}

/** Resume: the pinned runner must be online (its checkout and the CLI's transcript are there). */
export async function resumeOnRunner(reply: Reply, session: ICliSession & { runner_id: string; worktree_path: string; claude_session_id: string }, userId: string): Promise<Reply> {
    if (!isRunnerOnline(session.runner_id)) throw await runnerOfflineError(session.runner_id);
    const repo = session.repo_id ? await projectReposService.get(session.repo_id) : null;
    let bundle: Record<string, string> = {};
    if (session.project_id) {
        const item = session.item_id ? await db.selectFrom('items').select('type').where('id', '=', session.item_id).executeTakeFirst() : undefined;
        bundle = (await staging(session.project_id, session.item_id, item?.type ?? null, session.initial_prompt)).bundle;
    }
    try {
        await callRunner(
            session.runner_id,
            'terminal',
            {
                action: 'resume',
                session_id: session.id,
                cli: session.cli,
                model: session.model,
                cli_session_id: session.claude_session_id,
                checkout: repo && session.worktree_branch ? await sessionRef(session.runner_id, session.id, repo, session.worktree_branch) : null,
                folder: repo ? null : session.worktree_path,
                bundle,
                setup: [],
                redact: [],
                initial_prompt: null,
                session_token: mintSessionToken({ session_id: session.id, user_id: userId, project_id: session.project_id }),
                idle_ms: await idleMs(userId),
            } satisfies ITerminalJobPayload,
            { cliSessionId: session.id },
        );
    } catch (err) {
        const message = (err as Error).message;
        return reply.status(500).send({ error: `PTY resume failed: ${message}`, kind: /not on PATH/.test(message) ? 'cli_not_installed' : 'internal_error' });
    }
    const now = new Date().toISOString();
    await db.updateTable('cli_sessions').set({ status: 'active', updated_at: now, last_active_at: now }).where('id', '=', session.id).execute();
    emitStatus(session.id, 'active');
    return reply.send(await loadRow(session.id));
}

/** The review endpoints' git (preflight-stop, diff, diff/file) runs in the runner's checkout. */
export async function withSessionGit<T>(session: ICliSession & { runner_id: string }, fn: () => Promise<T>): Promise<T> {
    if (!isRunnerOnline(session.runner_id)) throw await runnerOfflineError(session.runner_id);
    const repo = session.repo_id ? await projectReposService.get(session.repo_id) : null;
    if (!repo || !session.worktree_branch) return fn();
    return withRemoteGit(remoteGit(session.runner_id, await sessionRef(session.runner_id, session.id, repo, session.worktree_branch), repo.id, session.id), fn);
}

async function killAndIngest(session: ICliSession & { runner_id: string }): Promise<void> {
    const r = await callRunner<ITerminalJobResult>(
        session.runner_id,
        'terminal',
        { action: 'kill', session_id: session.id, cli: session.cli, cli_session_id: session.claude_session_id, cwd: session.worktree_path } satisfies ITerminalJobPayload,
        { cliSessionId: session.id },
    );
    if (r.transcript) await ingestTranscript(session.id, { content: r.transcript });
}

/** DELETE: stop the PTY if the runner can still be reached; the row goes regardless. */
export async function killOnRunner(session: ICliSession & { runner_id: string }): Promise<void> {
    if (!isRunnerOnline(session.runner_id)) return;
    await callRunner(session.runner_id, 'terminal', { action: 'pause', session_id: session.id } satisfies ITerminalJobPayload).catch(() => undefined);
}

async function markClosed(id: string, prUrl: string | null): Promise<void> {
    const now = new Date().toISOString();
    await db.updateTable('cli_sessions').set({ status: 'closed', closed_at: now, updated_at: now, finalize_pr_url: prUrl }).where('id', '=', id).execute();
    emitStatus(id, 'closed');
    broadcastSSE({ type: 'cli_session_closed', cliSessionId: id, cliSessionFinalizePrUrl: prUrl }, cliSessionScope(id));
}

/**
 * Stop: kill the PTY and keep its transcript; for a project session also
 * commit the picked files, push the branch when it carries work, open the PR
 * with the user's `gh`, then tear the checkout down in the background.
 */
export async function stopOnRunner(
    req: Req,
    reply: Reply,
    session: ICliSession & { runner_id: string },
    body: { files_to_stage: string[]; commit_message?: string | undefined; open_pull_request: boolean },
): Promise<Reply> {
    if (!isRunnerOnline(session.runner_id)) throw await runnerOfflineError(session.runner_id);
    const respond = async (pushed: boolean, committed: boolean, url: string | null) => {
        const resp: CliSessionStopResponse = { session: (await loadRow(session.id)) as unknown as ICliSession, pushed, committed, finalize_pr_url: url };
        return reply.send(resp);
    };
    if (!session.project_id) {
        await killAndIngest(session).catch((err: unknown) => req.log.warn({ err, sessionId: session.id }, 'transcript ingest failed on standalone session close'));
        await markClosed(session.id, null);
        return respond(false, false, null);
    }
    const repo = session.repo_id ? await projectReposService.get(session.repo_id) : null;
    if (!repo || !session.worktree_branch) return reply.status(409).send({ error: 'session has no worktree_path / worktree_branch', kind: 'conflict' });
    if (body.files_to_stage.length > 0 && !body.commit_message?.trim()) {
        return reply.status(400).send({ error: 'commit_message required when files_to_stage is non-empty', kind: 'validation_error' });
    }
    const branch = session.worktree_branch;
    const ref = await sessionRef(session.runner_id, session.id, repo, branch);
    const git = remoteGit(session.runner_id, ref, repo.id, session.id);
    let transcript: string | null = null;
    try {
        transcript =
            (
                await callRunner<ITerminalJobResult>(
                    session.runner_id,
                    'terminal',
                    { action: 'kill', session_id: session.id, cli: session.cli, cli_session_id: session.claude_session_id, cwd: session.worktree_path } satisfies ITerminalJobPayload,
                    { cliSessionId: session.id },
                )
            ).transcript ?? null;
    } catch (err) {
        req.log.warn({ err, sessionId: session.id }, 'terminal kill failed on stop');
    }

    let committed = false;
    if (body.files_to_stage.length > 0) {
        const add = await git(['add', '--', ...body.files_to_stage]);
        // Checked non-empty above whenever there are files to stage.
        const commit = add.code === 0 ? await git(['commit', '-m', body.commit_message!]) : add;
        if (commit.code !== 0) return reply.status(500).send({ error: `git add/commit failed: ${commit.stderr}`, kind: 'internal_error' });
        committed = true;
    }
    const base = repo.default_branch || 'main';
    const ahead = await git(['rev-list', '--count', `origin/${base}..HEAD`]);
    // Errs towards pushing: a wrong "nothing to ship" would let the teardown destroy work.
    const hasWork = committed || ahead.code !== 0 || Number(ahead.stdout.toString('utf8').trim()) !== 0;
    let pushed = false;
    let url: string | null = null;
    if (hasWork) {
        const push = await callRunner<IGitOpResult>(session.runner_id, 'git.op', { ...ref, repo_id: repo.id, op: 'push', target: branch }, { cliSessionId: session.id, timeoutMs: 30 * 60_000 });
        pushed = !!push.pushed;
        // A host with no pull-request support in Atlas stops at the push.
        const prs = providerFor(repo.git_url).pr;
        if (prs && body.open_pull_request && (push.pushed || push.already_up_to_date)) {
            const title = `Terminal: ${session.title}`;
            const prBody = withCredit(
                `Created from Atlas Terminal session \`${session.id}\`.\n\n` +
                (session.item_id ? `Linked item: \`${session.item_id}\`\n\n` : '') +
                (body.commit_message ? `Commit message:\n\n> ${body.commit_message}\n\n` : '') +
                `Branch: \`${branch}\``
            );
            // Same rule as workflow delivery: a provider that opens with the
            // server credential does so here too, so the runner needs no CLI
            // login for it (runnerFit does not ask for one).
            const pr =
                opensOnServer(prs, repo)
                    ? await prs.open({ worktreePath: session.worktree_path ?? '', branch, base, title, body: prBody, credentialId: repo.credential_id, projectId: repo.id, gitUrl: repo.git_url })
                    : await callRunner<IGitOpResult>(
                          session.runner_id,
                          'git.op',
                          { ...ref, repo_id: repo.id, op: 'openPr', base, title, body: prBody, ...prs.runnerWire },
                          { cliSessionId: session.id, timeoutMs: 5 * 60_000 },
                      ).then((r) => ({ url: r.url ?? null, error: r.message }));
            url = pr.url ?? null;
            if (!url) await notifyPrOpenFailed(await sessionOwner(session.id), repo.name, prs.noun, pr.error);
            if (session.item_id && url) {
                await externalLinks
                    .create({ itemId: session.item_id, url, linkKind: 'pull_request', title: null, externalRef: prProviderFor(url)?.ref.number ?? null, createdByRunId: null })
                    .catch(() => undefined);
            }
        }
    }
    await markClosed(session.id, url);
    cleanup(session.runner_id, ref, repo.id);
    if (transcript) await ingestTranscript(session.id, { content: transcript }).catch((err: unknown) => req.log.warn({ err, sessionId: session.id }, 'transcript ingest failed on session close'));
    return respond(pushed, committed, url);
}

async function sessionOwner(sessionId: string): Promise<string | null> {
    const r = await db.selectFrom('cli_sessions').select('user_id').where('id', '=', sessionId).executeTakeFirstOrThrow();
    return r.user_id;
}

/** Stop said "open a PR" and none came back: say why, or the Stop just looks like it forgot. */
export async function notifyPrOpenFailed(userId: string | null, repoName: string, noun: string, error: string | null | undefined): Promise<void> {
    await notificationsService
        .create({
            event_type: 'pr_open_failed',
            user_id: userId,
            message: `Could not open a ${noun} for "${repoName}": ${error?.trim() || 'no reason given'}. The branch was pushed; open it by hand.`,
        })
        .catch(() => undefined);
}
