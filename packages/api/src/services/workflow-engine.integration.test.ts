// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as ScriptStepLogModule from './script-step-log.js';
import type * as ExternalLinksModule from './external-links.js';
import type * as WorktreeOrchestratorModule from './worktree-orchestrator.js';
import type { SyncBaseResult } from './sync-base.js';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { sql } from 'kysely';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { IssueStatus, IWorkflowGraph, RunOutcomeKind, RunStatus } from '@atlas/shared';

// The engine is exercised against the real DB; only the parts that would
// spawn a CLI or touch git are replaced. `spawnAgentRun` just records a live
// step row, the way the real runner's INSERT does.
const spawned: Array<{ agentId: string; nodeId: string; runId: string; skipSetup: boolean }> = [];
vi.mock('./agent-runner.js', () => ({
    spawnAgentRun: vi.fn(async (opts: { agentId: string; issueId?: string | null; workflowRun?: { id: string; nodeId: string; skipSetup?: boolean; retryOf?: string } | null }) => {
        const { testDb } = await import('../../tests/_pg-db.js');
        const id = randomUUID();
        await testDb
            .insertInto('agent_runs')
            .values({
                id,
                agent_id: opts.agentId,
                item_id: opts.issueId ?? null,
                status: 'in_progress',
                workflow_run_id: opts.workflowRun?.id ?? null,
                node_id: opts.workflowRun?.nodeId ?? null,
                parent_run_id: opts.workflowRun?.retryOf ?? null,
                started_at: new Date().toISOString(),
            })
            .execute();
        spawned.push({ agentId: opts.agentId, nodeId: opts.workflowRun?.nodeId ?? '', runId: id, skipSetup: opts.workflowRun?.skipSetup ?? false });
        return id;
    }),
    cancelRun: vi.fn(async () => ({ cancelled: false, pidKilled: null })),
}));

const git = vi.hoisted(() => ({
    ensureWorktree: vi.fn(async () => ({ path: '/tmp/atlas-wf-test', branch: 'atlas/wf/x', freshlyCreated: true })),
    pushWorktree: vi.fn(async () => ({ pushed: true, alreadyUpToDate: false })),
    openPullRequest: vi.fn(async () => ({ opened: true, url: 'https://github.com/o/r/pull/7', alreadyExists: false })),
    cleanupWorktreeAfterPush: vi.fn(async () => ({ worktreeRemoved: true, branchDeleted: true, dbCleared: false, warnings: [] })),
    syncWorktreeWithBase: vi.fn(async (): Promise<SyncBaseResult> => ({ ok: true, merged: false })),
    unfinishedMergeIn: vi.fn(async (): Promise<string | null> => null),
}));
vi.mock('./worktree-orchestrator.js', async (importOriginal) => ({
    ...(await importOriginal<typeof WorktreeOrchestratorModule>()),
    ...git,
}));
// A Script step runs the command the Owner typed through `runNamedCommand`,
// which really would `bash` something. This file's subject is routing and
// delivery, not execution, so the runner is mocked alongside `pushWorktree`
// and `openPullRequest`. The runner's own behaviour (a timeout is `unavailable`
// and never `fail`; the environment is an allowlist) is covered against real
// commands in `verification-gate.test.ts`.
const gate = vi.hoisted(() => ({
    runNamedCommand: vi.fn(async () => ({ kind: 'pass' as const })),
}));
vi.mock('./verification-gate.js', () => gate);
// HTTP and Extract do real network and file I/O (covered in workflow-actions.test.ts); the engine test only needs their verdicts.
const actions = vi.hoisted(() => ({
    runHttpAction: vi.fn(),
    runExtractAction: vi.fn(),
    resolveSecrets: vi.fn(async () => ({})),
}));
vi.mock('./workflow-actions.js', () => actions);
// The log writer touches the disk; the engine test only needs to know it was
// asked for the right entry. `script-step-log.test.ts` covers the files.
const scriptLog = vi.hoisted(() => ({
    writeScriptStepLog: vi.fn(async () => '.atlas/checks/build.log'),
}));
vi.mock('./script-step-log.js', async (importOriginal) => ({
    ...(await importOriginal<typeof ScriptStepLogModule>()),
    writeScriptStepLog: scriptLog.writeScriptStepLog,
}));

vi.mock('./external-links.js', async (importOriginal) => ({
    ...(await importOriginal<typeof ExternalLinksModule>()),
    fetchGithubPrTitle: vi.fn(async () => null),
}));
vi.mock('../routes/events.js', () => ({ eventsRoutes: async () => undefined, broadcastSSE: vi.fn() }));
const sendExternal = vi.hoisted(() => vi.fn(async (_id: number, _m: string, _k?: string) => {}));
vi.mock('./external-notifications.js', () => ({
    sendExternalForNotification: sendExternal,
    sendExternalForEach: async (rows: Array<{ id: number; message: string }>, key?: string) => { for (const r of rows) await (sendExternal)(r.id, r.message, key); },
}));

import { closeTestDb, testDb, truncateAll } from '../../tests/_pg-db.js';
import { createTestUser } from '../../tests/_auth.js';
import { insertAgent, insertItem, insertProject } from '../../tests/_items.js';
import {
    cancelWorkflowRun,
    computeNextWorkflowFire,
    beginsSettled,
    stoppedPushesSettled,
    repoAtLimitFor,
    continueResumedRun,
    kickWorkflowDispatch,
    onStepFinished,
    reconcileWorkflowRuns,
    resumeWorkflowRun,
    retryStep,
    startWorkflowRun,
    STEP_RETRY_BACKOFF_MS,
    scriptPlan,
    tickWorkflowDispatch,
    WorkflowStartError,
} from './workflow-engine.js';
import * as engine from './workflow-engine.js';
import { commentsService } from './comments.js';
import { spawnAgentRun } from './agent-runner.js';
import { workflowsService } from './workflows.js';
import { tasksService } from './tasks.js';
import { agentTestsService } from './agent-tests.js';
import { reapRunsOf } from './orphan-runs.js';

const node = (id: string, type: 'start' | 'agent' | 'owner' | 'subtasks' | 'script' | 'end', extra: Record<string, string> = {}) => ({
    id,
    type,
    position: { x: 0, y: 0 },
    ...extra,
});
const edge = (source: string, target: string, kind: 'pass' | 'fail' = 'pass') => ({
    id: `${source}-${kind}-${target}`,
    source,
    target,
    kind,
});

// Start → Coder → Reviewer → End; Reviewer fails back to Coder, Coder fails to the Owner.
function devGraph(): IWorkflowGraph {
    return {
        nodes: [
            node('start', 'start'),
            node('coder', 'agent', { agent_id: 'agent-coder' }),
            node('review', 'agent', { agent_id: 'agent-reviewer' }),
            node('owner', 'owner'),
            node('end', 'end'),
        ],
        edges: [
            edge('start', 'coder'),
            edge('coder', 'review'),
            edge('coder', 'owner', 'fail'),
            edge('owner', 'coder'),
            edge('review', 'end'),
            edge('review', 'coder', 'fail'),
        ],
    };
}

async function insertWorkflow(id: string, overrides: Record<string, unknown> = {}): Promise<void> {
    await testDb
        .insertInto('workflows')
        .values({
            id,
            project_id: 'p1',
            name: id,
            graph: JSON.stringify(devGraph()),
            max_loops: 2,
            ...overrides,
        } as never)
        .execute();
}

/** Finishes the most recently spawned step the way the runner would. */
async function finishStep(status: RunStatus, outcome: RunOutcomeKind | null = 'done', reason?: string): Promise<void> {
    const step = spawned.at(-1);
    if (!step) throw new Error('no step spawned');
    await testDb
        .updateTable('agent_runs')
        .set({ status, completed_at: new Date().toISOString(), outcome_kind: outcome, outcome_reason: reason ?? null })
        .where('id', '=', step.runId)
        .execute();
    await onStepFinished(step.runId);
}

const runOf = (id: string) => testDb.selectFrom('workflow_runs').selectAll().where('id', '=', id).executeTakeFirstOrThrow();
// The kind of the run's latest park (migration 014).
const parkKind = async (id: string) =>
    (
        await testDb
            .selectFrom('workflow_run_events')
            .select('park_kind')
            .where('workflow_run_id', '=', id)
            .where('kind', '=', 'parked')
            .orderBy('created_at', 'desc')
            .executeTakeFirst()
    )?.park_kind;
const parkComments = async (type: 'task' | 'sub_task' = 'task', id = 'ATL-2') =>
    (await commentsService.list(type, id)).filter((c) => c.body.includes('is waiting for you'));
const itemOf = (id: string) =>
    testDb.selectFrom('items').select(['status', 'assignee_agent_id', 'workflow_id']).where('id', '=', id).executeTakeFirstOrThrow();

beforeEach(async () => {
    // A finished run kicks dispatch in the background; one left by the last test
    // would otherwise run in this one, after its setup and ahead of its own tick.
    await engine.dispatchSettled();
    spawned.length = 0;
    vi.clearAllMocks();
    // `clearAllMocks` clears calls, not implementations — and every gate in
    // the file now goes through this one function, so a `fail` left by the
    // previous test would leak into the next one's pre-push gate.
    gate.runNamedCommand.mockResolvedValue({ kind: 'pass' } as never);
    await truncateAll();
    // Notifications need someone to go to (P2): with no Task owner, the org admins.
    await testDb.insertInto('users').values({ id: 'owner-1', email: 'owner@test.atlas', display_name: 'Owner', org_role: 'admin' }).execute();
    await insertProject('p1', 'ATL', { git_path: '/tmp/repo' });
    await insertAgent({ id: 'agent-coder', status: 'active' });
    await insertAgent({ id: 'agent-reviewer', status: 'active' });
    await insertItem({ id: 'ATL-2', type: 'task', project_id: 'p1', title: 'Task', status: 'ready' });
    await insertWorkflow('wf-dev');
});

// A test that loads a second copy of the modules (another replica) leaves its pool
// open until here: later lazy imports in this file resolve to that copy.
const replicaDbs: Array<{ destroy(): Promise<void> }> = [];
afterAll(async () => {
    for (const d of replicaDbs) await d.destroy();
    await closeTestDb();
});

// Every run without a repo of its own works here: a real checkout with one
// change, since a commit that fails parks the run and no change opens no PR.
const RUN_DIR = '/tmp/atlas-wf-test';
beforeAll(() => {
    rmSync(RUN_DIR, { recursive: true, force: true });
    initRepo(RUN_DIR);
    writeFileSync(join(RUN_DIR, 'work.txt'), 'done by the agent\n');
    execFileSync('git', ['-C', RUN_DIR, 'add', '-A']);
    execFileSync('git', ['-C', RUN_DIR, 'commit', '-qm', 'work']);
});
afterAll(() => rmSync(RUN_DIR, { recursive: true, force: true }));

describe('workflow engine — happy path', () => {
    it('runs every step back-to-back in one worktree and delivers one PR at End', async () => {
        const runId = await startWorkflowRun('wf-dev', 'ATL-2');

        expect(git.ensureWorktree).toHaveBeenCalledTimes(1);
        expect(spawned.map((s) => s.nodeId)).toEqual(['coder']);
        expect(await itemOf('ATL-2')).toMatchObject({ status: 'in_progress', assignee_agent_id: 'agent-coder' });

        await finishStep('completed', 'done');
        expect(spawned.map((s) => s.nodeId)).toEqual(['coder', 'review']);

        await finishStep('completed', 'done');
        expect(git.pushWorktree).toHaveBeenCalledTimes(1);
        expect(git.openPullRequest).toHaveBeenCalledTimes(1);
        expect(git.cleanupWorktreeAfterPush).toHaveBeenCalledTimes(1);
        expect(await runOf(runId)).toMatchObject({ status: 'completed', pr_url: 'https://github.com/o/r/pull/7', worktree_path: '/tmp/atlas-wf-test' });
        expect(await itemOf('ATL-2')).toMatchObject({ status: 'in_review', assignee_agent_id: null });
        const { pr_url } = await testDb.selectFrom('items').select('pr_url').where('id', '=', 'ATL-2').executeTakeFirstOrThrow();
        expect(pr_url).toBe('https://github.com/o/r/pull/7');
    });

    it('parks at End when delivery fails and retries delivery on resume', async () => {
        git.pushWorktree.mockResolvedValueOnce({ pushed: false, alreadyUpToDate: false, error: 'no credential' } as never);
        const runId = await startWorkflowRun('wf-dev', 'ATL-2');
        await finishStep('completed', 'done');
        await finishStep('completed', 'done');

        expect(await runOf(runId)).toMatchObject({
            status: 'waiting_for_owner',
            parked_node_id: 'end',
            park_reason: 'Push failed: no credential. Resume the run to retry delivery.',
        });
        expect(await parkKind(runId)).toBe('delivery_failed');
        expect(git.cleanupWorktreeAfterPush).not.toHaveBeenCalled();
        expect(await itemOf('ATL-2')).toMatchObject({ status: 'waiting_for_info' });

        await resumeWorkflowRun(runId);
        expect(git.pushWorktree).toHaveBeenCalledTimes(2);
        expect(await runOf(runId)).toMatchObject({ status: 'completed', pr_url: 'https://github.com/o/r/pull/7' });
        expect(await itemOf('ATL-2')).toMatchObject({ status: 'in_review' });
        expect(spawned).toHaveLength(2);
    });

    it('refuses a second live run on the same item', async () => {
        await startWorkflowRun('wf-dev', 'ATL-2');
        await expect(startWorkflowRun('wf-dev', 'ATL-2')).rejects.toBeInstanceOf(WorkflowStartError);
    });

    it('ignores a stale report for a step the run already moved past', async () => {
        await startWorkflowRun('wf-dev', 'ATL-2');
        const coderStep = spawned[0]!; // reason: startWorkflowRun spawned the first node above
        await finishStep('completed', 'done');
        await onStepFinished(coderStep.runId);
        expect(spawned.map((s) => s.nodeId)).toEqual(['coder', 'review']);
    });
});

describe('workflow engine — loops and parking', () => {
    it('follows fail connections and parks with the Owner past max_loops', async () => {
        const runId = await startWorkflowRun('wf-dev', 'ATL-2');
        await finishStep('completed', 'done'); // coder → review
        await finishStep('completed', 'rejected', 'tests missing'); // loop 1 → coder
        await finishStep('completed', 'done'); // coder → review
        await finishStep('completed', 'rejected', 'still missing'); // loop 2 → coder
        await finishStep('completed', 'done'); // coder → review
        expect(spawned.map((s) => s.nodeId)).toEqual(['coder', 'review', 'coder', 'review', 'coder', 'review']);

        await finishStep('completed', 'rejected', 'give up'); // loop 3 > max_loops 2
        expect(await runOf(runId)).toMatchObject({ status: 'waiting_for_owner', parked_node_id: 'review', loop_count: 2 });
        expect(await itemOf('ATL-2')).toMatchObject({ status: 'waiting_for_info', assignee_agent_id: null });
        expect(git.openPullRequest).not.toHaveBeenCalled();
    });

    it('treats a missing outcome block as a question for the Owner', async () => {
        const runId = await startWorkflowRun('wf-dev', 'ATL-2');
        await finishStep('completed', null);
        expect(await runOf(runId)).toMatchObject({ status: 'waiting_for_owner', parked_node_id: 'coder', park_reason: 'agent_did_not_signal_outcome' });
        expect(await parkKind(runId)).toBe('no_outcome');
        const parked = await parkComments();
        expect(parked).toHaveLength(1);
        expect(parked[0]).toMatchObject({ author: 'agent', agent_id: null });
    });

    it('re-runs the asking step with a fresh loop budget when the Owner replies on the item', async () => {
        const runId = await startWorkflowRun('wf-dev', 'ATL-2');
        await finishStep('completed', 'done');
        await finishStep('completed', 'rejected', 'x'); // loop 1
        await finishStep('completed', 'asked_question', 'Which API version?');
        expect(await runOf(runId)).toMatchObject({ status: 'waiting_for_owner', parked_node_id: 'coder' });
        // The step's completion comment already carries the question.
        expect(await parkComments()).toHaveLength(0);

        await commentsService.create({ author: 'owner', issue_type: 'task', issue_id: 'ATL-2', body: 'Use v2.' });
        // The reply resumes the run in the background. Wait for the respawn
        // itself: the run reads running at `coder` a moment before it lands.
        await vi.waitFor(() => expect(spawned).toHaveLength(4));
        expect(spawned.at(-1)?.nodeId).toBe('coder');
        expect(await runOf(runId)).toMatchObject({ status: 'running', loop_count: 0, current_node_id: 'coder' });
        // The resumed step runs on a branch refreshed onto the latest default branch.
        expect(git.ensureWorktree).toHaveBeenCalledTimes(2);
        expect(await itemOf('ATL-2')).toMatchObject({ status: 'in_progress' });
    });

    it('parks at an Owner node and continues along its pass connection on resume', async () => {
        const runId = await startWorkflowRun('wf-dev', 'ATL-2');
        await finishStep('completed', 'rejected', 'cannot start'); // coder fail → owner
        expect(await runOf(runId)).toMatchObject({ status: 'waiting_for_owner', parked_node_id: 'owner', park_reason: 'Sent back to you: rejected: cannot start' });
        expect(await parkKind(runId)).toBe('review_requested');

        await resumeWorkflowRun(runId);
        expect(spawned.map((s) => s.nodeId)).toEqual(['coder', 'coder']);
        expect(await runOf(runId)).toMatchObject({ status: 'running', current_node_id: 'coder', park_reason: null });
    });

    it('parks instead of continuing when the resumed branch cannot be refreshed onto main', async () => {
        const runId = await startWorkflowRun('wf-dev', 'ATL-2');
        await finishStep('completed', 'asked_question', 'Which API version?');
        git.ensureWorktree.mockRejectedValueOnce(new Error('rebase conflict on abc1234'));

        await resumeWorkflowRun(runId);
        expect(spawned).toHaveLength(1);
        expect(await runOf(runId)).toMatchObject({
            status: 'waiting_for_owner',
            parked_node_id: 'coder',
            park_reason: 'Could not refresh the worktree onto the latest default branch: rebase conflict on abc1234',
        });
        expect(await parkKind(runId)).toBe('setup_failed');
    });

    it('parks when a step errors or its setup fails', async () => {
        const runId = await startWorkflowRun('wf-dev', 'ATL-2');
        await finishStep('setup_failed', null);
        expect(await runOf(runId)).toMatchObject({ status: 'waiting_for_owner', parked_node_id: 'coder', setup_done: false });
    });

});

describe('workflow engine — a crashed step is retried once', () => {
    const crash = async (output: string): Promise<string> => {
        const step = spawned.at(-1)!; // reason: every caller spawned a step first
        await testDb.updateTable('agent_runs').set({ output_text: output }).where('id', '=', step.runId).execute();
        await finishStep('error', null);
        return step.runId;
    };
    const RESTART = '{"type":"system"}\n[ERROR] API restarted before run completed';

    beforeEach(() => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    });
    afterEach(() => {
        vi.useRealTimers();
    });

    it('waits out the backoff, retries the same node quietly, and carries on when the retry succeeds', async () => {
        const runId = await startWorkflowRun('wf-dev', 'ATL-2');
        const crashed = await crash(RESTART);

        // Nothing reaches the Owner while the retry is pending.
        expect(await runOf(runId)).toMatchObject({ status: 'running', current_node_id: 'coder', park_reason: null });
        expect(await itemOf('ATL-2')).toMatchObject({ status: 'in_progress' });
        expect(await parkComments()).toHaveLength(0);
        const log = await testDb.selectFrom('agent_runs').select('output_text').where('id', '=', crashed).executeTakeFirstOrThrow();
        expect(log.output_text).toMatch(/\[atlas\] Retrying this step automatically at /);
        expect(spawned).toHaveLength(1);

        await vi.advanceTimersByTimeAsync(STEP_RETRY_BACKOFF_MS);
        await vi.waitFor(() => expect(spawned).toHaveLength(2));
        expect(spawned[1]).toMatchObject({ nodeId: 'coder', agentId: 'agent-coder' });
        const retry = await testDb.selectFrom('agent_runs').select('parent_run_id').where('id', '=', spawned[1]!.runId).executeTakeFirstOrThrow(); // reason: length asserted above
        expect(retry.parent_run_id).toBe(crashed);

        await finishStep('completed', 'done');
        expect(spawned.at(-1)?.nodeId).toBe('review');
    });

    it('parks, saying it retried, when the retry crashes too', async () => {
        const runId = await startWorkflowRun('wf-dev', 'ATL-2');
        await crash(RESTART);
        await vi.advanceTimersByTimeAsync(STEP_RETRY_BACKOFF_MS);
        await vi.waitFor(() => expect(spawned).toHaveLength(2));

        await crash('[ERROR] CLI exited with code 1\n\nsocket hang up');
        expect(await runOf(runId)).toMatchObject({
            status: 'waiting_for_owner',
            parked_node_id: 'coder',
            park_reason: 'The agent step errored again after an automatic retry: CLI exited with code 1',
        });
        expect(await parkKind(runId)).toBe('step_error');
        expect(await parkComments()).toHaveLength(1);
    });

    it('the park reason carries the CLI’s own last stderr line, which says what to fix', async () => {
        const runId = await startWorkflowRun('wf-dev', 'ATL-2');
        await crash('[ERROR] CLI exited with code 1\n\n[stderr] Invalid API key · Please run /login');
        expect(await runOf(runId)).toMatchObject({
            status: 'waiting_for_owner',
            park_reason: 'The agent step errored: CLI exited with code 1. Invalid API key · Please run /login',
        });
    });

    it('parks at once on an error a retry cannot fix', async () => {
        const runId = await startWorkflowRun('wf-dev', 'ATL-2');
        await crash('[ERROR] [error-kind:cli_not_installed:{"binary":"claude"}] Failed to spawn claude: spawn claude ENOENT');
        expect(await runOf(runId)).toMatchObject({
            status: 'waiting_for_owner',
            park_reason: expect.stringMatching(/^The agent step errored: \[error-kind:cli_not_installed/),
        });
        await vi.advanceTimersByTimeAsync(STEP_RETRY_BACKOFF_MS);
        expect(spawned).toHaveLength(1);
    });

    it('retries a step lost with its replica', async () => {
        const runId = await startWorkflowRun('wf-dev', 'ATL-2');
        const step = spawned.at(-1)!; // reason: startWorkflowRun spawned the coder step
        await testDb.updateTable('agent_runs').set({ replica_id: 'dead1' }).where('id', '=', step.runId).execute();
        expect(await reapRunsOf('dead1')).toBe(1);
        const log = await testDb.selectFrom('agent_runs').select('output_text').where('id', '=', step.runId).executeTakeFirstOrThrow();
        expect(log.output_text).toMatch(/\[atlas\] Retrying this step automatically at /);
        expect(await runOf(runId)).toMatchObject({ status: 'running', current_node_id: 'coder', park_reason: null });
    });

    it('ignores a late report from a step its retry superseded', async () => {
        const runId = await startWorkflowRun('wf-dev', 'ATL-2');
        const crashed = await crash(RESTART);
        await vi.advanceTimersByTimeAsync(STEP_RETRY_BACKOFF_MS);
        await vi.waitFor(() => expect(spawned).toHaveLength(2));
        // A frozen replica wakes and reports the crashed step after all.
        await testDb.updateTable('agent_runs').set({ status: 'completed', outcome_kind: 'done' }).where('id', '=', crashed).execute();
        await onStepFinished(crashed);
        await testDb.updateTable('agent_runs').set({ status: 'error' }).where('id', '=', crashed).execute();
        await onStepFinished(crashed);
        await vi.advanceTimersByTimeAsync(STEP_RETRY_BACKOFF_MS);
        expect(spawned).toHaveLength(2);
        expect(await runOf(runId)).toMatchObject({ status: 'running', current_node_id: 'coder', park_reason: null });
    });

    it('does not respawn a run the Owner stopped during the backoff', async () => {
        const runId = await startWorkflowRun('wf-dev', 'ATL-2');
        const crashed = await crash(RESTART);
        await cancelWorkflowRun(runId);
        await vi.advanceTimersByTimeAsync(STEP_RETRY_BACKOFF_MS);
        // The timer's own call raced the assertion; this one is awaited.
        await retryStep(runId, 'coder', crashed);
        expect(spawned).toHaveLength(1);
        expect(await runOf(runId)).toMatchObject({ status: 'cancelled' });
    });

    it('does not respawn when a step is already live on the run', async () => {
        const runId = await startWorkflowRun('wf-dev', 'ATL-2');
        const crashed = await crash(RESTART);
        await testDb.updateTable('agent_runs').set({ status: 'in_progress' }).where('id', '=', crashed).execute();
        await retryStep(runId, 'coder', crashed);
        expect(spawned).toHaveLength(1);
    });

    it('stamps the run so reconcile does not park it during the backoff', async () => {
        const runId = await startWorkflowRun('wf-dev', 'ATL-2');
        const old = new Date(Date.now() - 20 * 60 * 1000).toISOString();
        await testDb.updateTable('workflow_runs').set({ updated_at: old }).where('id', '=', runId).execute();
        await crash(RESTART);
        expect(await reconcileWorkflowRuns(new Date())).toBe(0);
        expect(await runOf(runId)).toMatchObject({ status: 'running' });
    });

    it('keeps the retry on the crashed step, so the tick starts it when the timer died with its replica', async () => {
        const runId = await startWorkflowRun('wf-dev', 'ATL-2');
        const crashed = await crash(RESTART);
        vi.clearAllTimers(); // the API restarted during the backoff
        expect(await reconcileWorkflowRuns(new Date())).toBe(0);
        expect(spawned).toHaveLength(1);

        expect(await reconcileWorkflowRuns(new Date(Date.now() + STEP_RETRY_BACKOFF_MS))).toBe(0);
        expect(spawned).toHaveLength(2);
        expect(spawned[1]).toMatchObject({ nodeId: 'coder' });
        expect(await runOf(runId)).toMatchObject({ status: 'running', current_node_id: 'coder' });
        const step = await testDb.selectFrom('agent_runs').select('retry_at').where('id', '=', crashed).executeTakeFirstOrThrow();
        expect(step.retry_at).toBeNull();
    });

    it('starts a retry once when the timer and the tick both reach it', async () => {
        await startWorkflowRun('wf-dev', 'ATL-2');
        await crash(RESTART);
        await reconcileWorkflowRuns(new Date(Date.now() + STEP_RETRY_BACKOFF_MS));
        expect(spawned).toHaveLength(2);
        await vi.advanceTimersByTimeAsync(STEP_RETRY_BACKOFF_MS);
        await reconcileWorkflowRuns(new Date(Date.now() + STEP_RETRY_BACKOFF_MS));
        expect(spawned).toHaveLength(2);
    });

    it('a later visit to the node gets its own retry', async () => {
        const runId = await startWorkflowRun('wf-dev', 'ATL-2');
        await crash(RESTART);
        await vi.advanceTimersByTimeAsync(STEP_RETRY_BACKOFF_MS);
        await vi.waitFor(() => expect(spawned).toHaveLength(2));
        await finishStep('completed', 'done'); // the retry worked -> review
        await finishStep('completed', 'rejected', 'needs work'); // review -> back to coder
        expect(spawned.at(-1)?.nodeId).toBe('coder');

        await crash(RESTART);
        expect(await runOf(runId)).toMatchObject({ status: 'running' });
        await vi.advanceTimersByTimeAsync(STEP_RETRY_BACKOFF_MS);
        await vi.waitFor(() => expect(spawned).toHaveLength(5));
    });
});

