// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import {
    CLI_DIALECT,
    type AgentCli,
    type CliDialect,
    type ICheckoutPrepareResult,
    type ICommandRunResult,
    type IFailureHint,
    type IGitOpPayload,
    type IGitOpResult,
    type IProjectRepo,
    type IRunnerCheckoutRef,
    type IRunnerRepo,
    type IStepExecAction,
    type IStepExecResult,
    type IWorkflowGraph,
} from '@atlas/shared';
import { sql } from 'kysely';
import { db } from '../db/kysely-client.js';
import { ApiError } from '../utils/errors.js';
import { callRunner, onlineRunnerIds, runnerInfo, RunnerGoneError } from './runner-rpc.js';
import { runRepos } from './run-repos.js';
import { projectReposService } from './project-repos.js';
import { mergeSecrets } from './secret-substitution.js';
import { environmentSecretsService } from './environment-secrets.js';
import { projectEnvFileService, repoEnvFileService } from './project-env-file.js';
import { redactSecretValues, setupScriptFor } from './project-setup-runner.js';
import { failureHint, RUNNER_WAIT } from './failure-hints.js';
import { gitIdentityFor, takesIdentity } from './git-identities.js';

// The engine's git and script steps for a run pinned to a runner.
// Each wrapper names the run's repos and branch; the runner derives the
// folders itself, so `workflow_runs.worktree_path` is a path on that runner.

/** Dispatch: `runner` pins runs to a runner (`pickRunner`); `local` executes in-process (tests, single-machine dev). */
export function executionMode(): 'runner' | 'local' {
    return process.env['ATLAS_EXECUTION']?.trim().toLowerCase() === 'local' ? 'local' : 'runner';
}

export function isRunnerGone(err: unknown): err is RunnerGoneError {
    return err instanceof RunnerGoneError;
}

export interface IRunRef {
    id: string;
    runner_id: string | null;
    project_id: string | null;
    item_id: string | null;
    branch: string | null;
    /** A setup script has been shipped for this checkout: its jobs may print what it substituted. */
    setup_done?: boolean;
}

/**
 * The repo as a job on `runnerId` names it, with the git identity to use there (ADR 0066): the
 * runner owner's choice for the repo's project; on a shared runner, that of `forUser`, whose work it is.
 */
export async function toRunnerRepo(repo: IProjectRepo, runnerId: string, forUser: string | null = null): Promise<IRunnerRepo> {
    const runner = await db.selectFrom('runners').select('user_id').where('id', '=', runnerId).executeTakeFirst();
    const identity = (await takesIdentity(repo.git_url)) ? await gitIdentityFor(runner?.user_id ?? forUser, repo.project_id) : null;
    // A repo with no remote (the agent-test sample) is cloned from its server path: same machine only.
    return { id: repo.id, name: repo.name, url: repo.git_url || repo.git_path, default_branch: repo.default_branch?.trim() || 'main', identity };
}

/** Whose work a run is: the same person dispatch picked its runner for. */
async function runUser(run: IRunRef): Promise<string | null> {
    const row = await db
        .selectFrom('workflow_runs as r')
        .innerJoin('workflows as w', 'w.id', 'r.workflow_id')
        .leftJoin('items as i', 'i.id', 'r.item_id')
        .select(['i.owner_user_id', 'r.started_by_user_id', 'w.run_as_user_id'])
        .where('r.id', '=', run.id)
        .executeTakeFirst();
    return row?.owner_user_id ?? row?.started_by_user_id ?? row?.run_as_user_id ?? null;
}

export async function checkoutRef(run: IRunRef): Promise<{ ref: IRunnerCheckoutRef; repos: IProjectRepo[] }> {
    const { repos } = await runRepos({ project_id: run.project_id, item_id: run.item_id, branch: run.branch });
    const user = await runUser(run);
    const wire = await Promise.all(repos.map((r) => toRunnerRepo(r.repo, runnerOf(run), user)));
    return { ref: { run_id: run.id, repos: wire, branch: run.branch ?? '' }, repos: repos.map((r) => r.repo) };
}

