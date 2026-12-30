// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { randomUUID } from 'node:crypto';
import type { IRepoOpResult } from '@atlas/shared';
import { broadcastSSE } from '../routes/events.js';
import { ApiError } from '../utils/errors.js';
import { appLog } from './app-log.js';
import { projectReposService } from './project-repos.js';
import { redactSecretValues, setupScriptFor } from './project-setup-runner.js';
import { isRunnerGone, toRunnerRepo, userRunner } from './runner-exec.js';
import { callRunner, runnerInfo } from './runner-rpc.js';

// "Test setup on my runner" (ADR 0049): a repo's setup script, substituted for the runner's OS,
// run in a throwaway checkout on the caller's own runner. Output streams to the caller only over
// the `dry_run_*` SSE events, which cross replicas through broadcastSSE (ADR 0041). No Task,
// workflow run or agent run is created, and nothing of the output is stored: the runner's result
// carries none, and `dry_run_done` is built from the lines streamed here (F15).

const DONE_OUTPUT_MAX = 64 * 1024;

/** Every value to mask, plus each line of a multi-line one: output is masked a line at a time (F11). */
function maskValues(referenced: readonly string[]): string[] {
    const all = new Set<string>(referenced);
    for (const v of referenced) {
        // A PEM's body lines whatever their length (its last line can be `AB==`), as the runner's `redact` does.
        const min = v.includes('-----BEGIN') ? 1 : 8;
        if (v.includes('\n')) for (const line of v.split(/\r?\n/)) if (line.trim().length >= min) all.add(line.trim());
    }
    return [...all].sort((a, b) => b.length - a.length);
}

export async function startSetupTest(user: { id: string }, projectId: string, repoId: string, runnerId: string | undefined): Promise<{ test_id: string }> {
    // First, before anything runs: the repo must be this project's (F7).
    const repo = (await projectReposService.list(projectId).catch(() => [])).find((r) => r.id === repoId);
    if (!repo) throw new ApiError('not_found', 'Repo not found', 404);
    const rid = await userRunner(user.id, runnerId ?? null);
    const windows = runnerInfo(rid)?.os === 'win32';
    const s = await setupScriptFor(projectId, repoId, windows);
    if (!s.ok) throw new ApiError('conflict', s.output, 409, { code: s.kind });
    if (s.script === null) throw new ApiError('conflict', `This repo has no ${windows ? 'PowerShell' : 'shell'} setup script to test.`, 409, { code: 'no_setup_script' });

    const testId = randomUUID();
    const scope = { userId: user.id };
    const mask = maskValues(s.referenced);
    const base = { dryRunId: testId, projectId, repoId };
    let output = '';
    broadcastSSE({ type: 'dry_run_started', ...base }, scope);
    // `errorDetail: 'timeout'` tells the dialog to say "Setup timed out" rather than an exit code.
    const done = (exitCode: number, ok: boolean, tail: string, timedOut = false) =>
        broadcastSSE(
            { type: 'dry_run_done', ...base, exitCode, output: tail.slice(-DONE_OUTPUT_MAX), status: ok ? 'completed' : 'error', ...(timedOut ? { errorDetail: 'timeout' } : {}) },
            scope,
        );
    const timeoutMs = (Number(process.env['ATLAS_SETUP_TIMEOUT_MS']) || 300_000) + 60_000;
    // `setup` and `redact` are SECRET_KEYS: runner_jobs.payload_redacted never stores the script or the values.
    void callRunner<IRepoOpResult>(
        rid,
        'repo.op',
        { op: 'setupTest', test_id: testId, repo: await toRunnerRepo(repo, rid), setup: s.script, redact: s.referenced },
        {
            timeoutMs,
            onEvent: (stream, lines) => {
                for (const raw of lines) {
                    const line = redactSecretValues(raw, mask);
                    output = (output + line + '\n').slice(-DONE_OUTPUT_MAX);
                    broadcastSSE({ type: 'dry_run_output', ...base, output: line, stream: stream === 'stderr' ? 'stderr' : 'stdout' }, scope);
                }
            },
        },
    )
        .then((result) => {
            const r = result as Extract<IRepoOpResult, { kind: 'setup' }>;
            done(r.exit_code ?? -1, r.ok, output, r.timed_out === true);
        })
        .catch((err: unknown) => {
            if (!isRunnerGone(err)) appLog().warn({ err, testId }, '[setup-test] failed');
            const reason = isRunnerGone(err)
                ? 'The runner went offline during the test.'
                : redactSecretValues((err as Error).message ?? String(err), mask);
            // Streamed too: the dialog shows streamed lines, so a reason only in `done` was lost after the first line.
            broadcastSSE({ type: 'dry_run_output', ...base, output: reason, stream: 'stderr' }, scope);
            done(-1, false, `${output}${reason}`);
        });
    return { test_id: testId };
}
