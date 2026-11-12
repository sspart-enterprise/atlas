import { randomUUID } from 'crypto';

// Thrown when the unique partial index on
// `agent_runs(item_id) WHERE status IN ('queued','in_progress')`
// (migration 003) rejects a new insert because another agent's run is
// already live on the same item. Routes catch this and map to HTTP 409.
// The in-app `findLiveRunOnItem` check (agent-dispatcher.ts) is the
// first line of defence; this is the race-free DB-level fallback.
class LiveRunOnItemError extends Error {
    constructor(public readonly itemId: string) {
        super(`Item ${itemId} already has an active run.`);
        this.name = 'LiveRunOnItemError';
    }
}
import { spawn as nodeSpawn, execFile as nodeExecFile } from 'child_process';
import { promisify } from 'node:util';
import {
    unlinkSync,
    mkdtempSync,
    writeFileSync,
    rmSync,
    mkdirSync,
    appendFileSync,
    readFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { sql, type Updateable } from 'kysely';
import { db } from '../db/kysely-client.js';
import type { AgentRunsTable } from '../db/types.js';
import { replicaId } from './replica.js';
import { broadcastSSE } from '../routes/events.js';
import { projectScope, runScope } from './sse-streams.js';
import { buildPrompt } from './prompt-builder.js';
import { stageCliWorktree } from './worktree-stage.js';
import { projectReposService } from './project-repos.js';
import { runRepos, repositoriesMarkdown } from './run-repos.js';
import { sendExternalForEach } from './external-notifications.js';
import { notificationsService } from './notifications.js';
import { agentMemoryService } from './agent-memory.js';
import { verifyRunCommits } from './commit-verifier.js';
import { buildWorktreePreamble } from './worktree-orchestrator.js';
import { redactSecretValues, runProjectSetup } from './project-setup-runner.js';
import { secretValues } from './runner-exec.js';
import { parseRunOutcome } from './run-outcome-parser.js';
import { API_DIALECTS, parseCostFromOutput, parseRunTrace } from './cli-dialects.js';
import { evaluateAgentTestRun } from './agent-tests-evaluate-run.js';
import {
    buildCompletionCommentBody,
    buildOrchestratorRunCompletedBody,
} from './agent-runner-completion-comment.js';
import { commentsService } from './comments.js';
import { normalizeModelForCli, resolveSpawn } from './cli-model-naming.js';
import { indexRunTranscript } from './transcript-search.js';
import { ollamaEnv } from './ollama-env.js';
import { gitInvokeEnv } from './git-env.js';
import { mintRunToken, RUN_TOKEN_TTL_MS } from './run-token.js';
import { ATLAS_MCP_URL } from '../plugins/mcp-host.js';
import { apiPort, serverWorkspacePath } from '../config.js';
import { buildGitAuth, buildMultiRepoGitAuth, cleanupGitConfig } from './git-credentials.js';
import { CredentialMismatchError } from './git-providers/provider-id.js';
import { agentIdToSlug } from './commands-assembler.js';
import { assemblePreamble } from './preamble-assembler.js';
import {
    atlasMcpConfigJson,
    CLI_DIALECT,
    CLI_DIALECTS,
    type AgentCli,
    type ICliDialectSpec,
    type ApiErrorKind,
    type ExternalNotificationEventKey,
    type IAgent,
    type INotification,
    type IRunOutcome,
    type IssueType,
} from '@atlas/shared';

// W4 — Run-error classification. The runner spawns CLIs asynchronously
// after the HTTP request has already returned 202, so we can't surface
// these via the typed-throw pipeline; instead we tag the persisted run
// row's `output_text` with a parseable marker AND augment the run_error
// SSE event with the kind + details. The web run-detail page reads the
// marker to render an <ApiErrorAlert> banner over the raw log.
interface RunErrorClassification {
    kind: ApiErrorKind;
    details?: unknown;
}

function classifyRunError(err: NodeJS.ErrnoException, bin: string): RunErrorClassification {
    if (err.code === 'ENOENT') {
        return { kind: 'cli_not_installed', details: { binary: bin } };
    }
    return { kind: 'internal_error' };
}

function formatErrorMarker(c: RunErrorClassification): string {
    const payload = c.details === undefined ? '' : `:${JSON.stringify(c.details)}`;
    return `[error-kind:${c.kind}${payload}]`;
}

// Live output registry — mirrors each active spawnCli's accumulator so REST
// GET /api/run/:id can return the freshest bytes without waiting for the
// next 10s DB flush. Populated when spawnCli starts a child, deleted on
// close/error. Read by routes/run.ts.
export const runOutputRegistry = new Map<string, string>();

// Workstream #6 (2026-06-02) — live child-process registry keyed by
// runId so the stop-a-run endpoint can find the right subprocess to
// kill. Populated immediately after `nodeSpawn(...)` in `spawnCli`,
// deleted from inside the `exit` and `error` handlers so the registry
// always reflects "live children with finalize still pending". Used by
// `cancelRun(runId)` below; not intended for other consumers.
const runChildren = new Map<string, ReturnType<typeof nodeSpawn>>();

// 2026-06-09 — /commands framework Phase 4. Per-run path to the active
// agent's body at the USER-LEVEL Copilot agents directory
// (`~/.copilot/agents/atlas-<runId>.md`). Copilot CLI's `--agent`
// flag has no worktree-local lookup (verified via Phase 0 spike on
// 2026-06-09), so the runner writes the agent body at user level with
// a UUID-unique filename per run, then unlinks it on
// `finalizeAfterCli` + `child.on('error')`. Empty when the spawn
// target is Claude (worktree-local `.claude/commands/atlas-<slug>.md`
// is sufficient).
const runCopilotAgentFiles = new Map<string, string>();

// The cost parsers live in `./cli-dialects.ts` and the per-CLI files behind
// it. Re-exported for the back-compat `main.ts` / `parse-cost.test.ts` imports.
export { parseClaudeCostFromOutput } from './claude-cost-parser.js';
export { parseCopilotCostFromOutput } from './copilot-cost-parser.js';
export { parseCostFromOutput } from './cli-dialects.js';

// 2026-06-02 — Deep fallback for run finalization. Primary trigger is
// `child.on('exit')` (fires on OS process death regardless of stdio
// state — see the bottom of `spawnCli`). This detector arms a 15s
// grace timer if the CLI prints its `{"type":"result"}` stream-json
// line but `exit` somehow never fires (rare; the only known cause is
// a CLI bug hanging the process itself).
//
// Both Claude (`--output-format stream-json`) and Copilot
// (`--output-format json`) emit exactly one `{"type":"result",...}`
// NDJSON line as their authoritative completion signal. Originally
// this was meant to work around Windows zombie-grandchild pipe
// inheritance (MON-2 architect run 65d10c9e-..., 2026-06-01: zombie
// `specify init` chains held stdio pipes open and blocked
// `child.on('close')` indefinitely). Switching the primary trigger
// from `close` to `exit` made stdio inheritance irrelevant; this
// detector remains as the deep-fallback for CLI-internal hangs.
//
// Grace window: 15s. Long enough for a healthy CLI to drain its
// remaining tool_result lines + close MCP servers; short enough that a
// stranded run is recovered well within the SDLC's chain timing budget.
const CLI_RESULT_EXIT_GRACE_MS = 15_000;

const execFile = promisify(nodeExecFile);

// Walks the descendant process tree and force-kills every PID. On
// Windows: `taskkill /T /F /PID <pid>` does both walk + kill in one
// call. On POSIX: `process.kill(-pid)` requires the spawn to have
// started a new process group (`detached: true`) which the runner does
// NOT do today — fall back to a plain SIGTERM/SIGKILL on the child
// itself; POSIX rarely hits the zombie-pipe issue anyway. Best-effort
// + non-throwing; the caller proceeds with finalize whether kill
// succeeds or not.
async function killProcessTree(pid: number | null): Promise<void> {
    if (pid === null || pid === undefined) return;
    try {
        if (process.platform === 'win32') {
            await execFile('taskkill', ['/T', '/F', '/PID', String(pid)], {
                timeout: 10_000,
            });
        } else {
            // POSIX. Try SIGTERM first; SIGKILL after a brief grace.
            try { process.kill(pid, 'SIGTERM'); } catch { /* gone */ }
            await new Promise((r) => setTimeout(r, 2_000));
            try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ }
        }
    } catch {
        // Already dead, no such PID, or taskkill couldn't access — any
        // of these means we're closer to (or already at) the desired
        // state. Swallow and let the caller continue.
    }
}

