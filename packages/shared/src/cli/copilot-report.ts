// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
const RESUME_RE = /copilot --resume=([0-9a-f-]{36})/;

/**
 * Copilot's final report, or null. Under `--autopilot` a run ends with a
 * `task_complete` call, and its summary (the `atlas-outcome` block included)
 * goes only to the session log, never to stdout. `readLog` returns that log,
 * `<copilot home>/session-state/<sessionId>/events.jsonl`; the session id comes
 * from the `copilot --resume=<id>` line the CLI prints last.
 */
export function copilotFinalReport(output: string, readLog: (sessionId: string) => string): string | null {
    const id = RESUME_RE.exec(output)?.[1];
    if (!id) return null;
    try {
        const last = readLog(id).split('\n').filter((line) => line.includes('"session.task_complete"')).at(-1);
        const summary = last ? (JSON.parse(last) as { data?: { summary?: unknown } }).data?.summary : null;
        return typeof summary === 'string' && !output.includes(summary) ? summary : null;
    } catch {
        return null; // no session log, or a half-written line: the run parks as it did before
    }
}
