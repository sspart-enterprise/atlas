// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { useEffect, useState } from 'react';
import { subscribeToEvents } from './sse-hub.js';

export interface SetupTestRun {
    lines: string[];
    /** null while running. */
    done: { exitCode: number; ok: boolean; timedOut: boolean; seconds: number } | null;
}

/**
 * The `dry_run_*` events of setup tests started from this dialog, by test id. It listens from mount,
 * not from the POST's answer: the first lines can arrive before `{test_id}` does (F20: the shared
 * EventSource through sse-hub, not useSSE).
 */
export function useSetupTestStream(repoId: string): Record<string, SetupTestRun> {
    const [runs, setRuns] = useState<Record<string, SetupTestRun>>({});
    useEffect(() => {
        const started = new Map<string, number>();
        return subscribeToEvents((e) => {
            const id = e.dryRunId;
            if (!id || e.repoId !== repoId) return;
            if (e.type === 'dry_run_started') started.set(id, Date.now());
            if (e.type !== 'dry_run_output' && e.type !== 'dry_run_done') return;
            setRuns((all) => {
                const run = all[id] ?? { lines: [], done: null };
                if (e.type === 'dry_run_output') return { ...all, [id]: { ...run, lines: [...run.lines, e.output ?? ''] } };
                const exitCode = e.exitCode ?? -1;
                const seconds = Math.round((Date.now() - (started.get(id) ?? Date.now())) / 1000);
                // A runner that went offline sends its reason as `output` and no lines.
                const lines = run.lines.length === 0 && e.output ? e.output.split('\n').filter(Boolean) : run.lines;
                return { ...all, [id]: { lines, done: { exitCode, ok: e.status === 'completed', timedOut: e.errorDetail === 'timeout', seconds } } };
            });
        });
    }, [repoId]);
    return runs;
}