// Workstream #6 — best-effort subprocess kill keyed by runId. Called
// from the `POST /api/run/:id/stop` route after the DB row has already
// flipped to `status = 'cancelled'`. Returns `{cancelled: false,
// pidKilled: null}` for runs that aren't live (queued-but-not-spawned,
// or already exited and removed from the registry) — the caller trusts
// the DB write as the source of truth either way.
export async function cancelRun(
    runId: string,
): Promise<{ cancelled: boolean; pidKilled: number | null }> {
    const child = runChildren.get(runId);
    if (!child) {
        // A runner-executed step: stop its job on the runner.
        const { cancelAgentRunJob } = await import('./runner-rpc.js');
        return { cancelled: await cancelAgentRunJob(runId), pidKilled: null };
    }
    const pid = child.pid ?? null;
    await killProcessTree(pid);
    // The `exit` handler clears the registry entry — leave it alone here
    // so we don't race the natural cleanup path.
    return { cancelled: true, pidKilled: pid };
}

/** SIGTERM every live CLI child; for a process about to exit (a fenced replica), so no CLI outlives it. */
export function killLiveChildren(): void {
    for (const child of runChildren.values()) {
        try {
            child.kill('SIGTERM');
        } catch {
            /* already gone */
        }
    }
}

//
// Returns `{ subtype: 'success' | 'error' }` if the line is a result
// envelope, else null. Cheap pre-check (`includes('"type":"result"')`)
// before JSON.parse so per-line cost on the hot stdout path stays
// negligible.
export function detectCliResultLine(line: string):
    | { subtype: 'success' | 'error' }
    | null {
    if (!line || !line.includes('"type":"result"')) return null;
    let obj: unknown;
    try {
        obj = JSON.parse(line);
    } catch {
        return null;
    }
    if (!obj || typeof obj !== 'object') return null;
    const r = obj as { type?: unknown; subtype?: unknown; exitCode?: unknown; status?: unknown };
    if (r.type !== 'result') return null;
    if (r.subtype === 'success' || r.subtype === 'error') {
        return { subtype: r.subtype };
    }
    // Gemini says `status`, not `subtype` (read from CLI 0.68.0's source; the
    // runner's `resultLine` reads the same field). Without it a Gemini run
    // that lingers after success would be killed and reported as exit 1.
    if (r.status === 'success' || r.status === 'error') {
        return { subtype: r.status };
    }
    // Copilot path: `exitCode: 0` → success, anything else → error.
    if (typeof r.exitCode === 'number') {
        return { subtype: r.exitCode === 0 ? 'success' : 'error' };
    }
    return null;
}

async function getAgent(agentId: string): Promise<IAgent | undefined> {
    const row = await db
        .selectFrom('agents')
        .selectAll()
        .where('id', '=', agentId)
        .executeTakeFirst();
    return row as unknown as IAgent | undefined;
}

// ADR 0014 — every terminal exit of a run reports to the workflow engine,
// which decides the next step. Runs outside a workflow (project scaffold,
// ad-hoc test runs) make it a no-op. Dynamic import breaks the
// runner → engine → runner cycle.
async function notifyStep(runId: string): Promise<void> {
    try {
        const { onStepFinished } = await import('./workflow-engine.js');
        await onStepFinished(runId);
    } catch (err) {
        console.warn(
            `[agent-runner] workflow step report failed for ${runId}: ${(err as Error).message}`,
        );
    }
}

async function isWorkflowStep(runId: string): Promise<boolean> {
    const row = await db
        .selectFrom('agent_runs')
        .select('workflow_run_id')
        .where('id', '=', runId)
        .executeTakeFirst();
    return Boolean(row?.workflow_run_id);
}

async function createAgentNotification(opts: {
    eventType: string;
    message: string;
    issueType: IssueType | null;
    issueId: string | null;
    agentId: string;
    runId: string;
    kind: 'needs_you' | 'update';
    eventKey: ExternalNotificationEventKey;
}): Promise<INotification[]> {
    // A run someone started tells them; any other run tells whoever the item concerns.
    const run = await db.selectFrom('agent_runs').select('triggered_by_user_id').where('id', '=', opts.runId).executeTakeFirst();
    return notificationsService.create({
        event_key: opts.eventKey,
        event_type: opts.eventType,
        message: opts.message,
        issue_type: opts.issueType,
        issue_id: opts.issueId,
        agent_id: opts.agentId,
        kind: opts.kind,
        // An item-attached run opens its item; a standalone one has only its run page.
        link_url: opts.issueId ? null : `/agents/${opts.agentId}/runs/${opts.runId}`,
        ...(run?.triggered_by_user_id ? { user_id: run.triggered_by_user_id } : {}),
    });
}

// Agent-agnostic by design — agents persist their own deliverables via
// Atlas MCP tools (architect → `updateItem({ spec_md })`). If an agent fails
// to persist, its prompt MUST exit `asked_question` with a clear error; the
// orchestrator does NOT backfill or retry on the agent's behalf.

/** `timestamptz` arrives as a Date from node-postgres whatever Kysely's type says. */
function startedAtOf(row: { started_at?: unknown } | undefined): string | null {
    const v = row?.started_at;
    if (v instanceof Date) return v.toISOString();
    return typeof v === 'string' ? v : null;
}

/** Statuses whose row may still take the CLI's output; a reaped (`error`) run is someone else's now. */
export const WRITABLE_RUN_STATUSES = ['queued', 'in_progress', 'cancelled'] as const;

/**
 * Writes a finished run's result. A `cancelled` row keeps its status (the
 * output and cost were earned regardless). A row already settled elsewhere —
 * reaped by a survivor while this replica was frozen, its step retried — is
 * left alone: returns null and the caller reports nothing.
 */
export async function settleRun<S extends 'completed' | 'error' | 'setup_failed'>(
    runId: string,
    status: S,
    now: string,
    cols: Updateable<AgentRunsTable>,
): Promise<S | 'cancelled' | null> {
    const row = await db
        .updateTable('agent_runs')
        .set({
            ...cols,
            status: sql<S | 'cancelled'>`case when status = 'cancelled' then status else ${status} end`,
            completed_at: sql<string>`case when status = 'cancelled' then completed_at else ${now}::timestamptz end`,
        })
        .where('id', '=', runId)
        .where('status', 'in', WRITABLE_RUN_STATUSES)
        .returning('status')
        .executeTakeFirst();
    return row ? (row.status as S | 'cancelled') : null;
}

