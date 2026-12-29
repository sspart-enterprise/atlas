// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { foreachChildState, type IForeachProgress, type WorkflowRunStatus } from '@atlas/shared';

// For-each step (design 2026-12-08): pure planning over the step's per-repo
// child runs. The engine (`runForeachNode` in workflow-engine.ts) loads the
// rows, holds the parent's lock, and starts / routes on what this decides.

export interface ForeachChildRow {
    repo_id: string | null;
    status: WorkflowRunStatus;
    result: 'skipped' | null;
    /** node-postgres hands timestamptz back as a Date, typed as a string in db/types.ts. */
    started_at: string | Date;
}

/** The default and the bounds of `max_parallel` (shared schema: 1-50, default 5). */
export const FOREACH_DEFAULT_PARALLEL = 5;
const FOREACH_MAX_PARALLEL = 50;

/** The newest child per repo by `started_at` (a later row wins a tie), so a retried repo is judged by its latest run. */
export function latestChildPerRepo<R extends Pick<ForeachChildRow, 'repo_id' | 'started_at'>>(rows: R[]): Map<string, R> {
    const latest = new Map<string, R>();
    for (const r of rows) {
        if (!r.repo_id) continue;
        const seen = latest.get(r.repo_id);
        // `new Date` reads both an ISO string and the Date node-postgres returns, keeping milliseconds.
        if (!seen || new Date(r.started_at).getTime() >= new Date(seen.started_at).getTime()) latest.set(r.repo_id, r);
    }
    return latest;
}

/** `1 repo`, `3 repos`: every count the For-each messages print. */
export function countOf(n: number, noun: string, nouns = `${noun}s`): string {
    return `${n} ${n === 1 ? noun : nouns}`;
}

/**
 * The park message when every pending repo waits on a setup fix: the repos
 * actually blocked, grouped by reason, most first, e.g.
 * "3 repos cannot start: GitHub CLI not logged in; 2: missing tool dotnet".
 */
export function blockedSummary(byReason: Map<string, number>): string {
    const groups = [...byReason.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
    return groups.map(([reason, n], i) => (i === 0 ? `${countOf(n, 'repo')} cannot start: ${reason}` : `${n}: ${reason}`)).join('; ');
}

/**
 * What to do next: the pending repos to start, in target order, up to the free
 * slots (`toStart`); every pending repo and the free slot count, so a pass can
 * try past a repo that cannot start; the counts; and whether the step is done
 * (nothing pending or running). `orphans` are the live (not superseded) child
 * rows whose repo was deleted since they started.
 */
export function planForeach(
    nodeId: string,
    targets: Array<{ repo_id: string; repo_name: string }>,
    latest: Map<string, Pick<ForeachChildRow, 'status' | 'result'>>,
    maxParallel: number,
    orphans: Array<Pick<ForeachChildRow, 'status' | 'result'>> = [],
): { toStart: string[]; pending: string[]; free: number; progress: IForeachProgress; done: boolean } {
    const progress: IForeachProgress = {
        node_id: nodeId,
        total: targets.length + orphans.length,
        pending: 0,
        running: 0,
        needs_attention: 0,
        completed: 0,
        skipped: 0,
        cancelled: 0,
        targets,
    };
    const pending: string[] = [];
    for (const t of targets) {
        // Shared with the MCP `get_workflow_run` filter, so both count a child the same way.
        const state = foreachChildState(latest.get(t.repo_id));
        progress[state]++;
        if (state === 'pending') pending.push(t.repo_id);
    }
    // A child whose repo was deleted (repo_id now NULL) still counts: running,
    // it holds a slot and keeps the step from settling; over, by its outcome.
    for (const o of orphans) progress[foreachChildState(o)]++;
    const cap = Math.min(FOREACH_MAX_PARALLEL, Math.max(1, Math.floor(maxParallel)));
    const free = Math.max(0, cap - progress.running);
    return { toStart: pending.slice(0, free), pending, free, progress, done: progress.pending === 0 && progress.running === 0 };
}

/** Every repo completed or skipped passes; any needing the Owner or cancelled fails (call 2). */
export function foreachVerdict(p: IForeachProgress): 'pass' | 'fail' {
    return p.needs_attention + p.cancelled === 0 ? 'pass' : 'fail';
}
