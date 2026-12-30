// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import type { IGitIdentityChoices, IRunner, IRunnerDetail } from '@atlas/shared';
import { request } from './api.js';

// The runner page's calls live here, imported only by lazy modules, not in api.ts's
// shared chunk: every route's first visit pays for that one (bundle budget, F20).

/** Install and login line per CLI, from the server's table (F3: no web copy). */
export type CliFixCommands = Record<'claude' | 'codex' | 'copilot' | 'gemini' | 'opencode' | 'gh' | 'glab', { install: string | null; login: string }>;
export type RunnerDetail = IRunnerDetail & { cli_commands: CliFixCommands };

const send = <T>(method: string, path: string, body?: unknown) =>
    request<T>(path, body === undefined ? { method } : { method, body: JSON.stringify(body) });

export const runnerEnvApi = {
    get: (id: string) => request<RunnerDetail>(`/runners/${encodeURIComponent(id)}`),
    /** The owner's own personal runner: labels only. */
    updateLabels: (id: string, labels: string[]) => send<IRunner>('PATCH', `/runners/${encodeURIComponent(id)}`, { labels }),
    probe: (id: string) => send<{ ok: true }>('POST', `/runners/${encodeURIComponent(id)}/probe`, {}),
    gitIdentities: () => request<IGitIdentityChoices>('/me/git-identities'),
    /** `projectId` null sets my default; `identity` null is the machine's own login. */
    setGitIdentity: (projectId: string | null, identity: string | null) =>
        send<void>('PUT', `/me/git-identities${projectId === null ? '' : `/${encodeURIComponent(projectId)}`}`, { identity }),
    clearGitIdentity: (projectId: string) => send<void>('DELETE', `/me/git-identities/${encodeURIComponent(projectId)}`),
    /** "Test on my runner": 202 `{test_id}`; output streams as `dry_run_*` SSE with `dryRunId = test_id`. */
    setupTest: (projectId: string, repoId: string, runnerId: string) =>
        send<{ test_id: string }>('POST', `/projects/${encodeURIComponent(projectId)}/repos/${encodeURIComponent(repoId)}/setup-test`, {
            runner_id: runnerId,
        }),
};