export async function completeRun(
    runId: string,
    agentId: string,
    issueType: IssueType | null,
    issueId: string | null,
    output: string,
): Promise<void> {
    const now = new Date().toISOString();
    // If the Owner clicked Stop mid-flight the row is already `cancelled`.
    // Keep that status; the output + cost were earned regardless.
    const currentRow = await db
        .selectFrom('agent_runs')
        // `started_at` comes along for the trace: the transcript's own
        // `system/init` event carries no timestamp, so the run's start is the
        // only thing the first assistant event can be measured against.
        .select(['status', 'started_at', 'cli'])
        .where('id', '=', runId)
        .executeTakeFirst();
    // The CLI the run used picks the NDJSON shape for cost, trace and search;
    // the agent's (it may have been switched or deleted since) only for
    // runs from before `cli` was snapshotted, else Claude.
    const agent = await getAgent(agentId);
    const cli: AgentCli = currentRow?.cli ?? agent?.cli ?? 'claude';
    const cost = parseCostFromOutput(output, cli);
    // Migration 017 — read the transcript once, here, rather than on every
    // poll of a multi-megabyte column. A run stopped mid-flight still did
    // whatever it did, so its trace is worth as much as its cost.
    const trace = parseRunTrace(output, cli, startedAtOf(currentRow));
    const traceCol = trace ? { trace_summary: JSON.stringify(trace) } : {};
    // Persisted for every run shape: the workflow engine routes on these
    // columns, including project-level runs that have no item. Written in the
    // same update as the status so no reader sees `completed` without them.
    const outcome = parseRunOutcome(output, API_DIALECTS[CLI_DIALECT[cli]].finalText(output));
    const outcomeCols = runOutcomeColumns(outcome);
    const settled = await settleRun(runId, 'completed', now, { output_text: output, ...(cost ?? {}), ...traceCol, ...outcomeCols });
    if (!settled) return;
    const wasCancelled = settled === 'cancelled';
    await indexRunTranscript(runId, output, cli);

    if (wasCancelled) {
        broadcastSSE({ type: 'run_completed', agentId, runId, status: 'cancelled' }, runScope(runId));
        await notifyStep(runId);
        return;
    }

    broadcastSSE({
        type: 'run_completed',
        agentId,
        runId,
        ...(issueType ? { issueType } : {}),
        ...(issueId ? { issueId } : {}),
        status: 'completed',
    }, runScope(runId));

    const inWorkflow = await isWorkflowStep(runId);
    if (issueId && issueType) {
        // The agent's outcome (result, reason, summary) plus a run link. The
        // next workflow step reads this thread, so a rejection reason reaches
        // the step that has to fix it.
        try {
            await commentsService.create({
                author: 'agent',
                agent_id: agentId,
                issue_type: issueType,
                issue_id: issueId,
                body: buildOrchestratorRunCompletedBody({
                    agentId,
                    agentName: agent?.name ?? agentId,
                    runId,
                    issueType,
                    outcome,
                }),
            });
        } catch {
            /* run-info pin is best-effort */
        }
        if (!inWorkflow) {
            // A workflow step reports through its run's park / End; a direct
            // run on an item has only this to tell the Owner it finished.
            const doneMessage = `Agent "${agent?.name ?? agentId}" finished its run on ${issueType} ${issueId}.`;
            const done = await createAgentNotification({
                eventType: 'agent_completed',
                message: doneMessage,
                issueType,
                issueId,
                agentId,
                runId,
                kind: 'update',
                eventKey: 'workflow.finished',
            });
            try {
                await sendExternalForEach(done, 'workflow.finished');
            } catch {
                /* External notification optional. */
            }
        }
    } else if (!inWorkflow) {
        // Workflow steps notify at park / End; a standalone run has no one
        // else to tell the Owner it finished.
        const noItemMessage = `Agent "${agent?.name ?? agentId}" finished a run.`;
        const noItem = await createAgentNotification({
            eventType: 'agent_completed_no_item',
            message: noItemMessage,
            issueType: null,
            issueId: null,
            agentId,
            runId,
            kind: 'update',
            eventKey: 'agent.run_finished_no_item',
        });
        try {
            await sendExternalForEach(noItem, 'agent.run_finished_no_item');
        } catch {
            /* External notification optional. */
        }
    }

    await notifyStep(runId);

    // ADR 0023 — judge whatever agent test was waiting on this dispatch.
    // Best-effort, and a no-op for the overwhelming majority of runs, which
    // are not tests: one indexed lookup that finds nothing. Judging used to
    // happen only when somebody opened the Tests tab, so a run nobody watched
    // stayed `running` for good.
    try {
        await evaluateAgentTestRun(runId);
    } catch {
        /* a verdict is evidence about the run, not part of it */
    }

    // Theme 08 — post-run memory hook. Best-effort; a memory failure must
    // NOT fail the run itself.
    try {
        await agentMemoryService.maybeRegenerateAfterRun(agentId, runId, 'completed');
    } catch {
        /* memory hook is best-effort */
    }

    // Theme 11 — commit-discipline verifier. Best-effort.
    if (issueId && issueType) {
        try {
            await runCommitVerifier(runId, agentId, issueType, issueId);
        } catch {
            /* verifier is best-effort */
        }
    }
}

export async function errorRun(
    runId: string,
    agentId: string,
    issueType: IssueType | null,
    issueId: string | null,
    rawErrorMsg: string,
    classification?: RunErrorClassification,
): Promise<void> {
    const now = new Date().toISOString();
    // W4 — prepend the classification marker so the run-detail page can
    // parse the kind out of `output_text` and render a typed banner.
    const marker = classification ? `${formatErrorMarker(classification)} ` : '';
    // Preserve `cancelled` the same way completeRun does: the crash that
    // follows SIGTERM must not flip the row back to `error`.
    const errCurrentRow = await db
        .selectFrom('agent_runs as r')
        .leftJoin('items as i', 'i.id', 'r.item_id')
        .select(['r.status', 'r.output_text', 'r.cli', sql<string | null>`coalesce(r.project_id, i.project_id)`.as('project_id')])
        .where('r.id', '=', runId)
        .executeTakeFirst();
    // Error messages can quote the environment (a failed connect, a crashed
    // setup): mask them here, once, with the secrets the run was given (X10).
    // If the secrets cannot be loaded the message cannot be masked, so it is withheld.
    let errorMsg: string;
    try {
        errorMsg = redactSecretValues(rawErrorMsg, await secretValues(errCurrentRow?.project_id ?? null));
    } catch {
        errorMsg = 'The run failed (details withheld: secrets could not be loaded)';
    }
    // Keep what the run streamed (the periodic flush) ahead of the error,
    // unless the message already carries it (the exit-code path does): the
    // transcript is the evidence, and its turns are what the run cost.
    const streamed = errCurrentRow?.output_text ?? '';
    const kept = streamed && !errorMsg.includes(streamed) ? `${streamed.trimEnd()}\n` : '';
    const errOutput = `${kept}[ERROR] ${marker}${errorMsg}`;
    const errAgent = await getAgent(agentId);
    const errCli: AgentCli = errCurrentRow?.cli ?? errAgent?.cli ?? 'claude';
    const errCost = parseCostFromOutput(errOutput, errCli);
    const settled = await settleRun(runId, 'error', now, { output_text: errOutput, ...(errCost ?? {}) });
    if (!settled) return;
    const errWasCancelled = settled === 'cancelled';
    await indexRunTranscript(runId, errOutput, errCli);

    if (errWasCancelled) {
        broadcastSSE({ type: 'run_completed', agentId, runId, status: 'cancelled' }, runScope(runId));
        await notifyStep(runId);
        return;
    }

    broadcastSSE({
        type: 'run_error',
        agentId,
        runId,
        ...(issueType ? { issueType } : {}),
        ...(issueId ? { issueId } : {}),
        status: 'error',
        errorDetail: errorMsg,
        ...(classification?.kind ? { errorKind: classification.kind } : {}),
        ...(classification?.details !== undefined ? { errorDetails: classification.details } : {}),
    }, runScope(runId));

    const inWorkflow = await isWorkflowStep(runId);
    if (issueId && issueType) {
        // One comment per run keeps the activity feed uniform whether the
        // run succeeded or crashed. Best-effort.
        try {
            await commentsService.create({
                author: 'agent',
                agent_id: agentId,
                issue_type: issueType,
                issue_id: issueId,
                body: buildCompletionCommentBody({
                    agentId,
                    agentName: errAgent?.name ?? agentId,
                    runId,
                    issueType,
                    errorMsg,
                }),
            });
        } catch {
            /* auto-comment is best-effort */
        }
    }
    if (!inWorkflow) {
        const message = `Agent "${errAgent?.name ?? agentId}" errored${issueId ? ` on ${issueType} ${issueId}` : ''}. Error: ${errorMsg}`;
        const errored = await createAgentNotification({
            eventType: issueId ? 'agent_error' : 'agent_error_no_item',
            message,
            issueType,
            issueId,
            agentId,
            runId,
            kind: 'needs_you',
            eventKey: issueId ? 'agent.failed' : 'agent.failed_no_item',
        });
        try {
            await sendExternalForEach(errored, issueId ? 'agent.failed' : 'agent.failed_no_item');
        } catch {
            /* non-fatal */
        }
    }

    await notifyStep(runId);

    // A crashed dispatch is still a finished one, and a test waiting on it
    // deserves its `errored` verdict now rather than whenever somebody looks.
    try {
        await evaluateAgentTestRun(runId);
    } catch {
        /* a verdict is evidence about the run, not part of it */
    }

    try {
        await agentMemoryService.maybeRegenerateAfterRun(agentId, runId, 'error');
    } catch {
        /* memory hook is best-effort */
    }

    if (issueId && issueType) {
        try {
            await runCommitVerifier(runId, agentId, issueType, issueId);
        } catch {
            /* verifier is best-effort */
        }
    }
}

