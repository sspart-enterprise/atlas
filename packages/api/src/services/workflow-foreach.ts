import type { IForeachProgress, WorkflowRunStatus } from '@atlas/shared';

// For-each step (design 2026-12-08): pure planning over the step's per-repo
// child runs. The engine (`runForeachNode` in workflow-engine.ts) loads the
// rows, holds the parent's lock, and starts / routes on what this decides.

/** Where one repo of a For-each step stands, judged by its latest child run. */
export type ChildState = 'pending' | 'running' | 'needs_attention' | 'completed' | 'skipped' | 'cancelled';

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

/**
 * No child yet is pending. A parked or errored child needs the Owner and frees
 * its slot (call 1); only reaching an End marked `skipped` counts as skipped (call 5).
 */
export function childState(row: Pick<ForeachChildRow, 'status' | 'result'> | undefined): ChildState {
    if (!row) return 'pending';
    switch (row.status) {
        case 'running':
            return 'running';
        case 'waiting_for_owner':
        case 'error':
            return 'needs_attention';
        case 'completed':
            return row.result === 'skipped' ? 'skipped' : 'completed';
        case 'cancelled':
            return 'cancelled';
    }
}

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

/**
 * What to do next: the pending repos to start, in target order, up to the free
 * slots; the counts; and whether the step is done (nothing pending or running).
 */
export function planForeach(
    nodeId: string,
    targets: Array<{ repo_id: string; repo_name: string }>,
    latest: Map<string, Pick<ForeachChildRow, 'status' | 'result'>>,
    maxParallel: number,
): { toStart: string[]; progress: IForeachProgress; done: boolean } {
    const progress: IForeachProgress = {
        node_id: nodeId,
        total: targets.length,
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
        const state = childState(latest.get(t.repo_id));
        progress[state]++;
        if (state === 'pending') pending.push(t.repo_id);
    }
    const cap = Math.min(FOREACH_MAX_PARALLEL, Math.max(1, Math.floor(maxParallel)));
    const toStart = pending.slice(0, Math.max(0, cap - progress.running));
    return { toStart, progress, done: progress.pending === 0 && progress.running === 0 };
}

/** Every repo completed or skipped passes; any needing the Owner or cancelled fails (call 2). */
export function foreachVerdict(p: IForeachProgress): 'pass' | 'fail' {
    return p.needs_attention + p.cancelled === 0 ? 'pass' : 'fail';
}