function runnerOf(run: IRunRef): string {
    /* v8 ignore next -- callers branch on runner_id first */
    if (!run.runner_id) throw new Error(`Workflow run ${run.id} is not pinned to a runner`);
    return run.runner_id;
}

/** `checkout.prepare`; records where the runner keeps each clone (`runner_checkouts`). */
export async function runnerPrepare(run: IRunRef, pushUpstream: boolean, commitMessage: string | null): Promise<ICheckoutPrepareResult> {
    const { ref } = await checkoutRef(run);
    if (ref.repos.length === 0) throw new Error('Project has no repository');
    const result = await callRunner<ICheckoutPrepareResult>(
        runnerOf(run),
        'checkout.prepare',
        { ...ref, push_upstream: pushUpstream, commit_message: commitMessage },
        { workflowRunId: run.id },
    );
    const now = new Date().toISOString();
    for (const repo of ref.repos) {
        await db
            .insertInto('runner_checkouts')
            .values({ runner_id: runnerOf(run), repo_id: repo.id, path: result.paths[repo.id] ?? '', clone_status: 'ready', last_fetch_at: now })
            .onConflict((oc) => oc.columns(['runner_id', 'repo_id']).doUpdateSet({ path: result.paths[repo.id] ?? '', clone_status: 'ready', last_fetch_at: now }))
            .execute();
    }
    return result;
}

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
type GitOp = DistributiveOmit<IGitOpPayload, keyof IRunnerCheckoutRef | 'repo_id'>;

export async function runnerGitOp(run: IRunRef, repoId: string, op: GitOp): Promise<IGitOpResult> {
    const { ref } = await checkoutRef(run);
    return callRunner<IGitOpResult>(runnerOf(run), 'git.op', { ...ref, repo_id: repoId, ...op }, { workflowRunId: run.id, timeoutMs: 30 * 60_000 }).catch(
        async (err: unknown) => {
            throw maskRunnerError(err, await secretValues(run.project_id).catch(() => null));
        },
    );
}

/** A job's error text, masked with every secret (the runner masked only what it was sent), or withheld when they cannot be loaded. */
function maskRunnerError(err: unknown, mask: string[] | null): unknown {
    if (isRunnerGone(err) || !(err instanceof Error)) return err;
    return new Error(mask ? redactSecretValues(err.message, mask) : 'the runner reported an error (withheld: the secret set could not be loaded to mask it)');
}

/** Every org + project + repo secret value, for masking on the server. Never put this in a runner payload (ADR 0036). */
export async function secretValues(projectId: string | null): Promise<string[]> {
    const envSecrets = await environmentSecretsService.decryptAll();
    const projectVars = projectId ? await projectEnvFileService.dbList(projectId) : [];
    // Repo values are appended, not merged: two repos can hold one key with different values, and both must be masked.
    const repoVars = projectId ? await repoEnvFileService.dbListForProject(projectId) : [];
    return [...mergeSecrets(envSecrets, new Map(projectVars.map((v) => [v.key, v.value]))).values(), ...repoVars.map((v) => v.value)];
}

/** The secret values the setup scripts of `repoIds` (for the runner's OS) substitute: all a runner job is sent to mask. */
export async function jobSecretValues(projectId: string, repoIds: readonly string[], windows: boolean): Promise<string[]> {
    const values = new Set<string>();
    for (const repoId of repoIds) {
        const s = await setupScriptFor(projectId, repoId, windows);
        // A script that cannot resolve shipped nothing; the server mask still covers its output.
        if (s.ok) for (const v of s.referenced) values.add(v);
    }
    return [...values];
}