// Theme 11 — resolves cwd + started_at, then delegates to the verifier.
// A workflow step's commits live in the run's worktree, not the project
// checkout, so prefer that path when there is one.
async function runCommitVerifier(
    runId: string,
    agentId: string,
    issueType: IssueType,
    issueId: string,
): Promise<void> {
    const run = await db
        .selectFrom('agent_runs as r')
        .leftJoin('workflow_runs as w', 'w.id', 'r.workflow_run_id')
        .select(['r.started_at', 'w.worktree_path', 'w.project_id', 'w.item_id', 'w.branch'])
        .where('r.id', '=', runId)
        .executeTakeFirst();
    if (!run?.started_at) return;
    // ADR 0017 — a multi-repo workspace isn't a repo itself (the verifier
    // would record it `clean`); verify each repo's commits instead.
    if (run.worktree_path) {
        const { repos, workspace } = await runRepos({
            project_id: run.project_id ?? null,
            item_id: run.item_id ?? null,
            branch: run.branch ?? null,
            worktree_path: run.worktree_path,
        });
        if (workspace) {
            for (const { path } of repos) {
                await verifyRunCommits({
                    runId,
                    agentId,
                    itemId: issueId,
                    cwd: path,
                    runStartedAtIso: run.started_at,
                    itemType: issueType,
                });
            }
            return;
        }
    }
    const workspacePath = serverWorkspacePath();
    // ADR 0018 — with no worktree recorded, fall back to the Task's first
    // repo's folder; a project has none of its own.
    const itemRow = await db
        .selectFrom('items')
        .select(['project_id', 'repo_ids'])
        .where('id', '=', issueId)
        .executeTakeFirst();
    const firstRepoPath = itemRow?.project_id
        ? (
              await projectReposService.forTask({
                  project_id: itemRow.project_id,
                  repo_ids: itemRow.repo_ids ?? [],
              })
          )[0]?.git_path
        : null;
    const cwd = (run.worktree_path as string | null) || firstRepoPath || workspacePath;
    await verifyRunCommits({
        runId,
        agentId,
        itemId: issueId,
        cwd,
        runStartedAtIso: run.started_at,
        itemType: issueType,
    });
}

function simulateRun(
    runId: string,
    agentId: string,
    issueType: IssueType | null,
    issueId: string | null,
    prompt: string,
): void {
    const lines = [
        'Analyzing the issue context...',
        'Reviewing the task and project requirements...',
        'Drafting structured output...',
        'Applying quality checks...',
        'Finalizing response...',
    ];

    let i = 0;
    const scope = runScope(runId);
    const tick = (): void => {
        if (i < lines.length) {
            const line = lines[i];
            if (line) {
                broadcastSSE({ type: 'agent_output', agentId, runId, output: line }, scope);
            }
            i++;
            setTimeout(tick, 600);
        } else {
            // The outcome block — passing every checklist row, or strict mode
            // would turn `done` into a fail — lets AI-disabled environments
            // (e2e, demos) walk a workflow end to end.
            void (async () => {
                const rows = await db
                    .selectFrom('agent_checklists')
                    .select('id')
                    .where('agent_id', '=', agentId)
                    .execute();
                const checklist = rows.length
                    ? `\nchecklist:\n${rows.map((r) => `  - id: ${Number(r.id)}\n    passed: true`).join('\n')}`
                    : '';
                const simulatedOutput = `[SIMULATED — set ATLAS_AI_ENABLED=true to use real CLI]\n\nPrompt length: ${prompt.length} chars\n\nThis is a placeholder response that would be generated by the assigned agent CLI.\n\n\`\`\`atlas-outcome\noutcome: done\nsummary: Simulated run.${checklist}\n\`\`\``;
                await completeRun(runId, agentId, issueType, issueId, simulatedOutput);
            })();
        }
    };

    setTimeout(tick, 400);
}

interface SpawnCliOptions {
    agent: IAgent;
    runId: string;
    /** Org + project secret values, masked out of every line before it is streamed or stored (as a runner masks). */
    redact: readonly string[];
    /** Signed run token: the CLI's MCP calls and `.atlas/scripts` authenticate with it. */
    runToken: string;
    issueType: IssueType | null;
    issueId: string | null;
    prompt: string;
    cwd: string;
    /** Theme 09b — per-run temporary git config path. When set, the
     *  spawn inherits `GIT_CONFIG_GLOBAL=<path>` so the agent's git
     *  shell-out picks up `http.extraheader` auth for `git push` PLUS
     *  the `[user]` block that attributes `git commit` to the App's
     *  bot identity (built via `buildGitAuth`). */
    gitConfigPath?: string | null;
    /** Every temp git-config dir this run created. A multi-repo run builds one
     *  per repo plus the composed one (`buildMultiRepoGitAuth`), so cleaning
     *  only `gitConfigPath`'s dir would leak the rest in tmpdir. Empty for a
     *  single-repo run, where `gitConfigPath` is the only dir. */
    gitConfigDirs?: string[];
    /** Same-run plaintext token, exposed to the child as `GH_TOKEN` /
     *  `GITHUB_TOKEN` so `gh pr create` inside the CLI authenticates
     *  as the App instead of falling back to the developer's local
     *  `gh auth login` in `~/.config/gh/hosts.yml`. */
    ghToken?: string | null;
    /** Plan #7 — when the run has no worktree, the artefact files
     *  (MANDATE_CONSTITUTION.md + WORK.md) live in this throwaway
     *  os.tmpdir() subdirectory. Recursively removed by the exit /
     *  error handlers next to the existing gitConfigPath unlink. Null
     *  when the artefacts live inside a worktree (cleanup is the
     *  worktree's responsibility). */
    artefactTmpRoot?: string | null;
    /** 2026-06-09 — /commands framework Phase 4. When the spawn target
     *  is Copilot CLI, `assembleCommands` writes the active agent's
     *  body to `~/.copilot/agents/atlas-<runId>.md` (user-level — the
     *  only location Copilot CLI's `--agent` flag reads). Stashed here
     *  so `finalizeAfterCli` + `child.on('error')` can unlink it.
     *  Null when the spawn target is Claude (worktree-local
     *  `.claude/commands/` is enough) or when there's no worktree. */
    copilotUserAgentPath?: string | null;
}

/** An item run denies every MCP server the user registered for dialects with
 *  no strict MCP config (deny beats allow-all). A copy of the runner's: the
 *  API may not import the runner, and shared may not read files. */
export function userMcpServers(spec: ICliDialectSpec): string[] {
    if (!spec.userMcpConfig) return [];
    const { homeEnv, homeDir, file } = spec.userMcpConfig;
    try {
        const home = process.env[homeEnv]?.trim() || join(homedir(), homeDir);
        const parsed = JSON.parse(readFileSync(join(home, file), 'utf8')) as { mcpServers?: Record<string, unknown> };
        return Object.keys(parsed.mcpServers ?? {}).filter((name) => name !== 'atlas');
    } catch {
        // No config, unreadable, or not JSON: the spec still denies the built-ins.
        return [];
    }
}

/**
 * Child env for every agent run. `ATLAS_API_URL` lets `.atlas/scripts`
 * validators query the API directly. The ollama overlay MUST come after the
 * `gitInvokeEnv` spread (which spreads process.env), or an
 * ANTHROPIC_API_KEY in the Owner's shell wins and this nominally-free local
 * run bills Anthropic instead.
 */
export function agentRunEnv(
    cli: AgentCli,
    model: string,
    gitConfigPath: string | null,
    ghToken: string | null,
): NodeJS.ProcessEnv {
    return {
        ...gitInvokeEnv(gitConfigPath, ghToken),
        ATLAS_API_URL: `http://127.0.0.1:${apiPort()}`,
        ...ollamaEnv(cli, model),
    };
}

// The machine's system settings file, which the dialect's settings-path env
// var would otherwise replace (Gemini CLI 0.68.0's default paths).
function systemSettingsPath(env: string): string {
    const inherited = process.env[env]?.trim();
    if (inherited) return inherited;
    if (process.platform === 'darwin') return '/Library/Application Support/GeminiCli/settings.json';
    if (process.platform === 'win32') return 'C:\\ProgramData\\gemini-cli\\settings.json';
    return '/etc/gemini-cli/settings.json';
}

