import { randomUUID } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import type { IAgent, IAgentRunPayload, IAgentRunResult, IssueType } from '@atlas/shared';
import { db } from '../db/kysely-client.js';
import { broadcastSSE } from '../routes/events.js';
import { projectScope, runScope } from './sse-streams.js';
import { stageCliWorktree } from './worktree-stage.js';
import { repositoriesMarkdown } from './run-repos.js';
import { buildPrompt } from './prompt-builder.js';
import { assemblePreamble } from './preamble-assembler.js';
import { buildWorktreePreamble } from './worktree-orchestrator.js';
import { agentIdToSlug } from './commands-assembler.js';
import { normalizeModelForCli } from './cli-model-naming.js';
import { mintRunToken, RUN_TOKEN_TTL_MS } from './run-token.js';
import { setupScriptFor } from './project-setup-runner.js';
import { callRunner, runnerInfo } from './runner-rpc.js';
import { checkoutRef, isRunnerGone, secretValues } from './runner-exec.js';
import { completeRun, errorRun, runOutputRegistry } from './agent-runner.js';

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
    workflowRun: { id: string; nodeId: string; branch: string | null; skipSetup: boolean; retryOf?: string };
}

/**
 * Spec §7.4 `agent.run`: an agent step of a runner-pinned workflow run. The
 * server builds everything the step reads (constitution, templates, slash
 * commands, current task, outcome contract) into a temp folder and ships it
 * as a file bundle; the runner writes it into its checkout, runs the setup
 * scripts and the CLI, and streams the output back. Cost, outcome and trace
 * are parsed here by `completeRun`, exactly as for an in-process run.
 */