describe('workflow engine — stop, reconcile, dispatch', () => {
    // The Owner stops the run and closes the Task while delivery is pushing:
    // whatever the push returns, the stop and the Owner's status stand.
    for (const push of [
        { pushed: false, alreadyUpToDate: false, error: 'project credential_id is not configured' },
        { pushed: true, alreadyUpToDate: false },
    ]) {
        it(`a stop during delivery stays stopped (push ${push.pushed ? 'ok' : 'failed'})`, async () => {
            const runId = await startWorkflowRun('wf-dev', 'ATL-2');
            git.pushWorktree.mockImplementationOnce(async () => {
                await cancelWorkflowRun(runId);
                await testDb.updateTable('items').set({ status: 'done' }).where('id', '=', 'ATL-2').execute();
                return push;
            });
            await finishStep('completed', 'done');
            await finishStep('completed', 'done');
            expect(await runOf(runId)).toMatchObject({ status: 'cancelled' });
            expect(await itemOf('ATL-2')).toMatchObject({ status: 'done' });
            expect(git.openPullRequest).not.toHaveBeenCalled();
            expect(await tickWorkflowDispatch()).toBe(0);
        });
    }

    it('a stop while the worktree is being prepared starts no agent', async () => {
        let runId = '';
        git.ensureWorktree.mockImplementationOnce(async () => {
            runId = (await testDb.selectFrom('workflow_runs').select('id').executeTakeFirstOrThrow()).id;
            await cancelWorkflowRun(runId);
            await testDb.updateTable('items').set({ status: 'done' }).where('id', '=', 'ATL-2').execute();
            return { path: '/tmp/atlas-wf-test', branch: 'atlas/task/ATL-2', freshlyCreated: true };
        });
        await startWorkflowRun('wf-dev', 'ATL-2');
        expect(spawned).toHaveLength(0);
        expect(await runOf(runId)).toMatchObject({ status: 'cancelled' });
        expect(await itemOf('ATL-2')).toMatchObject({ status: 'done' });
    });

    it('stopping a step cancels the run, keeps pushed work, and opens no PR', async () => {
        const runId = await startWorkflowRun('wf-dev', 'ATL-2');
        await finishStep('cancelled', null);
        expect(await runOf(runId)).toMatchObject({ status: 'cancelled' });
        expect(git.pushWorktree).toHaveBeenCalledTimes(1);
        expect(git.openPullRequest).not.toHaveBeenCalled();
        expect(await itemOf('ATL-2')).toMatchObject({ status: 'waiting_for_info' });
    });

    it('cancelWorkflowRun stops the live step', async () => {
        const runId = await startWorkflowRun('wf-dev', 'ATL-2');
        await cancelWorkflowRun(runId);
        const step = await testDb.selectFrom('agent_runs').select('status').where('id', '=', spawned[0]!.runId).executeTakeFirstOrThrow(); // reason: one step was spawned at start
        expect(step.status).toBe('cancelled');
    });

    it('reconcile parks a running run whose step died without reporting', async () => {
        const runId = await startWorkflowRun('wf-dev', 'ATL-2');
        await testDb.updateTable('agent_runs').set({ status: 'error' }).where('id', '=', spawned[0]!.runId).execute(); // reason: one step was spawned at start
        const later = new Date(Date.now() + 11 * 60 * 1000);
        expect(await reconcileWorkflowRuns(later)).toBe(1);
        expect(await runOf(runId)).toMatchObject({ status: 'waiting_for_owner' });
    });

    it('dispatch starts one run per item_ready workflow, and a parked run keeps its repo until it is resolved', async () => {
        await testDb.updateTable('workflows').set({ trigger: 'item_ready' }).where('id', '=', 'wf-dev').execute();
        await insertItem({ id: 'ATL-3', type: 'task', project_id: 'p1', title: 'Second', status: 'ready' });
        await testDb.updateTable('items').set({ workflow_id: 'wf-dev' }).where('id', 'in', ['ATL-2', 'ATL-3']).execute();

        expect(await tickWorkflowDispatch()).toBe(1);
        expect(await tickWorkflowDispatch()).toBe(0); // one run at a time

        // Parked (waiting for the Owner) still holds the repo: the second Task
        // would edit the same checkout, so it waits (ADR 0029).
        await finishStep('completed', 'asked_question', 'unclear');
        expect(await tickWorkflowDispatch()).toBe(0);
        await testDb.updateTable('workflow_runs').set({ status: 'cancelled' }).where('item_id', '=', 'ATL-2').execute();
        expect(await tickWorkflowDispatch()).toBe(1);
        const live = await testDb.selectFrom('workflow_runs').select(['item_id', 'status']).orderBy('started_at').execute();
        expect(live.map((r) => r.status)).toEqual(['cancelled', 'running']);
    });

    it('dispatch starts the urgent Task before an older low one', async () => {
        await testDb.updateTable('workflows').set({ trigger: 'item_ready' }).where('id', '=', 'wf-dev').execute();
        await insertItem({ id: 'ATL-3', type: 'task', project_id: 'p1', title: 'Urgent', status: 'ready' });
        await testDb.updateTable('items').set({ priority: 'low' }).where('id', '=', 'ATL-2').execute();
        await testDb.updateTable('items').set({ priority: 'urgent' }).where('id', '=', 'ATL-3').execute();
        await testDb.updateTable('items').set({ workflow_id: 'wf-dev' }).where('id', '=', 'ATL-2').execute();
        await testDb.updateTable('items').set({ workflow_id: 'wf-dev' }).where('id', '=', 'ATL-3').execute();

        expect(await tickWorkflowDispatch()).toBe(1);
        const live = await testDb.selectFrom('workflow_runs').select('item_id').execute();
        expect(live.map((r) => r.item_id)).toEqual(['ATL-3']);
    });

    it('dispatch skips a ready item whose dependency is not done instead of stalling the queue', async () => {
        await testDb.updateTable('workflows').set({ trigger: 'item_ready' }).where('id', '=', 'wf-dev').execute();
        await insertItem({ id: 'ATL-3', type: 'task', project_id: 'p1', title: 'Blocker', status: 'in_review' });
        await insertItem({ id: 'ATL-4', type: 'task', project_id: 'p1', title: 'Free', status: 'ready' });
        // Queued in this order (a trigger stamps updated_at), so the blocked ATL-2 is first in line.
        await testDb.updateTable('items').set({ workflow_id: 'wf-dev' }).where('id', '=', 'ATL-2').execute();
        await testDb.updateTable('items').set({ workflow_id: 'wf-dev' }).where('id', '=', 'ATL-4').execute();
        await testDb.insertInto('item_links').values({ from_id: 'ATL-2', to_id: 'ATL-3', relation_type: 'depends_on' }).execute();

        expect(await tickWorkflowDispatch()).toBe(1);
        const live = await testDb.selectFrom('workflow_runs').select('item_id').execute();
        expect(live.map((r) => r.item_id)).toEqual(['ATL-4']);
    });

    it('queuing a Task starts it right away, without waiting for the tick', async () => {
        await testDb.updateTable('workflows').set({ trigger: 'item_ready' }).where('id', '=', 'wf-dev').execute();
        await testDb.updateTable('items').set({ status: 'draft' }).where('id', '=', 'ATL-2').execute();
        await workflowsService.setItemWorkflow('ATL-2', 'wf-dev');
        await vi.waitFor(() => expect(spawned.map((s) => s.nodeId)).toEqual(['coder']));
        expect(await itemOf('ATL-2')).toMatchObject({ status: 'in_progress' });
    });

    it('a queued Task turning Ready, and its last blocker reaching Done, each start it right away', async () => {
        await testDb.updateTable('workflows').set({ trigger: 'item_ready' }).where('id', '=', 'wf-dev').execute();
        await insertItem({ id: 'ATL-3', type: 'task', project_id: 'p1', title: 'Blocker', status: 'in_review' });
        await testDb.updateTable('items').set({ status: 'draft', workflow_id: 'wf-dev' }).where('id', '=', 'ATL-2').execute();
        await testDb.insertInto('item_links').values({ from_id: 'ATL-2', to_id: 'ATL-3', relation_type: 'depends_on' }).execute();

        await tasksService.transition('ATL-2', 'ready');
        await kickWorkflowDispatch('settle'); // joins or follows the transition's pass
        expect(spawned).toHaveLength(0); // still blocked

        await tasksService.transition('ATL-3', 'done', true);
        await vi.waitFor(() => expect(spawned).toHaveLength(1));
    });

    it('switching a workflow on starts its queue right away', async () => {
        await testDb.updateTable('workflows').set({ trigger: 'item_ready', status: 'inactive' }).where('id', '=', 'wf-dev').execute();
        await testDb.updateTable('items').set({ workflow_id: 'wf-dev' }).where('id', '=', 'ATL-2').execute();
        await workflowsService.update('wf-dev', { status: 'active' });
        await vi.waitFor(() => expect(spawned).toHaveLength(1));
    });

    it('a kick during a pass runs one more pass after it, and kicks before it starts share it', async () => {
        await testDb.updateTable('workflows').set({ trigger: 'item_ready', max_parallel_runs: 2 }).where('id', '=', 'wf-dev').execute();
        await insertItem({ id: 'ATL-3', type: 'task', project_id: 'p1', title: 'Second', status: 'ready' });
        await testDb.updateTable('items').set({ workflow_id: 'wf-dev', repo_ids: JSON.stringify(['repo-a']) as never }).where('id', '=', 'ATL-2').execute();
        await testDb.updateTable('items').set({ workflow_id: 'wf-dev', repo_ids: JSON.stringify(['repo-b']) as never }).where('id', '=', 'ATL-3').execute();
        // Hold the first pass inside its spawn, so the second kick lands mid-pass.
        let release!: () => void;
        const held = new Promise<void>((r) => (release = r));
        const real = vi.mocked(spawnAgentRun).getMockImplementation()!; // reason: the module mock above defines it
        vi.mocked(spawnAgentRun).mockImplementationOnce(async (opts) => {
            await held;
            return real(opts);
        });

        const first = kickWorkflowDispatch('a');
        expect(kickWorkflowDispatch('b')).toBe(first);
        await vi.waitFor(() => expect(vi.mocked(spawnAgentRun)).toHaveBeenCalledTimes(1));

        // Queued while the first pass is already past its query for ready Tasks.
        await testDb.updateTable('items').set({ workflow_id: 'wf-dev' }).where('id', '=', 'ATL-3').execute();
        const second = kickWorkflowDispatch('c');
        expect(second).not.toBe(first);
        release();
        await second;
        const live = await testDb.selectFrom('workflow_runs').select('item_id').orderBy('started_at').execute();
        expect(live.map((r) => r.item_id)).toEqual(['ATL-2', 'ATL-3']);
    });

    it('a kick whose dispatch lock cannot be taken resolves, and the next kick still dispatches', async () => {
        await testDb.updateTable('workflows').set({ trigger: 'item_ready' }).where('id', '=', 'wf-dev').execute();
        const realConnect = pg.Pool.prototype.connect;
        let failed = 0;
        const connect = vi.spyOn(pg.Pool.prototype, 'connect').mockImplementation(function (this: pg.Pool) {
            if (this.options.application_name !== 'atlas-locks' || failed++ > 0) return realConnect.call(this);
            return Promise.reject(new Error('lock pool down'));
        } as never);
        try {
            await expect(kickWorkflowDispatch('blip')).resolves.toBeUndefined();
            expect(failed).toBe(1);
        } finally {
            connect.mockRestore();
        }
        await testDb.updateTable('items').set({ workflow_id: 'wf-dev' }).where('id', '=', 'ATL-2').execute();
        await kickWorkflowDispatch('after');
        expect(vi.mocked(spawnAgentRun)).toHaveBeenCalledTimes(1);
    });

    it('a scheduled project-level workflow starts when its cron fires', async () => {
        await testDb
            .insertInto('workflows')
            .values({
                id: 'wf-news',
                project_id: null,
                name: 'News',
                input_kind: 'none',
                use_worktree: false,
                trigger: 'schedule',
                cron_expr: '0 9 * * *',
                next_run_at: new Date(Date.now() - 60_000).toISOString(),
                graph: JSON.stringify({
                    nodes: [node('start', 'start'), node('scout', 'agent', { agent_id: 'agent-coder' }), node('end', 'end')],
                    edges: [edge('start', 'scout'), edge('scout', 'end')],
                }),
            } as never)
            .execute();
        expect(await tickWorkflowDispatch()).toBe(1);
        const wf = await testDb.selectFrom('workflows').select(['next_run_at', 'last_run_at']).where('id', '=', 'wf-news').executeTakeFirstOrThrow();
        expect(new Date(wf.next_run_at ?? 0).getTime()).toBeGreaterThan(Date.now());
        expect(spawned.at(-1)?.nodeId).toBe('scout');
        expect(git.ensureWorktree).not.toHaveBeenCalled();
    });
});

describe('workflow engine — dispatch across replicas', () => {
    it('h) a dispatch pass waits for another replica’s pass', async () => {
        const other = new pg.Client({ connectionString: process.env['DATABASE_URL'] });
        await other.connect();
        try {
            await other.query(`select pg_advisory_lock(hashtext('atlas:dispatch'))`);
            let done = false;
            const p = tickWorkflowDispatch().then(() => {
                done = true;
            });
            await new Promise((r) => setTimeout(r, 200));
            expect(done).toBe(false);
            await other.query(`select pg_advisory_unlock(hashtext('atlas:dispatch'))`);
            await p;
            expect(done).toBe(true);
        } finally {
            await other.end();
        }
    });
});

// A real repo whose origin/main is its first commit plus atlas's own
// .gitignore commit — so "no changes" is decided by real git.
function initRepo(dir: string): void {
    mkdirSync(dir, { recursive: true });
    const g = (...args: string[]) => execFileSync('git', ['-C', dir, ...args], { stdio: 'ignore' });
    g('init', '-q', '-b', 'main');
    g('config', 'user.email', 'test@atlas.local');
    g('config', 'user.name', 'Atlas Test');
    writeFileSync(join(dir, 'README.md'), 'repo\n');
    g('add', '-A');
    g('commit', '-qm', 'init');
    g('update-ref', 'refs/remotes/origin/main', 'HEAD');
    writeFileSync(join(dir, '.gitignore'), '.atlas/\n');
    g('add', '-A');
    g('commit', '-qm', 'chore(atlas): ignore Atlas scratch paths');
}

describe('workflow engine — multi-repo Tasks (ADR 0017/0018)', () => {
    let base = '';
    let ws = '';
    const defaults = {
        ensureWorktree: git.ensureWorktree.getMockImplementation(),
        openPullRequest: git.openPullRequest.getMockImplementation(),
    };

    beforeEach(async () => {
        base = mkdtempSync(join(tmpdir(), 'atlas-multi-'));
        ws = join(base, 'worktrees', 'p1', 'ws', 'atlas__wf__ATL-2');
        // ADR 0018 — both repos are ordinary rows; the project's own carries
        // its id, as migration 045 leaves it.
        await testDb
            .updateTable('project_repos')
            .set({ name: 'core', git_path: join(base, 'core'), git_url: 'https://github.com/o/core' })
            .where('id', '=', 'p1')
            .execute();
        await testDb
            .insertInto('project_repos')
            .values({
                id: 'repo-web',
                project_id: 'p1',
                name: 'web',
                git_url: 'https://github.com/o/web',
                git_path: join(base, 'web'),
                position: 1,
                // ADR 0024 — an empty verify command parks before the push.
            })
            .execute();
        await testDb.updateTable('items').set({ repo_ids: JSON.stringify(['p1', 'repo-web']) }).where('id', '=', 'ATL-2').execute();
        git.ensureWorktree.mockImplementation((async (input: { path?: string; branch?: string }) => {
            if (input.path && !existsSync(input.path)) initRepo(input.path);
            return { path: input.path ?? '/tmp/atlas-wf-test', branch: input.branch ?? '', freshlyCreated: true };
        }) as never);
        git.openPullRequest.mockImplementation((async (o: { worktreePath: string }) => ({
            opened: true,
            url: o.worktreePath.endsWith('web') ? 'https://github.com/o/web/pull/2' : 'https://github.com/o/core/pull/1',
            alreadyExists: false,
        })) as never);
    });

    afterEach(() => {
        git.ensureWorktree.mockImplementation(defaults.ensureWorktree as never);
        git.openPullRequest.mockImplementation(defaults.openPullRequest as never);
        rmSync(base, { recursive: true, force: true });
    });

    const linksOf = async () =>
        (await testDb.selectFrom('item_external_links').select('url').where('item_id', '=', 'ATL-2').orderBy('id').execute()).map((l) => l.url);

    it('works every repo side by side in one workspace and opens one cross-linked PR per repo', async () => {
        const runId = await startWorkflowRun('wf-dev', 'ATL-2');
        expect(git.ensureWorktree).toHaveBeenCalledWith(
            expect.objectContaining({ path: join(ws, 'core'), repo: expect.objectContaining({ id: 'p1' }) })
        );
        expect(git.ensureWorktree).toHaveBeenCalledWith(
            expect.objectContaining({ path: join(ws, 'web'), repo: expect.objectContaining({ id: 'repo-web' }) })
        );
        expect((await runOf(runId)).worktree_path).toBe(ws);

        // The agents changed both repos (left uncommitted; End commits leftovers).
        writeFileSync(join(ws, 'core', 'api.txt'), 'endpoint\n');
        writeFileSync(join(ws, 'web', 'client.txt'), 'client\n');
        await finishStep('completed', 'done');
        await finishStep('completed', 'done');

        expect(git.pushWorktree).toHaveBeenCalledWith(join(ws, 'core'), 'atlas/wf/ATL-2', null, 'p1');
        expect(git.pushWorktree).toHaveBeenCalledWith(join(ws, 'web'), 'atlas/wf/ATL-2', null, 'repo-web');
        // One PR per repo, then a second pass that lists each PR's sibling.
        expect(git.openPullRequest).toHaveBeenCalledTimes(4);
        const relinked = git.openPullRequest.mock.calls.slice(2).map((c) => (c as unknown as [{ body: string }])[0].body);
        expect(relinked[0]).toContain('- web: https://github.com/o/web/pull/2');
        expect(relinked[1]).toContain('- core: https://github.com/o/core/pull/1');
        expect(git.cleanupWorktreeAfterPush).toHaveBeenCalledTimes(2);
        expect(existsSync(ws)).toBe(false);

        expect(await runOf(runId)).toMatchObject({ status: 'completed', pr_url: 'https://github.com/o/core/pull/1' });
        expect(await linksOf()).toEqual(['https://github.com/o/core/pull/1', 'https://github.com/o/web/pull/2']);
        expect(await itemOf('ATL-2')).toMatchObject({ status: 'in_review' });
    });

    // A commit that fails must park with its own reason — pushing on past it
    // surfaced only GitHub's "No commits between main and …".
    it('parks with the commit error, and pushes nothing, when the commit fails', async () => {
        await startWorkflowRun('wf-dev', 'ATL-2');
        writeFileSync(join(ws, 'core', 'api.txt'), 'endpoint\n');
        mkdirSync(join(ws, 'core', '.husky', '_'), { recursive: true });
        writeFileSync(join(ws, 'core', '.husky', '_', 'pre-commit'), '#!/bin/sh\necho "hook says no" >&2\nexit 1\n', { mode: 0o755 });
        const runId = (await testDb.selectFrom('workflow_runs').select('id').where('item_id', '=', 'ATL-2').executeTakeFirstOrThrow()).id;
        await finishStep('completed', 'done');
        await finishStep('completed', 'done');

        const run = await runOf(runId);
        expect(run).toMatchObject({ status: 'waiting_for_owner', parked_node_id: 'end' });
        expect(run.park_reason).toMatch(/^core: Commit failed: .*hook says no/s);
        expect(git.pushWorktree).not.toHaveBeenCalledWith(join(ws, 'core'), expect.anything(), expect.anything(), expect.anything());
        expect(execFileSync('git', ['-C', join(ws, 'core'), 'status', '--porcelain'], { encoding: 'utf8' })).toContain('api.txt');
    });

    it('skips a repo the Task did not change', async () => {
        const runId = await startWorkflowRun('wf-dev', 'ATL-2');
        writeFileSync(join(ws, 'core', 'api.txt'), 'endpoint\n');
        await finishStep('completed', 'done');
        await finishStep('completed', 'done');

        expect(git.pushWorktree).toHaveBeenCalledTimes(1);
        expect(git.pushWorktree).toHaveBeenCalledWith(join(ws, 'core'), 'atlas/wf/ATL-2', null, 'p1');
        expect(git.openPullRequest).toHaveBeenCalledTimes(1);
        expect(await linksOf()).toEqual(['https://github.com/o/core/pull/1']);
        expect(await runOf(runId)).toMatchObject({ status: 'completed' });
    });

    it('End merges the default branch: d) a repo the Task did not change is merged first, then skipped', async () => {
        await testDb.updateTable('project_repos').set({ max_concurrent_tasks: 2 }).where('id', 'in', ['p1', 'repo-web']).execute();
        const runId = await startWorkflowRun('wf-dev', 'ATL-2');
        writeFileSync(join(ws, 'core', 'api.txt'), 'endpoint\n');
        // Another Task in the same clone fetched: origin/main moved under this one.
        const web = (...args: string[]) => execFileSync('git', ['-C', join(ws, 'web'), ...args], { encoding: 'utf8' }).trim();
        web('checkout', '-q', '-b', 'side');
        writeFileSync(join(ws, 'web', 'other.txt'), 'merged by someone else\n');
        web('add', '-A');
        web('commit', '-qm', 'other task');
        web('update-ref', 'refs/remotes/origin/main', 'HEAD');
        web('checkout', '-q', '-');
        git.syncWorktreeWithBase.mockImplementation(async (path: string) => {
            execFileSync('git', ['-C', path, 'merge', '-q', '--no-edit', 'origin/main'], { stdio: 'ignore' });
            return { ok: true, merged: true };
        });
        await finishStep('completed', 'done');
        await finishStep('completed', 'done');

        expect(git.syncWorktreeWithBase).toHaveBeenCalledWith(join(ws, 'core'), 'main', null, 'p1', 'https://github.com/o/core');
        expect(git.syncWorktreeWithBase).toHaveBeenCalledWith(join(ws, 'web'), 'main', null, 'repo-web', 'https://github.com/o/web');
        expect(git.pushWorktree).toHaveBeenCalledTimes(1);
        expect(git.pushWorktree).toHaveBeenCalledWith(join(ws, 'core'), 'atlas/wf/ATL-2', null, 'p1');
        expect(sendExternal.mock.calls.at(-1)?.[1]).toContain('web: no changes');
        expect(await runOf(runId)).toMatchObject({ status: 'completed' });
        git.syncWorktreeWithBase.mockImplementation(async () => ({ ok: true, merged: false }));
    });

    it('End merges the default branch: one repo conflicting parks the Task; resuming delivers the other once', async () => {
        await testDb.updateTable('project_repos').set({ max_concurrent_tasks: 2 }).where('id', 'in', ['p1', 'repo-web']).execute();
        const runId = await startWorkflowRun('wf-dev', 'ATL-2');
        writeFileSync(join(ws, 'core', 'api.txt'), 'endpoint\n');
        writeFileSync(join(ws, 'web', 'client.txt'), 'client\n');
        git.syncWorktreeWithBase
            .mockResolvedValueOnce({ ok: true, merged: false })
            .mockResolvedValueOnce({ ok: false, conflicts: ['client.txt'], detail: 'CONFLICT' });
        await finishStep('completed', 'done');
        await finishStep('completed', 'done');

        expect((await runOf(runId)).park_reason).toBe(
            `web: atlas/wf/ATL-2 conflicts with main (client.txt). In the run's checkout (on the server, ${join(ws, 'web')}) run \`git merge origin/main\`, fix the conflicts and commit. Resume the run to retry delivery.`,
        );
        expect(git.pushWorktree).toHaveBeenCalledTimes(1);
        expect(git.cleanupWorktreeAfterPush).not.toHaveBeenCalled();
        expect(existsSync(ws)).toBe(true);

        await resumeWorkflowRun(runId);
        expect(await runOf(runId)).toMatchObject({ status: 'completed' });
        expect(await linksOf()).toEqual(['https://github.com/o/core/pull/1', 'https://github.com/o/web/pull/2']);
    });

    it('a run started in the background returns while its leading Script step is still running', async () => {
        await testDb
            .updateTable('workflows')
            .set({
                graph: JSON.stringify({
                    nodes: [node('start', 'start'), { ...node('check', 'script'), command: 'make test', label: 'Tests' }, node('end', 'end')],
                    edges: [edge('start', 'check'), edge('check', 'end')],
                }),
            })
            .where('id', '=', 'wf-dev')
            .execute();
        let release!: () => void;
        const held = new Promise<void>((resolve) => (release = resolve));
        gate.runNamedCommand.mockImplementationOnce((async () => {
            await held;
            return { kind: 'fail', output: 'red', exitCode: 1, log: 'red' };
        }) as never);

        const runId = await startWorkflowRun('wf-dev', 'ATL-2', undefined, { background: true });
        await vi.waitFor(() => expect(gate.runNamedCommand).toHaveBeenCalledTimes(1));
        expect(await runOf(runId)).toMatchObject({ status: 'running', current_node_id: 'check' });

        release();
        await beginsSettled();
        expect((await runOf(runId)).park_reason).toMatch(/^core: red/);
    });

    it('a Script step runs in each repo, logs each under its repo name, and stops at the first red one', async () => {
        await testDb
            .updateTable('workflows')
            .set({
                graph: JSON.stringify({
                    nodes: [node('start', 'start'), { ...node('check', 'script'), command: 'make test', label: 'Tests' }, node('end', 'end')],
                    edges: [edge('start', 'check'), edge('check', 'end')],
                }),
            })
            .where('id', '=', 'wf-dev')
            .execute();
        gate.runNamedCommand.mockResolvedValueOnce({ kind: 'fail', output: 'red', exitCode: 1, log: 'red' } as never);
        const runId = await startWorkflowRun('wf-dev', 'ATL-2');

        expect(gate.runNamedCommand).toHaveBeenCalledTimes(1);
        expect(scriptLog.writeScriptStepLog).toHaveBeenCalledWith(ws, expect.objectContaining({ repoName: 'core', verdict: 'fail' }));
        const run = await runOf(runId);
        expect(run.status).toBe('waiting_for_owner');
        expect(run.park_reason).toMatch(/^core: red/);
    });

    // Wave 11 concern 8: the hint reads the failing repo's host and credential, not the first repo's.
    it("a second repo's failed push parks with a hint built from that repo's host and credential", async () => {
        await testDb
            .insertInto('credentials')
            .values({ id: 'gl-bot', label: 'GitLab bot', host: 'gitlab', kind: 'pat', username: 'u', token_encrypted: 'enc', token_fingerprint: 'fp', scope: 'api', expires_at: null })
            .execute();
        await testDb.updateTable('project_repos').set({ git_url: 'https://gitlab.com/o/web', credential_id: 'gl-bot' }).where('id', '=', 'repo-web').execute();
        git.pushWorktree.mockImplementation((async (path: string) =>
            path.endsWith('web') ? { pushed: false, alreadyUpToDate: false, error: 'remote: HTTP Basic: Access denied' } : { pushed: true, alreadyUpToDate: false }) as never);
        try {
            const runId = await startWorkflowRun('wf-dev', 'ATL-2');
            writeFileSync(join(ws, 'core', 'api.txt'), 'endpoint\n');
            writeFileSync(join(ws, 'web', 'client.txt'), 'client\n');
            await finishStep('completed', 'done');
            await finishStep('completed', 'done');
            const run = await runOf(runId);
            expect(run.park_reason).toMatch(/^web: Push failed: remote: HTTP Basic: Access denied/);
            expect(run.park_hint).toMatchObject({ kind: 'credential_rejected', message: 'GitLab rejected credential "GitLab bot"' });
        } finally {
            git.pushWorktree.mockImplementation((async () => ({ pushed: true, alreadyUpToDate: false })) as never);
        }
    });
});

// Found live: a single-repo Task that needed no change opened a PR holding
// only Atlas's own .gitignore commit.
describe('workflow engine — a single-repo Task with no changes', () => {
    let dir = '';
    beforeEach(() => {
        dir = join(mkdtempSync(join(tmpdir(), 'atlas-single-')), 'wt');
        initRepo(dir);
        git.ensureWorktree.mockResolvedValueOnce({ path: dir, branch: 'atlas/task/ATL-2', freshlyCreated: true } as never);
    });
    afterEach(() => rmSync(dirname(dir), { recursive: true, force: true }));

    it('pushes nothing, opens no PR, and finishes the Task as done', async () => {
        const runId = await startWorkflowRun('wf-dev', 'ATL-2');
        await finishStep('completed', 'done');
        await finishStep('completed', 'done');
        expect(git.pushWorktree).not.toHaveBeenCalled();
        expect(git.openPullRequest).not.toHaveBeenCalled();
        expect(await runOf(runId)).toMatchObject({ status: 'completed', pr_url: null });
        expect(await itemOf('ATL-2')).toMatchObject({ status: 'done' });
    });
});

describe('workflow engine — delivery modes', () => {
    it.each([
        { mode: 'keep local', push_code: false, raises_pr: false, pushed: null, pr: false, cleanup: false, status: 'done' },
        { mode: 'push branch', push_code: true, raises_pr: false, pushed: 'atlas/wf/ATL-2', pr: false, cleanup: true, status: 'done' },
        { mode: 'push + PR', push_code: true, raises_pr: true, pushed: 'atlas/wf/ATL-2', pr: true, cleanup: true, status: 'in_review' },
    ])('$mode: pushes $pushed, PR $pr, cleans the worktree $cleanup', async ({ push_code, raises_pr, pushed, pr, cleanup, status }) => {
        await testDb.updateTable('workflows').set({ push_code, raises_pr }).where('id', '=', 'wf-dev').execute();
        const runId = await startWorkflowRun('wf-dev', 'ATL-2');
        await finishStep('completed', 'done');
        await finishStep('completed', 'done');

        expect(await runOf(runId)).toMatchObject({ status: 'completed' });
        // Every finish goes outward: a PR under "In Review", anything else
        // under "Task Finished" (it used to stay in-app only).
        expect(sendExternal.mock.calls.at(-1)?.[2]).toBe(pr ? 'item.status_changed:in_review' : 'workflow.finished');
        if (pushed) expect(git.pushWorktree).toHaveBeenCalledWith('/tmp/atlas-wf-test', pushed, null, 'p1');
        else expect(git.pushWorktree).not.toHaveBeenCalled();
        expect(git.openPullRequest).toHaveBeenCalledTimes(pr ? 1 : 0);
        // Without a push the worktree + branch are the only copy of the work.
        expect(git.cleanupWorktreeAfterPush).toHaveBeenCalledTimes(cleanup ? 1 : 0);
        expect(await itemOf('ATL-2')).toMatchObject({ status });
    });

    it("names the run's branch after the project's branch prefix", async () => {
        await testDb.updateTable('workflows').set({ push_code: true, raises_pr: false }).where('id', '=', 'wf-dev').execute();
        await testDb.updateTable('projects').set({ branch_prefix: 'acme' }).where('id', '=', 'p1').execute();
        const runId = await startWorkflowRun('wf-dev', 'ATL-2');
        expect(await runOf(runId)).toMatchObject({ branch: 'acme/wf/ATL-2' });
        await finishStep('completed', 'done');
        await finishStep('completed', 'done');
        expect(git.pushWorktree).toHaveBeenCalledWith('/tmp/atlas-wf-test', 'acme/wf/ATL-2', null, 'p1');
    });

    it('a project-level run pushes and opens a PR titled after the workflow', async () => {
        await testDb
            .insertInto('workflows')
            .values({
                id: 'wf-scan',
                project_id: 'p1',
                name: 'Readiness scan',
                input_kind: 'none',
                graph: JSON.stringify({
                    nodes: [node('start', 'start'), node('scout', 'agent', { agent_id: 'agent-coder' }), node('end', 'end')],
                    edges: [edge('start', 'scout'), edge('scout', 'end')],
                }),
            } as never)
            .execute();
        const runId = await startWorkflowRun('wf-scan', null);
        await finishStep('completed', 'done');
        expect(await runOf(runId)).toMatchObject({ status: 'completed', pr_url: 'https://github.com/o/r/pull/7' });
        const title = (git.openPullRequest.mock.calls[0] as unknown as [{ title: string }])[0].title;
        expect(title).toContain('Readiness scan');
    });

    it('a scheduled project run acts for whoever enabled the schedule; a run started by hand does not inherit them', async () => {
        const { user } = await createTestUser({ org_role: 'member' });
        await testDb
            .insertInto('workflows')
            .values({
                id: 'wf-digest',
                project_id: 'p1',
                name: 'Digest',
                input_kind: 'none',
                trigger: 'schedule',
                cron_expr: '0 9 * * *',
                next_run_at: new Date(Date.now() - 60_000).toISOString(),
                run_as_user_id: user.id,
                graph: JSON.stringify({
                    nodes: [node('start', 'start'), node('scout', 'agent', { agent_id: 'agent-coder' }), node('end', 'end')],
                    edges: [edge('start', 'scout'), edge('scout', 'end')],
                }),
            } as never)
            .execute();
        expect(await tickWorkflowDispatch()).toBe(1);
        const fired = await testDb.selectFrom('workflow_runs').select('started_by_user_id').where('workflow_id', '=', 'wf-digest').executeTakeFirstOrThrow();
        expect(fired.started_by_user_id).toBe(user.id);
        await finishStep('completed', 'done');

        const byHand = await startWorkflowRun('wf-digest', null);
        expect((await runOf(byHand)).started_by_user_id).toBeNull();
    });

    it('a scheduled Task workflow drains the Tasks ready at its fire, up to its parallel limit', async () => {
        await testDb
            .updateTable('workflows')
            .set({
                trigger: 'schedule',
                cron_expr: '0 9 * * *',
                next_run_at: new Date(Date.now() - 60_000).toISOString(),
                max_parallel_runs: 2,
            })
            .where('id', '=', 'wf-dev')
            .execute();
        await insertItem({ id: 'ATL-3', type: 'task', project_id: 'p1', title: 'Second', status: 'ready' });
        await insertItem({ id: 'ATL-4', type: 'task', project_id: 'p1', title: 'Third', status: 'ready' });
        await testDb.updateTable('items').set({ workflow_id: 'wf-dev' }).where('id', 'in', ['ATL-2', 'ATL-3', 'ATL-4']).execute();
        await testDb.updateTable('items').set({ repo_ids: JSON.stringify(['repo-a']) as never }).where('id', '=', 'ATL-2').execute();
        await testDb.updateTable('items').set({ repo_ids: JSON.stringify(['repo-b']) as never }).where('id', '=', 'ATL-3').execute();
        await testDb.updateTable('items').set({ repo_ids: JSON.stringify(['repo-c']) as never }).where('id', '=', 'ATL-4').execute();

        expect(await tickWorkflowDispatch()).toBe(2);
        expect(await tickWorkflowDispatch()).toBe(0); // both slots busy
        await finishStep('completed', 'asked_question', 'unclear'); // one parks → its slot frees
        expect(await tickWorkflowDispatch()).toBe(1);
    });

    it('push_to_default pushes the run straight to the default branch and opens no PR', async () => {
        await testDb.updateTable('workflows').set({ push_to_default: true, raises_pr: false }).where('id', '=', 'wf-dev').execute();
        const runId = await startWorkflowRun('wf-dev', 'ATL-2');
        expect(git.ensureWorktree).toHaveBeenCalledWith(expect.objectContaining({ pushUpstream: false }));
        await finishStep('completed', 'done');
        await finishStep('completed', 'done');

        expect(git.pushWorktree).toHaveBeenCalledWith('/tmp/atlas-wf-test', 'main', null, 'p1');
        expect(git.openPullRequest).not.toHaveBeenCalled();
        expect(await runOf(runId)).toMatchObject({ status: 'completed', pr_url: null });
        expect(await itemOf('ATL-2')).toMatchObject({ status: 'done' });
    });
});


