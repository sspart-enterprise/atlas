// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { randomUUID } from 'node:crypto';
import { appendFileSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';
import { CLI_DIALECT, type IAgent, type IAgentRunPayload, type IAgentRunResult, type IssueType } from '@atlas/shared';
import { db } from '../db/kysely-client.js';
import { replicaId } from './replica.js';
import { broadcastSSE } from '../routes/events.js';
import { runScope, runStartScope } from './sse-streams.js';
import { stageCliWorktree } from './worktree-stage.js';
import { repositoriesMarkdown, testCommandMarkdown } from './run-repos.js';
import { buildPrompt } from './prompt-builder.js';
import { assemblePreamble } from './preamble-assembler.js';
import { buildWorktreePreamble } from './worktree-orchestrator.js';
import { agentIdToSlug } from './commands-assembler.js';
import { normalizeModelForCli } from './cli-model-naming.js';
import { mintRunToken, RUN_TOKEN_TTL_MS } from './run-token.js';
import { redactSecretValues, setupScriptFor } from './project-setup-runner.js';
import { callRunner, runnerInfo } from './runner-rpc.js';
import { checkoutRef, isRunnerGone, jobSecretValues, secretValues } from './runner-exec.js';
import { completeRun, errorRun, runOutputRegistry, settleRun, WRITABLE_RUN_STATUSES } from './agent-runner.js';
import { API_DIALECTS } from './cli-dialects.js';
import { loadRunVars } from './workflow-vars.js';

/** Tags a step that failed because its runner vanished; the engine parks such a run `runner_offline`. */
export const RUNNER_LOST_MARKER = '[runner-lost]';

function readTree(root: string): Record<string, string> {
    const out: Record<string, string> = {};
    const walk = (dir: string) => {
        for (const name of readdirSync(dir)) {
            const full = join(dir, name);
            if (statSync(full).isDirectory()) walk(full);
            else out[relative(root, full).split('\\').join('/')] = readFileSync(full, 'utf8');
        }
    };
    walk(root);
    return out;
}

export interface IRemoteRunInput {
    agent: IAgent;
    runnerId: string;
    issueType: IssueType | null;
    issueId: string | null;
    projectId: string | null;
    effectiveProjectId: string | null;
    triggeredByUserId: string | null;
    /** A workflow step; null for an ad-hoc Run-now or an agent test. */
    workflowRun: { id: string; nodeId: string; branch: string | null; skipSetup: boolean; retryOf?: string } | null;
    /** `POST /api/run` inserted the row already (status queued, no prompt). */
    existingRunId?: string | undefined;
    /** A folder on the runner to work in (an agent test's checkout there). */
    cwd?: string | null | undefined;
}

export interface IStagedBundle {
    bundle: Record<string, string>;
    homeFiles: Record<string, string>;
    constitutionMd: string;
    /** `.atlas/current-task.md` was written (an item, a user prompt or run variables). */
    currentTask: boolean;
}

/**
 * Run the shared stager into a temp folder and ship what it wrote as a file
 * bundle (P3 ruling: the server stages, the runner writes). `extra` adds to
 * the folder before it is read.
 */
export async function stageBundle(
    opts: Omit<Parameters<typeof stageCliWorktree>[0], 'worktreePath'>,
    extra?: (stageDir: string) => Promise<void>,
): Promise<IStagedBundle> {
    const stageDir = mkdtempSync(join(tmpdir(), 'atlas-stage-'));
    try {
        const staged = await stageCliWorktree({ ...opts, worktreePath: stageDir });
        const homeFiles: Record<string, string> = {};
        if (staged.copilotUserAgentPath) {
            // Staged into the server's home by the shared stager; it belongs in the runner user's home.
            homeFiles[relative(homedir(), staged.copilotUserAgentPath).split(sep).join('/')] = readFileSync(staged.copilotUserAgentPath, 'utf8');
            rmSync(staged.copilotUserAgentPath, { force: true });
        }
        if (extra) await extra(stageDir);
        return { bundle: readTree(stageDir), homeFiles, constitutionMd: staged.constitutionMarkdown, currentTask: !!staged.currentTaskPath };
    } finally {
        rmSync(stageDir, { recursive: true, force: true });
    }
}

/**
 * `agent.run`: an agent step of a runner-pinned workflow run. The
 * server builds everything the step reads (constitution, templates, slash
 * commands, current task, outcome contract) into a temp folder and ships it
 * as a file bundle; the runner writes it into its checkout, runs the setup
 * scripts and the CLI, and streams the output back. Cost, outcome and trace
 * are parsed here by `completeRun`, exactly as for an in-process run.
 */
export async function spawnAgentRunOnRunner(input: IRemoteRunInput): Promise<string> {
    const { agent, runnerId, issueType, issueId, effectiveProjectId, workflowRun } = input;
    const runId = input.existingRunId ?? randomUUID();
    const wr = workflowRun
        ? await db.selectFrom('workflow_runs').select(['id', 'runner_id', 'project_id', 'item_id', 'branch']).where('id', '=', workflowRun.id).executeTakeFirstOrThrow()
        : null;
    const { ref, repos } = wr ? await checkoutRef(wr) : { ref: null, repos: [] };
    const checkout = wr?.branch && ref && ref.repos.length > 0 ? ref : null;

    const { bundle, homeFiles, constitutionMd } = await stageBundle(
        {
            projectId: effectiveProjectId,
            ...(issueType && issueId ? { item: { type: issueType, id: issueId } } : {}),
            ...(API_DIALECTS[CLI_DIALECT[agent.cli]].stagesHomeAgentFile ? { activeRunCopilotAgent: { runId, agentId: agent.id } } : {}),
            includeOutcome: { agentId: agent.id },
            ...(workflowRun ? { runVars: await loadRunVars(workflowRun.id) } : {}),
        },
        async (stageDir) => {
            if (!checkout) return;
            if (repos.length === 1) {
                const md = testCommandMarkdown(repos[0]!); // reason: length checked
                const taskFile = join(stageDir, '.atlas', 'current-task.md');
                if (md && existsSync(taskFile)) appendFileSync(taskFile, md);
                return;
            }
            for (const repo of repos) {
                await stageCliWorktree({
                    worktreePath: join(stageDir, repo.name),
                    projectId: effectiveProjectId,
                    ...(issueType && issueId ? { item: { type: issueType, id: issueId } } : {}),
                });
            }
            const md = repositoriesMarkdown(repos.map((repo) => ({ repo, path: join(stageDir, repo.name) })), wr?.branch ?? null);
            appendFileSync(join(stageDir, '.atlas', 'current-task.md'), md);
        },
    );

    const workBody = await buildPrompt({ agent, issueType, issueId, projectId: input.projectId, constitutionMd, omitConstitution: true });
    const preamble = `${assemblePreamble(agent.id)}\n\n`;
    const workMd = wr?.branch
        ? `${preamble}${buildWorktreePreamble({ branch: wr.branch, path: '(the runner checkout)', freshlyCreated: false })}\n${workBody}`
        : `${preamble}${workBody}`;
    const fullPrompt = constitutionMd.trim() ? `${constitutionMd.trim()}\n\n---\n\n${workMd}` : workMd;

    const runConfig = {
        runner_id: runnerId,
        cli: agent.cli,
        model: agent.model,
        effort: agent.effort,
        prompt_version: agent.prompt_version,
        workflow_run_id: workflowRun?.id ?? null,
        node_id: workflowRun?.nodeId ?? null,
    };
    if (input.existingRunId) {
        await db.updateTable('agent_runs').set({ prompt_snapshot: fullPrompt, ...runConfig }).where('id', '=', runId).execute();
    } else {
        await db
            .insertInto('agent_runs')
            .values({
                id: runId,
                agent_id: agent.id,
                item_id: issueId,
                project_id: input.projectId,
                status: 'queued',
                prompt_snapshot: fullPrompt,
                started_at: new Date().toISOString(),
                parent_run_id: workflowRun?.retryOf ?? null,
                triggered_by_user_id: input.triggeredByUserId,
                replica_id: replicaId(),
                ...runConfig,
            })
            .execute();
    }
    const item = { ...(issueType ? { issueType } : {}), ...(issueId ? { issueId } : {}) };
    // Every live event of this run reaches its owner and project admins, not the whole project.
    const runSse = runStartScope(input.triggeredByUserId, issueId, effectiveProjectId);
    if (!input.existingRunId) broadcastSSE({ type: 'run_queued', agentId: agent.id, runId, ...item }, runSse);
    broadcastSSE({ type: 'agent_status', agentId: agent.id, runId, ...item, status: 'queued' }, runSse);

    let mask: string[] = [];
    setTimeout(() => {
        void execute().catch((err: unknown) =>
            errorRun(runId, agent.id, issueType, issueId, `${isRunnerGone(err) ? `${RUNNER_LOST_MARKER} ` : ''}${redactSecretValues((err as Error).message, mask)}`),
        );
    }, 200);
    return runId;

    async function execute(): Promise<void> {
        const promoted = await db.updateTable('agent_runs').set({ status: 'in_progress', replica_id: replicaId() }).where('id', '=', runId).where('status', '=', 'queued').executeTakeFirst();
        if (promoted.numUpdatedRows === 0n) return;
        broadcastSSE({ type: 'agent_status', agentId: agent.id, runId, ...item, status: 'in_progress' }, runSse);

        // The full set masks what comes back here; the runner is sent only what the scripts substitute (ADR 0036).
        mask = await secretValues(effectiveProjectId);
        const windows = runnerInfo(runnerId)?.os === 'win32';
        const setup: IAgentRunPayload['setup'] = [];
        const redact = new Set<string>();
        if (checkout && effectiveProjectId && workflowRun && !workflowRun.skipSetup) {
            for (const repo of repos) {
                const s = await setupScriptFor(effectiveProjectId, repo.id, windows);
                if (!s.ok) return failSetup({ kind: s.kind, output: s.output });
                if (s.script) setup.push({ repo_id: repo.id, script: s.script });
                for (const v of s.referenced) redact.add(v);
            }
        } else if (checkout && effectiveProjectId && workflowRun) {
            // A retry reuses the checkout the first step's scripts wrote into.
            for (const v of await jobSecretValues(effectiveProjectId, repos.map((r) => r.id), windows)) redact.add(v);
        }
        const checklist = await db.selectFrom('agent_checklists').select('id').where('agent_id', '=', agent.id).execute();
        const payload: IAgentRunPayload = {
            run_id: runId,
            agent: { id: agent.id, slug: agentIdToSlug(agent.id), cli: agent.cli, model: normalizeModelForCli(agent.model, agent.cli), effort: agent.effort },
            item_attached: issueId !== null,
            checkout,
            bundle,
            home_files: homeFiles,
            setup,
            redact: [...redact],
            run_token: mintRunToken({ run_id: runId, agent_id: agent.id, user_id: input.triggeredByUserId, project_id: effectiveProjectId }, RUN_TOKEN_TTL_MS),
            checklist_ids: checklist.map((c) => Number(c.id)),
            cwd: input.cwd ?? null,
        };

        let output = '';
        runOutputRegistry.set(runId, '');
        const scope = runScope(runId);
        // Stored text is masked whole too, so a multi-line secret split across lines is still caught.
        const flush = setInterval(() => {
            void db.updateTable('agent_runs').set({ output_text: redactSecretValues(output, mask) }).where('id', '=', runId).where('status', 'in', WRITABLE_RUN_STATUSES).execute().catch(() => undefined);
        }, 10_000);
        try {
            const result = await callRunner<IAgentRunResult>(runnerId, 'agent.run', payload, {
                workflowRunId: workflowRun?.id ?? null,
                agentRunId: runId,
                onEvent: (_stream, lines) => {
                    for (const raw of lines) {
                        const line = redactSecretValues(raw, mask);
                        output += `${line}\n`;
                        broadcastSSE({ type: 'agent_output', agentId: agent.id, runId, output: line }, scope);
                    }
                    runOutputRegistry.set(runId, output);
                },
            });
            if ('setup_failed' in result) return await failSetup(result.setup_failed);
            const out = redactSecretValues(result.output, mask);
            if (result.exit === 0) await completeRun(runId, agent.id, issueType, issueId, out);
            else await errorRun(runId, agent.id, issueType, issueId, `CLI exited with code ${result.exit ?? 'unknown'}\n\n${out}`);
        } catch (err) {
            // The runner went away mid-run: store what it streamed so `errorRun` keeps it, and prices it.
            await db.updateTable('agent_runs').set({ output_text: redactSecretValues(output, mask) }).where('id', '=', runId).where('status', 'in', WRITABLE_RUN_STATUSES).execute().catch(() => undefined);
            throw err;
        } finally {
            clearInterval(flush);
            runOutputRegistry.delete(runId);
        }
    }

    async function failSetup(failed: { kind: string; output: string; exit_code?: number }): Promise<void> {
        const settled = await settleRun(runId, 'setup_failed', new Date().toISOString(), { setup_output_text: redactSecretValues(failed.output, mask) });
        if (!settled) return;
        if (settled === 'setup_failed') {
            broadcastSSE(
                {
                    type: 'run_setup_failed',
                    agentId: agent.id,
                    runId,
                    ...item,
                    setupFailedKind: failed.kind as 'unknown_secret' | 'nonzero' | 'timeout' | 'spawn_failed',
                    ...(failed.exit_code !== undefined ? { exitCode: failed.exit_code } : {}),
                },
                runSse,
            );
        }
        const { onStepFinished } = await import('./workflow-engine.js');
        await onStepFinished(runId);
    }
}