// Twin of the runner's `writeMcpFile` merge: a dialect whose MCP file replaces
// the machine's system settings gets that file merged in, so an enforced
// policy (auth type, telemetry, MCP allowlist) is not bypassed by an Atlas run.
function mcpFileContent(spec: ICliDialectSpec, runToken: string): string {
    const json = spec.mcpFile.json(ATLAS_MCP_URL, runToken);
    if (!spec.mcpFile.env) return json;
    try {
        const base: unknown = JSON.parse(readFileSync(systemSettingsPath(spec.mcpFile.env), 'utf8'));
        if (!base || typeof base !== 'object' || Array.isArray(base)) return json;
        const b = base as { mcpServers?: unknown };
        const servers = b.mcpServers && typeof b.mcpServers === 'object' ? b.mcpServers : {};
        const own = JSON.parse(json) as { mcpServers: Record<string, unknown> };
        return JSON.stringify({ ...b, mcpServers: { ...servers, ...own.mcpServers } });
    } catch {
        // ponytail: an unreadable file, or one with comments (Gemini strips them, JSON.parse does not), is skipped; ADR 0047 records it.
        return json;
    }
}

function spawnCli(opts: SpawnCliOptions): void {
    const {
        agent,
        runId,
        issueType,
        issueId,
        prompt,
        cwd,
        gitConfigPath,
        gitConfigDirs,
        ghToken,
        artefactTmpRoot,
        copilotUserAgentPath,
        runToken,
        redact,
    } = opts;
    // The MCP config holds the run token, so it goes in a 0600 file in a
    // private temp dir: argv is visible to every process on the machine.
    const mcpDir = mkdtempSync(join(tmpdir(), `atlas-mcp-${runId}-`));
    const mcpConfigFile = join(mcpDir, 'mcp-config.json');
    const mcpConfigJson = atlasMcpConfigJson(ATLAS_MCP_URL, runToken);
    const spec = CLI_DIALECTS[CLI_DIALECT[agent.cli]];
    writeFileSync(mcpConfigFile, mcpFileContent(spec, runToken), { encoding: 'utf8', mode: 0o600 });
    const mcpEnv: Record<string, string> = spec.mcpFile.env ? { [spec.mcpFile.env]: mcpConfigFile } : {};
    // One helper for both the exit and the error handler below, so they can
    // never drift on which dirs get removed.
    const cleanupGitDirs = (): void => {
        rmSync(mcpDir, { recursive: true, force: true });
        if (gitConfigDirs && gitConfigDirs.length > 0) {
            for (const d of gitConfigDirs) cleanupGitConfig(d);
        } else if (gitConfigPath) {
            cleanupGitConfig(gitConfigPath);
        }
    };
    // The dialect picks the spec; the raw cli only gates Ollama quirks (env overlay, no --effort).
    // The CLI reads the staged `.atlas/` files and the slash-command body; the
    // assembled `prompt` is kept only for `agent_runs.prompt_snapshot`.
    void prompt;
    const bin = spec.binary.name;
    const model = normalizeModelForCli(agent.model, agent.cli);
    const { args, stdin } = spec.agentRun({
        cli: agent.cli,
        model,
        effort: agent.effort ?? 'medium',
        slug: agentIdToSlug(agent.id),
        runId,
        cwd,
        itemAttached: issueId !== null,
        mcp: { url: ATLAS_MCP_URL, configJson: mcpConfigJson, configFile: mcpConfigFile },
        userMcpServers: issueId !== null ? userMcpServers(spec) : [],
    });

    // Theme 09b — inject GIT_CONFIG_GLOBAL when the run is project-
    // scope and the project has a credential. The agent's git
    // shell-out then transparently authenticates against the remote
    // without us having to inject `-c http.extraheader=...` per
    // invocation (which we can't — the agent runs git via Bash, we
    // don't control its arg list).
    //
    // `gitInvokeEnv` is the same helper every orchestrator git/gh
    // shell-out uses — sharing it here means the spawned agent's own
    // git shell-outs (status/diff/commit, ideally never push/fetch)
    // inherit the exact same GCM-silencing env shape. Drift between
    // the spawn env and the orchestrator's would re-open the same
    // class of leak we just closed.
    const childEnv = { ...agentRunEnv(agent.cli, model, gitConfigPath ?? null, ghToken ?? null), ATLAS_RUN_TOKEN: runToken, ...mcpEnv };

    let child: ReturnType<typeof nodeSpawn>;
    try {
        // Resolve the `.cmd` shim to `node <entry>.js` on Windows so we
        // bypass `cmd.exe`'s ~8191-char command-line limit (Plan E's
        // constitution + Coder v3 prompt blows past it as `-p` argv).
        // On non-Windows this is a no-op; on Windows it raises the
        // ceiling to CreateProcess's 32,767 chars.
        const resolved = resolveSpawn(bin, args);
        child = nodeSpawn(resolved.command, resolved.args, {
            cwd,
            env: childEnv,
            shell: resolved.useShell,
            windowsHide: true,
            stdio: ['pipe', 'pipe', 'pipe'],
        });
    } catch (err) {
        // W4 — sync spawn rarely throws ENOENT (the async 'error' event is
        // the usual path on Linux/macOS); on Windows with `shell: true` it
        // can throw a CreateProcess EPERM/ENOENT. Either way, classify so
        // the UI can render the kind-aware banner.
        if (copilotUserAgentPath) {
            try { unlinkSync(copilotUserAgentPath); } catch { /* already gone */ }
        }
        rmSync(mcpDir, { recursive: true, force: true });
        const classification = classifyRunError(err as NodeJS.ErrnoException, bin);
        void errorRun(
            runId,
            agent.id,
            issueType,
            issueId,
            `Failed to spawn ${bin}: ${(err as Error).message}`,
            classification,
        );
        return;
    }

    // Workstream #6 — register the live child so the stop-a-run
    // endpoint can find it by runId. Deleted from inside the `exit`
    // and `error` handlers so the registry always tracks "live
    // children with finalize still pending".
    runChildren.set(runId, child);

    // 2026-06-09 — register the user-level Copilot agent file (if any)
    // so the finalize handlers can unlink it. Claude runs never set
    // this — their slash-command bodies live worktree-local under
    // `.claude/commands/` and are cleaned by the next assembleCommands
    // wipe-rewrite.
    if (copilotUserAgentPath) {
        runCopilotAgentFiles.set(runId, copilotUserAgentPath);
    }

    let output = '';
    let stdoutBuf = '';
    runOutputRegistry.set(runId, '');
    const scope = runScope(runId);

    function emit(raw: string): void {
        if (!raw) return;
        const line = redactSecretValues(raw, redact);
        output += line + '\n';
        runOutputRegistry.set(runId, output);
        broadcastSSE({ type: 'agent_output', agentId: agent.id, runId, output: line }, scope);
    }

    // Periodic flush — bounds data loss on API crash to ≤10s. Best-effort;
    // a transient DB hiccup must not crash the run. The final, authoritative
    // write still happens via completeRun / errorRun on child exit.
    const flushInterval = setInterval(() => {
        void (async () => {
            try {
                await db
                    .updateTable('agent_runs')
                    .set({ output_text: output })
                    .where('id', '=', runId)
                    .where('status', 'in', WRITABLE_RUN_STATUSES)
                    .execute();
            } catch (err) {
                console.warn(
                    `[agent-runner] periodic flush failed for ${runId}: ${(err as Error).message}`,
                );
            }
        })();
    }, 10_000);

    // Lines are persisted verbatim. Claude's --output-format=stream-json
    // produces one JSON object per line (NDJSON); the web run-detail viewer
    // parses each line and renders a per-event collapsible JSON block so the
    // Owner can analyze the raw Claude stream when tuning prompts. We do NOT
    // pre-format here — the value of stream-json is that nothing is lost.
    // 2026-06-02 — Run-finalization state. The primary trigger is the
    // OS-level `exit` event (fires on process death, not blocked by zombie
    // grandchildren holding stdio pipes); the deep fallback is a 15s
    // grace timer armed when the CLI prints its stream-json result line,
    // which kicks in only if `exit` ALSO never fires (e.g. CLI process
    // itself hangs). `finalizeStarted` is the idempotency guard so the
    // two paths can't double-fire. `graceTimer` is cleared when exit
    // wins so the happy path doesn't carry a dangling timer.
    let finalizeStarted = false;
    let graceTimer: NodeJS.Timeout | null = null;

    async function finalizeAfterCli(
        code: number | null,
        reason: 'exit' | 'result_timeout',
    ): Promise<void> {
        if (finalizeStarted) return;
        finalizeStarted = true;
        if (graceTimer) { clearTimeout(graceTimer); graceTimer = null; }

        clearInterval(flushInterval);
        runOutputRegistry.delete(runId);
        // Flush any trailing partial line (a final event with no newline).
        if (stdoutBuf.trim()) {
            emit(stdoutBuf);
            stdoutBuf = '';
        }
        // Theme 09b — cleanup the temp git config now that the agent
        // has exited. Best-effort; tmpdir gets cleaned up eventually
        // even if we miss. Migration 025: buildGitAuth now writes into
        // a temp DIR (config + optional prepare-commit-msg hook), so we
        // route through cleanupGitConfig which does a recursive
        // sanity-checked rmSync — a bare `unlinkSync` here would leave
        // the hook + dir orphaned in tmpdir.
        cleanupGitDirs();
        // 2026-06-09 — cleanup the user-level Copilot agent file (see
        // `runCopilotAgentFiles` declaration). Best-effort — gone is
        // fine if a prior cleanup already removed it.
        const stagedCopilotAgent = runCopilotAgentFiles.get(runId);
        if (stagedCopilotAgent) {
            try { unlinkSync(stagedCopilotAgent); } catch { /* already gone */ }
            runCopilotAgentFiles.delete(runId);
        }
        // Plan #7 — cleanup the per-run artefact tmpdir for runs that
        // didn't have a worktree (worktree-backed runs leave artefacts
        // inside the worktree; the worktree's own cleanup removes
        // them). Best-effort.
        if (artefactTmpRoot) {
            try {
                rmSync(artefactTmpRoot, { recursive: true, force: true });
            } catch {
                /* tmpdir gets reaped eventually */
            }
        }

        if (reason === 'result_timeout') {
            // Deep-fallback path: CLI emitted its result line, never
            // exited, and the OS-level `exit` event also never fired
            // within the grace window. Walk + kill the process tree so
            // any leftover subshells / MCP servers don't accumulate
            // across runs. Best-effort — even if the kill fails, we
            // still proceed with finalize because the CLI's
            // authoritative result envelope is already in `output`.
            emit(
                `[runner] CLI result line seen but process did not exit within ${CLI_RESULT_EXIT_GRACE_MS}ms — killing tree to unblock finalize`,
            );
            await killProcessTree(child.pid ?? null);
        }

        if (code === 0) {
            await completeRun(runId, agent.id, issueType, issueId, output);
        } else {
            await errorRun(
                runId,
                agent.id,
                issueType,
                issueId,
                `CLI exited with code ${code ?? 'unknown'}\n\n${output}`,
            );
        }
    }

    // `stdio: ['pipe', 'pipe', 'pipe']` above guarantees both streams
    // are non-null; the type narrowing requires explicit assertion.
    child.stdout!.on('data', (chunk: Buffer) => {
        stdoutBuf += chunk.toString();
        let idx: number;
        // Stream-json events can split across chunk boundaries — only consume
        // up to the last newline; keep the partial tail for the next chunk.
        while ((idx = stdoutBuf.indexOf('\n')) !== -1) {
            const line = stdoutBuf.slice(0, idx).replace(/\r$/, '');
            stdoutBuf = stdoutBuf.slice(idx + 1);
            if (!line.trim()) continue;
            emit(line);
            // 2026-06-02 — Deep-fallback arming. The Claude / Copilot
            // CLI emits exactly one `{"type":"result"}` line as its
            // authoritative completion signal. The primary finalize
            // trigger is `child.on('exit')` (immune to zombie
            // grandchildren holding stdio); this grace timer only fires
            // if `exit` also fails to fire within the window — e.g. a
            // CLI bug that hangs the process itself. When it fires it
            // taskkills the descendant tree and routes through the same
            // finalize path. Only arms once per run.
            if (graceTimer === null && !finalizeStarted) {
                const result = detectCliResultLine(line);
                if (result) {
                    const synthCode = result.subtype === 'success' ? 0 : 1;
                    emit(
                        `[runner] CLI emitted result line (subtype=${result.subtype}); arming ${CLI_RESULT_EXIT_GRACE_MS}ms exit grace timer`,
                    );
                    graceTimer = setTimeout(() => {
                        void finalizeAfterCli(synthCode, 'result_timeout').catch((err) => {
                            console.error(
                                `[agent-runner] forced finalize crashed for ${runId}: ${(err as Error).message}`,
                            );
                        });
                    }, CLI_RESULT_EXIT_GRACE_MS);
                }
            }
        }
    });

    child.stderr!.on('data', (chunk: Buffer) => {
        const text = chunk.toString();
        for (const line of text.split(/\r?\n/)) {
            if (line.trim()) {
                // Persist stderr to output_text too — PowerShell/spawn errors,
                // MCP warnings, and CLI startup failures used to broadcast over
                // SSE but never landed in the run record, leaving completed
                // error runs with empty logs. Prefixed so the frontend parser
                // (which tries JSON.parse on each line) renders these as plain
                // text instead of attempting JSON parse on a shell error.
                emit(`[stderr] ${line}`);
            }
        }
    });

    // Primary finalization trigger: `exit` fires when the OS process
    // dies, regardless of whether descendants (Bash, MCP server, etc.)
    // still hold the inherited stdio pipes. The older `close` event
    // would have stalled here until those descendants released the
    // pipes — exactly the failure mode that stranded MON-2 on
    // 2026-06-01. The result-line grace timer above is the deep
    // fallback if `exit` itself somehow doesn't fire.
    child.on('exit', (code) => {
        runChildren.delete(runId);
        void finalizeAfterCli(code, 'exit').catch((err) => {
            console.error(
                `[agent-runner] exit-driven finalize crashed for ${runId}: ${(err as Error).message}`,
            );
        });
    });

    child.on('error', (err) => {
        runChildren.delete(runId);
        clearInterval(flushInterval);
        runOutputRegistry.delete(runId);
        // Same reasoning as the exit-handler above — migration 025 turned
        // gitConfigPath into a file inside a temp dir, so recursive
        // cleanup is required.
        cleanupGitDirs();
        const stagedCopilotAgentOnError = runCopilotAgentFiles.get(runId);
        if (stagedCopilotAgentOnError) {
            try { unlinkSync(stagedCopilotAgentOnError); } catch { /* already gone */ }
            runCopilotAgentFiles.delete(runId);
        }
        if (artefactTmpRoot) {
            try {
                rmSync(artefactTmpRoot, { recursive: true, force: true });
            } catch {
                /* best-effort */
            }
        }
        // W4 — child 'error' fires on ENOENT (CLI binary not on PATH) and
        // other spawn-level failures. classifyRunError reads err.code to
        // attach the typed kind + details.binary so the UI can show the
        // "<bin> CLI isn't on your PATH" alert.
        const classification = classifyRunError(err as NodeJS.ErrnoException, bin);
        void errorRun(runId, agent.id, issueType, issueId, output ? `${err.message}\n\n${output}` : err.message, classification);
    });

    try {
        if (stdin !== null) child.stdin?.write(stdin);
        child.stdin?.end();
    } catch (err) {
        void errorRun(
            runId,
            agent.id,
            issueType,
            issueId,
            `failed to write/close child stdin: ${(err as Error).message}`,
        );
    }
}