describe('workflow engine — generic git delivers to "branch pushed"', () => {
    const links = () => testDb.selectFrom('item_external_links').selectAll().where('item_id', '=', 'ATL-2').execute();
    async function runToEnd(): Promise<string> {
        const runId = await startWorkflowRun('wf-dev', 'ATL-2');
        await finishStep('completed', 'done');
        await finishStep('completed', 'done');
        return runId;
    }
    beforeEach(async () => {
        await testDb.updateTable('workflows').set({ push_code: true, raises_pr: true }).where('id', '=', 'wf-dev').execute();
        await testDb.updateTable('project_repos').set({ git_url: 'https://git.example.com/acme/api.git' }).where('id', '=', 'p1').execute();
    });

    it('c) a generic repo pushes, opens no PR, stores the branch link, comments the receipt and goes to review', async () => {
        await testDb
            .updateTable('project_repos')
            .set({ branch_url_template: 'https://git.example.com/{owner}/{repo}/src/branch/{branch}' })
            .where('id', '=', 'p1')
            .execute();
        const runId = await runToEnd();

        expect(git.pushWorktree).toHaveBeenCalledWith('/tmp/atlas-wf-test', 'atlas/wf/ATL-2', null, 'p1');
        expect(git.openPullRequest).not.toHaveBeenCalled();
        const run = await runOf(runId);
        expect(run).toMatchObject({ status: 'completed', pr_url: null });
        const task = await testDb.selectFrom('items').select(['status', 'pr_url']).where('id', '=', 'ATL-2').executeTakeFirstOrThrow();
        expect(task).toEqual({ status: 'in_review', pr_url: null });
        expect(await links()).toEqual([
            expect.objectContaining({ link_kind: 'branch', url: 'https://git.example.com/acme/api/src/branch/atlas/wf/ATL-2', external_ref: 'atlas/wf/ATL-2', title: 'repo: atlas/wf/ATL-2' }),
        ]);
        const comment = (await commentsService.list('task', 'ATL-2')).find((c) => c.body.includes('**Branch pushed**'));
        expect(comment?.body).toContain('- repo: `atlas/wf/ATL-2` — https://git.example.com/acme/api/src/branch/atlas/wf/ATL-2');
        expect(comment?.body).toContain('## Run receipt');
        expect(comment).toMatchObject({ author: 'agent', agent_id: null });
        expect(sendExternal.mock.calls.at(-1)?.[1]).toContain('Branch pushed: atlas/wf/ATL-2');
        expect(sendExternal.mock.calls.at(-1)?.[2]).toBe('item.status_changed:in_review');
    });

    it('d) without a template there is no link, and the Task still goes to review', async () => {
        await runToEnd();
        expect(git.openPullRequest).not.toHaveBeenCalled();
        expect(await links()).toEqual([]);
        expect(await itemOf('ATL-2')).toMatchObject({ status: 'in_review' });
        const comment = (await commentsService.list('task', 'ATL-2')).find((c) => c.body.includes('**Branch pushed**'));
        expect(comment?.body).toContain('- repo: `atlas/wf/ATL-2`\n');
    });

    it('a resume after the cleanup threw posts the branch receipt once', async () => {
        git.cleanupWorktreeAfterPush.mockRejectedValueOnce(new Error('EBUSY: worktree locked'));
        const runId = await runToEnd();
        expect((await runOf(runId)).status).not.toBe('completed');
        await resumeWorkflowRun(runId);
        expect(await runOf(runId)).toMatchObject({ status: 'completed' });
        const receipts = (await commentsService.list('task', 'ATL-2')).filter((c) => c.body.includes('**Branch pushed**'));
        expect(receipts).toHaveLength(1);
    });

    it('a push-only workflow on a generic repo is done, with no branch comment', async () => {
        await testDb.updateTable('workflows').set({ raises_pr: false }).where('id', '=', 'wf-dev').execute();
        await runToEnd();
        expect(await itemOf('ATL-2')).toMatchObject({ status: 'done' });
        expect((await commentsService.list('task', 'ATL-2')).some((c) => c.body.includes('**Branch pushed**'))).toBe(false);
    });
});

describe('workflow engine — script steps', () => {
    // Start -> Coder -> [script] -> End, with the script failing to a fixer
    // that loops back to it. The Owner typed the command; no agent is
    // dispatched to choose it.
    function scriptGraph(opts: { command?: string; withFixer?: boolean } = {}): IWorkflowGraph {
        const { command = 'npm run build', withFixer = true } = opts;
        const nodes = [
            node('start', 'start'),
            node('coder', 'agent', { agent_id: 'agent-coder' }),
            { ...node('build', 'script'), command, label: 'Build' },
            node('end', 'end'),
        ];
        const edges = [edge('start', 'coder'), edge('coder', 'build'), edge('build', 'end')];
        if (withFixer) {
            nodes.splice(3, 0, node('fixer', 'agent', { agent_id: 'agent-reviewer' }));
            edges.push(edge('build', 'fixer', 'fail'), edge('fixer', 'build'));
        }
        return { nodes, edges } as unknown as IWorkflowGraph;
    }

    const buildRows = (runId: string) =>
        testDb
            .selectFrom('run_gate_results')
            .select(['node_id', 'script_id', 'command', 'verdict', 'output_tail'])
            .where('workflow_run_id', '=', runId)
            .where('node_id', 'is not', null)
            .orderBy('created_at', 'asc')
            .execute();

    beforeEach(async () => {
        await testDb.deleteFrom('workflows').where('id', '=', 'wf-script').execute();
        await insertWorkflow('wf-script', { graph: JSON.stringify(scriptGraph()) });
        scriptLog.writeScriptStepLog.mockClear();
    });

    it('runs the typed command with no AI dispatched for the step, and records the verdict', async () => {
        gate.runNamedCommand.mockResolvedValue({ kind: 'pass' } as never);
        const runId = await startWorkflowRun('wf-script', 'ATL-2');
        await finishStep('completed', 'done'); // coder -> build

        expect(gate.runNamedCommand).toHaveBeenCalledWith(
            expect.objectContaining({ repoPath: '/tmp/atlas-wf-test', command: 'npm run build' }),
        );
        // Only the coder was spawned: the Script step is Atlas running a command.
        expect(spawned).toHaveLength(1);
        expect(await buildRows(runId)).toEqual([
            { node_id: 'build', script_id: 'build', command: 'npm run build', verdict: 'pass', output_tail: null },
        ]);
        expect(await runOf(runId)).toMatchObject({ status: 'completed' });
    });

    it('writes the whole output of a step to its log, pass or fail', async () => {
        gate.runNamedCommand.mockResolvedValueOnce({ kind: 'fail', output: 'tail', exitCode: 1, log: 'the whole red log' } as never);
        await startWorkflowRun('wf-script', 'ATL-2');
        await finishStep('completed', 'done');

        expect(scriptLog.writeScriptStepLog).toHaveBeenCalledWith(
            expect.any(String),
            expect.objectContaining({
                stepId: 'build',
                stepLabel: 'Build',
                command: 'npm run build',
                verdict: 'fail',
                exitCode: 1,
                log: 'the whole red log',
            }),
        );
    });

    it('keeps a copy of each attempt under the workspace folder, and points the run at it', async () => {
        const saved = process.env['ATLAS_WORKSPACE_PATH'];
        process.env['ATLAS_WORKSPACE_PATH'] = '/tmp/atlas-ws-test';
        try {
            gate.runNamedCommand.mockResolvedValueOnce({ kind: 'pass', log: 'green' } as never);
            const runId = await startWorkflowRun('wf-script', 'ATL-2');
            await finishStep('completed', 'done');

            const roots = scriptLog.writeScriptStepLog.mock.calls.map((c) => String(c[0]));
            expect(roots.some((r) => r.startsWith(join('/tmp/atlas-ws-test', 'check-logs', runId)))).toBe(true);
            expect((await buildRows(runId))[0]).toMatchObject({ verdict: 'pass' });
        } finally {
            process.env['ATLAS_WORKSPACE_PATH'] = saved;
        }
    });

    it('routes a red command down the fail edge to the fixer', async () => {
        gate.runNamedCommand.mockResolvedValueOnce({ kind: 'fail', output: 'red', exitCode: 1, log: 'red' } as never);
        const runId = await startWorkflowRun('wf-script', 'ATL-2');
        await finishStep('completed', 'done'); // coder -> build (red) -> fixer
        expect(spawned.at(-1)?.nodeId).toBe('fixer');

        await finishStep('completed', 'done'); // fixer -> build again (green)
        expect((await buildRows(runId)).map((r) => r.verdict)).toEqual(['fail', 'pass']);
        expect(await runOf(runId)).toMatchObject({ status: 'completed', loop_count: 1 });
    });

    it('parks, without running anything, when the step was saved with no command', async () => {
        await testDb.deleteFrom('workflows').where('id', '=', 'wf-script').execute();
        await insertWorkflow('wf-script', { graph: JSON.stringify(scriptGraph({ command: '' })) });
        const runId = await startWorkflowRun('wf-script', 'ATL-2');
        await finishStep('completed', 'done');

        expect(gate.runNamedCommand).not.toHaveBeenCalled();
        const run = await runOf(runId);
        expect(run).toMatchObject({ status: 'waiting_for_owner', parked_node_id: 'build' });
        expect(String(run?.park_reason)).toContain('has no command');
        expect(await parkKind(runId)).toBe('wiring_gap');
    });

    it('parks — and does NOT fail — when the command could not run at all', async () => {
        // A missing binary or a timeout is absence of evidence. If this took the
        // failure path, a misconfigured step would look identical to a red suite.
        gate.runNamedCommand.mockResolvedValueOnce({
            kind: 'unavailable',
            reason: 'the check timed out after 600000ms',
        } as never);
        const runId = await startWorkflowRun('wf-script', 'ATL-2');
        await finishStep('completed', 'done');

        const run = await runOf(runId);
        expect(run).toMatchObject({ status: 'waiting_for_owner', parked_node_id: 'build' });
        expect(String(run?.park_reason)).toContain('could not run');
        expect(String(run?.park_reason)).toContain('not a failure');
        expect(await parkKind(runId)).toBe('check_unavailable');
        expect((await buildRows(runId))[0]).toMatchObject({ verdict: 'unavailable' });
    });

    it('routes needs_review down the fail edge — a missing baseline is not breakage', async () => {
        gate.runNamedCommand.mockResolvedValueOnce({
            kind: 'needs_review',
            output: 'ATLAS_GATE_NEEDS_REVIEW\nno baseline',
            exitCode: 1,
            log: 'ATLAS_GATE_NEEDS_REVIEW\nno baseline',
        } as never);
        const runId = await startWorkflowRun('wf-script', 'ATL-2');
        await finishStep('completed', 'done');

        expect(spawned.at(-1)?.nodeId).toBe('fixer');
        expect((await buildRows(runId))[0]).toMatchObject({ verdict: 'needs_review' });
    });

    it('parks once the command is still red past max_loops', async () => {
        gate.runNamedCommand.mockResolvedValue({ kind: 'fail', output: 'still red', exitCode: 1, log: 'still red' } as never);
        const runId = await startWorkflowRun('wf-script', 'ATL-2');
        await finishStep('completed', 'done'); // coder -> build (red #1) -> fixer
        await finishStep('completed', 'done'); // fixer -> build (red #2)
        await finishStep('completed', 'done'); // fixer -> build (red #3) -> over max_loops (2)

        const run = await runOf(runId);
        expect(run).toMatchObject({ status: 'waiting_for_owner' });
        expect(String(run?.park_reason)).toContain('Loop limit reached');
        expect(await parkKind(runId)).toBe('loop_limit');
    });

    it('parks rather than passing when a red command has nowhere to route', async () => {
        await testDb.deleteFrom('workflows').where('id', '=', 'wf-script').execute();
        await insertWorkflow('wf-script', { graph: JSON.stringify(scriptGraph({ withFixer: false })) });
        gate.runNamedCommand.mockResolvedValue({ kind: 'fail', output: 'red with no fixer', exitCode: 1, log: 'red' } as never);
        const runId = await startWorkflowRun('wf-script', 'ATL-2');
        await finishStep('completed', 'done');

        const run = await runOf(runId);
        expect(run).toMatchObject({ status: 'waiting_for_owner' });
        expect(String(run?.park_reason)).toContain('red with no fixer');
        expect(await parkKind(runId)).toBe('gate_failed');
    });
});

describe('workflow engine — Sub-tasks steps', () => {
    // Start → Planner → Sub-tasks (catch-all → wf-build) → Sub-tasks (qa → wf-test) → End.
    function taskGraph(): IWorkflowGraph {
        return {
            nodes: [
                node('start', 'start'),
                node('planner', 'agent', { agent_id: 'agent-coder' }),
                node('build', 'subtasks', { sub_workflow_id: 'wf-build' }),
                node('test', 'subtasks', { sub_workflow_id: 'wf-test', label: 'qa' }),
                node('end', 'end'),
            ],
            edges: [edge('start', 'planner'), edge('planner', 'build'), edge('build', 'test'), edge('test', 'end')],
        };
    }

    async function subTask(id: string, title: string, labels: string[] = [], status: IssueStatus = 'ready'): Promise<void> {
        await insertItem({ id, type: 'sub_task', project_id: 'p1', parent_id: 'ATL-2', parent_type: 'task', title, status });
        await testDb.updateTable('items').set({ labels: JSON.stringify(labels) as never }).where('id', '=', id).execute();
    }

    const childOf = (itemId: string) =>
        testDb.selectFrom('workflow_runs').selectAll().where('item_id', '=', itemId).orderBy('started_at', 'desc').executeTakeFirstOrThrow();

    beforeEach(async () => {
        await insertWorkflow('wf-build', { input_kind: 'sub_task' });
        await insertWorkflow('wf-test', { input_kind: 'sub_task' });
        await insertWorkflow('wf-task', { graph: JSON.stringify(taskGraph()) });
    });

    it('works each sub-task one at a time in the Task worktree, by label, and delivers one PR listing them', async () => {
        await subTask('ATL-11', 'Add login', ['dev']);
        await subTask('ATL-12', 'Fix typo');
        await subTask('ATL-13', 'Add login [QA]', ['qa']);
        await subTask('ATL-14', 'Shipped already', [], 'done');
        const runId = await startWorkflowRun('wf-task', 'ATL-2');
        await finishStep('completed', 'done'); // planner → build: ATL-11

        const first = await childOf('ATL-11');
        expect(first).toMatchObject({
            workflow_id: 'wf-build',
            parent_workflow_run_id: runId,
            parent_node_id: 'build',
            branch: 'atlas/wf/ATL-2',
            worktree_path: '/tmp/atlas-wf-test',
            status: 'running',
        });
        expect(await itemOf('ATL-11')).toMatchObject({ status: 'in_progress', assignee_agent_id: 'agent-coder' });
        expect(await runOf(runId)).toMatchObject({ status: 'running', current_node_id: 'build' });

        await finishStep('completed', 'done'); // coder → review
        await finishStep('completed', 'done'); // ATL-11 done → ATL-12
        expect(await itemOf('ATL-11')).toMatchObject({ status: 'in_review' });
        expect(await runOf(first.id)).toMatchObject({ status: 'completed' });
        expect((await childOf('ATL-12')).workflow_id).toBe('wf-build');

        await finishStep('completed', 'done');
        await finishStep('completed', 'done'); // ATL-12 done → test step: ATL-13
        expect((await childOf('ATL-13')).workflow_id).toBe('wf-test');
        await finishStep('completed', 'done');
        await finishStep('completed', 'done'); // ATL-13 done → End

        expect(spawned.map((st) => st.nodeId)).toEqual(['planner', 'coder', 'review', 'coder', 'review', 'coder', 'review']);
        expect(git.ensureWorktree).toHaveBeenCalledTimes(1);
        expect(git.pushWorktree).toHaveBeenCalledTimes(1);
        expect(git.openPullRequest).toHaveBeenCalledTimes(1);
        const prBody = (git.openPullRequest.mock.calls[0] as unknown as [{ body: string }])[0].body;
        expect(prBody).toMatch(/\n---\nDelivered by \[Atlas\]\(.*\), by \[SSPART\]\(.*\)$/);
        expect(prBody).toContain('## Sub-tasks');
        for (const id of ['ATL-11', 'ATL-12', 'ATL-13']) expect(prBody).toContain(`**${id}**`);
        expect(prBody).not.toContain('ATL-14');
        expect(prBody).toContain('## Run receipt');
        expect(await runOf(runId)).toMatchObject({ status: 'completed', pr_url: 'https://github.com/o/r/pull/7' });
        expect(await itemOf('ATL-2')).toMatchObject({ status: 'in_review' });
        expect(await itemOf('ATL-14')).toMatchObject({ status: 'done' });
    });

    it('a sub-task that asks parks the Task run; the reply on the sub-task resumes both', async () => {
        await subTask('ATL-11', 'Add login');
        const runId = await startWorkflowRun('wf-task', 'ATL-2');
        await finishStep('completed', 'done');
        await finishStep('completed', 'asked_question', 'Which database?');

        const child = await childOf('ATL-11');
        expect(child).toMatchObject({ status: 'waiting_for_owner', parked_node_id: 'coder' });
        expect(await runOf(runId)).toMatchObject({
            status: 'waiting_for_owner',
            parked_node_id: 'build',
            park_reason: 'Sub-task ATL-11 is waiting for you: Which database?',
        });
        expect(await parkKind(runId)).toBe('subtask_waiting');
        expect(await itemOf('ATL-11')).toMatchObject({ status: 'waiting_for_info' });
        expect(await itemOf('ATL-2')).toMatchObject({ status: 'waiting_for_info' });
        expect(await parkComments('task', 'ATL-2')).toHaveLength(0);

        await commentsService.create({ author: 'owner', issue_type: 'sub_task', issue_id: 'ATL-11', body: 'Postgres.' });
        await vi.waitFor(async () => expect(spawned).toHaveLength(3));
        expect(spawned.at(-1)?.nodeId).toBe('coder');
        expect(await runOf(child.id)).toMatchObject({ status: 'running', current_node_id: 'coder' });
        expect(await runOf(runId)).toMatchObject({ status: 'running', current_node_id: 'build', park_reason: null });
        expect(await itemOf('ATL-2')).toMatchObject({ status: 'in_progress' });
        // The sub-task's run shares the Task worktree; only the Task run refreshes it.
        expect(git.ensureWorktree).toHaveBeenCalledTimes(1);
    });

    it('a reply on the Task resumes the sub-task that is waiting', async () => {
        await subTask('ATL-11', 'Add login');
        const runId = await startWorkflowRun('wf-task', 'ATL-2');
        await finishStep('completed', 'done');
        await finishStep('completed', 'asked_question', 'Which database?');
        const child = await childOf('ATL-11');

        await commentsService.create({ author: 'owner', issue_type: 'task', issue_id: 'ATL-2', body: 'Postgres.' });
        // The reply resumes in the background: the child flips to running a few awaits before its step spawns.
        await vi.waitFor(() => expect(spawned.map((st) => st.nodeId)).toEqual(['planner', 'coder', 'coder']));
        expect(await runOf(child.id)).toMatchObject({ status: 'running' });
        expect(await runOf(runId)).toMatchObject({ status: 'running', current_node_id: 'build' });
        expect(await itemOf('ATL-11')).toMatchObject({ status: 'in_progress' });
    });

    it('stopping a sub-task step stops the whole Task run and opens no PR', async () => {
        await subTask('ATL-11', 'Add login');
        const runId = await startWorkflowRun('wf-task', 'ATL-2');
        await finishStep('completed', 'done');
        const child = await childOf('ATL-11');
        await finishStep('cancelled', null);

        expect(await runOf(runId)).toMatchObject({ status: 'cancelled' });
        expect(await runOf(child.id)).toMatchObject({ status: 'cancelled' });
        expect(git.pushWorktree).toHaveBeenCalledTimes(1);
        expect(git.openPullRequest).not.toHaveBeenCalled();
        expect(await itemOf('ATL-2')).toMatchObject({ status: 'waiting_for_info' });
        expect(await itemOf('ATL-11')).toMatchObject({ status: 'waiting_for_info' });
    });

    it('reconcile leaves a Task run alone while its sub-task runs, and parks both when that step dies', async () => {
        await subTask('ATL-11', 'Add login');
        const runId = await startWorkflowRun('wf-task', 'ATL-2');
        await finishStep('completed', 'done');
        const later = new Date(Date.now() + 11 * 60 * 1000);
        expect(await reconcileWorkflowRuns(later)).toBe(0);

        // reason: the sub-task's coder step is the last one spawned
        await testDb.updateTable('agent_runs').set({ status: 'error' }).where('id', '=', spawned.at(-1)!.runId).execute();
        expect(await reconcileWorkflowRuns(later)).toBe(1);
        expect(await childOf('ATL-11')).toMatchObject({ status: 'waiting_for_owner' });
        expect(await runOf(runId)).toMatchObject({ status: 'waiting_for_owner', parked_node_id: 'build' });
    });

    it('runs sub-tasks in the Owner’s hand-set order, then the unordered ones oldest first', async () => {
        await subTask('ATL-11', 'First created');
        await subTask('ATL-12', 'Second created');
        await subTask('ATL-13', 'Third created');
        await testDb.updateTable('items').set({ sort_order: 0 }).where('id', '=', 'ATL-13').execute();
        await testDb.updateTable('items').set({ sort_order: 1 }).where('id', '=', 'ATL-12').execute();
        await startWorkflowRun('wf-task', 'ATL-2');
        await finishStep('completed', 'done'); // planner
        const order: string[] = [];
        for (let i = 0; i < 3; i++) {
            const running = await testDb.selectFrom('workflow_runs').select('item_id').where('parent_workflow_run_id', 'is not', null).where('status', '=', 'running').executeTakeFirstOrThrow();
            order.push(running.item_id ?? '');
            await finishStep('completed', 'done');
            await finishStep('completed', 'done');
        }
        expect(order).toEqual(['ATL-13', 'ATL-12', 'ATL-11']);
    });

    it('picks up a sub-task created while the step is still working', async () => {
        await subTask('ATL-11', 'Add login');
        const runId = await startWorkflowRun('wf-task', 'ATL-2');
        await finishStep('completed', 'done');
        await finishStep('completed', 'done');
        await subTask('ATL-15', 'Follow-up fix'); // created while ATL-11 is in review
        await finishStep('completed', 'done'); // ATL-11 done → ATL-15 next, same step

        expect(await childOf('ATL-15')).toMatchObject({ status: 'running', parent_node_id: 'build' });
        await finishStep('completed', 'done');
        await finishStep('completed', 'done');
        expect(await runOf(runId)).toMatchObject({ status: 'completed', loop_count: 0 });
    });

    it('End sends the run back to the step that claims a late sub-task', async () => {
        const graph = taskGraph();
        graph.nodes = [...graph.nodes.filter((n) => n.id !== 'test'), node('final', 'agent', { agent_id: 'agent-reviewer' })];
        graph.edges = [edge('start', 'planner'), edge('planner', 'build'), edge('build', 'final'), edge('final', 'end')];
        await testDb.updateTable('workflows').set({ graph: JSON.stringify(graph) }).where('id', '=', 'wf-task').execute();
        await subTask('ATL-11', 'Add login');
        const runId = await startWorkflowRun('wf-task', 'ATL-2');
        await finishStep('completed', 'done');
        await finishStep('completed', 'done');
        await finishStep('completed', 'done'); // ATL-11 done → build passes → final
        expect(spawned.at(-1)?.nodeId).toBe('final');

        await subTask('ATL-15', 'Fix the final reviewer found');
        await finishStep('completed', 'done'); // final → End gate → back to build
        expect(await runOf(runId)).toMatchObject({ status: 'running', current_node_id: 'build', gate_rounds: 1, loop_count: 0 });
        expect((await childOf('ATL-15')).status).toBe('running');
        await finishStep('completed', 'done');
        await finishStep('completed', 'done'); // ATL-15 done → final again
        await finishStep('completed', 'done'); // → End
        expect(await runOf(runId)).toMatchObject({ status: 'completed' });
        expect(git.openPullRequest).toHaveBeenCalledTimes(1);
    });

    it('End parks when an open sub-task matches no Sub-tasks step', async () => {
        const graph = taskGraph();
        graph.nodes = graph.nodes.filter((n) => n.id !== 'build');
        graph.edges = [edge('start', 'planner'), edge('planner', 'test'), edge('test', 'end')];
        await testDb.updateTable('workflows').set({ graph: JSON.stringify(graph) }).where('id', '=', 'wf-task').execute();
        await subTask('ATL-12', 'Unlabelled');
        const runId = await startWorkflowRun('wf-task', 'ATL-2');
        await finishStep('completed', 'done');

        expect(await runOf(runId)).toMatchObject({ status: 'waiting_for_owner', parked_node_id: 'end' });
        expect((await runOf(runId)).park_reason).toContain('ATL-12');
        expect(await parkKind(runId)).toBe('wiring_gap');
        expect(git.pushWorktree).not.toHaveBeenCalled();
    });

    it('a sub-task workflow never runs on its own, and a Task workflow never runs on a sub-task', async () => {
        await subTask('ATL-11', 'Add login');
        await expect(startWorkflowRun('wf-build', 'ATL-11')).rejects.toBeInstanceOf(WorkflowStartError);
        await expect(startWorkflowRun('wf-task', 'ATL-11')).rejects.toBeInstanceOf(WorkflowStartError);
    });

    it('an Owner step inside a sub-workflow parks the sub-task and the Task until you answer', async () => {
        const withOwner = devGraph();
        withOwner.edges = [edge('start', 'owner'), edge('owner', 'coder'), edge('coder', 'review'), edge('review', 'end')];
        await testDb.updateTable('workflows').set({ graph: JSON.stringify(withOwner) }).where('id', '=', 'wf-build').execute();
        await subTask('ATL-11', 'Add login');
        const runId = await startWorkflowRun('wf-task', 'ATL-2');
        await finishStep('completed', 'done'); // planner → build → child parks at its Owner step

        expect(await childOf('ATL-11')).toMatchObject({ status: 'waiting_for_owner', parked_node_id: 'owner' });
        expect(await runOf(runId)).toMatchObject({ status: 'waiting_for_owner', parked_node_id: 'build' });
        await commentsService.create({ author: 'owner', issue_type: 'task', issue_id: 'ATL-2', body: 'Go ahead.' });
        await vi.waitFor(async () => expect(spawned.at(-1)?.nodeId).toBe('coder'));
        expect(await childOf('ATL-11')).toMatchObject({ status: 'running', current_node_id: 'coder' });
    });

    it('a sub-workflow’s fail loop is bounded by its own max_loops and parks the Task', async () => {
        await testDb.updateTable('workflows').set({ max_loops: 1 }).where('id', '=', 'wf-build').execute();
        await subTask('ATL-11', 'Add login');
        const runId = await startWorkflowRun('wf-task', 'ATL-2');
        await finishStep('completed', 'done'); // planner
        await finishStep('completed', 'done'); // coder
        await finishStep('completed', 'rejected', 'tests missing'); // loop 1 → coder
        await finishStep('completed', 'done'); // coder
        await finishStep('completed', 'rejected', 'still missing'); // loop 2 > 1

        expect(await childOf('ATL-11')).toMatchObject({ status: 'waiting_for_owner', loop_count: 1 });
        expect((await runOf(runId)).park_reason).toContain('Loop limit reached');
        expect(await parkKind(runId)).toBe('subtask_waiting');
        expect(git.openPullRequest).not.toHaveBeenCalled();
    });

    it('the Resume button on a Task run resumes the sub-task that is waiting', async () => {
        await subTask('ATL-11', 'Add login');
        const runId = await startWorkflowRun('wf-task', 'ATL-2');
        await finishStep('completed', 'done');
        await finishStep('completed', 'asked_question', 'Which database?');

        await resumeWorkflowRun(runId);
        expect(await childOf('ATL-11')).toMatchObject({ status: 'running', current_node_id: 'coder' });
        expect(await runOf(runId)).toMatchObject({ status: 'running' });
        expect(spawned.map((st) => st.nodeId)).toEqual(['planner', 'coder', 'coder']);
    });

    it('the project setup runs once per Task, not once per sub-task', async () => {
        await subTask('ATL-11', 'First');
        await subTask('ATL-12', 'Second');
        const runId = await startWorkflowRun('wf-task', 'ATL-2');
        // The planner is the first step in the worktree: it runs the setup.
        expect(spawned[0]).toMatchObject({ nodeId: 'planner', skipSetup: false });
        await finishStep('completed', 'done');
        expect((await runOf(runId)).setup_done).toBe(true);
        for (let i = 0; i < 4; i++) await finishStep('completed', 'done');
        expect(spawned.slice(1).map((st) => st.skipSetup)).toEqual([true, true, true, true]);
    });

    it('a Task whose sub-tasks are all done already goes straight past the step', async () => {
        await subTask('ATL-11', 'Shipped', [], 'done');
        await subTask('ATL-12', 'Reviewed', [], 'in_review');
        const runId = await startWorkflowRun('wf-task', 'ATL-2');
        await finishStep('completed', 'done');
        expect(await runOf(runId)).toMatchObject({ status: 'completed' });
        expect(spawned.map((st) => st.nodeId)).toEqual(['planner']);
    });

    it('continuing after review runs only the open sub-tasks, on the same branch, into the same PR', async () => {
        await subTask('ATL-11', 'Add login');
        const first = await startWorkflowRun('wf-task', 'ATL-2');
        await finishStep('completed', 'done'); // planner
        await finishStep('completed', 'done'); // coder
        await testDb.updateTable('agent_runs').set({ total_cost_usd: 0.25 }).execute();
        await finishStep('completed', 'done'); // review → End
        expect(await runOf(first)).toMatchObject({ status: 'completed' });
        expect(await itemOf('ATL-2')).toMatchObject({ status: 'in_review' });

        // The Owner checks the branch and files a fix.
        await subTask('ATL-15', 'Fix the empty-password crash');
        const again = await startWorkflowRun('wf-task', 'ATL-2', undefined, { fromSubtasks: true });
        expect(spawned.slice(3).map((st) => st.nodeId)).toEqual(['coder']); // no planner this time
        expect((await childOf('ATL-15')).parent_workflow_run_id).toBe(again);
        await finishStep('completed', 'done');
        await testDb.updateTable('agent_runs').set({ total_cost_usd: 0.25 }).where('total_cost_usd', 'is', null).execute();
        await finishStep('completed', 'done');

        expect(await runOf(again)).toMatchObject({ status: 'completed', branch: 'atlas/wf/ATL-2' });
        expect(await itemOf('ATL-11')).toMatchObject({ status: 'in_review' }); // not rebuilt
        expect(git.openPullRequest).toHaveBeenCalledTimes(2);
        const branches = git.openPullRequest.mock.calls.map((c) => (c as unknown as [{ branch: string }])[0].branch);
        expect(new Set(branches)).toEqual(new Set(['atlas/wf/ATL-2']));
        // The refreshed description still lists the first round's sub-task.
        const body = (git.openPullRequest.mock.calls[1] as unknown as [{ body: string }])[0].body;
        expect(body).toContain('**ATL-11**');
        expect(body).toContain('**ATL-15**');
        // The receipt is rewritten too: the second round's runs add to the Task's cost.
        expect((git.openPullRequest.mock.calls[0] as unknown as [{ body: string }])[0].body).toContain('**Total: $0.75** across 3 agent runs.');
        expect(body).toContain('**Total: $1.25** across 5 agent runs.');
    });

    it('refuses to continue a workflow that has no Sub-tasks step', async () => {
        await expect(startWorkflowRun('wf-dev', 'ATL-2', undefined, { fromSubtasks: true })).rejects.toThrow(
            'This workflow has no Sub-tasks step to continue from',
        );
    });

    it('resuming a run that is already running is not an error; a finished run still refuses', async () => {
        const runId = await startWorkflowRun('wf-dev', 'ATL-2');
        await expect(resumeWorkflowRun(runId)).resolves.toBeUndefined();
        await testDb.updateTable('workflow_runs').set({ status: 'completed' }).where('id', '=', runId).execute();
        await expect(resumeWorkflowRun(runId)).rejects.toBeInstanceOf(WorkflowStartError);
    });

    it('dispatch runs up to max_parallel_runs Tasks at once, when they are in different repos', async () => {
        await testDb.updateTable('workflows').set({ trigger: 'item_ready', max_parallel_runs: 2 }).where('id', '=', 'wf-dev').execute();
        await insertItem({ id: 'ATL-3', type: 'task', project_id: 'p1', title: 'Second', status: 'ready' });
        await insertItem({ id: 'ATL-4', type: 'task', project_id: 'p1', title: 'Third', status: 'ready' });
        await testDb.updateTable('items').set({ workflow_id: 'wf-dev' }).where('id', 'in', ['ATL-2', 'ATL-3', 'ATL-4']).execute();
        await testDb.updateTable('items').set({ repo_ids: JSON.stringify(['repo-a']) as never }).where('id', '=', 'ATL-2').execute();
        await testDb.updateTable('items').set({ repo_ids: JSON.stringify(['repo-b']) as never }).where('id', '=', 'ATL-3').execute();
        await testDb.updateTable('items').set({ repo_ids: JSON.stringify(['repo-c']) as never }).where('id', '=', 'ATL-4').execute();

        expect(await tickWorkflowDispatch()).toBe(2);
        expect(await tickWorkflowDispatch()).toBe(0);
    });

    it('one Task at a time per repo: a second Task in the same repo waits until the first is no longer running', async () => {
        await testDb.updateTable('workflows').set({ trigger: 'item_ready', max_parallel_runs: 2 }).where('id', '=', 'wf-dev').execute();
        await insertItem({ id: 'ATL-3', type: 'task', project_id: 'p1', title: 'Second', status: 'ready' });
        await testDb.updateTable('items').set({ workflow_id: 'wf-dev', repo_ids: JSON.stringify(['shared-repo']) as never }).where('id', 'in', ['ATL-2', 'ATL-3']).execute();

        expect(await tickWorkflowDispatch()).toBe(1);
        expect(await tickWorkflowDispatch()).toBe(0);
        // The first Task's run finishes: the repo is free and the second starts.
        await testDb.updateTable('workflow_runs').set({ status: 'completed' }).where('item_id', '=', 'ATL-2').execute();
        expect(await tickWorkflowDispatch()).toBe(1);
    });
});

