// Failure hints (ADR 0049): one pure module that turns a park reason or a dispatch wait reason
// into the fix that clears it. No DB imports. The wait reasons live here so a hint can match its
// own constants; `runner-exec.ts` re-exports `RUNNER_WAIT` for its existing importers.

/** Why a Task cannot start on any runner open to it right now (the Queue shows it). */
export const RUNNER_WAIT = {
    none: 'no runner online',
    busy: 'all runners busy (max_parallel_jobs)',
    gh: 'GitHub CLI not logged in',
    glab: 'GitLab CLI not logged in',
    cli: (name: string) => `missing CLI ${name}`,
    labels: (missing: string[]) => `no runner labelled ${missing.join(', ')}`,
    tool: (name: string) => `missing tool ${name}`,
} as const;