export interface SpawnAgentRunOptions {
    agentId: string;
    issueType?: IssueType | null;
    issueId?: string | null;
    /**
     * Project-level runs (no item): the project whose guardrails and
     * credential the run uses.
     */
    projectId?: string | null;
    /**
     * When set, the caller has already INSERTed the `agent_runs` row
     * (status='queued', prompt=null) and is responsible for surfacing
     * the unique-index race as 409. `spawnAgentRun` reuses this runId
     * and UPDATEs the prompt_snapshot once it's built.
     */
    existingRunId?: string;
    /**
     * Migration 003 — an agent test's checkout. The run works in it instead
     * of an empty temp folder; the caller owns it and deletes it, so the
     * runner never does. Ignored for a workflow step, which has its own.
     */
    workingDir?: string | null;
    /**
     * ADR 0014 — the workflow step this run executes. The engine owns the
     * worktree (provisioned once per workflow run), item status and routing;
     * the runner only stages, spawns and reports back.
     */
    workflowRun?: {
        id: string;
        nodeId: string;
        worktreePath: string | null;
        branch: string | null;
        /** Project setup already ran for this workflow run. */
        skipSetup: boolean;
        /**
         * The errored step this one automatically retries — written to
         * `parent_run_id`, which is how the engine knows the retry was spent.
         */
        retryOf?: string;
    } | null;
    /** Who started an ad-hoc run; workflow steps inherit the run's `started_by_user_id`. */
    triggeredByUserId?: string | null;
    /** This runner executes the run (`agent.run`), not this process — a workflow step's pinned runner, or the caller's for Run-now / an agent test (P4). */
    runnerId?: string | null;
}