describe('manual start and one Task per repo', () => {
    beforeEach(async () => {
        // p1's own repo (id 'p1') is the project's first, and ATL-2/ATL-3 name it; repo-2 is its second.
        await testDb.insertInto('project_repos').values({ id: 'repo-2', project_id: 'p1', name: 'second', git_url: '', git_path: '/tmp/repo-2', position: 1 }).execute();
        await insertItem({ id: 'ATL-3', type: 'task', project_id: 'p1', title: 'Second', status: 'ready' });
        await insertItem({ id: 'ATL-4', type: 'task', project_id: 'p1', title: 'No repos', status: 'ready', repo_ids: [] });
    });

    it('a) refuses a manual start while another Task holds the repo', async () => {
        await startWorkflowRun('wf-dev', 'ATL-2');
        await expect(startWorkflowRun('wf-dev', 'ATL-3')).rejects.toMatchObject({
            name: 'WorkflowStartError',
            code: 'conflict',
            message: 'Task is running in the same repo. Wait for it to finish, or stop it.',
        });
    });

    it('b) refuses Continue (fromSubtasks) the same way', async () => {
        await insertWorkflow('wf-sub', { input_kind: 'sub_task' });
        await insertWorkflow('wf-task', {
            graph: JSON.stringify({
                nodes: [node('start', 'start'), node('build', 'subtasks', { sub_workflow_id: 'wf-sub' }), node('end', 'end')],
                edges: [edge('start', 'build'), edge('build', 'end')],
            }),
        });
        await startWorkflowRun('wf-dev', 'ATL-2');
        await expect(startWorkflowRun('wf-task', 'ATL-3', undefined, { fromSubtasks: true })).rejects.toMatchObject({ code: 'conflict' });
    });

    it("c) a Task with no repo_ids holds the project's first repo", async () => {
        const runA = await startWorkflowRun('wf-dev', 'ATL-2');
        await expect(startWorkflowRun('wf-dev', 'ATL-4')).rejects.toMatchObject({ code: 'conflict' });

        // The other way round: ATL-4 running, ATL-2 (first repo) queued → dispatch does not pick it.
        await testDb.updateTable('workflow_runs').set({ status: 'completed' }).where('id', '=', runA).execute();
        await startWorkflowRun('wf-dev', 'ATL-4');
        await testDb.updateTable('workflows').set({ trigger: 'item_ready', max_parallel_runs: 2 }).where('id', '=', 'wf-dev').execute();
        await testDb.updateTable('items').set({ status: 'ready', workflow_id: 'wf-dev', owner_user_id: 'owner-1' }).where('id', '=', 'ATL-2').execute();
        expect(await tickWorkflowDispatch()).toBe(0);
        // Not picked and then refused (which would tell its owner): a queued Task waits quietly.
        expect(sendExternal.mock.calls.map((c) => c[2])).not.toContain('workflow.failed');
    });

    it('c2) a Task with no repo_ids is free when the running Task is in another repo', async () => {
        await testDb.updateTable('items').set({ repo_ids: JSON.stringify(['repo-2']) }).where('id', '=', 'ATL-2').execute();
        await startWorkflowRun('wf-dev', 'ATL-2');
        await expect(startWorkflowRun('wf-dev', 'ATL-4')).resolves.toEqual(expect.any(String));
    });

    it('d) a Task is never reported as blocking itself', async () => {
        const runA = await startWorkflowRun('wf-dev', 'ATL-2');
        await testDb.updateTable('workflow_runs').set({ status: 'waiting_for_owner' }).where('id', '=', runA).execute();
        await expect(startWorkflowRun('wf-dev', 'ATL-2')).rejects.not.toMatchObject({
            message: expect.stringContaining('is running in the same repo'),
        });
    });

    it('e) starts once the other Task has finished', async () => {
        const runA = await startWorkflowRun('wf-dev', 'ATL-2');
        await testDb.updateTable('workflow_runs').set({ status: 'completed' }).where('id', '=', runA).execute();
        await expect(startWorkflowRun('wf-dev', 'ATL-3')).resolves.toEqual(expect.any(String));
    });

    it('f) eval Tasks neither hold nor are held by a repo', async () => {
        // The eval's throwaway Tasks take real keys; keep them clear of the hand-made ATL-1..4.
        await testDb.updateTable('project_issue_counters').set({ last_seq: 100 }).where('project_id', '=', 'p1').execute();
        const fixture = await agentTestsService.create({
            workflow_id: 'wf-dev',
            project_id: 'p1',
            repo_id: 'p1',
            name: 'eval',
            suite: 'golden',
            item_template: { issue_type: 'task', title: 'Eval sample' },
            expectations: { terminal_status: ['completed'] },
        } as never);
        const batch = await agentTestsService.run(fixture.id, { n_runs: 2 });
        const runIds = batch.runs.map((r) => r.workflow_run_id);
        expect(runIds).toEqual([expect.any(String), expect.any(String)]);
        const statuses = await testDb.selectFrom('workflow_runs').select('status').where('id', 'in', runIds as string[]).execute(); // reason: asserted strings above
        expect(statuses.map((r) => r.status)).toEqual(['running', 'running']);

        // A real Task in the same repo still dispatches past the running samples.
        await testDb.updateTable('workflows').set({ trigger: 'item_ready', max_parallel_runs: 5 }).where('id', '=', 'wf-dev').execute();
        await testDb.updateTable('items').set({ status: 'ready', workflow_id: 'wf-dev', owner_user_id: 'owner-1' }).where('id', '=', 'ATL-2').execute();
        expect(await tickWorkflowDispatch()).toBe(1);
        await expect(startWorkflowRun('wf-dev', 'ATL-3')).rejects.toMatchObject({ message: 'Task is running in the same repo. Wait for it to finish, or stop it.' });
    });

    it('g) dispatch starts a queued eval Task in a repo a real Task holds', async () => {
        await startWorkflowRun('wf-dev', 'ATL-2');
        await testDb.updateTable('workflows').set({ trigger: 'item_ready', max_parallel_runs: 2 }).where('id', '=', 'wf-dev').execute();
        await testDb.updateTable('items').set({ workflow_id: 'wf-dev', is_test: true }).where('id', '=', 'ATL-3').execute();
        expect(await tickWorkflowDispatch()).toBe(1);
        expect(await testDb.selectFrom('workflow_runs').select('status').where('item_id', '=', 'ATL-3').execute()).toEqual([{ status: 'running' }]);
    });
});

describe('per-repo Task limit', () => {
    // p1's own repo (id 'p1', renamed "core") is the project's first; repo-2 its second.
    const setLimit = (id: string, max_concurrent_tasks: number) =>
        testDb.updateTable('project_repos').set({ max_concurrent_tasks }).where('id', '=', id).execute();
    const queue = (ids: string[]) =>
        testDb.updateTable('items').set({ status: 'ready', workflow_id: 'wf-dev', owner_user_id: 'owner-1' }).where('id', 'in', ids).execute();
    beforeEach(async () => {
        await testDb.updateTable('project_repos').set({ name: 'core' }).where('id', '=', 'p1').execute();
        await testDb.insertInto('project_repos').values({ id: 'repo-2', project_id: 'p1', name: 'second', git_url: '', git_path: '/tmp/repo-2', position: 1 }).execute();
        await insertItem({ id: 'ATL-3', type: 'task', project_id: 'p1', title: 'Second', status: 'ready' });
        await insertItem({ id: 'ATL-4', type: 'task', project_id: 'p1', title: 'Third', status: 'ready' });
        await testDb.updateTable('workflows').set({ trigger: 'item_ready', max_parallel_runs: 5 }).where('id', '=', 'wf-dev').execute();
    });

    it('a) limit 1 is unchanged: the second Task in the repo waits', async () => {
        await queue(['ATL-2', 'ATL-3']);
        expect(await tickWorkflowDispatch()).toBe(1);
    });

    it('b) limit 2 starts two Tasks and holds the third', async () => {
        await setLimit('p1', 2);
        await queue(['ATL-2', 'ATL-3', 'ATL-4']);
        expect(await tickWorkflowDispatch()).toBe(2);
        expect(await tickWorkflowDispatch()).toBe(0);
    });

    it('c) a multi-repo Task waits when any of its repos is full', async () => {
        await setLimit('p1', 2);
        await testDb.updateTable('items').set({ repo_ids: JSON.stringify(['repo-2']) }).where('id', '=', 'ATL-2').execute();
        await startWorkflowRun('wf-dev', 'ATL-2');
        await testDb.updateTable('items').set({ repo_ids: JSON.stringify(['p1', 'repo-2']) }).where('id', '=', 'ATL-3').execute();
        await queue(['ATL-3']);
        expect(await tickWorkflowDispatch()).toBe(0);
    });

    it('d) a parked run still holds its slot', async () => {
        await setLimit('p1', 2);
        const runA = await startWorkflowRun('wf-dev', 'ATL-2');
        await startWorkflowRun('wf-dev', 'ATL-3');
        await testDb.updateTable('workflow_runs').set({ status: 'waiting_for_owner' }).where('id', '=', runA).execute();
        await queue(['ATL-4']);
        expect(await tickWorkflowDispatch()).toBe(0);
    });

    it('e) a manual start over the limit is refused, naming the repo', async () => {
        await setLimit('p1', 2);
        await startWorkflowRun('wf-dev', 'ATL-2');
        await startWorkflowRun('wf-dev', 'ATL-3');
        await expect(startWorkflowRun('wf-dev', 'ATL-4')).rejects.toMatchObject({
            code: 'conflict',
            message: 'core already has 2 Tasks running. Wait for one to finish, or stop one.',
        });
    });

    it("f) a Task with no repos counts against the project's first repo, and eval Tasks stay exempt", async () => {
        await setLimit('p1', 2);
        await testDb.updateTable('items').set({ repo_ids: JSON.stringify([]) }).where('id', '=', 'ATL-4').execute();
        await insertItem({ id: 'ATL-5', type: 'task', project_id: 'p1', title: 'Eval', status: 'ready' });
        await testDb.updateTable('items').set({ is_test: true }).where('id', '=', 'ATL-5').execute();
        await startWorkflowRun('wf-dev', 'ATL-5');
        await startWorkflowRun('wf-dev', 'ATL-2');
        await expect(startWorkflowRun('wf-dev', 'ATL-4')).resolves.toEqual(expect.any(String));
        await expect(startWorkflowRun('wf-dev', 'ATL-3')).rejects.toMatchObject({
            message: 'core already has 2 Tasks running. Wait for one to finish, or stop one.',
        });
        await insertItem({ id: 'ATL-6', type: 'task', project_id: 'p1', title: 'Eval 2', status: 'ready' });
        await testDb.updateTable('items').set({ is_test: true }).where('id', '=', 'ATL-6').execute();
        await expect(startWorkflowRun('wf-dev', 'ATL-6')).resolves.toEqual(expect.any(String));
    });

    it('g) raising the limit lets the waiting Task start on the next pass', async () => {
        await queue(['ATL-2', 'ATL-3']);
        expect(await tickWorkflowDispatch()).toBe(1);
        await setLimit('p1', 2);
        expect(await tickWorkflowDispatch()).toBe(1);
    });
});

describe('workflow engine — Owner notifications', () => {
    const notes = () =>
        testDb.selectFrom('notifications').select(['id', 'link_url', 'kind']).where('event_type', '=', 'workflow_run').orderBy('id').execute();

    it('a step that errors parks the run and goes outward as workflow.failed, opening the run page', async () => {
        const runId = await startWorkflowRun('wf-dev', 'ATL-2');
        // A permanent failure (bad key) is not retried: it parks straight away.
        await testDb.updateTable('agent_runs').set({ output_text: '[ERROR] Invalid API key' }).where('id', '=', spawned.at(-1)!.runId).execute(); // reason: the run spawned its first step
        await finishStep('error', null);
        expect(await runOf(runId)).toMatchObject({ status: 'waiting_for_owner' });
        const rows = await notes();
        expect(rows.at(-1)?.link_url).toBe(`/workflows/wf-dev/runs/${runId}`);
        expect(sendExternal.mock.calls.at(-1)?.[2]).toBe('workflow.failed');
    });

    it('a question parks as waiting_for_info, not as a failure', async () => {
        const runId = await startWorkflowRun('wf-dev', 'ATL-2');
        await finishStep('completed', 'asked_question', 'which API?');
        expect((await notes()).at(-1)?.link_url).toBe(`/workflows/wf-dev/runs/${runId}`);
        expect(sendExternal.mock.calls.at(-1)?.[2]).toBe('item.status_changed:waiting_for_info');
    });

    it('a dispatch failure notifies the Task owner once, opens the workflow and goes outward as workflow.failed', async () => {
        await testDb.insertInto('users').values({ id: 'pat', email: 'pat@test.atlas', display_name: 'Pat', org_role: 'member' }).execute();
        await testDb.updateTable('items').set({ owner_user_id: 'pat' }).where('id', '=', 'ATL-2').execute();
        await testDb
            .updateTable('workflows')
            .set({ trigger: 'item_ready', graph: JSON.stringify({ nodes: [], edges: [] }) } as never)
            .where('id', '=', 'wf-dev')
            .execute();
        await testDb.updateTable('items').set({ workflow_id: 'wf-dev' }).where('id', '=', 'ATL-2').execute();
        await tickWorkflowDispatch();
        await tickWorkflowDispatch();
        const rows = await notes();
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({ link_url: '/workflows/wf-dev', kind: 'needs_you' });
        // The Task's owner, not the org admins.
        expect(await testDb.selectFrom('notifications').select(['user_id', 'item_id', 'project_id']).where('id', '=', rows[0]!.id).executeTakeFirst()).toEqual({ user_id: 'pat', item_id: 'ATL-2', project_id: 'p1' }); // reason: one row asserted above
        expect(sendExternal).toHaveBeenCalledTimes(1);
        expect(sendExternal.mock.calls[0]?.[2]).toBe('workflow.failed');
    });
});

describe('workflow engine — start refusals', () => {
    it('refuses an unknown workflow or item, a done item, one from another project, and an item on a project workflow', async () => {
        await expect(startWorkflowRun('no-such', 'ATL-2')).rejects.toMatchObject({ code: 'not_found', message: 'Workflow not found' });
        await expect(startWorkflowRun('wf-dev', 'ATL-404')).rejects.toMatchObject({ code: 'not_found', message: 'Item not found' });

        await insertItem({ id: 'ATL-3', type: 'task', project_id: 'p1', title: 'Done', status: 'done' });
        await expect(startWorkflowRun('wf-dev', 'ATL-3')).rejects.toMatchObject({ code: 'invalid', message: 'Item is already done' });

        await insertProject('p2', 'OTH', { git_path: '/tmp/repo2' });
        await insertItem({ id: 'OTH-1', type: 'task', project_id: 'p2', title: 'Elsewhere', status: 'ready' });
        await expect(startWorkflowRun('wf-dev', 'OTH-1')).rejects.toMatchObject({
            code: 'invalid',
            message: 'Item belongs to a different project than the workflow',
        });

        await insertWorkflow('wf-project', { input_kind: 'none', use_worktree: false });
        await expect(startWorkflowRun('wf-project', 'ATL-2')).rejects.toMatchObject({
            code: 'invalid',
            message: 'This workflow runs on the project, not on an item',
        });
    });

    it('a sub-task workflow refuses a Task even from a Sub-tasks step', async () => {
        await insertWorkflow('wf-sub', { input_kind: 'sub_task' });
        const parentId = await startWorkflowRun('wf-dev', 'ATL-2');
        const parent = await runOf(parentId);
        await expect(startWorkflowRun('wf-sub', 'ATL-2', { run: parent as never, nodeId: 'coder' })).rejects.toMatchObject({
            code: 'invalid',
            message: 'Only sub-tasks run through a sub-task workflow',
        });
    });
});

describe('workflow engine — a project-level run (no item, no worktree)', () => {
    beforeEach(async () => {
        await insertWorkflow('wf-project', { input_kind: 'none', use_worktree: false, name: 'Nightly' });
    });
    const projectNotes = () =>
        testDb.selectFrom('notifications').select(['message', 'kind']).where('event_type', '=', 'workflow_run').orderBy('id').execute();

    it('runs its steps, delivers nothing, and says it finished', async () => {
        const runId = await startWorkflowRun('wf-project', null);
        expect(git.ensureWorktree).not.toHaveBeenCalled();
        await finishStep('completed', 'done');
        await finishStep('completed', 'done');

        expect(git.pushWorktree).not.toHaveBeenCalled();
        expect(await runOf(runId)).toMatchObject({ status: 'completed', item_id: null, pr_url: null });
        expect((await projectNotes()).at(-1)).toEqual({ message: 'Nightly finished.', kind: 'update' });
    });

    it('parks at an Owner step with a notice that names no item, and resumes', async () => {
        const runId = await startWorkflowRun('wf-project', null);
        await finishStep('completed', 'rejected'); // coder fails to the Owner, with no reason given
        const parked = await runOf(runId);
        expect(parked).toMatchObject({ status: 'waiting_for_owner', parked_node_id: 'owner' });
        expect(parked.park_reason).toBe('Sent back to you: rejected');
        expect((await projectNotes()).at(-1)).toEqual({ message: 'Nightly needs you: Sent back to you: rejected', kind: 'needs_you' });

        await resumeWorkflowRun(runId);
        expect(await runOf(runId)).toMatchObject({ status: 'running', current_node_id: 'coder' });
        expect(spawned.map((s) => s.nodeId)).toEqual(['coder', 'coder']);
    });

    it('a failure park goes outward as workflow.failed', async () => {
        vi.mocked(spawnAgentRun).mockRejectedValueOnce(new Error('cli missing'));
        const runId = await startWorkflowRun('wf-project', null);
        const run = await runOf(runId);
        expect(run.status).toBe('waiting_for_owner');
        expect(run.park_reason).toMatch(/^Could not start .*: cli missing$/);
        expect(sendExternal.mock.calls.at(-1)?.[2]).toBe('workflow.failed');
    });

    it('stopping it touches no item', async () => {
        const runId = await startWorkflowRun('wf-project', null);
        await cancelWorkflowRun(runId);
        expect(await runOf(runId)).toMatchObject({ status: 'cancelled' });
        expect(await itemOf('ATL-2')).toMatchObject({ status: 'ready' });
    });

    it('a resumed run whose workflow was switched to a worktree since does not try to prepare one', async () => {
        const runId = await startWorkflowRun('wf-project', null);
        await finishStep('completed', 'rejected', 'look at this');
        await testDb.updateTable('workflows').set({ use_worktree: true }).where('id', '=', 'wf-project').execute();
        await resumeWorkflowRun(runId);
        expect(git.ensureWorktree).not.toHaveBeenCalled();
        expect(await runOf(runId)).toMatchObject({ status: 'running', current_node_id: 'coder' });
    });

    it('a Script step in a run with no checkout parks: there is nowhere to run the check', async () => {
        await testDb
            .updateTable('workflows')
            .set({
                graph: JSON.stringify({
                    nodes: [node('start', 'start'), { ...node('lint', 'script'), command: 'npm run lint' }, node('end', 'end')],
                    edges: [edge('start', 'lint'), edge('lint', 'end')],
                }),
            })
            .where('id', '=', 'wf-project')
            .execute();
        const runId = await startWorkflowRun('wf-project', null);
        expect(gate.runNamedCommand).not.toHaveBeenCalled();
        expect(await runOf(runId)).toMatchObject({ status: 'waiting_for_owner', park_reason: 'The check `npm run lint` had no repo to run in' });
        expect(await parkKind(runId)).toBe('check_unavailable');
    });
});

describe('workflow engine — step reports', () => {
    it('ignores a report for an agent run that is not part of a workflow, or not finished yet', async () => {
        const loose = randomUUID();
        await testDb.insertInto('agent_runs').values({ id: loose, agent_id: 'agent-coder', status: 'completed' }).execute();
        await onStepFinished(loose);

        const runId = await startWorkflowRun('wf-dev', 'ATL-2');
        await onStepFinished(spawned[0]!.runId); // reason: startWorkflowRun spawned the coder; it is still in_progress
        expect(await runOf(runId)).toMatchObject({ status: 'running', current_node_id: 'coder' });
        expect(spawned).toHaveLength(1);
    });

    it('a permanent error with no tagged line parks with the bare reason', async () => {
        const runId = await startWorkflowRun('wf-dev', 'ATL-2');
        await testDb.updateTable('agent_runs').set({ output_text: 'Invalid API key' }).where('id', '=', spawned[0]!.runId).execute(); // reason: spawned above
        await finishStep('error', null);
        expect(await runOf(runId)).toMatchObject({ status: 'waiting_for_owner', park_reason: 'The agent step errored' });
    });

    it('a done step that also reports a summary and a checklist passes on', async () => {
        const runId = await startWorkflowRun('wf-dev', 'ATL-2');
        await testDb
            .updateTable('agent_runs')
            .set({ outcome_summary: 'wrote it', outcome_checklist: JSON.stringify([{ id: 1, checked: true }]) as never })
            .where('id', '=', spawned[0]!.runId) // reason: spawned above
            .execute();
        await finishStep('completed', 'done');
        expect(spawned.map((s) => s.nodeId)).toEqual(['coder', 'review']);
        expect(await runOf(runId)).toMatchObject({ status: 'running' });
    });

    it('a rejection with no fail connection parks as rejected', async () => {
        await insertWorkflow('wf-line', {
            graph: JSON.stringify({
                nodes: [node('start', 'start'), node('coder', 'agent', { agent_id: 'agent-coder' }), node('end', 'end')],
                edges: [edge('start', 'coder'), edge('coder', 'end')],
            }),
        });
        const runId = await startWorkflowRun('wf-line', 'ATL-2');
        await finishStep('completed', 'rejected', 'not my job');
        expect(await runOf(runId)).toMatchObject({ status: 'waiting_for_owner', park_reason: 'rejected: not my job' });
        expect(await parkKind(runId)).toBe('rejected');
        // The step's completion comment already carries the reason; the park adds no second one.
        expect(await testDb.selectFrom('comments').select('id').execute()).toEqual([]);
    });

    it('a rejection with no reason and no fail connection still tells the Owner why it parked', async () => {
        await insertWorkflow('wf-line', {
            graph: JSON.stringify({
                nodes: [node('start', 'start'), node('coder', 'agent', { agent_id: 'agent-coder' }), node('end', 'end')],
                edges: [edge('start', 'coder'), edge('coder', 'end')],
            }),
        });
        await startWorkflowRun('wf-line', 'ATL-2');
        await finishStep('completed', 'rejected');
        expect((await commentsService.list('task', 'ATL-2')).map((c) => c.body).join('\n')).toContain('rejected');
    });
});

describe('workflow engine — resume and stop edges', () => {
    it('a run parked before its first step resumes from the beginning', async () => {
        // The API restarted while the worktree was being prepared: the run is
        // running with no step and no current node, and reconcile parks it there.
        await testDb
            .insertInto('workflow_runs')
            .values({ id: 'wr-early', workflow_id: 'wf-dev', item_id: 'ATL-2', project_id: 'p1', graph_snapshot: JSON.stringify(devGraph()), branch: 'atlas/wf/ATL-2', updated_at: new Date(Date.now() - 3_600_000).toISOString() })
            .execute();
        expect(await reconcileWorkflowRuns()).toBe(1);
        expect(await runOf('wr-early')).toMatchObject({ status: 'waiting_for_owner', parked_node_id: null });

        await resumeWorkflowRun('wr-early');
        expect(spawned.map((s) => s.nodeId)).toEqual(['coder']);
        expect(await runOf('wr-early')).toMatchObject({ status: 'running', current_node_id: 'coder' });
    });

    it('continueResumedRun leaves a run alone unless it is running', async () => {
        const runId = await startWorkflowRun('wf-dev', 'ATL-2');
        await finishStep('completed', 'asked_question', 'which API?');
        await continueResumedRun(runId);
        await continueResumedRun('no-such-run');
        expect(await runOf(runId)).toMatchObject({ status: 'waiting_for_owner' });
        expect(spawned).toHaveLength(1);
    });

    it('stopping a finished run changes nothing', async () => {
        const runId = await startWorkflowRun('wf-dev', 'ATL-2');
        await finishStep('completed', 'done');
        await finishStep('completed', 'done');
        vi.mocked(git.pushWorktree).mockClear();
        await cancelWorkflowRun(runId);
        expect(await runOf(runId)).toMatchObject({ status: 'completed' });
        expect(git.pushWorktree).not.toHaveBeenCalled();
    });
});

describe('workflow engine — delivery edges', () => {
    it('falls back to main when the repo has no default branch, and keeps a PR link that is not GitHub', async () => {
        await testDb.updateTable('project_repos').set({ default_branch: '  ' }).where('id', '=', 'p1').execute();
        git.openPullRequest.mockResolvedValueOnce({ opened: true, url: 'https://gitlab.example/o/r/-/merge_requests/3', alreadyExists: false } as never);
        const runId = await startWorkflowRun('wf-dev', 'ATL-2');
        await finishStep('completed', 'done');
        await finishStep('completed', 'done');

        expect(git.openPullRequest).toHaveBeenCalledWith(expect.objectContaining({ base: 'main' }));
        expect(await runOf(runId)).toMatchObject({ status: 'completed', pr_url: 'https://gitlab.example/o/r/-/merge_requests/3' });
        const link = await testDb.selectFrom('item_external_links').select(['url', 'external_ref', 'title']).where('item_id', '=', 'ATL-2').executeTakeFirstOrThrow();
        // No title from gh: the link carries the one the PR was opened with.
        expect(link).toEqual({ url: 'https://gitlab.example/o/r/-/merge_requests/3', external_ref: null, title: git.openPullRequest.mock.calls[0]![0].title });
    });

    it('a push or a PR that fails without saying why still parks, as an unknown error', async () => {
        git.pushWorktree.mockResolvedValueOnce({ pushed: false, alreadyUpToDate: false } as never);
        const pushRun = await startWorkflowRun('wf-dev', 'ATL-2');
        await finishStep('completed', 'done');
        await finishStep('completed', 'done');
        expect((await runOf(pushRun)).park_reason).toBe('Push failed: unknown error. Resume the run to retry delivery.');
        await cancelWorkflowRun(pushRun);

        await insertItem({ id: 'ATL-3', type: 'task', project_id: 'p1', title: 'Another', status: 'ready' });
        git.openPullRequest.mockResolvedValueOnce({ opened: false, url: null, alreadyExists: false } as never);
        const prRun = await startWorkflowRun('wf-dev', 'ATL-3');
        await finishStep('completed', 'done');
        await finishStep('completed', 'done');
        expect((await runOf(prRun)).park_reason).toBe('Pull request failed: unknown error. Resume the run to retry delivery.');
    });
});

describe('workflow engine — schedule edges', () => {
    it('computeNextWorkflowFire answers null for a cron it cannot read or that never fires', () => {
        expect(computeNextWorkflowFire('not a cron', new Date())).toBeNull();
        expect(computeNextWorkflowFire('0 9 * * *', new Date('2026-01-01T00:00:00Z'))?.toISOString()).toBe('2026-01-01T09:00:00.000Z');
    });

    it('a scheduled workflow with no next fire time gets one from its cron, and a due one with no cron stops firing', async () => {
        await insertWorkflow('wf-cron', { trigger: 'schedule', input_kind: 'none', use_worktree: false, cron_expr: '0 9 * * *', next_run_at: null });
        await insertWorkflow('wf-nocron', { trigger: 'schedule', input_kind: 'none', use_worktree: false, cron_expr: null, next_run_at: new Date(Date.now() - 60_000).toISOString() });
        await tickWorkflowDispatch();

        const rows = await testDb.selectFrom('workflows').select(['id', 'next_run_at', 'last_run_at']).where('id', 'in', ['wf-cron', 'wf-nocron']).orderBy('id').execute();
        expect(rows[0]!.next_run_at).not.toBeNull(); // reason: wf-cron sorts first
        expect(rows[1]).toMatchObject({ id: 'wf-nocron', next_run_at: null });
        expect(rows[1]!.last_run_at).not.toBeNull(); // reason: two rows selected
    });

    it('an item_ready workflow that takes no Tasks is never dispatched', async () => {
        await insertWorkflow('wf-ready-project', { trigger: 'item_ready', input_kind: 'none', use_worktree: false });
        await testDb.updateTable('items').set({ workflow_id: 'wf-ready-project' }).where('id', '=', 'ATL-2').execute();
        expect(await tickWorkflowDispatch()).toBe(0);
    });
});