export async function runnerCommand(
    run: IRunRef,
    repo: IProjectRepo,
    command: string,
    log: { step_id: string; step_label: string; repo_name?: string },
    env: Record<string, string> = {},
): Promise<ICommandRunResult> {
    const { ref } = await checkoutRef(run);
    let mask: string[];
    let redact: string[];
    try {
        mask = await secretValues(repo.project_id);
        // Only a checkout a setup script ran in can hold what it wrote (ADR 0036).
        redact = run.setup_done && repo.project_id ? await jobSecretValues(repo.project_id, ref.repos.map((r) => r.id), runnerInfo(runnerOf(run))?.os === 'win32') : [];
    } catch {
        // Without the secret set nothing could be masked: report the step as not run (ADR 0020).
        return { kind: 'unavailable', reason: 'the secret set could not be loaded to mask the output' };
    }
    const timeout = Number(process.env['ATLAS_GATE_TIMEOUT_MS']) || 600_000;
    const result = await callRunner<ICommandRunResult>(
        runnerOf(run),
        'command.run',
        { ...ref, repo_id: repo.id, command, timeout_ms: timeout, redact, log, env },
        { workflowRunId: run.id, timeoutMs: timeout + 60_000 },
    ).catch((err: unknown) => {
        throw maskRunnerError(err, mask);
    });
    if (!('output' in result)) return { ...result, reason: redactSecretValues(result.reason, mask) };
    const { outputs, ...rest } = result;
    return {
        ...rest,
        output: redactSecretValues(rest.output, mask),
        ...(outputs ? { outputs: Object.fromEntries(Object.entries(outputs).map(([k, v]) => [k, redactSecretValues(String(v), mask)])) } : {}),
    };
}

/**
 * `step.exec`: an HTTP or Extract step on the runner's network and checkout.
 * An HTTP action carries the secrets its spec names, already resolved; the
 * caller masks the result with every secret the run can see.
 */
export async function runnerStepExec(run: IRunRef, repoId: string, action: IStepExecAction): Promise<IStepExecResult> {
    const { ref } = await checkoutRef(run);
    const timeoutMs = action.kind === 'http' ? ((action.spec.timeout_s ?? 30) + 60) * 1000 : 5 * 60_000;
    return callRunner<IStepExecResult>(runnerOf(run), 'step.exec', { ...ref, repo_id: repoId, action }, { workflowRunId: run.id, timeoutMs });
}

export { RUNNER_WAIT };

type PrCli = 'gh' | 'glab';
/** The order a missing login is reported in. */
const PR_CLIS: PrCli[] = ['gh', 'glab'];

/**
 * The CLI logins the runner needs to open the Task's PRs itself: each repo's
 * provider CLI, except a host with no PRs and one the server opens with the
 * repo's credential. No project, or a project with no repos: `gh`, as before
 * providers.
 */
async function prLogins(projectId: string | null, repoIds: string[] | null): Promise<Set<PrCli>> {
    const repos = projectId ? await projectReposService.forTask({ project_id: projectId, repo_ids: repoIds ?? [] }) : [];
    if (repos.length === 0) return new Set(['gh']);
    // Loaded on use: this module sits in runner-rpc's import graph, which must not hold the provider records (Task 2).
    const { providerFor, opensOnServer } = await import('./git-providers/index.js');
    return new Set(
        repos.flatMap((r) => {
            const pr = providerFor(r.git_url).pr;
            // A CLI-less host (`cli` null) is opened on the server, so it needs no login; this also narrows the type.
            return pr?.cli && !opensOnServer(pr, r) ? [pr.cli] : [];
        }),
    );
}

/** The git identity a Task's GitHub repos need on their runner; null when it has none or the machine's login is chosen. */
async function fitIdentity(userId: string | null, projectId: string | null, repoIds: string[] | null): Promise<string | null> {
    const identity = projectId ? await gitIdentityFor(userId, projectId) : null;
    if (!identity || !projectId) return null;
    const repos = await projectReposService.forTask({ project_id: projectId, repo_ids: repoIds ?? [] });
    return (await Promise.all(repos.map((r) => takesIdentity(r.git_url)))).includes(true) ? identity : null;
}

/**
 * What `max_parallel_jobs` limits: the workflow runs running on the runner.
 * Top-level runs and For-each children (`foreach_child`, each with its own runner and
 * checkout) count; a sub-task's run shares its Task run's slot. A run sitting
 * on a For-each step only waits for its children, so it holds no slot there:
 * otherwise a parent on a one-slot runner would block every child of its own.
 */