export async function spawnAgentRun(
    opts: SpawnAgentRunOptions,
): Promise<string> {
    const {
        agentId,
        issueType = null,
        issueId = null,
        projectId = null,
        existingRunId,
        workflowRun = null,
        workingDir = null,
    } = opts;
    const agent = await getAgent(agentId);
    const triggeredByUserId =
        opts.triggeredByUserId ??
        (workflowRun
            ? ((
                  await db
                      .selectFrom('workflow_runs')
                      .select('started_by_user_id')
                      .where('id', '=', workflowRun.id)
                      .executeTakeFirst()
              )?.started_by_user_id ?? null)
            : null);
    if (!agent) throw new Error(`Agent ${agentId} not found`);

    if (opts.runnerId) {
        let runnerProjectId: string | null = projectId;
        if (!runnerProjectId && issueId) {
            runnerProjectId = (await db.selectFrom('items').select('project_id').where('id', '=', issueId).executeTakeFirst())?.project_id ?? null;
        }
        const { spawnAgentRunOnRunner } = await import('./agent-runner-remote.js');
        return spawnAgentRunOnRunner({
            agent,
            runnerId: opts.runnerId,
            issueType,
            issueId,
            projectId,
            effectiveProjectId: runnerProjectId,
            triggeredByUserId,
            workflowRun: workflowRun
                ? {
                      id: workflowRun.id,
                      nodeId: workflowRun.nodeId,
                      branch: workflowRun.branch,
                      skipSetup: workflowRun.skipSetup,
                      ...(workflowRun.retryOf ? { retryOf: workflowRun.retryOf } : {}),
                  }
                : null,
            existingRunId,
            cwd: workingDir,
        });
    }

    const runId = existingRunId ?? randomUUID();

    // The project supplies guardrails (constitution) and git credentials:
    // explicit for project-level runs, via the item otherwise.
    // ADR 0018 — agents get one GH_TOKEN: the credential of the first repo the
    // run works on (a Task's first repo, or the project's first repo for a
    // project-scope run), and only when that credential is GitHub's (a
    // multi-repo run takes its first GitHub repo's). Pushes and PRs still use
    // each repo's own credential, because the engine performs them.
    let effectiveProjectId: string | null = projectId;
    let projectCredentialId: string | null = null;
    let projectGitUrl: string | undefined;
    let projectRepoName: string | undefined;
    let repoIdsForRun: string[] = [];
    if (projectId) {
        const proj = await db
            .selectFrom('projects')
            .select(['id'])
            .where('id', '=', projectId)
            .executeTakeFirst();
        if (!proj) throw new Error(`Project ${projectId} not found`);
    } else if (issueId) {
        const itemRow = await db
            .selectFrom('items')
            .select(['project_id', 'repo_ids'])
            .where('id', '=', issueId)
            .executeTakeFirst();
        effectiveProjectId = itemRow?.project_id ?? null;
        repoIdsForRun = itemRow?.repo_ids ?? [];
    }
    if (effectiveProjectId) {
        const [firstRepo] = await projectReposService.forTask({
            project_id: effectiveProjectId,
            repo_ids: repoIdsForRun,
        });
        projectCredentialId = firstRepo?.credential_id ?? null;
        projectGitUrl = firstRepo?.git_url;
        projectRepoName = firstRepo?.name;
    }

    // Only a workflow run provisions a worktree (once, shared by every step).
    // An agent test brings its own checkout (`workingDir`). Any other run
    // executes in a throwaway dir with the same `.atlas/*` scaffolding,
    // removed on finalize via `artefactTmpRoot`.
    const worktreePath = workflowRun?.worktreePath ?? null;
    const worktreeBranch = worktreePath ? (workflowRun?.branch ?? null) : null;
    let cwd: string;
    let artefactTmpRoot: string | null = null;
    if (worktreePath) {
        cwd = worktreePath;
    } else if (workingDir) {
        cwd = workingDir;
    } else {
        artefactTmpRoot = mkdtempSync(join(tmpdir(), `atlas-run-${runId}-`));
        cwd = artefactTmpRoot;
    }

    // Shared with terminal sessions: constitution, templates, slash-command
    // bodies, the item snapshot, and — agent runs only — the outcome contract
    // + self-memory the CLI actually reads (the built prompt below is an
    // audit snapshot; the CLI never sees it).
    const stageResult = await stageCliWorktree({
        worktreePath: cwd,
        projectId: effectiveProjectId,
        ...(issueType && issueId ? { item: { type: issueType, id: issueId } } : {}),
        ...(API_DIALECTS[CLI_DIALECT[agent.cli]].stagesHomeAgentFile ? { activeRunCopilotAgent: { runId, agentId } } : {}),
        includeOutcome: { agentId },
    });
    const constitutionMd = stageResult.constitutionMarkdown;
    const copilotUserAgentPath: string | null = stageResult.copilotUserAgentPath ?? null;

    // ADR 0017 — a multi-repo Task's cwd is a workspace holding one checkout
    // per repo. Each repo gets its own `.atlas/` (checklist scripts expect a
    // repo at their cwd), and current-task.md tells agents how to work them.
    const checkouts =
        worktreePath && effectiveProjectId
            ? await runRepos({
                  project_id: effectiveProjectId,
                  item_id: issueId ?? null,
                  branch: worktreeBranch,
                  worktree_path: worktreePath,
              })
            : null;
    const multiRepo = checkouts?.workspace ? checkouts.repos : null;
    if (multiRepo) {
        for (const { path } of multiRepo) {
            await stageCliWorktree({
                worktreePath: path,
                projectId: effectiveProjectId,
                ...(issueType && issueId ? { item: { type: issueType, id: issueId } } : {}),
            });
        }
        mkdirSync(join(cwd, '.atlas'), { recursive: true });
        appendFileSync(join(cwd, '.atlas', 'current-task.md'), repositoriesMarkdown(multiRepo, worktreeBranch));
    }

    // Per-run git auth (http.extraheader + bot identity) so `git commit`
    // inside the CLI is attributed to the App, not the developer's
    // ~/.gitconfig. buildGitAuth is the ONLY correct way to build this file.
    let gitConfigPath: string | null = null;
    let gitConfigDirs: string[] = [];
    let ghToken: string | null = null;
    let humanName: string | null = null;
    let humanEmail: string | null = null;
    // A multi-repo Task gets ONE identity per repo, not one for the whole run.
    // Previously every checkout inherited the FIRST repo's credential, so a
    // commit in repo #2 was authored by repo #1's bot and carried repo #1's
    // Owner trailer — while Atlas's own `commitPending` used each repo's own
    // credential (workflow-engine.ts:336,797,1020). That disagreement is what
    // made attribution look broken for agent commits only.
    if (effectiveProjectId && multiRepo && multiRepo.length > 1) {
        try {
            const auth = await buildMultiRepoGitAuth(
                multiRepo.map(({ repo }) => ({ gitPath: repo.git_path, credentialId: repo.credential_id, gitUrl: repo.git_url })),
            );
            if (auth) {
                gitConfigPath = auth.configPath;
                gitConfigDirs = auth.configDirs;
                ghToken = auth.ghToken;
                humanName = auth.humanName;
                humanEmail = auth.humanEmail;
            }
        } catch (err) {
            broadcastSSE({
                type: 'agent_output',
                output:
                    err instanceof CredentialMismatchError
                        ? `[agent-runner] warning: ${err.message} Re-pick that repo's credential on the project's Repos tab; this run has no git auth.`
                        : `[agent-runner] warning: could not prepare per-repo git auth: ${(err as Error).message}`,
            }, projectScope(effectiveProjectId));
        }
    } else if (effectiveProjectId && projectCredentialId) {
        try {
            const auth = await buildGitAuth(projectCredentialId, projectGitUrl);
            if (auth) {
                gitConfigPath = auth.configPath;
                gitConfigDirs = [auth.configDir];
                ghToken = auth.ghToken;
                humanName = auth.humanName;
                humanEmail = auth.humanEmail;
            }
        } catch (err) {
            // Best-effort — without auth the agent's commits fall back to
            // the local identity and the End push reports the failure.
            broadcastSSE({
                type: 'agent_output',
                output:
                    err instanceof CredentialMismatchError
                        ? `[agent-runner] warning: repo ${projectRepoName ?? '(first repo)'}: ${err.message} Re-pick its credential on the project's Repos tab; this run has no git auth.`
                        : `[agent-runner] warning: could not prepare git auth: ${(err as Error).message}`,
            }, projectScope(effectiveProjectId));
        }
    }

    const workBody = await buildPrompt({
        agent,
        issueType,
        issueId,
        projectId,
        constitutionMd,
        omitConstitution: true,
        humanName,
        humanEmail,
    });
    // Mirrors the slash-command body (commands-assembler prepends the same
    // preamble) so `prompt_snapshot` reflects what the agent was told.
    const preamble = `${assemblePreamble(agentId)}\n\n`;
    const workMd =
        worktreeBranch !== null
            ? `${preamble}${buildWorktreePreamble({
                  branch: worktreeBranch,
                  path: cwd,
                  freshlyCreated: false,
              })}\n${workBody}`
            : `${preamble}${workBody}`;
    // constitution, `---`, then the work body — matches buildPrompt's
    // `sections.join('\n\n---\n\n')` so audit tooling sees one shape.
    const fullPrompt = constitutionMd.trim()
        ? `${constitutionMd.trim()}\n\n---\n\n${workMd}`
        : workMd;
    const now = new Date().toISOString();

    // ADR 0014 — the config this run actually spawned with. Agents are
    // editable, so reading agents.* later would misattribute cost and
    // outcomes when comparing models across runs.
    const runConfig = {
        cli: agent.cli,
        model: agent.model,
        effort: agent.effort,
        prompt_version: agent.prompt_version,
        workflow_run_id: workflowRun?.id ?? null,
        node_id: workflowRun?.nodeId ?? null,
    };
    // Two write paths:
    //   - `existingRunId` (HTTP /api/run): caller INSERTed the row with
    //     prompt=null; UPDATE it now.
    //   - otherwise INSERT here and catch the unique-index race ourselves.
    if (existingRunId) {
        await db
            .updateTable('agent_runs')
            .set({ prompt_snapshot: fullPrompt, ...runConfig })
            .where('id', '=', runId)
            .execute();
    } else {
        try {
            await db
                .insertInto('agent_runs')
                .values({
                    id: runId,
                    agent_id: agentId,
                    item_id: issueId,
                    project_id: projectId,
                    status: 'queued',
                    prompt_snapshot: fullPrompt,
                    started_at: now,
                    parent_run_id: workflowRun?.retryOf ?? null,
                    triggered_by_user_id: triggeredByUserId,
                    replica_id: replicaId(),
                    ...runConfig,
                })
                .execute();
        } catch (err) {
            // The partial unique index `agent_runs_one_live_per_item`
            // (migration 003) rejects a second live row for the same item.
            const code = (err as { code?: string }).code;
            if (code === '23505' && issueId) {
                throw new LiveRunOnItemError(issueId);
            }
            throw err;
        }
    }

    broadcastSSE({
        type: 'run_queued',
        agentId,
        runId,
        ...(issueType ? { issueType } : {}),
        ...(issueId ? { issueId } : {}),
    }, projectScope(effectiveProjectId));
    broadcastSSE({
        type: 'agent_status',
        agentId,
        runId,
        ...(issueType ? { issueType } : {}),
        ...(issueId ? { issueId } : {}),
        status: 'queued',
    }, projectScope(effectiveProjectId));

    setTimeout(() => {
        void (async () => {
            // Promote only a run that is STILL queued. In 200 ms the row may
            // have left the live set (cancelled, swept, item deleted) and a
            // replacement may hold the item's slot; an unconditional flip
            // tripped `agent_runs_one_live_per_item`.
            const promoted = await db
                .updateTable('agent_runs')
                .set({ status: 'in_progress', replica_id: replicaId() })
                .where('id', '=', runId)
                .where('status', '=', 'queued')
                .executeTakeFirst();
            /* v8 ignore next */
            if (Number(promoted.numUpdatedRows ?? 0) === 0) return;
            broadcastSSE({
                type: 'agent_status',
                agentId,
                runId,
                ...(issueType ? { issueType } : {}),
                ...(issueId ? { issueId } : {}),
                status: 'in_progress',
            }, projectScope(effectiveProjectId));

            const aiEnabled = process.env['ATLAS_AI_ENABLED'] === 'true';
            if (aiEnabled) {
                // Per-project setup script, once per workflow run: every
                // later step shares the already-set-up worktree. On failure
                // the run is `setup_failed`, the CLI never spawns, and the
                // engine parks the workflow run with the Owner.
                if (effectiveProjectId && worktreePath && !workflowRun?.skipSetup) {
                    // One setup per repo, in order; the first failure stops the
                    // run. ADR 0018 — a single-repo run has a repo too.
                    let setupResult: Awaited<ReturnType<typeof runProjectSetup>> = { ok: true };
                    for (const target of checkouts?.repos ?? []) {
                        setupResult = await runProjectSetup({
                            projectId: effectiveProjectId,
                            repoId: target.repo.id,
                            worktreePath: target.path,
                            runId,
                        });
                        if (!setupResult.ok) break;
                    }
                    if (!setupResult.ok) {
                        const settled = await settleRun(runId, 'setup_failed', new Date().toISOString(), { setup_output_text: setupResult.output });
                        if (!settled) return;
                        if (settled === 'setup_failed') {
                            broadcastSSE({
                                type: 'run_setup_failed',
                                agentId,
                                runId,
                                ...(issueType ? { issueType } : {}),
                                ...(issueId ? { issueId } : {}),
                                setupFailedKind: setupResult.kind,
                                ...(setupResult.exitCode !== undefined
                                    ? { exitCode: setupResult.exitCode }
                                    : {}),
                            }, projectScope(effectiveProjectId));
                        }
                        await notifyStep(runId);
                        return;
                    }
                }
                spawnCli({
                    agent,
                    runId,
                    redact: await secretValues(effectiveProjectId),
                    runToken: mintRunToken(
                        { run_id: runId, agent_id: agentId, user_id: triggeredByUserId, project_id: effectiveProjectId },
                        RUN_TOKEN_TTL_MS,
                    ),
                    issueType,
                    issueId,
                    prompt: fullPrompt,
                    cwd,
                    gitConfigPath,
                    gitConfigDirs,
                    ghToken,
                    artefactTmpRoot,
                    copilotUserAgentPath,
                });
            } else {
                simulateRun(runId, agentId, issueType, issueId, fullPrompt);
            }
        })().catch((err: unknown) => {
            // Anything thrown between promotion and spawn would otherwise be
            // an unhandled rejection with the run stuck at in_progress.
            void errorRun(
                runId,
                agentId,
                issueType,
                issueId,
                err instanceof Error ? err.message : String(err),
            ).catch(() => {
                /* last resort: the original error is already on the log */
            });
        });
    }, 200);

    return runId;
}

// Task 12 — persist a parsed `atlas-outcome` block into the unified
// `outcome_*` columns. NULL outcome leaves all four columns at NULL
// (the row's default), which the runner treats as "agent did not
// signal" and the UI surfaces as such.
function runOutcomeColumns(outcome: IRunOutcome | null) {
    if (outcome === null) return {};
    return {
        outcome_kind: outcome.kind,
        ...(outcome.summary !== undefined ? { outcome_summary: outcome.summary } : {}),
        ...(outcome.reason !== undefined ? { outcome_reason: outcome.reason } : {}),
        ...(outcome.checklist !== undefined ? { outcome_checklist: JSON.stringify(outcome.checklist) } : {}),
    };
}