describe('workflow engine — script step edges', () => {
    // Start -> [check] -> End, failing to a fixer that loops back.
    function checkGraph(step: Record<string, string>): string {
        return JSON.stringify({
            nodes: [node('start', 'start'), { ...node('check', 'script'), ...step }, node('fixer', 'agent', { agent_id: 'agent-coder' }), node('end', 'end')],
            edges: [edge('start', 'check'), edge('check', 'end'), edge('check', 'fixer', 'fail'), edge('fixer', 'check')],
        });
    }
    const gateRows = (runId: string) =>
        testDb
            .selectFrom('run_gate_results')
            .select(['verdict', 'output_tail', 'exit_code', 'log_path'])
            .where('workflow_run_id', '=', runId)
            .orderBy('created_at', 'asc')
            .execute();

    it('an unlabelled step with no command names itself by id when it parks', async () => {
        await insertWorkflow('wf-check', { graph: checkGraph({}) });
        const runId = await startWorkflowRun('wf-check', 'ATL-2');
        expect((await runOf(runId)).park_reason).toBe(
            'The Script step "check" has no command and no repo of this run declares a test command. ' +
                "Type one in the workflow builder, or set a repo's Test command on the project's Setup tab, then resume the run."
        );
    });

    it("a step with no command runs the repo's declared test command", async () => {
        await testDb.updateTable('project_repos').set({ test_command: '  make test  ' }).where('id', '=', 'p1').execute();
        await insertWorkflow('wf-check', { graph: checkGraph({}) });
        gate.runNamedCommand.mockResolvedValueOnce({ kind: 'pass', output: 'ok', log: 'ok' } as never);
        const runId = await startWorkflowRun('wf-check', 'ATL-2');
        expect(gate.runNamedCommand).toHaveBeenCalledWith(expect.objectContaining({ command: 'make test' }));
        expect(await testDb.selectFrom('run_gate_results').select(['command', 'verdict']).where('workflow_run_id', '=', runId).execute()).toEqual([
            { command: 'make test', verdict: 'pass' },
        ]);
        expect(await runOf(runId)).toMatchObject({ status: 'completed' });
    });

    it("a typed command wins over the repo's test command", async () => {
        await testDb.updateTable('project_repos').set({ test_command: 'make test' }).where('id', '=', 'p1').execute();
        await insertWorkflow('wf-check', { graph: checkGraph({ command: 'make lint' }) });
        gate.runNamedCommand.mockResolvedValueOnce({ kind: 'pass', output: 'ok', log: 'ok' } as never);
        await startWorkflowRun('wf-check', 'ATL-2');
        expect(gate.runNamedCommand).toHaveBeenCalledTimes(1);
        expect(gate.runNamedCommand).toHaveBeenCalledWith(expect.objectContaining({ command: 'make lint' }));
    });

    it('a step parked for no command runs the command typed in the builder on resume', async () => {
        await insertWorkflow('wf-check', { graph: checkGraph({}) });
        const runId = await startWorkflowRun('wf-check', 'ATL-2');
        expect((await runOf(runId)).park_reason).toContain('has no command');
        await testDb.updateTable('workflows').set({ graph: checkGraph({ command: 'make check' }) }).where('id', '=', 'wf-check').execute();
        gate.runNamedCommand.mockResolvedValueOnce({ kind: 'pass', output: 'ok', log: 'ok' } as never);
        await resumeWorkflowRun(runId);
        expect(gate.runNamedCommand).toHaveBeenCalledWith(expect.objectContaining({ command: 'make check' }));
        expect(await runOf(runId)).toMatchObject({ status: 'completed' });
    });

    it('a check that answers after the run was stopped routes nothing', async () => {
        await insertWorkflow('wf-check', { graph: checkGraph({ command: 'make check' }) });
        let answer!: (r: unknown) => void;
        gate.runNamedCommand.mockImplementationOnce(() => new Promise((r) => (answer = r)) as never);
        const started = startWorkflowRun('wf-check', 'ATL-2');
        await vi.waitFor(() => expect(gate.runNamedCommand).toHaveBeenCalled());
        const { id: runId } = await testDb.selectFrom('workflow_runs').select('id').where('workflow_id', '=', 'wf-check').executeTakeFirstOrThrow();
        await cancelWorkflowRun(runId);
        answer({ kind: 'fail', output: 'killed', log: 'killed', exitCode: 137 });
        await started;
        expect(await runOf(runId)).toMatchObject({ status: 'cancelled' });
        expect(spawned).toHaveLength(0); // no fixer
        expect(await gateRows(runId)).toEqual([]);
    });

    it('records what a passing command said', async () => {
        await insertWorkflow('wf-check', { graph: checkGraph({ command: 'make check', label: '  ' }) });
        gate.runNamedCommand.mockResolvedValueOnce({ kind: 'pass', output: 'all good', log: 'all good' } as never);
        const runId = await startWorkflowRun('wf-check', 'ATL-2');
        expect(await gateRows(runId)).toMatchObject([{ verdict: 'pass', output_tail: 'all good' }]);
        // A blank label falls back to the step id for the log entry.
        expect(scriptLog.writeScriptStepLog).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ stepLabel: 'check' }));
        expect(await runOf(runId)).toMatchObject({ status: 'completed' });
    });

    it('a skip takes the pass edge but is recorded as a skip, with what it said', async () => {
        await insertWorkflow('wf-check', { graph: checkGraph({ command: 'make visual' }) });
        gate.runNamedCommand.mockResolvedValueOnce({ kind: 'skipped', output: 'visual: skipped - no UI', log: 'visual: skipped - no UI' } as never);
        const runId = await startWorkflowRun('wf-check', 'ATL-2');
        expect(await gateRows(runId)).toMatchObject([{ verdict: 'skipped', output_tail: 'visual: skipped - no UI' }]);
        expect(await runOf(runId)).toMatchObject({ status: 'completed' });
    });

    it('a red command whose log could not be written points the fixer at the step’s own log path', async () => {
        await insertWorkflow('wf-check', { graph: checkGraph({ command: 'make test', label: 'Tests' }) });
        gate.runNamedCommand.mockResolvedValueOnce({ kind: 'fail', output: 'red', log: 'red' } as never);
        scriptLog.writeScriptStepLog.mockRejectedValue(new Error('disk full'));
        try {
            const runId = await startWorkflowRun('wf-check', 'ATL-2');
            expect(await gateRows(runId)).toMatchObject([{ verdict: 'fail', exit_code: null, log_path: null }]);
            expect(spawned.at(-1)?.nodeId).toBe('fixer');
            const [comment] = (await commentsService.list('task', 'ATL-2')).filter((c) => c.body.includes('did not pass'));
            expect(comment?.body).toContain('Full output: `.atlas/checks/');
        } finally {
            scriptLog.writeScriptStepLog.mockResolvedValue('.atlas/checks/build.log');
        }
    });

    it('a red command in a project-level run goes to the fixer with no item to comment on', async () => {
        await insertWorkflow('wf-check', { input_kind: 'none', graph: checkGraph({ command: 'make test' }) });
        gate.runNamedCommand.mockResolvedValueOnce({ kind: 'fail', output: 'red', exitCode: 2, log: 'red' } as never);
        const runId = await startWorkflowRun('wf-check', null);
        expect(await gateRows(runId)).toMatchObject([{ verdict: 'fail', exit_code: 2 }]);
        expect(spawned.at(-1)?.nodeId).toBe('fixer');
        expect(await testDb.selectFrom('comments').select('id').execute()).toEqual([]);
    });
});

describe('workflow engine — parks that name their cause', () => {
    it('a step lost with its runner parks as runner_offline, without a retry', async () => {
        const runId = await startWorkflowRun('wf-dev', 'ATL-2');
        await testDb.updateTable('agent_runs').set({ output_text: '[ERROR] [runner-lost] laptop went away' }).where('id', '=', spawned[0]!.runId).execute(); // reason: spawned above
        await finishStep('error', null);
        expect(await runOf(runId)).toMatchObject({ status: 'waiting_for_owner', park_reason: 'The runner went offline during this step. The run continues when the runner is back.' });
        expect(await parkKind(runId)).toBe('runner_offline');
        expect(spawned).toHaveLength(1);
    });

    it('the next step’s agent being paused parks the run as missing_agent', async () => {
        const runId = await startWorkflowRun('wf-dev', 'ATL-2');
        await testDb.updateTable('agents').set({ status: 'inactive' }).where('id', '=', 'agent-reviewer').execute();
        await finishStep('completed', 'done');
        expect(await runOf(runId)).toMatchObject({ status: 'waiting_for_owner', park_reason: 'Agent agent-reviewer is missing or inactive' });
        expect(await parkKind(runId)).toBe('missing_agent');
    });

    it('a done step that left a required checklist item unticked, with no fail connection, parks as checklist_failed', async () => {
        await insertWorkflow('wf-line', {
            graph: JSON.stringify({
                nodes: [node('start', 'start'), node('coder', 'agent', { agent_id: 'agent-coder' }), node('end', 'end')],
                edges: [edge('start', 'coder'), edge('coder', 'end')],
            }),
        });
        await testDb.insertInto('agent_checklists').values({ agent_id: 'agent-coder', label: 'Tests pass', sort_order: 0, required: true }).execute();
        const runId = await startWorkflowRun('wf-line', 'ATL-2');
        await finishStep('completed', 'done');
        expect(await runOf(runId)).toMatchObject({ status: 'waiting_for_owner', park_reason: 'checklist_failed: Tests pass' });
        expect(await parkKind(runId)).toBe('checklist_failed');
    });

    it('a repo with no clone on disk parks the run before its first step', async () => {
        await testDb.updateTable('project_repos').set({ git_path: '' }).where('id', '=', 'p1').execute();
        const single = await startWorkflowRun('wf-dev', 'ATL-2');
        expect(await runOf(single)).toMatchObject({ status: 'waiting_for_owner', park_reason: 'Could not prepare the worktree: Project has no cloned repository on disk' });
        expect(await parkKind(single)).toBe('setup_failed');
        await cancelWorkflowRun(single);

        await testDb.insertInto('project_repos').values({ id: 'repo-web', project_id: 'p1', name: 'web', git_url: 'https://github.com/o/web', git_path: '/tmp/web', position: 1 }).execute();
        await insertItem({ id: 'ATL-3', type: 'task', project_id: 'p1', title: 'Both repos', status: 'ready' });
        await testDb.updateTable('items').set({ repo_ids: JSON.stringify(['repo-web', 'p1']) }).where('id', '=', 'ATL-3').execute();
        const multi = await startWorkflowRun('wf-dev', 'ATL-3');
        expect((await runOf(multi)).park_reason).toMatch(/^Could not prepare the worktree: Repo .+ has no cloned repository on disk$/);
        expect(spawned).toHaveLength(0);
    });
});

describe('workflow engine — sub-task edges', () => {
    beforeEach(async () => {
        await insertWorkflow('wf-build', { input_kind: 'sub_task' });
        await insertWorkflow('wf-task', {
            max_loops: 1,
            graph: JSON.stringify({
                nodes: [
                    node('start', 'start'),
                    node('build', 'subtasks', { sub_workflow_id: 'wf-build' }),
                    node('final', 'agent', { agent_id: 'agent-reviewer' }),
                    node('end', 'end'),
                ],
                edges: [edge('start', 'build'), edge('build', 'final'), edge('final', 'end')],
            }),
        });
    });
    const subTask = (id: string) => insertItem({ id, type: 'sub_task', project_id: 'p1', parent_id: 'ATL-2', parent_type: 'task', title: id, status: 'ready' });

    it('End parks once late sub-tasks have sent the run back max_loops times', async () => {
        await subTask('ATL-11');
        const runId = await startWorkflowRun('wf-task', 'ATL-2');
        await finishStep('completed', 'done'); // ATL-11 coder
        await finishStep('completed', 'done'); // ATL-11 reviewer → build passes → final
        await testDb.updateTable('workflow_runs').set({ gate_rounds: 1 }).where('id', '=', runId).execute();
        await subTask('ATL-15');
        await finishStep('completed', 'done'); // final → End gate: a second send-back is over the budget of 1
        const run = await runOf(runId);
        expect(run).toMatchObject({ status: 'waiting_for_owner', parked_node_id: 'end' });
        expect(run.park_reason).toBe('Sent back for late sub-tasks 1 times: sub-task ATL-15 is still open');
        expect(await parkKind(runId)).toBe('loop_limit');
    });

    it('lists what each finished sub-task did in the PR body', async () => {
        await subTask('ATL-11');
        await startWorkflowRun('wf-task', 'ATL-2');
        await finishStep('completed', 'done');
        await testDb.updateTable('agent_runs').set({ outcome_summary: 'added   the\nlogin form' }).where('id', '=', spawned.at(-1)!.runId).execute(); // reason: the sub-task's reviewer is live
        await finishStep('completed', 'done');
        await finishStep('completed', 'done'); // final → End
        const body = (git.openPullRequest.mock.calls[0] as unknown as [{ body: string }])[0].body;
        expect(body).toContain('- **ATL-11** ATL-11 — added the login form');
    });

    it('stopping a sub-task whose Task run already finished stops only the sub-task, delivering nothing', async () => {
        await subTask('ATL-11');
        await testDb.insertInto('workflow_runs').values({ id: 'wr-parent', workflow_id: 'wf-task', item_id: 'ATL-2', project_id: 'p1', graph_snapshot: JSON.stringify(devGraph()), status: 'completed' }).execute();
        await testDb
            .insertInto('workflow_runs')
            .values({ id: 'wr-child', workflow_id: 'wf-build', item_id: 'ATL-11', project_id: 'p1', graph_snapshot: JSON.stringify(devGraph()), parent_workflow_run_id: 'wr-parent', parent_node_id: 'build', branch: 'atlas/wf/ATL-2', worktree_path: '/tmp/atlas-wf-test' })
            .execute();
        await cancelWorkflowRun('wr-child');
        expect(await runOf('wr-child')).toMatchObject({ status: 'cancelled' });
        expect(await runOf('wr-parent')).toMatchObject({ status: 'completed' });
        expect(git.pushWorktree).not.toHaveBeenCalled();
    });
});

describe('workflow engine — schedule edges, part 2', () => {
    it('a cron that never fires has no next fire time, and the dispatch tick leaves it unset', async () => {
        expect(computeNextWorkflowFire('0 0 30 2 *', new Date())).toBeNull();
        await insertWorkflow('wf-feb30', { trigger: 'schedule', input_kind: 'none', use_worktree: false, cron_expr: '0 0 30 2 *', next_run_at: null });
        await tickWorkflowDispatch();
        expect((await testDb.selectFrom('workflows').select('next_run_at').where('id', '=', 'wf-feb30').executeTakeFirstOrThrow()).next_run_at).toBeNull();
    });

    it('a scheduled Task workflow that has never fired starts nothing', async () => {
        await insertWorkflow('wf-later', { trigger: 'schedule', cron_expr: '0 9 * * *', next_run_at: new Date(Date.now() + 3_600_000).toISOString() });
        await testDb.updateTable('items').set({ workflow_id: 'wf-later' }).where('id', '=', 'ATL-2').execute();
        expect(await tickWorkflowDispatch()).toBe(0);
        expect(await testDb.selectFrom('workflow_runs').select('id').execute()).toEqual([]);
    });
});

describe('workflow engine — start and park edges', () => {
    it('a project-level run started on chosen repos keeps them on the run', async () => {
        await insertWorkflow('wf-project', { input_kind: 'none', use_worktree: false });
        const runId = await startWorkflowRun('wf-project', null, undefined, { repoIds: ['p1'] });
        expect((await runOf(runId)).repo_ids).toEqual(['p1']);
    });

    it('a failed insert that is not the one-live-run conflict surfaces as itself', async () => {
        await expect(startWorkflowRun('wf-dev', 'ATL-2', undefined, { startedByUserId: 'no-such-user' })).rejects.toMatchObject({ code: '23503' });
    });

    it('a sub-task that parks while its Task run is already waiting leaves the Task as it is', async () => {
        await insertWorkflow('wf-build', { input_kind: 'sub_task' });
        await insertItem({ id: 'ATL-11', type: 'sub_task', project_id: 'p1', parent_id: 'ATL-2', parent_type: 'task', title: 'Sub', status: 'in_progress' });
        await testDb
            .insertInto('workflow_runs')
            .values({ id: 'wr-parent', workflow_id: 'wf-dev', item_id: 'ATL-2', project_id: 'p1', graph_snapshot: JSON.stringify(devGraph()), status: 'waiting_for_owner', park_reason: 'asked first', current_node_id: 'coder', parked_node_id: 'coder' })
            .execute();
        await testDb
            .insertInto('workflow_runs')
            .values({ id: 'wr-child', workflow_id: 'wf-build', item_id: 'ATL-11', project_id: 'p1', graph_snapshot: JSON.stringify(devGraph()), parent_workflow_run_id: 'wr-parent', parent_node_id: 'coder', current_node_id: 'coder', updated_at: new Date(Date.now() - 3_600_000).toISOString() })
            .execute();
        expect(await reconcileWorkflowRuns()).toBe(1);
        expect(await runOf('wr-child')).toMatchObject({ status: 'waiting_for_owner' });
        expect(await runOf('wr-parent')).toMatchObject({ status: 'waiting_for_owner', park_reason: 'asked first' });
    });
});