const LIVE_RUNS = sql<string>`(select count(*) from workflow_runs w where w.runner_id = r.id and w.status = 'running'
    and (w.parent_workflow_run_id is null or w.foreach_child)
    and not exists (select 1 from jsonb_array_elements(w.graph_snapshot->'nodes') n
                    where n->>'id' = w.current_node_id and n->>'type' = 'foreach'))`;

export type FitWorkflow = { graph: IWorkflowGraph; raises_pr: boolean; push_code: boolean; runner_labels: string[] };

/**
 * Dispatch: an online, non-revoked runner of `userId`, or a shared runner
 * when `projectId` allows them, that carries the workflow's labels, has the
 * CLIs its agents need (plus a logged-in `gh`/`glab` for the Task's repos when
 * it raises a PR) and a free slot. The owner's runner wins over a shared one, then fewest live runs.
 * `identityProjectId`: a manual project run passes no `projectId` (it never
 * goes to a shared runner) but still works as its project's git identity.
 * Otherwise the reason the Task waits: a capable but busy runner wins over
 * anything missing, since the Task starts as soon as it frees up.
 */
export async function runnerFit(
    userId: string | null,
    workflow: FitWorkflow,
    projectId: string | null,
    repoIds: string[] | null = null,
    identityProjectId: string | null = projectId,
): Promise<{ runner_id: string } | { reason: string }> {
    const online = onlineRunnerIds();
    const project = projectId
        ? await db.selectFrom('projects').select(['shared_runners', 'required_tools']).where('id', '=', projectId).executeTakeFirst()
        : undefined;
    const shared = !!project?.shared_runners;
    const requiredTools = project?.required_tools ?? [];
    if ((!userId && !shared) || online.length === 0) return { reason: RUNNER_WAIT.none };
    const rows = await db
        .selectFrom('runners as r')
        .select(['r.id', 'r.user_id', 'r.labels', 'r.max_parallel_jobs', LIVE_RUNS.as('live')])
        .where((eb) => eb.or([...(userId ? [eb('r.user_id', '=', userId)] : []), ...(shared ? [eb('r.user_id', 'is', null)] : [])]))
        .where('r.revoked_at', 'is', null)
        .where('r.id', 'in', online)
        // Owned first: when nothing fits, the reason given is the owner's runner's.
        // Then a fixed order, so the same runners always give the same reason.
        .orderBy(sql`r.user_id is null`)
        .orderBy('r.created_at')
        .orderBy('r.id')
        .execute();
    const agentIds = workflow.graph.nodes.flatMap((n) => (n.type === 'agent' && n.agent_id ? [n.agent_id] : []));
    const clis = agentIds.length
        ? (await db.selectFrom('agents').select('cli').where('id', 'in', agentIds).execute()).map((a) => a.cli as AgentCli)
        : [];
    const dialects: Array<CliDialect | 'ollama'> = [...new Set(clis.map((c) => (c === 'ollama' ? 'ollama' : CLI_DIALECT[c])))];
    const identity = await fitIdentity(userId, identityProjectId, repoIds);
    const logins = workflow.raises_pr && workflow.push_code ? await prLogins(projectId, repoIds) : new Set<PrCli>();
    // "no runner labelled X" names the labels no candidate carries, when there are any.
    const nowhere = workflow.runner_labels.filter((l) => !rows.some((r) => r.labels.includes(l)));
    // What a runner lacks, and how far through the checks it got: when nothing
    // fits, the runner closest to fitting names the fix.
    const missing = (r: (typeof rows)[number]): [number, string] | null => {
        const caps = runnerInfo(r.id)?.capabilities;
        if (!caps) return [0, RUNNER_WAIT.none];
        const labels = workflow.runner_labels.filter((l) => !r.labels.includes(l));
        if (labels.length > 0) return [1, RUNNER_WAIT.labels(nowhere.length > 0 ? nowhere : labels)];
        // Before the simulated shortcut: setup scripts and Script steps run for real even with AI off.
        // Own keys only: `constructor` is a valid tool name, and a tool that printed no version ('') is still present.
        const tool = requiredTools.find((t) => !Object.hasOwn(caps.tools, t));
        if (tool) return [2, RUNNER_WAIT.tool(tool)];
        if (identity && !caps.git_identities.some((i) => i.name === identity)) return [3, RUNNER_WAIT.identity(identity)];
        if (caps.simulated) return null;
        const cli = dialects.find((d) => !caps[d]);
        if (cli) return [4, RUNNER_WAIT.cli(cli)];
        // An identity signs `gh` in by itself; the program must still be there.
        const login = PR_CLIS.find((c) => logins.has(c) && !(c === 'gh' && identity ? caps.gh : caps.logged_in[c]));
        return login ? [5, RUNNER_WAIT[login]] : null;
    };
    const lacks = rows.map(missing);
    const reasons = lacks.map((l) => l?.[1] ?? null);
    const capable = rows.filter((_, i) => reasons[i] === null);
    const fit = capable
        .filter((r) => Number(r.live) < r.max_parallel_jobs)
        .sort((a, b) => Number(a.user_id === null) - Number(b.user_id === null) || Number(a.live) - Number(b.live));
    if (fit[0]) return { runner_id: fit[0].id };
    if (capable.length > 0) return { reason: RUNNER_WAIT.busy };
    // The first runner (owned first) that got furthest; a fully labelled one beats any label miss.
    const closest = lacks.reduce<[number, string] | null>((best, l) => (l && (!best || l[0] > best[0]) ? l : best), null);
    return { reason: closest?.[1] ?? RUNNER_WAIT.none };
}