export async function spawnAgentRunOnRunner(input: IRemoteRunInput): Promise<string> {
    const { agent, runnerId, issueType, issueId, effectiveProjectId, workflowRun } = input;
    const runId = randomUUID();
    const wr = await db.selectFrom('workflow_runs').select(['id', 'runner_id', 'project_id', 'item_id', 'branch']).where('id', '=', workflowRun.id).executeTakeFirstOrThrow();
    const { ref, repos } = await checkoutRef(wr);
    const checkout = wr.branch && ref.repos.length > 0 ? ref : null;

    const stageDir = mkdtempSync(join(tmpdir(), `atlas-stage-${runId.slice(0, 8)}-`));
    let bundle: Record<string, string>;
    const homeFiles: Record<string, string> = {};
    let constitutionMd: string;
    try {
        const staged = await stageCliWorktree({
            worktreePath: stageDir,
            projectId: effectiveProjectId,
            ...(issueType && issueId ? { item: { type: issueType, id: issueId } } : {}),
            ...(agent.cli === 'copilot' ? { activeRunCopilotAgent: { runId, agentId: agent.id } } : {}),
            includeOutcome: { agentId: agent.id },
        });
        constitutionMd = staged.constitutionMarkdown;
        if (staged.copilotUserAgentPath) {
            // Staged into the server's home by the shared stager; it belongs in the runner user's home.
            homeFiles[relative(homedir(), staged.copilotUserAgentPath).split('\\').join('/')] = readFileSync(staged.copilotUserAgentPath, 'utf8');
            rmSync(staged.copilotUserAgentPath, { force: true });
        }
        if (checkout && repos.length > 1) {
            for (const repo of repos) {
                await stageCliWorktree({
                    worktreePath: join(stageDir, repo.name),
                    projectId: effectiveProjectId,
                    ...(issueType && issueId ? { item: { type: issueType, id: issueId } } : {}),
                });
            }
            const md = repositoriesMarkdown(repos.map((repo) => ({ repo, path: join(stageDir, repo.name) })), wr.branch);
            const { appendFileSync } = await import('node:fs');
            appendFileSync(join(stageDir, '.atlas', 'current-task.md'), md);
        }
        bundle = readTree(stageDir);
    } finally {
        rmSync(stageDir, { recursive: true, force: true });
    }

    const workBody = await buildPrompt({ agent, issueType, issueId, projectId: input.projectId, constitutionMd, omitConstitution: true });
    const preamble = `${assemblePreamble(agent.id)}\n\n`;
    const workMd = wr.branch
        ? `${preamble}${buildWorktreePreamble({ branch: wr.branch, path: '(the runner checkout)', freshlyCreated: false })}\n${workBody}`
        : `${preamble}${workBody}`;
    const fullPrompt = constitutionMd.trim() ? `${constitutionMd.trim()}\n\n---\n\n${workMd}` : workMd;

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
            parent_run_id: workflowRun.retryOf ?? null,
            triggered_by_user_id: input.triggeredByUserId,
            runner_id: runnerId,
            cli: agent.cli,
            model: agent.model,
            effort: agent.effort,
            prompt_version: agent.prompt_version,
            workflow_run_id: workflowRun.id,
            node_id: workflowRun.nodeId,
        })
        .execute();
    const item = { ...(issueType ? { issueType } : {}), ...(issueId ? { issueId } : {}) };
    broadcastSSE({ type: 'run_queued', agentId: agent.id, runId, ...item }, projectScope(effectiveProjectId));
    broadcastSSE({ type: 'agent_status', agentId: agent.id, runId, ...item, status: 'queued' }, projectScope(effectiveProjectId));

    setTimeout(() => {
        void execute().catch((err: unknown) =>
            errorRun(runId, agent.id, issueType, issueId, `${isRunnerGone(err) ? `${RUNNER_LOST_MARKER} ` : ''}${(err as Error).message}`),
        );
    }, 200);
    return runId;

    async function execute(): Promise<void> {
        const promoted = await db.updateTable('agent_runs').set({ status: 'in_progress' }).where('id', '=', runId).where('status', '=', 'queued').executeTakeFirst();
        if (Number(promoted.numUpdatedRows ?? 0) === 0) return;
        broadcastSSE({ type: 'agent_status', agentId: agent.id, runId, ...item, status: 'in_progress' }, projectScope(effectiveProjectId));

        const windows = runnerInfo(runnerId)?.os === 'win32';
        const setup: IAgentRunPayload['setup'] = [];
        if (checkout && effectiveProjectId && !workflowRun.skipSetup) {
            for (const repo of repos) {
                const s = await setupScriptFor(effectiveProjectId, repo.id, windows);
                if (!s.ok) return failSetup({ kind: s.kind, output: s.output });
                if (s.script) setup.push({ repo_id: repo.id, script: s.script });
            }
        }
        const checklist = await db.selectFrom('agent_checklists').select('id').where('agent_id', '=', agent.id).execute();
        const payload: IAgentRunPayload = {
            run_id: runId,
            agent: { id: agent.id, slug: agentIdToSlug(agent.id), cli: agent.cli, model: normalizeModelForCli(agent.model, agent.cli), effort: agent.effort ?? null },
            item_attached: issueId !== null,
            checkout,
            bundle,
            home_files: homeFiles,
            setup,
            redact: await secretValues(effectiveProjectId),
            run_token: mintRunToken({ run_id: runId, agent_id: agent.id, user_id: input.triggeredByUserId, project_id: effectiveProjectId }, RUN_TOKEN_TTL_MS),
            checklist_ids: checklist.map((c) => Number(c.id)),
        };

        let output = '';
        runOutputRegistry.set(runId, '');
        const scope = runScope(runId);
        const flush = setInterval(() => {
            void db.updateTable('agent_runs').set({ output_text: output }).where('id', '=', runId).execute().catch(() => undefined);
        }, 10_000);
        try {
            const result = await callRunner<IAgentRunResult>(runnerId, 'agent.run', payload, {
                workflowRunId: workflowRun.id,
                agentRunId: runId,
                onEvent: (_stream, lines) => {
                    for (const line of lines) {
                        output += `${line}\n`;
                        broadcastSSE({ type: 'agent_output', agentId: agent.id, runId, output: line }, scope);
                    }
                    runOutputRegistry.set(runId, output);
                },
            });
            if ('setup_failed' in result) return await failSetup(result.setup_failed);
            if (result.exit === 0) await completeRun(runId, agent.id, issueType, issueId, result.output);
            else await errorRun(runId, agent.id, issueType, issueId, `CLI exited with code ${result.exit ?? 'unknown'}\n\n${result.output}`);
        } finally {
            clearInterval(flush);
            runOutputRegistry.delete(runId);
        }
    }

    async function failSetup(failed: { kind: string; output: string; exit_code?: number }): Promise<void> {
        const current = await db.selectFrom('agent_runs').select('status').where('id', '=', runId).executeTakeFirst();
        if (current?.status !== 'cancelled') {
            await db
                .updateTable('agent_runs')
                .set({ status: 'setup_failed', setup_output_text: failed.output, completed_at: new Date().toISOString() })
                .where('id', '=', runId)
                .execute();
            broadcastSSE(
                {
                    type: 'run_setup_failed',
                    agentId: agent.id,
                    runId,
                    ...item,
                    setupFailedKind: failed.kind as 'unknown_secret' | 'nonzero' | 'timeout' | 'spawn_failed',
                    ...(failed.exit_code !== undefined ? { exitCode: failed.exit_code } : {}),
                },
                projectScope(effectiveProjectId),
            );
        }
        const { onStepFinished } = await import('./workflow-engine.js');
        await onStepFinished(runId);
    }
}