describe('budgets', () => {
    let seq = 0;
    async function spend(cost: number, projectId: string): Promise<void> {
        await testDb
            .insertInto('agent_runs')
            .values({ id: `spend-${++seq}`, agent_id: 'agent-coder', project_id: projectId, status: 'completed', total_cost_usd: cost, completed_at: new Date().toISOString() })
            .execute();
    }
    async function budget(monthly_usd: number, projectId: string | null = null): Promise<void> {
        await testDb
            .insertInto('budgets')
            .values({ scope: projectId ? 'project' : 'org', project_id: projectId, user_id: null, monthly_usd })
            .execute();
    }
    // What reportDispatchFailure writes (event_type workflow_run, sent outward as workflow.failed).
    const failedNotes = () =>
        testDb.selectFrom('notifications').select('message').where('event_type', '=', 'workflow_run').where('message', 'like', '%could not start%').execute();
    const runsOf = (itemId: string) => testDb.selectFrom('workflow_runs').select('status').where('item_id', '=', itemId).execute();

    it('a) a manual start over the project budget is refused', async () => {
        await budget(5, 'p1');
        await spend(6, 'p1');
        await expect(startWorkflowRun('wf-dev', 'ATL-2')).rejects.toMatchObject({ status: 403, message: expect.stringContaining('Over budget: project ') });
        expect(await runsOf('ATL-2')).toEqual([]);
    });

    it('b) dispatch leaves an over-budget Task queued and reports no failure', async () => {
        await testDb.updateTable('workflows').set({ trigger: 'item_ready' }).where('id', '=', 'wf-dev').execute();
        await testDb.updateTable('items').set({ workflow_id: 'wf-dev' }).where('id', '=', 'ATL-2').execute();
        await budget(5, 'p1');
        await spend(6, 'p1');
        expect(await tickWorkflowDispatch()).toBe(0);
        expect(await itemOf('ATL-2')).toMatchObject({ status: 'ready' });
        expect(await failedNotes()).toEqual([]);
    });

    it('c) dispatch starts the Task behind an over-budget one', async () => {
        // An item workflow is always in one project (workflows_project_required_check),
        // so the Task in front is over its owner's user budget rather than another project's.
        await testDb.insertInto('users').values({ id: 'ada', email: 'ada@test.atlas', display_name: 'Ada', org_role: 'member' }).execute();
        await testDb.updateTable('items').set({ owner_user_id: 'ada' }).where('id', '=', 'ATL-2').execute();
        await insertItem({ id: 'ATL-3', type: 'task', project_id: 'p1', title: 'Other', status: 'ready' });
        await testDb.updateTable('workflows').set({ trigger: 'item_ready' }).where('id', '=', 'wf-dev').execute();
        // Queued in this order, so the over-budget ATL-2 is first in line.
        await testDb.updateTable('items').set({ workflow_id: 'wf-dev' }).where('id', '=', 'ATL-2').execute();
        await testDb.updateTable('items').set({ workflow_id: 'wf-dev' }).where('id', '=', 'ATL-3').execute();
        await testDb.insertInto('budgets').values({ scope: 'user', project_id: null, user_id: 'ada', monthly_usd: 5 }).execute();
        await testDb
            .insertInto('agent_runs')
            .values({ id: 'spent-ada', agent_id: 'agent-coder', triggered_by_user_id: 'ada', status: 'completed', total_cost_usd: 6, completed_at: new Date().toISOString() })
            .execute();
        expect(await tickWorkflowDispatch()).toBe(1);
        expect(await runsOf('ATL-3')).toEqual([{ status: 'running' }]);
        expect(await runsOf('ATL-2')).toEqual([]);
        expect(await itemOf('ATL-2')).toMatchObject({ status: 'ready' });
        expect(await failedNotes()).toEqual([]);
    });

    it('d) a run in flight when the cap is crossed keeps going: next steps, its sub-task run, delivery', async () => {
        await insertWorkflow('wf-build', { input_kind: 'sub_task' });
        await insertWorkflow('wf-task', {
            graph: JSON.stringify({
                nodes: [node('start', 'start'), node('planner', 'agent', { agent_id: 'agent-coder' }), node('build', 'subtasks', { sub_workflow_id: 'wf-build' }), node('end', 'end')],
                edges: [edge('start', 'planner'), edge('planner', 'build'), edge('build', 'end')],
            }),
        });
        await insertItem({ id: 'ATL-11', type: 'sub_task', project_id: 'p1', parent_id: 'ATL-2', parent_type: 'task', title: 'Sub', status: 'ready' });
        const runId = await startWorkflowRun('wf-task', 'ATL-2');
        await budget(5, 'p1');
        await budget(5);
        await spend(6, 'p1');

        await finishStep('completed', 'done'); // planner → build: the sub-task run starts
        expect(await runsOf('ATL-11')).toEqual([{ status: 'running' }]);
        await finishStep('completed', 'done'); // coder → review
        expect(spawned.map((s) => s.nodeId)).toEqual(['planner', 'coder', 'review']);
        await finishStep('completed', 'done'); // sub-task done → End
        expect(git.openPullRequest).toHaveBeenCalledTimes(1);
        expect(await runOf(runId)).toMatchObject({ status: 'completed' });
    });

    it('e) a parked run still resumes over budget, by Resume and by an Owner reply', async () => {
        const runId = await startWorkflowRun('wf-dev', 'ATL-2');
        await finishStep('completed', 'asked_question', 'Which API?');
        await budget(5, 'p1');
        await spend(6, 'p1');

        await commentsService.create({ author: 'owner', issue_type: 'task', issue_id: 'ATL-2', body: 'Use v2.' });
        await vi.waitFor(() => expect(spawned).toHaveLength(2));
        expect(await runOf(runId)).toMatchObject({ status: 'running', current_node_id: 'coder' });

        await finishStep('completed', 'rejected', 'cannot start'); // coder fail → owner
        expect(await runOf(runId)).toMatchObject({ status: 'waiting_for_owner', parked_node_id: 'owner' });
        await expect(resumeWorkflowRun(runId)).resolves.toBeUndefined();
        expect(spawned).toHaveLength(3);
        expect(await runOf(runId)).toMatchObject({ status: 'running' });
    });

    it('f) an org budget over cap: the pass returns 0 before reading any workflow', async () => {
        await testDb.updateTable('workflows').set({ trigger: 'item_ready' }).where('id', '=', 'wf-dev').execute();
        await testDb.updateTable('items').set({ workflow_id: 'wf-dev' }).where('id', '=', 'ATL-2').execute();
        const due = new Date(Date.now() - 60_000).toISOString();
        await insertWorkflow('wf-cron', { trigger: 'schedule', cron_expr: '0 9 * * *', next_run_at: due });
        await budget(5);
        await spend(6, 'p1');
        expect(await tickWorkflowDispatch()).toBe(0);
        // A pass that read the workflows would have consumed the due fire.
        const cron = await testDb.selectFrom('workflows').select(['next_run_at', 'last_run_at']).where('id', '=', 'wf-cron').executeTakeFirstOrThrow();
        expect(new Date(cron.next_run_at as string).toISOString()).toBe(due);
        expect(cron.last_run_at).toBeNull();
        expect(await itemOf('ATL-2')).toMatchObject({ status: 'ready' });
        expect(await testDb.selectFrom('workflow_runs').select('id').execute()).toEqual([]);
        expect(await failedNotes()).toEqual([]);
    });

    it('g) a due scheduled project run over its project budget is reported, not lost silently', async () => {
        // The fire is consumed (next_run_at moves on), so the refusal must reach someone.
        await insertWorkflow('wf-nightly', { trigger: 'schedule', input_kind: 'none', use_worktree: false, cron_expr: '0 9 * * *', next_run_at: new Date(Date.now() - 60_000).toISOString() });
        await budget(5, 'p1');
        await spend(6, 'p1');
        expect(await tickWorkflowDispatch()).toBe(0);
        expect(await testDb.selectFrom('workflow_runs').select('id').where('workflow_id', '=', 'wf-nightly').execute()).toEqual([]);
        expect(await failedNotes()).toEqual([{ message: expect.stringMatching(/^wf-nightly: could not start .* Over budget: project .*'s monthly budget is used up\./) }]);
    });

    it('h) a repeated failure is told once an hour, across replicas and restarts', async () => {
        const due = () => testDb.updateTable('workflows').set({ next_run_at: new Date(Date.now() - 60_000).toISOString() }).where('id', '=', 'wf-nightly').execute();
        await insertWorkflow('wf-nightly', { trigger: 'schedule', input_kind: 'none', use_worktree: false, cron_expr: '0 9 * * *' });
        await due();
        await budget(5, 'p1');
        await spend(6, 'p1');
        await tickWorkflowDispatch();
        expect(await failedNotes()).toHaveLength(1);

        // Another replica, or this one after a restart: no in-process memory of the first.
        await due();
        vi.resetModules();
        const other = await import('./workflow-engine.js');
        const otherDb = await import('../db/kysely-client.js');
        replicaDbs.push(otherDb.db);
        await other.tickWorkflowDispatch();
        expect(await failedNotes()).toHaveLength(1);

        // An hour on, it is told again.
        await testDb.updateTable('notifications').set({ created_at: new Date(Date.now() - 61 * 60_000).toISOString() }).execute();
        await due();
        await tickWorkflowDispatch();
        expect(await failedNotes()).toHaveLength(2);
    });
});

describe('workflow engine — End merges the default branch', () => {
    beforeEach(async () => {
        // ADR 0040 / R-3: only a repo that allows several Tasks merges at End.
        await testDb.updateTable('project_repos').set({ max_concurrent_tasks: 2 }).where('id', '=', 'p1').execute();
    });
    const toEnd = async () => {
        const runId = await startWorkflowRun('wf-dev', 'ATL-2');
        await finishStep('completed', 'done');
        await finishStep('completed', 'done');
        return runId;
    };

    it('a) a PR delivery merges before it pushes', async () => {
        const runId = await toEnd();
        expect(git.syncWorktreeWithBase).toHaveBeenCalledWith('/tmp/atlas-wf-test', 'main', null, 'p1', expect.any(String));
        expect(git.syncWorktreeWithBase.mock.invocationCallOrder[0]).toBeLessThan(git.pushWorktree.mock.invocationCallOrder[0]!);
        expect(git.pushWorktree.mock.invocationCallOrder[0]).toBeLessThan(git.openPullRequest.mock.invocationCallOrder[0]!);
        expect(await runOf(runId)).toMatchObject({ status: 'completed' });
    });

    it('b) a conflict parks at End and pushes nothing; c) resuming after the owner merged by hand delivers', async () => {
        git.syncWorktreeWithBase.mockResolvedValueOnce({ ok: false, conflicts: ['src/a.ts', 'src/b.ts'], detail: 'CONFLICT' });
        const runId = await toEnd();
        expect(await runOf(runId)).toMatchObject({
            status: 'waiting_for_owner',
            parked_node_id: 'end',
            park_reason:
                "atlas/wf/ATL-2 conflicts with main (src/a.ts, src/b.ts). In the run's checkout (on the server, /tmp/atlas-wf-test) run `git merge origin/main`, fix the conflicts and commit. Resume the run to retry delivery.",
        });
        expect(await parkKind(runId)).toBe('delivery_failed');
        expect(git.pushWorktree).not.toHaveBeenCalled();
        expect(git.openPullRequest).not.toHaveBeenCalled();
        expect(git.cleanupWorktreeAfterPush).not.toHaveBeenCalled();

        await resumeWorkflowRun(runId);
        // R-2: resuming at End does not re-provision (rebase) the checkout.
        expect(git.ensureWorktree).toHaveBeenCalledTimes(1);
        expect(git.syncWorktreeWithBase).toHaveBeenCalledTimes(2);
        expect((await runOf(runId)).status).toBe('completed');
    });

    it('h) a half-finished manual merge parks before anything is committed or pushed', async () => {
        git.unfinishedMergeIn.mockResolvedValueOnce('unresolved conflicts in src/a.ts');
        const runId = await toEnd();
        expect(git.unfinishedMergeIn).toHaveBeenCalledWith('/tmp/atlas-wf-test', 'main');
        expect(await runOf(runId)).toMatchObject({
            status: 'waiting_for_owner',
            parked_node_id: 'end',
            park_reason:
                "The merge in the run's checkout (on the server, /tmp/atlas-wf-test) is not finished: unresolved conflicts in src/a.ts. Resolve and commit it, or run `git merge --abort`. Resume the run to retry delivery.",
        });
        expect(git.syncWorktreeWithBase).not.toHaveBeenCalled();
        expect(git.pushWorktree).not.toHaveBeenCalled();
    });

    it('e) a failed fetch parks with the reason', async () => {
        git.syncWorktreeWithBase.mockResolvedValueOnce({ ok: false, conflicts: [], detail: 'could not read from remote' });
        const runId = await toEnd();
        expect((await runOf(runId)).park_reason).toBe(
            'Could not merge main into atlas/wf/ATL-2: could not read from remote. Resume the run to retry delivery.',
        );
        expect(git.pushWorktree).not.toHaveBeenCalled();
    });

    it.each([
        { why: 'push_to_default', set: { push_to_default: true, raises_pr: false } },
        { why: 'keep local (push_code off)', set: { push_code: false, raises_pr: false } },
        { why: 'push branch, no PR', set: { raises_pr: false } },
    ])('f) no merge for $why', async ({ set }) => {
        await testDb.updateTable('workflows').set(set).where('id', '=', 'wf-dev').execute();
        expect(await runOf(await toEnd())).toMatchObject({ status: 'completed' });
        expect(git.syncWorktreeWithBase).not.toHaveBeenCalled();
    });

    it('f) no merge when stopping a run', async () => {
        const runId = await startWorkflowRun('wf-dev', 'ATL-2');
        await cancelWorkflowRun(runId);
        expect(git.pushWorktree).toHaveBeenCalled();
        expect(git.syncWorktreeWithBase).not.toHaveBeenCalled();
    });

    it('f) no merge at a repo limit of 1 (R-3: delivery is exactly as before)', async () => {
        await testDb.updateTable('project_repos').set({ max_concurrent_tasks: 1 }).where('id', '=', 'p1').execute();
        expect(await runOf(await toEnd())).toMatchObject({ status: 'completed' });
        expect(git.syncWorktreeWithBase).not.toHaveBeenCalled();
    });

    it('g) more than five conflicting files are counted, not listed', async () => {
        git.syncWorktreeWithBase.mockResolvedValueOnce({ ok: false, conflicts: ['a', 'b', 'c', 'd', 'e', 'f', 'g'], detail: 'CONFLICT' });
        const runId = await toEnd();
        expect((await runOf(runId)).park_reason).toContain('conflicts with main (a, b, c, d, e and 2 more).');
    });

    it('a credential of another provider: End commits nothing, says why, and stops before any fetch', async () => {
        const real = await vi.importActual<typeof WorktreeOrchestratorModule>('./worktree-orchestrator.js');
        const root = mkdtempSync(join(tmpdir(), 'atlas-end-mismatch-'));
        try {
            const wt = join(root, 'wt');
            const g = (dir: string, ...args: string[]) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8' }).trim();
            g(root, 'init', '-q', '-b', 'atlas/wf/ATL-2', wt);
            g(wt, 'config', 'user.email', 'test@atlas.local');
            g(wt, 'config', 'user.name', 'Atlas Test');
            // No `origin`: a fetch that ran would fail with a git error, not the credential message.
            writeFileSync(join(wt, 'a.txt'), 'base\n');
            g(wt, 'add', '-A');
            g(wt, 'commit', '-qm', 'init');
            writeFileSync(join(wt, 'left.txt'), 'uncommitted\n');
            await testDb.insertInto('credentials').values({
                id: 'cred-gl', label: 'gl-pat', host: 'gitlab', kind: 'pat', username: 'oauth2',
                token_encrypted: 'not-a-real-ciphertext', token_fingerprint: 'glpat_x', scope: '',
            } as never).execute();
            await testDb.updateTable('project_repos').set({ credential_id: 'cred-gl', git_url: 'https://github.com/o/core' }).where('id', '=', 'p1').execute();

            git.ensureWorktree.mockResolvedValueOnce({ path: wt, branch: 'atlas/wf/ATL-2', freshlyCreated: false });
            git.syncWorktreeWithBase.mockImplementation(real.syncWorktreeWithBase);
            const msg = 'gl-pat is a GitLab credential; github.com is a GitHub repo. Pick a GitHub credential.';

            const runId = await toEnd();
            expect(await runOf(runId)).toMatchObject({
                status: 'waiting_for_owner',
                park_reason: `Commit failed: ${msg}. Resume the run to retry delivery.`,
            });
            // commitPending refused too: the leftover file was not committed under that credential.
            expect(g(wt, 'status', '--porcelain')).toBe('?? left.txt');
            expect(git.pushWorktree).not.toHaveBeenCalled();
        } finally {
            git.syncWorktreeWithBase.mockImplementation(async () => ({ ok: true, merged: false }));
            rmSync(root, { recursive: true, force: true });
        }
    });

    it('R-2 with real git: the owner resolves the conflict by hand, resume keeps that merge and pushes it', async () => {
        const real = await vi.importActual<typeof WorktreeOrchestratorModule>('./worktree-orchestrator.js');
        const root = mkdtempSync(join(tmpdir(), 'atlas-end-merge-'));
        try {
            const remote = join(root, 'remote.git');
            const other = join(root, 'other');
            const wt = join(root, 'wt');
            const g = (dir: string, ...args: string[]) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8' }).trim();
            const id = (dir: string) => { g(dir, 'config', 'user.email', 'test@atlas.local'); g(dir, 'config', 'user.name', 'Atlas Test'); };
            g(root, 'init', '-q', '--bare', '-b', 'main', remote);
            g(root, 'clone', '-q', remote, other);
            id(other);
            g(other, 'checkout', '-q', '-b', 'main');
            writeFileSync(join(other, 'a.txt'), 'base\n');
            g(other, 'add', '-A');
            g(other, 'commit', '-qm', 'init');
            g(other, 'push', '-q', '-u', 'origin', 'main');
            g(root, 'clone', '-q', remote, wt);
            id(wt);
            g(wt, 'checkout', '-q', '-b', 'atlas/wf/ATL-2');
            writeFileSync(join(wt, 'a.txt'), 'task side\n');
            g(wt, 'commit', '-qam', 'task');
            writeFileSync(join(other, 'a.txt'), 'main side\n');
            g(other, 'commit', '-qam', 'main moved');
            g(other, 'push', '-q', 'origin', 'main');

            git.ensureWorktree.mockResolvedValueOnce({ path: wt, branch: 'atlas/wf/ATL-2', freshlyCreated: false });
            git.syncWorktreeWithBase.mockImplementation(real.syncWorktreeWithBase);
            git.unfinishedMergeIn.mockImplementation(real.unfinishedMergeIn);
            const pushedHeads: string[] = [];
            git.pushWorktree.mockImplementation((async (path: string) => {
                pushedHeads.push(g(path, 'rev-parse', 'HEAD'));
                return { pushed: true, alreadyUpToDate: false };
            }) as never);

            const runId = await toEnd();
            expect((await runOf(runId)).park_reason).toMatch(/^atlas\/wf\/ATL-2 conflicts with main \(a\.txt\)/);
            expect(g(wt, 'status', '--porcelain')).toBe('');
            expect(existsSync(join(wt, '.git', 'MERGE_HEAD'))).toBe(false);

            // The owner merges by hand in the run's checkout, as the park reason says.
            expect(() => g(wt, 'merge', '--no-edit', 'origin/main')).toThrow();
            // Resuming before the conflict is resolved commits and pushes nothing.
            await resumeWorkflowRun(runId);
            expect((await runOf(runId)).park_reason).toContain(`(on the server, ${wt}) is not finished: unresolved conflicts in a.txt.`);
            expect(pushedHeads).toEqual([]);
            expect(existsSync(join(wt, '.git', 'MERGE_HEAD'))).toBe(true);
            writeFileSync(join(wt, 'a.txt'), 'both sides\n');
            g(wt, 'commit', '-qam', 'merge main by hand');
            const ownerMerge = g(wt, 'rev-parse', 'HEAD');

            await resumeWorkflowRun(runId);
            expect(await runOf(runId)).toMatchObject({ status: 'completed' });
            expect(pushedHeads).toEqual([ownerMerge]);
            expect(g(wt, 'rev-list', '--parents', '-n', '1', 'HEAD').split(' ')).toHaveLength(3);
        } finally {
            git.syncWorktreeWithBase.mockImplementation(async () => ({ ok: true, merged: false }));
            git.unfinishedMergeIn.mockImplementation(async () => null);
            git.pushWorktree.mockImplementation(async () => ({ pushed: true, alreadyUpToDate: false }));
            rmSync(root, { recursive: true, force: true });
        }
    });
});

// Wave 11 (ADR 0049): a failed park stores its fix; the comment every project viewer reads carries
// neither the owner's runner (F16, review M3) nor an /admin link (F17); the owner's notification does.
describe('workflow engine — park hints', () => {
    const notices = async () => (await testDb.selectFrom('notifications').select(['user_id', 'message']).where('event_type', '=', 'workflow_run').orderBy('id').execute());
    const hintOf = async (id: string) => (await runOf(id)).park_hint;

    beforeEach(async () => {
        await testDb.insertInto('users').values({ id: 'pat', email: 'pat@test.atlas', display_name: 'Pat', org_role: 'member' }).execute();
        await testDb.updateTable('items').set({ owner_user_id: 'pat' }).where('id', '=', 'ATL-2').execute();
        await testDb.insertInto('runners').values({ id: 'r-pat', user_id: 'pat', name: 'alice-laptop', token_hash: 'h-pat' }).execute();
    });
    afterEach(() => {
        git.pushWorktree.mockImplementation(async () => ({ pushed: true, alreadyUpToDate: false }));
    });

    it("a signed-out CLI: the run keeps the owner's full hint; the comment has no runner name, link or command; the notification ends with the fix", async () => {
        const runId = await startWorkflowRun('wf-dev', 'ATL-2');
        await testDb.updateTable('agent_runs').set({ output_text: '[ERROR] CLI exited with code 1\n\nInvalid API key · Please run /login' }).where('id', '=', spawned.at(-1)!.runId).execute(); // reason: the run spawned its first step
        await finishStep('error', null);
        expect(await hintOf(runId)).toEqual({
            kind: 'cli_not_logged_in',
            message: 'Runner alice-laptop: Claude Code is not logged in',
            fix: "On that machine, run the command below and finish the login, then press Re-check on the runner's page.",
            command: 'claude auth login',
            link: { label: 'Open alice-laptop', href: '/runners/r-pat' },
        });
        const [comment] = await parkComments();
        expect(comment?.body).toContain('**Fix:** They need to log in on that machine.');
        for (const leak of ['alice-laptop', '/runners/', 'claude auth login']) expect(comment?.body).not.toContain(leak);
        const note = (await notices()).at(-1);
        expect(note).toMatchObject({ user_id: 'pat' });
        expect(note?.message).toMatch(/^wf-dev needs you on ATL-2: The agent step errored[^\n]*[^.]\. Fix: On that machine, run the command below/);
    });

    it('a push refused by a pre-receive hook parks with push_hook and a Fix line; Resume clears the hint', async () => {
        git.pushWorktree.mockResolvedValueOnce({ pushed: false, alreadyUpToDate: false, error: '! [remote rejected] atlas/wf/ATL-2 (pre-receive hook declined)' } as never);
        const runId = await startWorkflowRun('wf-dev', 'ATL-2');
        await finishStep('completed', 'done');
        await finishStep('completed', 'done');
        expect(await hintOf(runId)).toMatchObject({ kind: 'push_hook' });
        expect((await parkComments())[0]?.body).toContain("**Fix:** The hook's own message is in the log above");
        // "… retry delivery." already ends in a period: one, not two.
        expect((await notices()).at(-1)?.message).toMatch(/Resume the run to retry delivery\. Fix: The hook's own message/);
        await resumeWorkflowRun(runId);
        expect(await runOf(runId)).toMatchObject({ status: 'completed', park_hint: null });
    });

    it("F17: an admin-owned Task's credential hint keeps the /admin link on the run but not in the comment", async () => {
        await testDb
            .insertInto('credentials')
            .values({ id: 'gh-bot', label: 'GH bot', host: 'github', kind: 'pat', username: 'u', token_encrypted: 'enc', token_fingerprint: 'fp', scope: 'repo', expires_at: null })
            .execute();
        await testDb.updateTable('project_repos').set({ credential_id: 'gh-bot', git_url: 'https://github.com/o/r' }).where('id', '=', 'p1').execute();
        await testDb.updateTable('items').set({ owner_user_id: 'owner-1' }).where('id', '=', 'ATL-2').execute();
        git.pushWorktree.mockResolvedValueOnce({ pushed: false, alreadyUpToDate: false, error: "fatal: Authentication failed for 'https://github.com/o/r/'" } as never);
        const runId = await startWorkflowRun('wf-dev', 'ATL-2');
        await finishStep('completed', 'done');
        await finishStep('completed', 'done');
        expect(await hintOf(runId)).toEqual({
            kind: 'credential_rejected',
            message: 'GitHub rejected credential "GH bot"',
            fix: 'Renew the token and save it in Admin → Service credentials.',
            command: null,
            link: { label: 'Service credentials', href: '/admin/credentials' },
        });
        const body = (await parkComments())[0]?.body ?? '';
        expect(body).toContain('**Fix:** Renew the token');
        expect(body).not.toContain('/admin');
    });

    it('a question parks with no hint', async () => {
        const runId = await startWorkflowRun('wf-dev', 'ATL-2');
        await finishStep('completed', 'asked_question', 'which API?');
        expect(await runOf(runId)).toMatchObject({ status: 'waiting_for_owner', park_hint: null });
    });

    it('a failure no rule knows parks with no hint and a plain comment', async () => {
        const runId = await startWorkflowRun('wf-dev', 'ATL-2');
        await testDb.updateTable('agent_runs').set({ output_text: 'Credit balance is too low' }).where('id', '=', spawned.at(-1)!.runId).execute(); // reason: the run spawned its first step
        await finishStep('error', null);
        expect(await runOf(runId)).toMatchObject({ status: 'waiting_for_owner', park_hint: null });
        expect((await parkComments())[0]?.body).not.toContain('**Fix:**');
    });
});

describe('scriptPlan', () => {
    const r = (name: string, test_command: string | null) => ({ repo: { name, test_command }, path: `/w/${name}` });

    it("uses each repo's own test command when the step has none, skipping repos without one", () => {
        expect(scriptPlan([r('web', 'pnpm test'), r('docs', null), r('api', ' make test '), r('blank', '  ')], null)).toEqual([
            { ...r('web', 'pnpm test'), command: 'pnpm test' },
            { ...r('api', ' make test '), command: 'make test' },
        ]);
        expect(scriptPlan([r('docs', null)], null)).toEqual([]);
    });

    it('runs a typed command in every repo, test command or not', () => {
        expect(scriptPlan([r('web', 'pnpm test'), r('docs', null)], 'make lint').map((p) => p.command)).toEqual(['make lint', 'make lint']);
    });
});

describe('run variables', () => {
    it('a Script step publishes its $ATLAS_OUTPUT lines as <label>.<k> and <k>, and passes vars in as env', async () => {
        await insertWorkflow('wf-vars', {
            graph: JSON.stringify({
                nodes: [node('start', 'start'), node('coder', 'agent', { agent_id: 'agent-coder' }), { ...node('probe', 'script'), command: 'probe.sh', label: 'probe' }, node('end', 'end')],
                edges: [edge('start', 'coder'), edge('coder', 'probe'), edge('probe', 'end')],
            }),
        });
        gate.runNamedCommand.mockResolvedValueOnce({ kind: 'pass', outputs: { tf: 'net10.0' } } as never);
        const runId = await startWorkflowRun('wf-vars', 'ATL-2');
        await testDb.updateTable('workflow_runs').set({ vars: JSON.stringify({ seed: 'a' }) as never }).where('id', '=', runId).execute();
        await finishStep('completed', 'done');
        expect(await runOf(runId)).toMatchObject({ vars: { seed: 'a', tf: 'net10.0', 'probe.tf': 'net10.0' } });
        expect(gate.runNamedCommand).toHaveBeenCalledWith(expect.objectContaining({ extraEnv: { ATLAS_VAR_SEED: 'a' } }));
    });

    it('a Script step with no outputs leaves the vars alone', async () => {
        await insertWorkflow('wf-vars2', {
            graph: JSON.stringify({
                nodes: [node('start', 'start'), node('coder', 'agent', { agent_id: 'agent-coder' }), { ...node('probe', 'script'), command: 'x', label: 'probe' }, node('end', 'end')],
                edges: [edge('start', 'coder'), edge('coder', 'probe'), edge('probe', 'end')],
            }),
        });
        gate.runNamedCommand.mockResolvedValueOnce({ kind: 'pass' } as never);
        const runId = await startWorkflowRun('wf-vars2', 'ATL-2');
        await testDb.updateTable('workflow_runs').set({ vars: JSON.stringify({ seed: 'a' }) as never }).where('id', '=', runId).execute();
        await finishStep('completed', 'done');
        // The Script step really ran, past the agent step, and wrote nothing.
        expect(gate.runNamedCommand).toHaveBeenCalledWith(expect.objectContaining({ command: 'x' }));
        expect(await runOf(runId)).toMatchObject({ status: 'completed', vars: { seed: 'a' } });
    });

    const scriptWorkflow = (id: string, label?: string) =>
        insertWorkflow(id, {
            graph: JSON.stringify({
                nodes: [node('start', 'start'), { ...node('probe', 'script'), command: 'probe.sh', ...(label ? { label } : {}) }, node('end', 'end')],
                edges: [edge('start', 'probe'), edge('probe', 'end')],
            }),
        });

    it('an unlabelled Script step writes its outputs under their bare names only', async () => {
        await scriptWorkflow('wf-vars4');
        gate.runNamedCommand.mockResolvedValueOnce({ kind: 'pass', outputs: { tf: 'net8.0' } } as never);
        const runId = await startWorkflowRun('wf-vars4', 'ATL-2');
        expect((await runOf(runId)).vars).toEqual({ tf: 'net8.0' });
    });

    it('a needs_review Script step still publishes its outputs before it routes', async () => {
        await scriptWorkflow('wf-vars5', 'probe');
        gate.runNamedCommand.mockResolvedValueOnce({ kind: 'needs_review', output: 'look', log: '', exitCode: 1, outputs: { seen: 'yes' } } as never);
        const runId = await startWorkflowRun('wf-vars5', 'ATL-2');
        expect((await runOf(runId)).vars).toEqual({ seen: 'yes', 'probe.seen': 'yes' });
    });

    it('a pass whose output was withheld (no secret set to mask by) publishes nothing', async () => {
        await scriptWorkflow('wf-vars6', 'probe');
        gate.runNamedCommand.mockResolvedValueOnce({ kind: 'pass', output: '[output withheld]', log: '[output withheld]' } as never);
        const runId = await startWorkflowRun('wf-vars6', 'ATL-2');
        expect(await runOf(runId)).toMatchObject({ status: 'completed', vars: {} });
    });

    it('in several repos: <repo>.<k> per repo, and the last repo wins <label>.<k> and <k>', async () => {
        await testDb
            .insertInto('project_repos')
            .values({ id: 'repo-web', project_id: 'p1', name: 'web', git_url: 'https://github.com/o/web', git_path: '/tmp/atlas-vars-web', position: 1 })
            .execute();
        await testDb.updateTable('items').set({ repo_ids: JSON.stringify(['p1', 'repo-web']) }).where('id', '=', 'ATL-2').execute();
        await scriptWorkflow('wf-vars7', 'probe');
        gate.runNamedCommand
            .mockResolvedValueOnce({ kind: 'pass', outputs: { tf: 'net8.0', only_core: '1' } } as never)
            .mockResolvedValueOnce({ kind: 'pass', outputs: { tf: 'net10.0' } } as never);
        const runId = await startWorkflowRun('wf-vars7', 'ATL-2');
        const repoNames = (await testDb.selectFrom('project_repos').select('name').where('id', '=', 'p1').executeTakeFirstOrThrow()).name;
        expect((await runOf(runId)).vars).toEqual({
            tf: 'net10.0',
            'probe.tf': 'net10.0',
            only_core: '1',
            'probe.only_core': '1',
            [`${repoNames}.tf`]: 'net8.0',
            [`${repoNames}.only_core`]: '1',
            'web.tf': 'net10.0',
        });
    });

    it('an agent step\'s outcome_outputs land in the vars unprefixed', async () => {
        const runId = await startWorkflowRun('wf-dev', 'ATL-2');
        await testDb
            .updateTable('agent_runs')
            .set({ outcome_outputs: JSON.stringify({ x: '1' }) as never })
            .where('id', '=', spawned[0]!.runId) // reason: spawned above
            .execute();
        await finishStep('completed', 'done');
        expect(await runOf(runId)).toMatchObject({ vars: { x: '1' } });
    });

    it('a label with other characters is normalized into the prefix', async () => {
        await insertWorkflow('wf-vars3', {
            graph: JSON.stringify({
                nodes: [node('start', 'start'), { ...node('probe', 'script'), command: 'x', label: 'build & test' }, node('end', 'end')],
                edges: [edge('start', 'probe'), edge('probe', 'end')],
            }),
        });
        gate.runNamedCommand.mockResolvedValueOnce({ kind: 'pass', outputs: { k: 'v' } } as never);
        const runId = await startWorkflowRun('wf-vars3', 'ATL-2');
        expect(await runOf(runId)).toMatchObject({ vars: { k: 'v', 'build___test.k': 'v' } });
    });
});

describe('condition step', () => {
    // start → coder → cond ──pass──▶ pass-owner ; cond ──fail──▶ coder
    const condGraph = (expression: string) =>
        JSON.stringify({
            nodes: [
                node('start', 'start'),
                node('coder', 'agent', { agent_id: 'agent-coder' }),
                { ...node('cond', 'condition'), expression },
                node('pass-owner', 'owner'),
                node('end', 'end'),
            ],
            edges: [edge('start', 'coder'), edge('coder', 'cond'), edge('cond', 'pass-owner'), edge('pass-owner', 'end'), edge('cond', 'coder', 'fail')],
        });
    const setVars = (runId: string, vars: Record<string, string>) =>
        testDb.updateTable('workflow_runs').set({ vars: JSON.stringify(vars) as never }).where('id', '=', runId).execute();
    const events = (runId: string, kind: string) =>
        testDb.selectFrom('workflow_run_events').selectAll().where('workflow_run_id', '=', runId).where('kind', '=', kind as never).execute();

    it('a true expression follows the pass connection', async () => {
        await insertWorkflow('wf-cond', { graph: condGraph('status == 200') });
        const runId = await startWorkflowRun('wf-cond', 'ATL-2');
        await setVars(runId, { status: '200' });
        await finishStep('completed', 'done');
        expect(await runOf(runId)).toMatchObject({ status: 'waiting_for_owner', parked_node_id: 'pass-owner', loop_count: 0 });
        const [ev] = await events(runId, 'condition');
        expect(ev?.reason).toContain('status == 200');
        expect(ev?.reason).toContain('true');
    });

    it('a false expression follows the fail connection and counts a loop', async () => {
        await insertWorkflow('wf-cond2', { graph: condGraph('status == 200') });
        const runId = await startWorkflowRun('wf-cond2', 'ATL-2');
        await setVars(runId, { status: '500' });
        await finishStep('completed', 'done');
        expect(await runOf(runId)).toMatchObject({ status: 'running', loop_count: 1 });
        expect(spawned.map((s) => s.nodeId)).toEqual(['coder', 'coder']);
        const [ev] = await events(runId, 'condition');
        expect(ev?.reason).toContain('500');
        expect(ev?.reason).toContain('false');
    });

    it('the run detail lists each evaluation, oldest first, with its result and what it read', async () => {
        await insertWorkflow('wf-cond3', { graph: condGraph('status == 200') });
        const runId = await startWorkflowRun('wf-cond3', 'ATL-2');
        await setVars(runId, { status: '500' });
        await finishStep('completed', 'done');
        await setVars(runId, { status: '200' });
        await finishStep('completed', 'done');

        const detail = await workflowsService.getRun(runId);
        expect(detail?.conditions.map(({ node_id, result, detail: read }) => ({ node_id, result, read }))).toEqual([
            { node_id: 'cond', result: false, read: 'status == 200 | status = "500"' },
            { node_id: 'cond', result: true, read: 'status == 200 | status = "200"' },
        ]);
        // A malformed event (no result segment, or no step) is left out rather than read as false.
        await testDb
            .insertInto('workflow_run_events')
            .values([
                { id: randomUUID(), workflow_run_id: runId, item_id: 'ATL-2', kind: 'condition', node_id: 'cond', reason: 'garbled' },
                { id: randomUUID(), workflow_run_id: runId, item_id: 'ATL-2', kind: 'condition', node_id: null, reason: 'a == b | a = "b" | true' },
            ] as never)
            .execute();
        expect((await workflowsService.getRun(runId))?.conditions).toHaveLength(2);
    });

    it('a missing variable parks with missing_var and names it', async () => {
        await insertWorkflow('wf-cond3', { graph: condGraph('status == 200') });
        const runId = await startWorkflowRun('wf-cond3', 'ATL-2');
        await finishStep('completed', 'done');
        expect(await runOf(runId)).toMatchObject({ status: 'waiting_for_owner', parked_node_id: 'cond' });
        expect((await runOf(runId)).park_reason).toContain('status');
        expect(await parkKind(runId)).toBe('missing_var');
    });

    it('an invalid expression in the run\'s snapshot parks as a wiring gap (I13)', async () => {
        await insertWorkflow('wf-cond5', { graph: condGraph('status == 200') });
        const runId = await startWorkflowRun('wf-cond5', 'ATL-2');
        // Saved graphs are validated; only a snapshot written another way can hold a bad expression.
        const snap = (await runOf(runId)).graph_snapshot as IWorkflowGraph;
        const bad = { ...snap, nodes: snap.nodes.map((n) => (n.id === 'cond' ? { ...n, expression: '== 3' } : n)) };
        await testDb.updateTable('workflow_runs').set({ graph_snapshot: JSON.stringify(bad) as never }).where('id', '=', runId).execute();
        await finishStep('completed', 'done');
        expect(await runOf(runId)).toMatchObject({ status: 'waiting_for_owner', parked_node_id: 'cond' });
        expect((await runOf(runId)).park_reason).toMatch(/^The Condition step "cond" has an invalid expression: /);
        expect(await parkKind(runId)).toBe('wiring_gap');
    });

    it('`exists` on an unset variable is false, follows the fail connection, and records the value as (unset) (I13)', async () => {
        await insertWorkflow('wf-cond6', { graph: condGraph('build.status exists') });
        const runId = await startWorkflowRun('wf-cond6', 'ATL-2');
        await finishStep('completed', 'done');
        expect(await runOf(runId)).toMatchObject({ status: 'running', loop_count: 1 });
        expect(spawned.map((s) => s.nodeId)).toEqual(['coder', 'coder']);
        const [ev] = await events(runId, 'condition');
        expect(ev?.reason).toBe('build.status exists | build.status = (unset) | false');
    });

    it('records a set value quoted in the condition event', async () => {
        await insertWorkflow('wf-cond7', { graph: condGraph('build.status exists') });
        const runId = await startWorkflowRun('wf-cond7', 'ATL-2');
        await setVars(runId, { 'build.status': 'ok' });
        await finishStep('completed', 'done');
        const [ev] = await events(runId, 'condition');
        expect(ev?.reason).toBe('build.status exists | build.status = "ok" | true');
    });

    it('parks with loop_limit once the fail loop exceeds max_loops', async () => {
        await insertWorkflow('wf-cond4', { graph: condGraph('status == 200') });
        const runId = await startWorkflowRun('wf-cond4', 'ATL-2');
        await setVars(runId, { status: '500' });
        await finishStep('completed', 'done'); // loop 1
        await finishStep('completed', 'done'); // loop 2
        await finishStep('completed', 'done'); // loop 3 > max_loops 2
        expect(await runOf(runId)).toMatchObject({ status: 'waiting_for_owner', parked_node_id: 'cond', loop_count: 2 });
        expect(await parkKind(runId)).toBe('loop_limit');
    });
});

describe('http and extract steps', () => {
    // start -> ping(http) --pass--> pass-owner ; ping --fail--> fail-owner
    const httpGraph = (http: object) =>
        JSON.stringify({
            nodes: [
                node('start', 'start'),
                { ...node('ping', 'http'), label: 'ping', http },
                node('pass-owner', 'owner'),
                node('fail-owner', 'owner'),
                node('end', 'end'),
            ],
            edges: [edge('start', 'ping'), edge('ping', 'pass-owner'), edge('pass-owner', 'end'), edge('fail-owner', 'end'), edge('ping', 'fail-owner', 'fail')],
        });
    const spec = { method: 'GET', url: 'https://h/ping' };
    beforeEach(() => {
        // `clearAllMocks` leaves queued once-values from an earlier test in place.
        actions.runHttpAction.mockReset();
        actions.runExtractAction.mockReset();
        actions.resolveSecrets.mockReset();
    });
    const gateRowsOf = (runId: string) => testDb.selectFrom('run_gate_results').select(['command', 'verdict', 'output_tail', 'repo_id']).where('workflow_run_id', '=', runId).execute();

    it('a passing request leaves <label>.<k> and <k> in the vars and takes the pass target', async () => {
        await insertWorkflow('wf-http', { graph: httpGraph(spec) });
        actions.runHttpAction.mockResolvedValueOnce({ kind: 'pass', vars: { status: '200' }, summary: 'GET returned 200' });
        const runId = await startWorkflowRun('wf-http', 'ATL-2');
        expect(await runOf(runId)).toMatchObject({ status: 'waiting_for_owner', parked_node_id: 'pass-owner', vars: { 'ping.status': '200', status: '200' } });
        expect(await gateRowsOf(runId)).toEqual([{ command: 'GET https://h/ping', verdict: 'pass', output_tail: 'GET returned 200', repo_id: null }]);
    });

    it('a failing response takes the fail connection and counts a loop', async () => {
        await insertWorkflow('wf-http2', { graph: httpGraph(spec) });
        actions.runHttpAction.mockResolvedValueOnce({ kind: 'fail', vars: { status: '500' }, summary: 'GET returned 500' });
        const runId = await startWorkflowRun('wf-http2', 'ATL-2');
        expect(await runOf(runId)).toMatchObject({ parked_node_id: 'fail-owner', loop_count: 1, vars: { 'ping.status': '500' } });
    });

    it('an unreachable host parks check_unavailable and is not a failure', async () => {
        await insertWorkflow('wf-http3', { graph: httpGraph(spec) });
        actions.runHttpAction.mockResolvedValueOnce({ kind: 'unavailable', reason: 'the request timed out after 30s' });
        const runId = await startWorkflowRun('wf-http3', 'ATL-2');
        expect(await runOf(runId)).toMatchObject({ status: 'waiting_for_owner', parked_node_id: 'ping', loop_count: 0 });
        expect(await parkKind(runId)).toBe('check_unavailable');
        expect((await gateRowsOf(runId))[0]).toMatchObject({ verdict: 'unavailable' });
    });

    it('an unset variable in the request parks missing_var without sending it', async () => {
        await insertWorkflow('wf-http4', { graph: httpGraph({ method: 'GET', url: 'https://h/{{id}}' }) });
        const runId = await startWorkflowRun('wf-http4', 'ATL-2');
        expect((await runOf(runId)).park_reason).toContain('id');
        expect(await parkKind(runId)).toBe('missing_var');
        expect(actions.runHttpAction).not.toHaveBeenCalled();
    });

    it('never stores a secret: it is resolved for the request and masked out of vars and the recorded row', async () => {
        await insertWorkflow('wf-http5', { graph: httpGraph({ method: 'GET', url: 'https://h', headers: { Authorization: 'Bearer {{secret:TOK}}' } }) });
        actions.resolveSecrets.mockResolvedValueOnce({ TOK: 'sup3r-secret-value' });
        actions.runHttpAction.mockResolvedValueOnce({ kind: 'pass', vars: { status: '200', body: 'echo sup3r-secret-value' }, summary: 'saw sup3r-secret-value' });
        const runId = await startWorkflowRun('wf-http5', 'ATL-2');
        expect(actions.resolveSecrets).toHaveBeenCalledWith('p1', ['TOK']);
        expect(actions.runHttpAction).toHaveBeenCalledWith(expect.anything(), {}, { TOK: 'sup3r-secret-value' });
        const run = await runOf(runId);
        expect(JSON.stringify(run.vars)).not.toContain('sup3r-secret-value');
        expect(JSON.stringify(await gateRowsOf(runId))).not.toContain('sup3r-secret-value');
        expect(run.vars).toMatchObject({ body: 'echo ***' });
    });

    const extractGraph = JSON.stringify({
            nodes: [node('start', 'start'), { ...node('tfm', 'extract'), label: 'tfm', extract: { file: '*.csproj', mode: 'xml', pattern: 'TargetFramework', var: 'tf' } }, node('ok', 'owner'), node('bad', 'owner'), node('end', 'end')],
            edges: [edge('start', 'tfm'), edge('tfm', 'ok'), edge('ok', 'end'), edge('bad', 'end'), edge('tfm', 'bad', 'fail')],
    });

    it('an extract step writes its var under its label and unprefixed', async () => {
        await insertWorkflow('wf-ext', { graph: extractGraph });
        actions.runExtractAction.mockResolvedValueOnce({ kind: 'pass', vars: { tf: 'net8.0' }, summary: 'tf = net8.0' });
        const runId = await startWorkflowRun('wf-ext', 'ATL-2');
        expect(await runOf(runId)).toMatchObject({ parked_node_id: 'ok', vars: { tf: 'net8.0', 'tfm.tf': 'net8.0' } });
        expect((await gateRowsOf(runId))[0]).toMatchObject({ command: 'extract tf from *.csproj', verdict: 'pass', repo_id: 'p1' });

    });

    it('an extract step that finds nothing takes the fail connection', async () => {
        await insertWorkflow('wf-ext2', { graph: extractGraph });
        actions.runExtractAction.mockResolvedValueOnce({ kind: 'fail', vars: {}, summary: 'no match' });
        const runId = await startWorkflowRun('wf-ext2', 'ATL-2');
        expect(await runOf(runId)).toMatchObject({ parked_node_id: 'bad', loop_count: 1 });
    });
});

describe('http and extract step edges', () => {
    const one = (step: object) =>
        JSON.stringify({
            nodes: [node('start', 'start'), step, node('ok', 'owner'), node('bad', 'owner'), node('end', 'end')],
            edges: [edge('start', (step as { id: string }).id), edge((step as { id: string }).id, 'ok'), edge('ok', 'end'), edge('bad', 'end'), edge((step as { id: string }).id, 'bad', 'fail')],
        });
    const gateRowsOf = (runId: string) => testDb.selectFrom('run_gate_results').select(['command', 'verdict', 'output_tail', 'repo_id']).where('workflow_run_id', '=', runId).execute();
    beforeEach(() => {
        actions.runHttpAction.mockReset();
        actions.runExtractAction.mockReset();
        actions.resolveSecrets.mockReset();
    });

    it('a run stopped while its request is in flight records nothing and routes nowhere', async () => {
        await insertWorkflow('wf-slow', { graph: one({ ...node('call', 'http'), label: 'call', http: { method: 'GET', url: 'https://h/slow' } }) });
        let answer: (r: unknown) => void = () => {};
        actions.runHttpAction.mockImplementationOnce(() => new Promise((r) => (answer = r)));
        const started = startWorkflowRun('wf-slow', 'ATL-2');
        await vi.waitFor(() => expect(actions.runHttpAction).toHaveBeenCalled());
        const run = await testDb.selectFrom('workflow_runs').select('id').where('workflow_id', '=', 'wf-slow').executeTakeFirstOrThrow();
        await cancelWorkflowRun(run.id);
        answer({ kind: 'pass', vars: { status: '200' }, summary: 'GET returned 200' });
        await started;
        expect(await runOf(run.id)).toMatchObject({ status: 'cancelled', parked_node_id: null });
        expect((await runOf(run.id)).vars).not.toHaveProperty('status');
        expect(await gateRowsOf(run.id)).toEqual([]);
    });

    it('an Extract step on a project run (no repo checked out) parks check_unavailable', async () => {
        await insertWorkflow('wf-x-none', { input_kind: 'none', use_worktree: false, graph: one({ ...node('read', 'extract'), label: 'read', extract: { file: 'a.txt', mode: 'regex', pattern: '(x)', var: 'v' } }) });
        const runId = await startWorkflowRun('wf-x-none', null);
        expect(await runOf(runId)).toMatchObject({ status: 'waiting_for_owner', parked_node_id: 'read', park_reason: 'The Extract step "read" had no repo to read from' });
        expect(await parkKind(runId)).toBe('check_unavailable');
        expect(actions.runExtractAction).not.toHaveBeenCalled();
    });

    it('an Extract step reads every repo of a multi-repo Task: each repo tags its summary and keeps its own var', async () => {
        await testDb.updateTable('project_repos').set({ name: 'core' }).where('id', '=', 'p1').execute();
        await testDb.insertInto('project_repos').values({ id: 'repo-web', project_id: 'p1', name: 'web', git_url: 'https://github.com/o/web', git_path: '/tmp/atlas-web', position: 1 }).execute();
        await testDb.updateTable('items').set({ repo_ids: JSON.stringify(['p1', 'repo-web']) }).where('id', '=', 'ATL-2').execute();
        await insertWorkflow('wf-x-multi', { graph: one({ ...node('read', 'extract'), label: 'tfm', extract: { file: '*.csproj', mode: 'xml', pattern: 'TargetFramework', var: 'tf' } }) });
        actions.runExtractAction
            .mockResolvedValueOnce({ kind: 'pass', vars: { tf: 'net8.0' }, summary: 'tf = net8.0' })
            .mockResolvedValueOnce({ kind: 'fail', vars: {}, summary: 'no xml match for TargetFramework' });
        const runId = await startWorkflowRun('wf-x-multi', 'ATL-2');
        const run = await runOf(runId);
        // core passed (its own var under its repo's name); web found nothing, so the step takes its fail edge naming web.
        expect(run).toMatchObject({ parked_node_id: 'bad', loop_count: 1 });
        expect(run.vars).toMatchObject({ 'core.tf': 'net8.0', 'tfm.tf': 'net8.0', tf: 'net8.0' });
        expect((await gateRowsOf(runId)).map((g) => [g.repo_id, g.verdict])).toEqual([
            ['p1', 'pass'],
            ['repo-web', 'fail'],
        ]);
    });

    // start -> coder -> <step> -> ok ; <step> --fail--> bad. Saved graphs are validated, so
    // a step lacking its settings can only reach a run through a snapshot written another way.
    const afterCoder = (step: { id: string }) =>
        JSON.stringify({
            nodes: [node('start', 'start'), node('coder', 'agent', { agent_id: 'agent-coder' }), step, node('ok', 'owner'), node('bad', 'owner'), node('end', 'end')],
            edges: [edge('start', 'coder'), edge('coder', step.id), edge(step.id, 'ok'), edge('ok', 'end'), edge('bad', 'end'), edge(step.id, 'bad', 'fail')],
        });
    const stripFromSnapshot = async (runId: string, nodeId: string, keys: string[]) => {
        const snap = (await runOf(runId)).graph_snapshot as IWorkflowGraph;
        const nodes = snap.nodes.map((n) => (n.id === nodeId ? Object.fromEntries(Object.entries(n).filter(([k]) => !keys.includes(k))) : n));
        await testDb.updateTable('workflow_runs').set({ graph_snapshot: JSON.stringify({ ...snap, nodes }) as never }).where('id', '=', runId).execute();
    };

    it('an HTTP step with no settings in the run\'s snapshot parks as a wiring gap, named by its id when its label is blank', async () => {
        await insertWorkflow('wf-http-bare', { graph: afterCoder({ ...node('call', 'http'), label: '   ', http: { method: 'GET', url: 'https://h/x' } }) });
        const runId = await startWorkflowRun('wf-http-bare', 'ATL-2');
        await stripFromSnapshot(runId, 'call', ['http']);
        await finishStep('completed', 'done');
        expect(await runOf(runId)).toMatchObject({
            status: 'waiting_for_owner',
            parked_node_id: 'call',
            park_reason: 'The HTTP step "call" has no settings. Fill them in the workflow builder, then resume the run.',
        });
        expect(await parkKind(runId)).toBe('wiring_gap');
        expect(actions.runHttpAction).not.toHaveBeenCalled();
        expect(await gateRowsOf(runId)).toEqual([]);
    });

    it('an Extract step with no settings parks as a wiring gap under its label and reads no file', async () => {
        await insertWorkflow('wf-x-bare', { graph: afterCoder({ ...node('read', 'extract'), label: 'Read TFM', extract: { file: 'a.txt', mode: 'regex', pattern: '(x)', var: 'v' } }) });
        const runId = await startWorkflowRun('wf-x-bare', 'ATL-2');
        await stripFromSnapshot(runId, 'read', ['extract']);
        await finishStep('completed', 'done');
        expect((await runOf(runId)).park_reason).toBe('The Extract step "Read TFM" has no settings. Fill them in the workflow builder, then resume the run.');
        expect(await parkKind(runId)).toBe('wiring_gap');
        expect(actions.runExtractAction).not.toHaveBeenCalled();
    });

    it('a Condition step with no expression parks as a wiring gap instead of routing', async () => {
        await insertWorkflow('wf-cond-bare', { graph: afterCoder({ ...node('check', 'condition' as never), expression: 'status == 200' }) });
        const runId = await startWorkflowRun('wf-cond-bare', 'ATL-2');
        await stripFromSnapshot(runId, 'check', ['expression']);
        await finishStep('completed', 'done');
        const run = await runOf(runId);
        expect(run).toMatchObject({ status: 'waiting_for_owner', parked_node_id: 'check', loop_count: 0 });
        expect(run.park_reason).toMatch(/^The Condition step "check" has an invalid expression: Write the condition as/);
        expect(await parkKind(runId)).toBe('wiring_gap');
    });
});

describe('for-each step', () => {
    // For-each children begin in the background (M10): every engine entry point
    // used here waits for those begins, and the begins they start, to settle.
    const drained =
        <A extends unknown[], R>(fn: (...args: A) => Promise<R>) =>
        async (...args: A): Promise<R> => {
            try {
                return await fn(...args);
            } finally {
                await beginsSettled();
            }
        };
    const startWorkflowRun = drained(engine.startWorkflowRun);
    const onStepFinished = drained(engine.onStepFinished);
    const onForeachChildDone = drained(engine.onForeachChildDone);
    const cancelWorkflowRun = drained(engine.cancelWorkflowRun);
    const resumeWorkflowRun = drained(engine.resumeWorkflowRun);
    const retryForeachFailed = drained(engine.retryForeachFailed);
    const cancelForeachWaiting = drained(engine.cancelForeachWaiting);
    const tickWorkflowDispatch = drained(engine.tickWorkflowDispatch);
    const reconcileWorkflowRuns = drained(engine.reconcileWorkflowRuns);

    // A project with repos r1, r2, r3. The loop (project-level, no worktree):
    // Start → For each(wf-child, max 2) → End. The child (one repo): Start →
    // Script `probe` (fail → End skipped) → Coder → End (PR).
    const childGraph = JSON.stringify({
        nodes: [
            node('start', 'start'),
            { ...node('probe', 'script'), command: 'grep -q x .', label: 'probe' },
            node('coder', 'agent', { agent_id: 'agent-coder' }),
            node('end', 'end'),
            { ...node('skip', 'end'), result: 'skipped' },
        ],
        edges: [edge('start', 'probe'), edge('probe', 'coder'), edge('probe', 'skip', 'fail'), edge('coder', 'end')],
    });
    const loopGraph = (opts: { failEdge?: boolean; repoIds?: string[]; maxParallel?: number } = {}) =>
        JSON.stringify({
            nodes: [
                node('start', 'start'),
                { ...node('loop', 'foreach' as never), sub_workflow_id: 'wf-child', max_parallel: opts.maxParallel ?? 2, ...(opts.repoIds ? { repo_ids: opts.repoIds } : {}) },
                ...(opts.failEdge ? [node('fix', 'owner')] : []),
                node('end', 'end'),
            ],
            edges: [edge('start', 'loop'), edge('loop', 'end'), ...(opts.failEdge ? [edge('loop', 'fix', 'fail'), edge('fix', 'end')] : [])],
        });
    const children = (parentId: string) =>
        testDb
            .selectFrom('workflow_runs')
            .selectAll()
            .where('parent_workflow_run_id', '=', parentId)
            .orderBy('started_at')
            .orderBy('id')
            .execute();
    const childFor = async (parentId: string, repoId: string) => {
        const row = (await children(parentId)).filter((c) => c.repo_id === repoId).at(-1);
        if (!row) throw new Error(`no child for ${repoId}`);
        return row;
    };
    /** Finishes the live agent step of the child run on `repoId`, the way the runner would. */
    const finish = async (parentId: string, repoId: string, status: RunStatus = 'completed', outcome: RunOutcomeKind | null = 'done', reason?: string) => {
        const child = await childFor(parentId, repoId);
        const step = await testDb
            .selectFrom('agent_runs')
            .select('id')
            .where('workflow_run_id', '=', child.id)
            .where('status', 'in', ['queued', 'in_progress'])
            .executeTakeFirstOrThrow();
        await testDb
            .updateTable('agent_runs')
            .set({ status, completed_at: new Date().toISOString(), outcome_kind: outcome, outcome_reason: reason ?? null })
            .where('id', '=', step.id)
            .execute();
        await onStepFinished(step.id);
    };
    const workflowNotes = () => testDb.selectFrom('notifications').select(['id', 'message', 'link_url']).where('event_type', '=', 'workflow_run').orderBy('id').execute();

    beforeEach(async () => {
        await testDb.deleteFrom('project_repos').where('project_id', '=', 'p1').execute();
        for (const [i, id] of ['r1', 'r2', 'r3'].entries()) {
            await testDb
                .insertInto('project_repos')
                .values({ id, project_id: 'p1', name: `repo-${id}`, git_url: `https://github.com/o/${id}`, git_path: `/tmp/${id}`, position: i })
                .execute();
        }
        await insertWorkflow('wf-child', { input_kind: 'repo', graph: childGraph });
        await insertWorkflow('wf-loop', { input_kind: 'none', use_worktree: false, name: 'Migrate all', graph: loopGraph() });
    });

    it('a loop child refuses an item, a missing parent, a parent not looping over it, another project and a repo outside it', async () => {
        const parentId = await startWorkflowRun('wf-loop', null, undefined, { startedByUserId: 'owner-1' });
        const child = (foreach: { parentRunId?: string; nodeId?: string; repoId?: string }, itemId: string | null = null) =>
            startWorkflowRun('wf-child', itemId, undefined, { foreach: { parentRunId: parentId, nodeId: 'loop', repoId: 'r3', ...foreach } });
        await expect(child({}, 'ATL-2')).rejects.toMatchObject({ code: 'invalid', message: 'A repo workflow runs on a repo, not on an item' });
        await expect(child({ parentRunId: 'no-such-run' })).rejects.toMatchObject({ code: 'not_found', message: 'Parent run not found' });
        await expect(child({ nodeId: 'end' })).rejects.toMatchObject({ code: 'invalid', message: 'The parent run has no For-each step looping over this workflow' });
        await expect(child({ repoId: 'no-such-repo' })).rejects.toMatchObject({ code: 'not_found', message: 'Repo not found in this project' });
        await insertProject('p2', 'OTH', { git_path: '/tmp/repo2' });
        await testDb.updateTable('workflows').set({ project_id: 'p2' }).where('id', '=', 'wf-child').execute();
        await expect(child({})).rejects.toMatchObject({ code: 'invalid', message: 'The loop workflow belongs to a different project than its parent' });
        // A repo workflow started on its own is refused.
        await expect(startWorkflowRun('wf-child', null)).rejects.toMatchObject({ code: 'invalid', message: 'A repo workflow runs only from a For-each step' });
    });

    it('a child that cannot be created for a reason other than a slot or the budget parks the loop, naming the repo', async () => {
        await testDb.updateTable('workflows').set({ graph: JSON.stringify({ nodes: [node('start', 'start')], edges: [] }) }).where('id', '=', 'wf-child').execute();
        const parentId = await startWorkflowRun('wf-loop', null, undefined, { startedByUserId: 'owner-1' });
        const parent = await runOf(parentId);
        expect(parent).toMatchObject({ status: 'waiting_for_owner', parked_node_id: 'loop' });
        expect(parent?.park_reason).toMatch(/^Could not start the run for repo-r1: Workflow graph is invalid: /);
        expect(await children(parentId)).toEqual([]);
    });

    it('only a run at its For-each step can retry its repos', async () => {
        await expect(retryForeachFailed('no-such-run')).rejects.toMatchObject({ code: 'conflict', message: 'Only a run at its For-each step can retry its repos' });
        const id = await startWorkflowRun('wf-dev', 'ATL-2');
        await expect(retryForeachFailed(id)).rejects.toMatchObject({ code: 'conflict' });
    });

    it('runs two children then the third and passes when all complete', async () => {
        const parentId = await startWorkflowRun('wf-loop', null, undefined, { startedByUserId: 'owner-1' });
        let kids = await children(parentId);
        expect(kids.map((c) => c.repo_id)).toEqual(['r1', 'r2']);
        const [first] = kids;
        expect(first).toMatchObject({
            parent_node_id: 'loop',
            item_id: null,
            status: 'running',
            started_by_user_id: 'owner-1',
            repo_ids: ['r1'],
            vars: { repo_id: 'r1', repo_name: 'repo-r1', repo_url: 'https://github.com/o/r1' },
        });
        expect(first?.branch).toBe(`atlas/wf/${first?.id}`);
        expect(await runOf(parentId)).toMatchObject({ status: 'running', current_node_id: 'loop' });

        await finish(parentId, 'r1');
        kids = await children(parentId);
        expect(kids.map((c) => c.repo_id)).toEqual(['r1', 'r2', 'r3']);
        expect(await childFor(parentId, 'r1')).toMatchObject({ status: 'completed', result: null, pr_url: 'https://github.com/o/r/pull/7' });

        await finish(parentId, 'r2');
        expect(await runOf(parentId)).toMatchObject({ status: 'running', current_node_id: 'loop' });
        await finish(parentId, 'r3');
        expect(await runOf(parentId)).toMatchObject({
            status: 'completed',
            vars: { 'foreach.loop.completed': '3', 'foreach.loop.skipped': '0', 'foreach.loop.failed': '0' },
        });
        expect(git.openPullRequest).toHaveBeenCalledTimes(3);
    });

    /** The children begin side by side, so a filter answers by the repo it runs in, not by call order. */
    const filterFailsOn = (repoId: string) =>
        gate.runNamedCommand.mockImplementation((async (opts: { extraEnv?: Record<string, string> }) =>
            opts.extraEnv?.['ATLAS_VAR_REPO_ID'] === repoId ? { kind: 'fail', output: 'no match' } : { kind: 'pass' }) as never);

    it('a child whose start rejects with no error at all is still parked', async () => {
        gate.runNamedCommand.mockImplementation((async (opts: { extraEnv?: Record<string, string> }) =>
            opts.extraEnv?.['ATLAS_VAR_REPO_ID'] === 'r1' ? Promise.reject(undefined) : { kind: 'pass' }) as never);
        const parentId = await startWorkflowRun('wf-loop', null, undefined, { startedByUserId: 'owner-1' });
        expect(await childFor(parentId, 'r1')).toMatchObject({ status: 'waiting_for_owner', park_reason: 'Could not start the run: undefined' });
    });

    it('a child whose filter fails is skipped and opens no PR', async () => {
        filterFailsOn('r2');
        const parentId = await startWorkflowRun('wf-loop', null, undefined, { startedByUserId: 'owner-1' });
        // r2 skipped at once, so its slot went straight to r3.
        expect((await children(parentId)).map((c) => c.repo_id)).toEqual(['r1', 'r2', 'r3']);
        expect(await childFor(parentId, 'r2')).toMatchObject({ status: 'completed', result: 'skipped', current_node_id: 'skip', pr_url: null });
        expect(git.openPullRequest).not.toHaveBeenCalled();
        expect(git.cleanupWorktreeAfterPush).toHaveBeenCalledTimes(1);

        await finish(parentId, 'r1');
        await finish(parentId, 'r3');
        expect(git.openPullRequest).toHaveBeenCalledTimes(2);
        expect(await runOf(parentId)).toMatchObject({ status: 'completed', vars: { 'foreach.loop.completed': '2', 'foreach.loop.skipped': '1', 'foreach.loop.failed': '0' } });
    });

    it('a parked child frees its slot and the parent routes to fail when done', async () => {
        await testDb.updateTable('workflows').set({ graph: loopGraph({ failEdge: true }) }).where('id', '=', 'wf-loop').execute();
        const parentId = await startWorkflowRun('wf-loop', null, undefined, { startedByUserId: 'owner-1' });
        await finish(parentId, 'r1', 'completed', 'asked_question', 'which framework?');
        expect(await childFor(parentId, 'r1')).toMatchObject({ status: 'waiting_for_owner' });
        // The parked child does not park its parent, and r3 takes its slot.
        expect(await runOf(parentId)).toMatchObject({ status: 'running', current_node_id: 'loop' });
        expect((await children(parentId)).map((c) => c.repo_id)).toEqual(['r1', 'r2', 'r3']);

        await finish(parentId, 'r2');
        await finish(parentId, 'r3');
        expect(await runOf(parentId)).toMatchObject({
            status: 'waiting_for_owner',
            parked_node_id: 'fix',
            loop_count: 1,
            vars: { 'foreach.loop.completed': '2', 'foreach.loop.failed': '1' },
        });
    });

    it('with no fail edge the parent parks foreach_failed with a count', async () => {
        const parentId = await startWorkflowRun('wf-loop', null, undefined, { startedByUserId: 'owner-1' });
        await finish(parentId, 'r1', 'completed', 'asked_question', 'which framework?');
        await finish(parentId, 'r2');
        await finish(parentId, 'r3');
        expect(await runOf(parentId)).toMatchObject({ status: 'waiting_for_owner', parked_node_id: 'loop', park_reason: '1 of 3 repos needs you' });
        expect(await parkKind(parentId)).toBe('foreach_failed');
    });

    it('keeps a repo pending when its child cannot start yet', async () => {
        await testDb.updateTable('workflows').set({ graph: loopGraph({ maxParallel: 3 }) }).where('id', '=', 'wf-loop').execute();
        // A live Task run holds r3, whose limit is 1: r3's run waits for it (call 7).
        await testDb.updateTable('items').set({ repo_ids: JSON.stringify(['r3']) }).where('id', '=', 'ATL-2').execute();
        const taskRun = await startWorkflowRun('wf-dev', 'ATL-2');

        const parentId = await startWorkflowRun('wf-loop', null, undefined, { startedByUserId: 'owner-1' });
        expect((await children(parentId)).map((c) => c.repo_id)).toEqual(['r1', 'r2']);
        expect(await runOf(parentId)).toMatchObject({ status: 'running', current_node_id: 'loop' });

        await tickWorkflowDispatch();
        expect((await children(parentId)).map((c) => c.repo_id)).toEqual(['r1', 'r2']);
        // A full repo is capacity, not setup: the step says why and keeps waiting.
        expect((await workflowsService.getRun(parentId))?.foreach[0]?.waiting_reason).toBe(
            "repo-r3 already has 1 run going. This repo's run starts when one finishes.",
        );

        await testDb.updateTable('workflow_runs').set({ status: 'completed' }).where('id', '=', taskRun).execute();
        await tickWorkflowDispatch();
        expect((await children(parentId)).map((c) => c.repo_id)).toEqual(['r1', 'r2', 'r3']);
        expect(await childFor(parentId, 'r3')).toMatchObject({ status: 'running' });
    });

    it('concurrent child finishes start one replacement each and route once', async () => {
        const parentId = await startWorkflowRun('wf-loop', null, undefined, { startedByUserId: 'owner-1' });
        const [c1, c2] = (await children(parentId)).map((c) => c.id) as [string, string];
        await testDb.updateTable('workflow_runs').set({ status: 'completed' }).where('id', 'in', [c1, c2]).execute();
        await Promise.all([onForeachChildDone(c1), onForeachChildDone(c2)]);
        const kids = await children(parentId);
        expect(kids.map((c) => c.repo_id)).toEqual(['r1', 'r2', 'r3']);
        const c3 = (await childFor(parentId, 'r3')).id;

        await testDb.updateTable('workflow_runs').set({ status: 'completed' }).where('id', '=', c3).execute();
        await Promise.all([onForeachChildDone(c3), onForeachChildDone(c3), onForeachChildDone(c1)]);
        expect(await runOf(parentId)).toMatchObject({ status: 'completed' });
        const finished = (await workflowNotes()).filter((n) => n.message.startsWith('Migrate all finished'));
        expect(finished).toHaveLength(1);
    });

    it('parks when there are no repos to loop over', async () => {
        await testDb.updateTable('workflows').set({ graph: loopGraph({ repoIds: ['gone'] }) }).where('id', '=', 'wf-loop').execute();
        const parentId = await startWorkflowRun('wf-loop', null, undefined, { startedByUserId: 'owner-1' });
        expect(await runOf(parentId)).toMatchObject({ status: 'waiting_for_owner', parked_node_id: 'loop', park_reason: 'No repos to run on' });
        expect(await parkKind(parentId)).toBe('foreach_failed');
        expect(await children(parentId)).toEqual([]);
    });

    it('a For-each step in a workflow with no project has no repos to loop over, and parks', async () => {
        await testDb.updateTable('workflows').set({ project_id: null }).where('id', '=', 'wf-loop').execute();
        const parentId = await startWorkflowRun('wf-loop', null, undefined, { startedByUserId: 'owner-1' });
        expect(await runOf(parentId)).toMatchObject({ project_id: null, status: 'waiting_for_owner', parked_node_id: 'loop', park_reason: 'No repos to run on' });
        expect(await parkKind(parentId)).toBe('foreach_failed');
        expect(await children(parentId)).toEqual([]);
        // The run page shows the step with nothing in it rather than failing to load.
        expect((await workflowsService.getRun(parentId))?.foreach).toEqual([expect.objectContaining({ node_id: 'loop', total: 0, targets: [] })]);
    });

    it('loops over only the repos the step names', async () => {
        await testDb.updateTable('workflows').set({ graph: loopGraph({ repoIds: ['r3', 'gone', 'r1'] }) }).where('id', '=', 'wf-loop').execute();
        const parentId = await startWorkflowRun('wf-loop', null, undefined, { startedByUserId: 'owner-1' });
        expect((await children(parentId)).map((c) => c.repo_id)).toEqual(['r3', 'r1']);
    });

    it('child notifications are not sent; parent notifies once', async () => {
        const parentId = await startWorkflowRun('wf-loop', null, undefined, { startedByUserId: 'owner-1' });
        await finish(parentId, 'r1', 'completed', 'asked_question', 'which framework?');
        await finish(parentId, 'r2');
        expect(sendExternal).not.toHaveBeenCalled();
        await finish(parentId, 'r3');
        expect(sendExternal).toHaveBeenCalledTimes(1);
        expect(sendExternal.mock.calls[0]?.[1]).toContain('1 of 3 repos needs you');
        const notes = await workflowNotes();
        expect(notes).toHaveLength(1);
        expect(notes[0]?.link_url).toBe(`/workflows/wf-loop/runs/${parentId}`);
    });

    it('refuses a repo workflow started on its own, and a For-each child of another kind of workflow', async () => {
        await expect(startWorkflowRun('wf-child', null)).rejects.toMatchObject({ code: 'invalid' });
        const parentId = await startWorkflowRun('wf-loop', null, undefined, { startedByUserId: 'owner-1' });
        await expect(
            startWorkflowRun('wf-dev', null, undefined, { foreach: { parentRunId: parentId, nodeId: 'loop', repoId: 'r1' } }),
        ).rejects.toMatchObject({ code: 'invalid' });
    });

    // ─── Task 8: stop, resume, retry, reconcile, bulk actions ──────────────

    const liveSteps = (runId: string) =>
        testDb.selectFrom('agent_runs').select('id').where('workflow_run_id', '=', runId).where('status', 'in', ['queued', 'in_progress']).execute();

    it('stopping the parent cancels live children and starts no more', async () => {
        const parentId = await startWorkflowRun('wf-loop', null, undefined, { startedByUserId: 'owner-1' });
        const [c1, c2] = (await children(parentId)).map((c) => c.id) as [string, string];
        await cancelWorkflowRun(parentId);
        expect(await runOf(parentId)).toMatchObject({ status: 'cancelled' });
        expect((await children(parentId)).map((c) => [c.repo_id, c.status])).toEqual([['r1', 'cancelled'], ['r2', 'cancelled']]);
        expect(await liveSteps(c1)).toEqual([]);
        expect(await liveSteps(c2)).toEqual([]);
        await tickWorkflowDispatch();
        await onForeachChildDone(c1);
        expect(await children(parentId)).toHaveLength(2);
    });

    it('a stopped child is marked for its push, and marked pushed once it is (I7)', async () => {
        const parentId = await startWorkflowRun('wf-loop', null, undefined, { startedByUserId: 'owner-1' });
        git.pushWorktree.mockClear();
        await cancelWorkflowRun(parentId);
        await stoppedPushesSettled();
        const kids = await children(parentId);
        expect(kids.map((c) => [c.repo_id, c.status, c.stopped_push, c.stopped_push_claimed_at])).toEqual([
            ['r1', 'cancelled', 'pushed', null],
            ['r2', 'cancelled', 'pushed', null],
        ]);
        expect(git.pushWorktree).toHaveBeenCalledTimes(2);
        // Nothing is left to requeue: the next reconcile pushes nothing again.
        await reconcileWorkflowRuns();
        await stoppedPushesSettled();
        expect(git.pushWorktree).toHaveBeenCalledTimes(2);
    });

    it('a push lost to a restart is pushed by the reconcile tick, once; a live lease is left alone (I7)', async () => {
        const parentId = await startWorkflowRun('wf-loop', null, undefined, { startedByUserId: 'owner-1' });
        const [c1, c2] = (await children(parentId)).map((c) => c.id) as [string, string];
        // As a crashed process leaves them: c1 never claimed, c2 claimed a minute ago (its lease is still live).
        await testDb.updateTable('workflow_runs').set({ status: 'cancelled', finished_at: new Date().toISOString(), stopped_push: 'pending' }).where('id', 'in', [c1, c2]).execute();
        await testDb.updateTable('workflow_runs').set({ stopped_push_claimed_at: new Date(Date.now() - 60_000).toISOString() }).where('id', '=', c2).execute();
        git.pushWorktree.mockClear();
        await reconcileWorkflowRuns();
        await stoppedPushesSettled();
        expect(await runOf(c1)).toMatchObject({ stopped_push: 'pushed', stopped_push_claimed_at: null });
        expect(await runOf(c2)).toMatchObject({ stopped_push: 'pending' });
        expect(git.pushWorktree).toHaveBeenCalledTimes(1);

        // Once its lease is stale, c2 is taken too; a failed push is recorded and not retried.
        await testDb.updateTable('workflow_runs').set({ stopped_push_claimed_at: new Date(Date.now() - 60 * 60_000).toISOString() }).where('id', '=', c2).execute();
        git.pushWorktree.mockResolvedValueOnce({ pushed: false, alreadyUpToDate: false, error: 'no credential' } as never);
        await reconcileWorkflowRuns();
        await stoppedPushesSettled();
        expect(await runOf(c2)).toMatchObject({ stopped_push: 'failed', stopped_push_claimed_at: null });
        await reconcileWorkflowRuns();
        await stoppedPushesSettled();
        expect(git.pushWorktree).toHaveBeenCalledTimes(2);
    });

    it('a pending push on a run that is not stopped is never claimed', async () => {
        const parentId = await startWorkflowRun('wf-loop', null, undefined, { startedByUserId: 'owner-1' });
        const c1 = (await childFor(parentId, 'r1')).id;
        await testDb.updateTable('workflow_runs').set({ stopped_push: 'pending' }).where('id', '=', c1).execute();
        git.pushWorktree.mockClear();
        await reconcileWorkflowRuns();
        await stoppedPushesSettled();
        expect(git.pushWorktree).not.toHaveBeenCalled();
        expect(await runOf(c1)).toMatchObject({ status: 'running', stopped_push: 'pending', stopped_push_claimed_at: null });
    });

    it('a push that outlives its lease runs once here, and records nothing over a newer claim', async () => {
        const parentId = await startWorkflowRun('wf-loop', null, undefined, { startedByUserId: 'owner-1' });
        const c1 = (await childFor(parentId, 'r1')).id;
        await testDb.updateTable('workflow_runs').set({ status: 'cancelled', finished_at: new Date().toISOString(), stopped_push: 'pending' }).where('id', '=', c1).execute();
        let release!: () => void;
        let pushing!: () => void;
        const started = new Promise<void>((resolve) => (pushing = resolve));
        git.pushWorktree.mockClear();
        git.pushWorktree.mockImplementationOnce(async () => {
            pushing();
            await new Promise<void>((resolve) => (release = resolve));
            return { pushed: true, alreadyUpToDate: false };
        });
        await reconcileWorkflowRuns();
        await started;
        // The push runs past its 15-minute lease: the tick finds it stale and requeues it.
        await testDb.updateTable('workflow_runs').set({ stopped_push_claimed_at: new Date(Date.now() - 60 * 60_000).toISOString() }).where('id', '=', c1).execute();
        await reconcileWorkflowRuns();
        // Another process takes the stale lease meanwhile.
        const theirs = new Date(Date.now() - 1000);
        await testDb.updateTable('workflow_runs').set({ stopped_push_claimed_at: theirs.toISOString() }).where('id', '=', c1).execute();
        release();
        await stoppedPushesSettled();
        expect(git.pushWorktree).toHaveBeenCalledTimes(1);
        const row = await runOf(c1);
        expect(row.stopped_push).toBe('pending');
        expect(new Date(row.stopped_push_claimed_at as unknown as string).getTime()).toBe(theirs.getTime());
    });

    it('shutdown waits for a stopped push, up to its bound', async () => {
        const parentId = await startWorkflowRun('wf-loop', null, undefined, { startedByUserId: 'owner-1' });
        const c1 = (await childFor(parentId, 'r1')).id;
        let release!: () => void;
        let pushing!: () => void;
        const started = new Promise<void>((resolve) => (pushing = resolve));
        git.pushWorktree.mockImplementationOnce(async () => {
            pushing();
            await new Promise<void>((resolve) => (release = resolve));
            return { pushed: true, alreadyUpToDate: false };
        });
        await engine.cancelWorkflowRun(c1);
        await started;
        expect(await engine.backgroundWorkSettled(50)).toBe(false);
        release();
        expect(await engine.backgroundWorkSettled(10_000)).toBe(true);
        expect(await runOf(c1)).toMatchObject({ stopped_push: 'pushed' });
        expect(await engine.backgroundWorkSettled(0)).toBe(true);
    });

    it('stopping one child cancels only that child, and its slot goes to the next repo (ruling 1)', async () => {
        const parentId = await startWorkflowRun('wf-loop', null, undefined, { startedByUserId: 'owner-1' });
        const c1 = (await childFor(parentId, 'r1')).id;
        await cancelWorkflowRun(c1);
        expect(await runOf(c1)).toMatchObject({ status: 'cancelled' });
        expect(await runOf(parentId)).toMatchObject({ status: 'running', current_node_id: 'loop' });
        expect(await childFor(parentId, 'r2')).toMatchObject({ status: 'running' });
        expect(await childFor(parentId, 'r3')).toMatchObject({ status: 'running' });
    });

    it('resuming a foreach_failed parent retries only repos that need attention', async () => {
        const parentId = await startWorkflowRun('wf-loop', null, undefined, { startedByUserId: 'owner-1' });
        await finish(parentId, 'r1', 'completed', 'asked_question', 'which framework?');
        await finish(parentId, 'r2');
        await finish(parentId, 'r3');
        expect(await runOf(parentId)).toMatchObject({ status: 'waiting_for_owner', park_reason: '1 of 3 repos needs you' });
        const old = await childFor(parentId, 'r1');
        expect(old.status).toBe('waiting_for_owner');

        await resumeWorkflowRun(parentId);
        const kids = await children(parentId);
        // The old r1 row stays for history; it was cancelled (it held r1's only slot) and one new child started.
        expect(kids.map((c) => c.repo_id)).toEqual(['r1', 'r2', 'r3', 'r1']);
        expect(await runOf(old.id)).toMatchObject({ status: 'cancelled' });
        expect((await runOf(old.id)).superseded_at).not.toBeNull();
        expect(await childFor(parentId, 'r1')).toMatchObject({ status: 'running', superseded_at: null });
        expect(await runOf(parentId)).toMatchObject({ status: 'running', current_node_id: 'loop' });

        const detail = await workflowsService.getRun(parentId);
        expect(detail?.repo_children).toHaveLength(4);
        expect(detail?.foreach[0]).toMatchObject({ node_id: 'loop', running: 1, completed: 2, needs_attention: 0, cancelled: 0 });

        await finish(parentId, 'r1');
        expect(await runOf(parentId)).toMatchObject({ status: 'completed', vars: { 'foreach.loop.completed': '3', 'foreach.loop.failed': '0' } });
    });

    it('re-entering the For-each step from an Owner step retries only the failed repos (I2)', async () => {
        const graph = JSON.parse(loopGraph({ failEdge: true })) as IWorkflowGraph;
        graph.edges = graph.edges.filter((e) => !(e.source === 'fix' && e.target === 'end'));
        graph.edges.push(edge('fix', 'loop') as never);
        await testDb.updateTable('workflows').set({ graph: JSON.stringify(graph) }).where('id', '=', 'wf-loop').execute();
        const parentId = await startWorkflowRun('wf-loop', null, undefined, { startedByUserId: 'owner-1' });
        await finish(parentId, 'r1', 'completed', 'asked_question', 'which framework?');
        await finish(parentId, 'r2');
        await finish(parentId, 'r3');
        expect(await runOf(parentId)).toMatchObject({ status: 'waiting_for_owner', parked_node_id: 'fix' });
        const old = await childFor(parentId, 'r1');

        // The Owner passes the review: the loop re-enters For each.
        await resumeWorkflowRun(parentId);
        expect(await runOf(parentId)).toMatchObject({ status: 'running', current_node_id: 'loop' });
        expect((await children(parentId)).map((c) => c.repo_id)).toEqual(['r1', 'r2', 'r3', 'r1']);
        expect(await runOf(old.id)).toMatchObject({ status: 'cancelled' });
        expect((await runOf(old.id)).superseded_at).not.toBeNull();
        expect(await childFor(parentId, 'r1')).toMatchObject({ status: 'running', superseded_at: null });

        await finish(parentId, 'r1');
        expect(await runOf(parentId)).toMatchObject({ status: 'completed', vars: { 'foreach.loop.completed': '3', 'foreach.loop.failed': '0' } });
    });

    it('retry-failed on a running parent cancels the waiting child and the retry survives a full set of slots (ruling 2)', async () => {
        const parentId = await startWorkflowRun('wf-loop', null, undefined, { startedByUserId: 'owner-1' });
        await finish(parentId, 'r1', 'completed', 'asked_question', 'which framework?');
        const old = await childFor(parentId, 'r1');
        // r2 and r3 hold both slots: the retried r1 waits as pending.
        expect(await retryForeachFailed(parentId)).toBe(0);
        expect(await runOf(old.id)).toMatchObject({ status: 'cancelled' });
        expect(await children(parentId)).toHaveLength(3);
        // A later pass must not count the cancelled row as r1's verdict.
        await finish(parentId, 'r2');
        expect((await children(parentId)).map((c) => c.repo_id)).toEqual(['r1', 'r2', 'r3', 'r1']);
        await finish(parentId, 'r3');
        expect(await runOf(parentId)).toMatchObject({ status: 'running' });
        await finish(parentId, 'r1');
        expect(await runOf(parentId)).toMatchObject({ status: 'completed' });
    });

    it('a retry does not supersede a waiting child the Owner resumed before the cancel landed (fix I1)', async () => {
        const parentId = await startWorkflowRun('wf-loop', null, undefined, { startedByUserId: 'owner-1' });
        await finish(parentId, 'r1', 'completed', 'asked_question', 'which framework?');
        const old = await childFor(parentId, 'r1');
        // The Owner's resume races the retry: between the retry reading r1 as
        // waiting and cancelling it, r1 turns running, so the cancel matches nothing.
        await sql
            .raw(
                `CREATE FUNCTION test_resume_first() RETURNS trigger LANGUAGE plpgsql AS $$
                BEGIN
                    IF OLD.id = '${old.id}' AND OLD.status = 'waiting_for_owner' AND NEW.status = 'cancelled' THEN
                        UPDATE workflow_runs SET status = 'running' WHERE id = OLD.id;
                        RETURN NULL;
                    END IF;
                    RETURN NEW;
                END $$;
                CREATE TRIGGER a_test_resume_first BEFORE UPDATE ON workflow_runs FOR EACH ROW EXECUTE FUNCTION test_resume_first();`,
            )
            .execute(testDb);
        try {
            expect(await retryForeachFailed(parentId)).toBe(0);
        } finally {
            await sql.raw('DROP TRIGGER a_test_resume_first ON workflow_runs; DROP FUNCTION test_resume_first();').execute(testDb);
        }
        expect(await runOf(old.id)).toMatchObject({ status: 'running', superseded_at: null });
        expect((await children(parentId)).map((c) => c.repo_id)).toEqual(['r1', 'r2', 'r3']);
        // The running r1 still counts: finishing the others does not start a second r1.
        await finish(parentId, 'r2');
        await finish(parentId, 'r3');
        expect(await children(parentId)).toHaveLength(3);
        expect(await runOf(parentId)).toMatchObject({ status: 'running', current_node_id: 'loop' });
    });

    it('retry-failed starts the new child at once when a slot is free, and refuses a run off its For-each step', async () => {
        await testDb.updateTable('workflows').set({ graph: loopGraph({ maxParallel: 3 }) }).where('id', '=', 'wf-loop').execute();
        const parentId = await startWorkflowRun('wf-loop', null, undefined, { startedByUserId: 'owner-1' });
        await finish(parentId, 'r1', 'completed', 'asked_question', 'which framework?');
        expect(await retryForeachFailed(parentId)).toBe(1);
        expect(await childFor(parentId, 'r1')).toMatchObject({ status: 'running' });
        await cancelWorkflowRun(parentId);
        await expect(retryForeachFailed(parentId)).rejects.toMatchObject({ code: 'conflict' });
    });

    it('resume copes with a child the Owner resumed after the parent parked (rulings 1 and 3)', async () => {
        const parentId = await startWorkflowRun('wf-loop', null, undefined, { startedByUserId: 'owner-1' });
        await finish(parentId, 'r1', 'completed', 'asked_question', 'which framework?');
        await finish(parentId, 'r2');
        await finish(parentId, 'r3');
        expect(await runOf(parentId)).toMatchObject({ status: 'waiting_for_owner' });
        const r1 = await childFor(parentId, 'r1');

        // Resuming the child alone leaves the parent parked and refreshes the child's own worktree.
        git.ensureWorktree.mockClear();
        await resumeWorkflowRun(r1.id);
        expect(await runOf(r1.id)).toMatchObject({ status: 'running' });
        expect(await runOf(parentId)).toMatchObject({ status: 'waiting_for_owner', park_reason: '1 of 3 repos needs you' });
        expect(git.ensureWorktree).toHaveBeenCalledWith(expect.objectContaining({ branch: r1.branch, pushUpstream: false }));

        await finish(parentId, 'r1');
        expect(await runOf(r1.id)).toMatchObject({ status: 'completed' });
        expect(await runOf(parentId)).toMatchObject({ status: 'waiting_for_owner' });

        // The latest child per repo decides: r1 is done, so nothing is retried.
        await resumeWorkflowRun(parentId);
        expect(await children(parentId)).toHaveLength(3);
        expect(await runOf(parentId)).toMatchObject({ status: 'completed', vars: { 'foreach.loop.completed': '3' } });
    });

    it('resume leaves a child that is running again alone', async () => {
        const parentId = await startWorkflowRun('wf-loop', null, undefined, { startedByUserId: 'owner-1' });
        await finish(parentId, 'r1', 'completed', 'asked_question', 'which framework?');
        await finish(parentId, 'r2');
        await finish(parentId, 'r3');
        const r1 = await childFor(parentId, 'r1');
        await resumeWorkflowRun(r1.id);
        await resumeWorkflowRun(parentId);
        expect(await children(parentId)).toHaveLength(3);
        expect(await runOf(r1.id)).toMatchObject({ status: 'running', superseded_at: null });
        expect(await runOf(parentId)).toMatchObject({ status: 'running', current_node_id: 'loop' });
        await finish(parentId, 'r1');
        expect(await runOf(parentId)).toMatchObject({ status: 'completed' });
    });

    it('cancel-waiting cancels the parked children and the batch goes on', async () => {
        await testDb.updateTable('workflows').set({ graph: loopGraph({ maxParallel: 3 }) }).where('id', '=', 'wf-loop').execute();
        const parentId = await startWorkflowRun('wf-loop', null, undefined, { startedByUserId: 'owner-1' });
        await finish(parentId, 'r1', 'completed', 'asked_question', 'q1');
        await finish(parentId, 'r2', 'completed', 'asked_question', 'q2');
        expect(await cancelForeachWaiting(parentId)).toBe(2);
        expect((await children(parentId)).map((c) => c.status)).toEqual(['cancelled', 'cancelled', 'running']);
        expect(await runOf(parentId)).toMatchObject({ status: 'running' });
        expect(await cancelForeachWaiting(parentId)).toBe(0);
        await finish(parentId, 'r3');
        expect(await runOf(parentId)).toMatchObject({ status: 'waiting_for_owner', park_reason: '2 of 3 repos need you' });
    });

    it('reconcile routes a foreach parent whose children all finished', async () => {
        await testDb.updateTable('workflows').set({ graph: loopGraph({ maxParallel: 3 }) }).where('id', '=', 'wf-loop').execute();
        const parentId = await startWorkflowRun('wf-loop', null, undefined, { startedByUserId: 'owner-1' });
        // Finished behind the engine's back: no callback reached the parent.
        await testDb.updateTable('workflow_runs').set({ status: 'completed' }).where('parent_workflow_run_id', '=', parentId).execute();
        await testDb.updateTable('agent_runs').set({ status: 'completed' }).execute();
        await reconcileWorkflowRuns();
        expect(await runOf(parentId)).toMatchObject({ status: 'completed', current_node_id: 'end', vars: { 'foreach.loop.completed': '3' } });
    });

    it('reconcile leaves a stale parent alone while its children are parked or pending (ruling 4)', async () => {
        await testDb.updateTable('workflows').set({ graph: loopGraph({ maxParallel: 3 }) }).where('id', '=', 'wf-loop').execute();
        await testDb.updateTable('items').set({ repo_ids: JSON.stringify(['r3']) }).where('id', '=', 'ATL-2').execute();
        await startWorkflowRun('wf-dev', 'ATL-2');
        const parentId = await startWorkflowRun('wf-loop', null, undefined, { startedByUserId: 'owner-1' });
        expect((await children(parentId)).map((c) => c.repo_id)).toEqual(['r1', 'r2']);
        await finish(parentId, 'r1', 'completed', 'asked_question', 'q1');
        await finish(parentId, 'r2');
        // An hour on, with the tick gated (nothing touched the parent meanwhile).
        expect(await reconcileWorkflowRuns(new Date(Date.now() + 60 * 60 * 1000))).toBe(0);
        expect(await runOf(parentId)).toMatchObject({ status: 'running', current_node_id: 'loop' });
        expect(await children(parentId)).toHaveLength(2);
    });

    it('parks the parent when the only pending repos are over budget, and a resume retries them (ruling 5)', async () => {
        const parentId = await startWorkflowRun('wf-loop', null, undefined, { startedByUserId: 'owner-1' });
        await testDb.insertInto('budgets').values({ scope: 'project', project_id: 'p1', user_id: null, monthly_usd: 5 }).execute();
        await testDb
            .insertInto('agent_runs')
            .values({ id: 'spend-1', agent_id: 'agent-coder', project_id: 'p1', status: 'completed', total_cost_usd: 6, completed_at: new Date().toISOString() })
            .execute();
        await finish(parentId, 'r1');
        // r2 still runs: r3 just waits.
        expect(await runOf(parentId)).toMatchObject({ status: 'running' });
        await finish(parentId, 'r2');
        expect(await runOf(parentId)).toMatchObject({ status: 'waiting_for_owner', parked_node_id: 'loop', park_reason: 'Budget reached: 1 repo not started' });
        expect(await parkKind(parentId)).toBe('foreach_failed');

        await testDb.deleteFrom('budgets').execute();
        await resumeWorkflowRun(parentId);
        expect(await childFor(parentId, 'r3')).toMatchObject({ status: 'running' });
        await finish(parentId, 'r3');
        expect(await runOf(parentId)).toMatchObject({ status: 'completed' });
    });

    it('starting the batch returns before the children begin, and the children begin side by side (M10)', async () => {
        let release!: () => void;
        const held = new Promise<void>((r) => (release = r));
        let probing = 0;
        gate.runNamedCommand.mockImplementation((async () => {
            probing++;
            await held;
            return { kind: 'pass' };
        }) as never);
        try {
            const started = engine.startWorkflowRun('wf-loop', null, undefined, { startedByUserId: 'owner-1' });
            const parentId = await Promise.race([started, new Promise<never>((_, no) => setTimeout(() => no(new Error('start waited on its children')), 5_000))]);
            expect((await children(parentId)).map((c) => c.repo_id)).toEqual(['r1', 'r2']);
            // Both children reached their first step while neither had finished it.
            await vi.waitFor(() => expect(probing).toBe(2));
        } finally {
            release();
            await beginsSettled();
        }
    });

    it('two For-each parents starting at once never overfill a repo (I6)', async () => {
        // Both loops cover r1 only; r1 takes one run at a time.
        await testDb.updateTable('workflows').set({ graph: loopGraph({ repoIds: ['r1'] }) }).where('id', '=', 'wf-loop').execute();
        await insertWorkflow('wf-loop2', { input_kind: 'none', use_worktree: false, name: 'Migrate all again', graph: loopGraph({ repoIds: ['r1'] }) });
        // Widen the window between each start's slot check and its insert.
        await sql
            .raw(
                `CREATE FUNCTION test_slow_child() RETURNS trigger LANGUAGE plpgsql AS $$
                BEGIN
                    IF NEW.foreach_child THEN PERFORM pg_sleep(0.3); END IF;
                    RETURN NEW;
                END $$;
                CREATE TRIGGER a_test_slow_child BEFORE INSERT ON workflow_runs FOR EACH ROW EXECUTE FUNCTION test_slow_child();`,
            )
            .execute(testDb);
        let parents: string[];
        try {
            parents = await Promise.all([
                startWorkflowRun('wf-loop', null, undefined, { startedByUserId: 'owner-1' }),
                startWorkflowRun('wf-loop2', null, undefined, { startedByUserId: 'owner-1' }),
            ]);
        } finally {
            await sql.raw('DROP TRIGGER a_test_slow_child ON workflow_runs; DROP FUNCTION test_slow_child();').execute(testDb);
        }
        const live = await testDb.selectFrom('workflow_runs').select(['id', 'parent_workflow_run_id']).where('repo_id', '=', 'r1').where('status', '=', 'running').execute();
        expect(live).toHaveLength(1);
        // The other parent keeps r1 pending, saying why.
        const waiting = parents.find((p) => p !== live[0]?.parent_workflow_run_id) as string;
        expect(await runOf(waiting)).toMatchObject({ status: 'running', current_node_id: 'loop' });
        expect((await workflowsService.getRun(waiting))?.foreach[0]).toMatchObject({ pending: 1, waiting_reason: "repo-r1 already has 1 run going. This repo's run starts when one finishes." });
    });

    it('a Task and a For-each child starting at once never both take a repo\'s last slot', async () => {
        await testDb.updateTable('workflows').set({ graph: loopGraph({ repoIds: ['r1'] }) }).where('id', '=', 'wf-loop').execute();
        await testDb.updateTable('items').set({ repo_ids: JSON.stringify(['r1']) }).where('id', '=', 'ATL-2').execute();
        // Widen the window between each start's slot check and its insert.
        await sql
            .raw(
                `CREATE FUNCTION test_slow_start() RETURNS trigger LANGUAGE plpgsql AS $$
                BEGIN
                    IF NEW.foreach_child OR NEW.item_id IS NOT NULL THEN PERFORM pg_sleep(0.3); END IF;
                    RETURN NEW;
                END $$;
                CREATE TRIGGER a_test_slow_start BEFORE INSERT ON workflow_runs FOR EACH ROW EXECUTE FUNCTION test_slow_start();`,
            )
            .execute(testDb);
        let task: PromiseSettledResult<string>;
        try {
            [task] = await Promise.allSettled([
                startWorkflowRun('wf-dev', 'ATL-2'),
                startWorkflowRun('wf-loop', null, undefined, { startedByUserId: 'owner-1' }),
            ]);
        } finally {
            await sql.raw('DROP TRIGGER a_test_slow_start ON workflow_runs; DROP FUNCTION test_slow_start();').execute(testDb);
        }
        const taskRuns = await testDb.selectFrom('workflow_runs').select('id').where('item_id', '=', 'ATL-2').where('status', '=', 'running').execute();
        const childRuns = await testDb.selectFrom('workflow_runs').select('id').where('repo_id', '=', 'r1').where('status', '=', 'running').execute();
        expect(taskRuns.length + childRuns.length).toBe(1);
        // The one that lost says why: the Task is refused, or the child waits.
        if (childRuns.length === 1) expect(task).toMatchObject({ status: 'rejected', reason: { code: 'conflict' } });
        else expect(task.status).toBe('fulfilled');
    });

    it('a running For-each child holds its repo against Tasks; a parked one does not (ruling 6)', async () => {
        await testDb.updateTable('workflows').set({ graph: loopGraph({ maxParallel: 3 }) }).where('id', '=', 'wf-loop').execute();
        await testDb.updateTable('items').set({ repo_ids: JSON.stringify(['r3']) }).where('id', '=', 'ATL-2').execute();
        const parentId = await startWorkflowRun('wf-loop', null, undefined, { startedByUserId: 'owner-1' });
        expect(await repoAtLimitFor('ATL-2')).toMatchObject({ repo_name: 'repo-r3', limit: 1, holder_title: 'wf-child' });
        await expect(startWorkflowRun('wf-dev', 'ATL-2')).rejects.toMatchObject({ code: 'conflict' });

        await finish(parentId, 'r3', 'completed', 'asked_question', 'q');
        expect(await childFor(parentId, 'r3')).toMatchObject({ status: 'waiting_for_owner' });
        expect(await repoAtLimitFor('ATL-2')).toBeNull();
    });

    it('a child whose repo was deleted mid-batch is still a For-each child (M8)', async () => {
        await testDb.updateTable('workflows').set({ graph: loopGraph({ maxParallel: 3 }) }).where('id', '=', 'wf-loop').execute();
        const parentId = await startWorkflowRun('wf-loop', null, undefined, { startedByUserId: 'owner-1' });
        const c1 = await childFor(parentId, 'r1');
        const c2 = await childFor(parentId, 'r2');
        // ON DELETE SET NULL clears both children's repo_id.
        await testDb.deleteFrom('project_repos').where('id', 'in', ['r1', 'r2']).execute();
        expect(await runOf(c1.id)).toMatchObject({ repo_id: null, status: 'running' });

        // Stopping one stops only that child, not its parent (a sub-task's stop would).
        await cancelWorkflowRun(c1.id);
        expect(await runOf(c1.id)).toMatchObject({ status: 'cancelled' });
        expect(await runOf(parentId)).toMatchObject({ status: 'running', current_node_id: 'loop' });

        // The run page keeps it under the repo children, not the sub-task children.
        const detail = await workflowsService.getRun(parentId);
        expect(detail?.children).toEqual([]);
        expect(detail?.repo_children.map((c) => c.id)).toEqual(expect.arrayContaining([c1.id, c2.id]));
        expect(await workflowsService.listRuns('wf-child')).toEqual([]);

        // Finishing the other delivers its own run and reports to the parent,
        // which then settles on the one repo left.
        await testDb.updateTable('agent_runs').set({ status: 'completed', outcome_kind: 'done', completed_at: new Date().toISOString() }).where('workflow_run_id', '=', c2.id).execute();
        const step = await testDb.selectFrom('agent_runs').select('id').where('workflow_run_id', '=', c2.id).executeTakeFirstOrThrow();
        await onStepFinished(step.id);
        expect(await runOf(c2.id)).toMatchObject({ status: 'completed' });
        await finish(parentId, 'r3');
        // Each child of a deleted repo counts by its outcome (I2): c1 was cancelled.
        expect(await runOf(parentId)).toMatchObject({
            status: 'waiting_for_owner',
            park_reason: '1 of 3 repos needs you',
            vars: { 'foreach.loop.completed': '2', 'foreach.loop.failed': '1' },
        });
        // A retry cannot rerun a deleted repo: its cancelled child is dropped, and the step passes.
        await resumeWorkflowRun(parentId);
        expect(await runOf(c1.id)).toMatchObject({ status: 'cancelled', superseded_at: expect.anything() });
        expect(await runOf(parentId)).toMatchObject({ status: 'completed', vars: { 'foreach.loop.completed': '2', 'foreach.loop.failed': '0' } });
    });

    it('does not settle while a child whose repo was deleted is still running (I2)', async () => {
        await testDb.updateTable('workflows').set({ graph: loopGraph({ maxParallel: 3 }) }).where('id', '=', 'wf-loop').execute();
        const parentId = await startWorkflowRun('wf-loop', null, undefined, { startedByUserId: 'owner-1' });
        const c1 = await childFor(parentId, 'r1');
        await testDb.deleteFrom('project_repos').where('id', '=', 'r1').execute();
        await finish(parentId, 'r2');
        await finish(parentId, 'r3');
        // r1's child still runs: the step waits for it.
        expect(await runOf(parentId)).toMatchObject({ status: 'running', current_node_id: 'loop' });
        expect((await workflowsService.getRun(parentId))?.foreach[0]).toMatchObject({ total: 3, running: 1, completed: 2 });
        await reconcileWorkflowRuns();
        expect(await runOf(parentId)).toMatchObject({ status: 'running', current_node_id: 'loop' });

        const step = await testDb.selectFrom('agent_runs').select('id').where('workflow_run_id', '=', c1.id).where('status', 'in', ['queued', 'in_progress']).executeTakeFirstOrThrow();
        await testDb.updateTable('agent_runs').set({ status: 'completed', outcome_kind: 'done', completed_at: new Date().toISOString() }).where('id', '=', step.id).execute();
        await onStepFinished(step.id);
        expect(await runOf(parentId)).toMatchObject({ status: 'completed', vars: { 'foreach.loop.completed': '3' } });
    });

    it('a waiting child of a deleted repo needs the Owner; a retry cancels and drops it (I2)', async () => {
        await testDb.updateTable('workflows').set({ graph: loopGraph({ maxParallel: 3 }) }).where('id', '=', 'wf-loop').execute();
        const parentId = await startWorkflowRun('wf-loop', null, undefined, { startedByUserId: 'owner-1' });
        await finish(parentId, 'r1', 'completed', 'asked_question', 'q');
        const c1 = await childFor(parentId, 'r1');
        await testDb.deleteFrom('project_repos').where('id', '=', 'r1').execute();
        await finish(parentId, 'r2');
        await finish(parentId, 'r3');
        expect(await runOf(parentId)).toMatchObject({ status: 'waiting_for_owner', park_reason: '1 of 3 repos needs you' });
        await resumeWorkflowRun(parentId);
        expect(await runOf(c1.id)).toMatchObject({ status: 'cancelled', superseded_at: expect.anything() });
        expect(await runOf(parentId)).toMatchObject({ status: 'completed', vars: { 'foreach.loop.completed': '2', 'foreach.loop.failed': '0' } });
    });

    it('the run detail shows per-step progress and the repo children apart from sub-task children (ruling 7)', async () => {
        filterFailsOn('r2');
        const parentId = await startWorkflowRun('wf-loop', null, undefined, { startedByUserId: 'owner-1' });
        const detail = await workflowsService.getRun(parentId);
        expect(detail?.foreach).toEqual([
            {
                node_id: 'loop',
                total: 3,
                pending: 0,
                running: 2,
                needs_attention: 0,
                completed: 0,
                skipped: 1,
                cancelled: 0,
                targets: [
                    { repo_id: 'r1', repo_name: 'repo-r1' },
                    { repo_id: 'r2', repo_name: 'repo-r2' },
                    { repo_id: 'r3', repo_name: 'repo-r3' },
                ],
            },
        ]);
        expect(detail?.children).toEqual([]);
        expect(detail?.repo_children.map((c) => [c.repo_id, c.repo_name, c.result])).toEqual([
            ['r1', 'repo-r1', null],
            ['r2', 'repo-r2', 'skipped'],
            ['r3', 'repo-r3', null],
        ]);
        // The loop workflow's own Runs list does not repeat the children.
        expect(await workflowsService.listRuns('wf-child')).toEqual([]);
        expect((await workflowsService.listRuns('wf-loop')).map((r) => r.id)).toEqual([parentId]);
    });

    it('retry-failed on a parked parent resumes it and reruns only the failed repo', async () => {
        await testDb.updateTable('workflows').set({ graph: loopGraph({ maxParallel: 3 }) }).where('id', '=', 'wf-loop').execute();
        const parentId = await startWorkflowRun('wf-loop', null, undefined, { startedByUserId: 'owner-1' });
        await finish(parentId, 'r1', 'completed', 'asked_question', 'which framework?');
        await finish(parentId, 'r2');
        await finish(parentId, 'r3');
        expect(await runOf(parentId)).toMatchObject({ status: 'waiting_for_owner', park_reason: '1 of 3 repos needs you' });
        expect(await retryForeachFailed(parentId)).toBe(1);
        expect(await runOf(parentId)).toMatchObject({ status: 'running', current_node_id: 'loop' });
        expect((await children(parentId)).map((c) => [c.repo_id, c.status])).toEqual([
            ['r1', 'cancelled'],
            ['r2', 'completed'],
            ['r3', 'completed'],
            ['r1', 'running'],
        ]);
        await finish(parentId, 'r1');
        expect(await runOf(parentId)).toMatchObject({ status: 'completed', vars: { 'foreach.loop.completed': '3', 'foreach.loop.failed': '0' } });
    });

    it('a For-each step with no parallel limit runs up to the default (5) at once', async () => {
        const graph = JSON.parse(loopGraph()) as { nodes: Array<Record<string, unknown>> };
        delete graph.nodes[1]!['max_parallel'];
        await testDb.updateTable('workflows').set({ graph: JSON.stringify(graph) }).where('id', '=', 'wf-loop').execute();
        const parentId = await startWorkflowRun('wf-loop', null, undefined, { startedByUserId: 'owner-1' });
        expect((await children(parentId)).map((c) => c.repo_id)).toEqual(['r1', 'r2', 'r3']);
    });

    it('a skipped child with no checkout of its own (no worktree) completes skipped with nothing to clean up', async () => {
        // The filter is a Condition on the repo's name: it needs no checkout.
        const graph = JSON.stringify({
            nodes: [node('start', 'start'), { ...node('cond', 'condition'), expression: 'repo_name != repo-r2' }, node('coder', 'agent', { agent_id: 'agent-coder' }), node('end', 'end'), { ...node('skip', 'end'), result: 'skipped' }],
            edges: [edge('start', 'cond'), edge('cond', 'coder'), edge('cond', 'skip', 'fail'), edge('coder', 'end')],
        });
        await testDb.updateTable('workflows').set({ use_worktree: false, graph }).where('id', '=', 'wf-child').execute();
        const parentId = await startWorkflowRun('wf-loop', null, undefined, { startedByUserId: 'owner-1' });
        expect(await childFor(parentId, 'r2')).toMatchObject({ status: 'completed', result: 'skipped', worktree_path: null, branch: null });
        expect(git.cleanupWorktreeAfterPush).not.toHaveBeenCalled();
    });

    it('a child run’s own detail names its repo (the run page titles it by the repo)', async () => {
        const parentId = await startWorkflowRun('wf-loop', null, undefined, { startedByUserId: 'owner-1' });
        const r1 = await childFor(parentId, 'r1');
        expect(await workflowsService.getRun(r1.id)).toMatchObject({ repo_id: 'r1', repo_name: 'repo-r1', item_id: null, parent_workflow_run_id: parentId });
        expect(await workflowsService.getRun(parentId)).toMatchObject({ repo_name: null });
    });

    it('a child-done callback is ignored for an unknown run, a run that is not a For-each child, or a parent no longer on a For-each step', async () => {
        await onForeachChildDone('no-such-run');
        const plain = await startWorkflowRun('wf-dev', 'ATL-2');
        await onForeachChildDone(plain);
        expect(await runOf(plain)).toMatchObject({ status: 'running' });

        const parentId = await startWorkflowRun('wf-loop', null, undefined, { startedByUserId: 'owner-1' });
        const r1 = await childFor(parentId, 'r1');
        await testDb.updateTable('workflow_runs').set({ parent_node_id: 'end' }).where('id', '=', r1.id).execute();
        await testDb.updateTable('workflow_runs').set({ status: 'completed' }).where('id', '=', r1.id).execute();
        await onForeachChildDone(r1.id);
        // The pass never ran: r3 did not start in r1's slot.
        expect((await children(parentId)).map((c) => c.repo_id)).toEqual(['r1', 'r2']);
        expect(await runOf(parentId)).toMatchObject({ status: 'running', current_node_id: 'loop' });
    });
});