/** `runnerFit` without the reason. Null = the Task waits. */
export async function pickRunner(userId: string | null, workflow: FitWorkflow, projectId: string | null, repoIds: string[] | null = null): Promise<string | null> {
    const fit = await runnerFit(userId, workflow, projectId, repoIds);
    return 'runner_id' in fit ? fit.runner_id : null;
}

const NO_RUNNER_MESSAGE = 'No runner online. Start `atlas-runner run` on your machine.';

/**
 * The runner that does a person's own work (a terminal,
 * Run-now, an agent test, a memory regeneration): never a shared runner.
 * The named one must be theirs and online; otherwise their online runner
 * running the fewest Tasks (`LIVE_RUNS`, what `max_parallel_jobs` limits).
 */
export async function userRunner(userId: string | null, runnerId?: string | null): Promise<string> {
    const online = onlineRunnerIds();
    const rows = userId
        ? await db
              .selectFrom('runners as r')
              .select(['r.id', 'r.name', LIVE_RUNS.as('live')])
              .where('r.user_id', '=', userId)
              .where('r.revoked_at', 'is', null)
              .execute()
        : [];
    if (runnerId) {
        const row = rows.find((r) => r.id === runnerId);
        if (!row) throw new ApiError('not_found', 'Runner not found', 404);
        if (!online.includes(row.id)) {
            const message = `Runner ${row.name} is offline. Start \`atlas-runner run --name ${row.name}\` on its machine.`;
            throw new ApiError('conflict', message, 409, { code: 'runner_offline', hint: await ownRunnerHint(userId, message) });
        }
        return row.id;
    }
    const live = rows.filter((r) => online.includes(r.id)).sort((a, b) => Number(a.live) - Number(b.live));
    if (!live[0]) throw new ApiError('conflict', NO_RUNNER_MESSAGE, 409, { code: 'no_runner', hint: await ownRunnerHint(userId, NO_RUNNER_MESSAGE) });
    return live[0].id;
}

/** The fix for a person's own runner being away (ADR 0049); the runner copy needs no org role. */
async function ownRunnerHint(userId: string | null, message: string): Promise<IFailureHint | null> {
    // Loaded on use: the hint context reads the provider records, which stay out of runner-rpc's import graph.
    const { loadHintContext } = await import('./failure-hint-context.js');
    return failureHint(message, await loadHintContext({ viewerOrgAdmin: false, ownerUserId: userId }));
}

/** A session or test pinned to a runner that is not connected right now. */
export async function runnerOfflineError(runnerId: string): Promise<ApiError> {
    const row = await db.selectFrom('runners').select('name').where('id', '=', runnerId).executeTakeFirst();
    return new ApiError('conflict', `Waiting for runner ${row?.name ?? runnerId}: start it, then try again.`, 409, { code: 'runner_offline' });
}
