// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
// Runner protocol (Atlas Enterprise). One outbound WebSocket
// per runner at `/api/runners/connect`, JSON text frames. Both the API and
// `@atlas/runner` import these, so a field added on one side cannot be
// forgotten on the other.

import type { AgentCli, IssueType } from '../types/index.js';
import type { IWorkflowExtract, IWorkflowHttp, WorkflowRunStatus } from '../workflows/index.js';
import type { ActionResult } from '../workflows/actions.js';

/** Bumped on an incompatible change; the server refuses a runner whose major differs. */
export const RUNNER_PROTOCOL_VERSION = 8;

/** Toolchains every runner probes (`<tool> --version`); `ATLAS_RUNNER_TOOLS` adds more on the machine. */
export const RUNNER_PROBED_TOOLS = ['node', 'pnpm', 'npm', 'python3', 'java', 'go', 'dotnet', 'docker', 'make'] as const;

/** A GitHub identity set up on a runner (ADR 0066). Its key folder or login stays on that machine. */
export interface IRunnerGitIdentity {
    name: string;
    /** `app`: a GitHub App bot; `gh`: one of the machine's `gh` logins. */
    type: 'app' | 'gh';
}

/**
 * `GET /api/me/git-identities`: which identity a person's work uses. A null identity is the
 * machine's own git and `gh` login; a project missing from `projects` uses the default.
 */
export interface IGitIdentityChoices {
    default: string | null;
    projects: Record<string, string | null>;
}

/** What a runner found on its machine (`hello`). */
export interface IRunnerCapabilities {
    claude: boolean;
    copilot: boolean;
    ollama: boolean;
    codex: boolean;
    gemini: boolean;
    opencode: boolean;
    gh: boolean;
    glab: boolean;
    git: boolean;
    versions: Record<string, string>;
    /** null: not checked (no safe login check for that CLI, or the CLI is missing). */
    logged_in: {
        gh: boolean | null;
        glab: boolean | null;
        claude: boolean | null;
        codex: boolean | null;
        copilot: boolean | null;
        gemini: boolean | null;
        opencode: boolean | null;
    };
    /** ATLAS_AI_ENABLED is off on the runner: agent steps are simulated, so any CLI will do. */
    simulated: boolean;
    /** `process.arch`. */
    arch: string;
    /** Each toolchain found → the first line of its version output. */
    tools: Record<string, string>;
    /** Names in the runner's env file, sorted. Values never leave the machine. */
    env_keys: string[];
    /** Absolute path of the runner's env file. */
    env_file: string;
    /** When the runner last probed (ISO); '' for a row stored by an older runner. */
    probed_at: string;
    /** Names and types only. */
    git_identities: IRunnerGitIdentity[];
}

export type RunnerStatus = 'online' | 'offline';

/** A registered runner as the API returns it. Never carries its token. */
export interface IRunner {
    id: string;
    /** Null for a shared runner: it belongs to the org, not a user. */
    user_id: string | null;
    /** Display name of the runner's user (Admin → Runners); null for a shared runner. */
    user_display_name: string | null;
    labels: string[];
    name: string;
    hostname: string | null;
    os: string | null;
    version: string | null;
    capabilities: IRunnerCapabilities | null;
    workspace_path: string | null;
    max_parallel_jobs: number;
    status: RunnerStatus;
    last_seen_at: string | null;
    revoked_at: string | null;
    created_at: string;
    /** Jobs sent and not finished. */
    live_jobs: IRunnerJob[];
}

/** One of the runner's clones (`GET /api/runners/:id`). */
export interface IRunnerCheckoutInfo {
    repo_id: string;
    repo_name: string;
    project_id: string;
    project_name: string;
    path: string;
    clone_status: 'cloning' | 'ready' | 'failed';
    last_fetch_at: string | null;
}

export interface IRunnerRecentRun {
    id: string;
    workflow_id: string;
    workflow_name: string;
    item_id: string | null;
    /** Which page the item link opens: `/tasks/:id` or `/sub-tasks/:id`. */
    item_type: IssueType | null;
    item_title: string | null;
    status: WorkflowRunStatus;
    started_at: string;
    finished_at: string | null;
}

/** `GET /api/runners/:id`: the runner page. Checkouts and runs only from projects the viewer can see. */
export interface IRunnerDetail extends IRunner {
    checkouts: IRunnerCheckoutInfo[];
    recent_runs: IRunnerRecentRun[];
}

export type RunnerJobType =
    | 'checkout.prepare'
    | 'agent.run'
    | 'command.run'
    | 'git.op'
    | 'terminal'
    | 'prompt.oneshot'
    | 'local.rpc'
    | 'repo.op'
    | 'step.exec';
export type RunnerJobStatus = 'queued' | 'sent' | 'running' | 'done' | 'failed' | 'lost' | 'cancelled';

export interface IRunnerJob {
    id: string;
    runner_id: string;
    type: RunnerJobType;
    status: RunnerJobStatus;
    workflow_run_id: string | null;
    agent_run_id: string | null;
    created_at: string;
    started_at: string | null;
    finished_at: string | null;
}

/** `POST /api/runners/device-code` (unauthenticated, from `atlas-runner configure`). */
export interface IRunnerDeviceCode {
    device_code: string;
    user_code: string;
    verification_url: string;
    expires_in: number;
    interval: number;
}

/** `POST /api/runners/device-code/token`: pending until the user approves. */
export type IRunnerDeviceToken =
    | { status: 'pending' }
    | { status: 'approved'; runner_id: string; token: string; name: string }
    | { status: 'denied' | 'expired' };

/** `GET /api/runners/connect-requests/:code`: what the approval page shows. */
export interface IRunnerConnectRequest {
    user_code: string;
    name: string;
    hostname: string | null;
    os: string | null;
}

// ── Job payloads (server → runner) and results ──────────────────────────────

/** A repo as the runner needs it: where to clone it from and its base branch. */
export interface IRunnerRepo {
    id: string;
    name: string;
    /** Clone source: the remote URL, or a local path for a repo with no remote. */
    url: string;
    default_branch: string;
    /** The runner's git identity to work on this repo as; null: the machine's own login. */
    identity?: string | null;
}

/** Every job about a run's checkout names its repos and branch; the runner derives the folders. */
export interface IRunnerCheckoutRef {
    run_id: string;
    repos: IRunnerRepo[];
    branch: string;
}

export interface ICheckoutPreparePayload extends IRunnerCheckoutRef {
    push_upstream: boolean;
    /** Commit leftover changes in an existing checkout first, with this message. */
    commit_message: string | null;
}

export interface ICheckoutPrepareResult {
    /** The agents' cwd: the one checkout, or the multi-repo workspace. */
    cwd: string;
    paths: Record<string, string>;
    freshly_created: boolean;
}

export interface IAgentRunPayload {
    /** `agent_runs.id`. */
    run_id: string;
    /** `slug` names the staged slash command (`/atlas-<slug>`); `model` is already normalized for the CLI. */
    agent: { id: string; slug: string; cli: AgentCli; model: string; effort: string | null };
    item_attached: boolean;
    /** The run's checkout; null runs in a throwaway folder. */
    checkout: IRunnerCheckoutRef | null;
    /** Files written into the cwd before the CLI starts, relative path → content. */
    bundle: Record<string, string>;
    /** Files written under the user's home directory for this run (Copilot agent body), removed after. */
    home_files: Record<string, string>;
    /** Per-repo setup scripts with secrets already substituted, for the runner's OS. */
    setup: Array<{ repo_id: string; script: string }>;
    /** Values this checkout's setup scripts substituted, to mask in output. Never the full secret set. */
    redact: string[];
    run_token: string;
    /** Checklist ids a simulated run ticks in its outcome block. */
    checklist_ids: number[];
    /** A folder on the runner to work in instead of a throwaway one (an agent test's checkout). */
    cwd?: string | null;
}

export type IAgentRunResult =
    | { exit: number | null; output: string }
    | { setup_failed: { kind: 'nonzero' | 'timeout' | 'spawn_failed'; output: string; exit_code?: number } };

export interface ICommandRunPayload extends IRunnerCheckoutRef {
    repo_id: string;
    command: string;
    timeout_ms: number;
    /** Values this checkout's setup scripts substituted, to mask in output. Never the full secret set. */
    redact: string[];
    /** Where the step's log goes under `.atlas/checks/` (and the per-attempt copy). */
    log: { step_id: string; step_label: string; repo_name?: string };
    /** The run's variables as `ATLAS_VAR_*`; below the allowlist, the env file and Atlas's own variables. */
    env?: Record<string, string>;
}

export type ICommandRunResult =
    | {
          kind: 'pass' | 'skipped' | 'fail' | 'needs_review';
          output: string;
          exit_code?: number;
          log_path: string | null;
          /** `KEY=value` lines the command wrote to `$ATLAS_OUTPUT`, masked. */
          outputs?: Record<string, string>;
      }
    | { kind: 'unavailable'; reason: string };

/** An HTTP or Extract step's I/O on the runner (its network, its checkout). Secrets are only the ones the spec names. */
export type IStepExecAction =
    | { kind: 'http'; spec: IWorkflowHttp; vars: Record<string, string>; secrets: Record<string, string> }
    | { kind: 'extract'; spec: IWorkflowExtract };

/** `repo_id`: the repo an Extract reads; empty for HTTP. */
export type IStepExecPayload = IRunnerCheckoutRef & { repo_id: string; action: IStepExecAction };

/** Every secret sent is masked out of it on the runner. */
export type IStepExecResult = ActionResult;

export type IGitOpPayload = IRunnerCheckoutRef & { repo_id: string } & (
        | { op: 'commitPending'; message: string }
        | { op: 'hasChanges'; base: string }
        | { op: 'push'; target: string }
        /** Absent `provider`: GitHub through `gh`; 'gitlab': `glab`. */
        | { op: 'openPr'; base: string; title: string; body: string; provider?: 'gitlab' }
        | { op: 'cleanup' }
        /** Any git argv in the repo's checkout (terminal Stop review, diff, commit of picked files). */
        | { op: 'exec'; args: string[] }
    );

export interface IGitOpResult {
    /** commitPending: what happened; push/openPr: the error when it failed. */
    message?: string | null;
    changed?: boolean;
    pushed?: boolean;
    already_up_to_date?: boolean;
    url?: string | null;
    /** exec: never rejects; a non-zero exit is reported here. */
    code?: number;
    /** exec: stdout as base64 (git paths and patches are bytes). */
    stdout_b64?: string;
    stderr?: string;
}

// ── P4 jobs: terminals, one-shot prompts, local RPC, agent-test workspaces ──

/** `terminal`: the PTY lives on the runner beyond the job; start/resume answer once it spawned. */
export type ITerminalJobPayload =
    | {
          action: 'start' | 'resume';
          session_id: string;
          cli: AgentCli;
          model: string;
          /** The UUID passed to `--session-id` (start) / `--resume` (resume). */
          cli_session_id: string;
          /** A project session's checkout (prepared by `checkout.prepare` first), or null. */
          checkout: IRunnerCheckoutRef | null;
          /** A standalone session's folder on the runner; validated there. */
          folder: string | null;
          bundle: Record<string, string>;
          /** Setup scripts, start only (secrets substituted for the runner's OS). */
          setup: Array<{ repo_id: string; script: string }>;
          /** Values this checkout's setup scripts substituted, to mask in output. Never the full secret set. */
          redact: string[];
          initial_prompt: string | null;
          /** Session-scoped token for the runner's local MCP + API proxy. */
          session_token: string;
          /** The session owner's idle threshold; the runner reports `session.status idle` once per quiet stretch. */
          idle_ms: number;
      }
    | { action: 'pause'; session_id: string }
    | {
          action: 'kill';
          session_id: string;
          /** Enough to find the CLI's transcript even when the PTY is already gone. */
          cli: AgentCli;
          cli_session_id: string | null;
          cwd: string | null;
      };

export interface ITerminalJobResult {
    /** start/resume: the PTY's cwd on the runner. */
    cwd?: string;
    /** kill: the CLI's on-disk transcript (capped), or null when there is none. */
    transcript?: string | null;
}

/** `prompt.oneshot`: one `claude --print` call (memory regeneration, test judge). */
export interface IPromptOneshotPayload {
    prompt: string;
    cli: 'claude' | 'ollama';
    model: string;
    format: 'text' | 'stream-json';
}

/** `simulated`: AI is off on the runner and nothing was asked; the server falls back as it does when AI is off. */
export type IPromptOneshotResult = { simulated: true } | { simulated: false; text: string };

export interface IFsEntry {
    name: string;
    is_directory: boolean;
}

/** `local.rpc`: questions only the runner's machine can answer. */
export type ILocalRpcPayload =
    | { op: 'fs.list'; path: string }
    | { op: 'fs.stat'; path: string }
    | { op: 'fs.join'; base: string; name: string }
    | { op: 'fs.home' }
    /** Open the runner's clone of a repo in the machine's file browser. */
    | { op: 'reveal'; repo_id: string }
    /**
     * `gh pr view <url> --json <fields>` with the user's own `gh` login (a repo with no server credential).
     * `provider: 'gitlab'`: the MR and its failed jobs through `glab api`, as `{ mr, failed_jobs }`.
     */
    | { op: 'gh.prView'; url: string; fields: string[]; provider?: 'gitlab'; identity?: string | null };

export type ILocalRpcResult =
    | { path: string; parent: string | null; entries: IFsEntry[] }
    | { path: string; exists: boolean; is_directory: boolean }
    | { path: string }
    | { path: string; opened_in: string }
    /** gh.prView: gh's stdout, the JSON it printed (GitLab: `{ mr, failed_jobs }`). */
    | { json: string };

/** `repo.op` (agent-test workspace): a detached checkout of the runner's clone. */
export type IRepoOpPayload =
    | { op: 'testOpen'; repo: IRunnerRepo; run_id: string }
    | { op: 'testCollect'; path: string; base_sha: string }
    | { op: 'testScript'; body_sh: string; evidence: Record<string, string> }
    /** "Test setup on my runner": run `setup` in a detached worktree; `redact` masks substituted values. */
    | { op: 'setupTest'; test_id: string; repo: IRunnerRepo; setup: string; redact: string[] };

export type IRepoOpResult =
    | { path: string; base_sha: string }
    | { base_sha: string; files_changed?: string[]; diff?: string; diff_truncated?: boolean; collect_error?: string }
    | { kind: 'passed' }
    | { kind: 'failed'; output: string }
    | { kind: 'errored'; reason: string }
    /** setupTest: the output was streamed as job events; `output` stays empty so nothing is stored twice. */
    | { kind: 'setup'; ok: boolean; output: string; exit_code: number | null; timed_out: boolean };

// ── Messages ─────────────────────────────────────────────────────────────────

export type RunnerToServer =
    | {
          type: 'hello';
          version: string;
          protocol: number;
          /** Random per runner process: tells a reconnect apart from a second process using the same name. */
          instance: string;
          os: string;
          hostname: string;
          workspace_path: string;
          capabilities: IRunnerCapabilities;
          live_jobs: string[];
          live_sessions: string[];
      }
    | { type: 'heartbeat'; live_jobs: string[]; live_sessions: string[] }
    /** Answer to `probe`: the runner re-read its env file and probed again. */
    | { type: 'capabilities'; capabilities: IRunnerCapabilities }
    | { type: 'job.event'; job_id: string; stream: 'stdout' | 'stderr' | 'progress'; lines: string[] }
    | { type: 'job.result'; job_id: string; ok: true; result: unknown }
    | { type: 'job.result'; job_id: string; ok: false; error: string }
    /** PTY bytes (base64) for the listed viewers; `text` marks a control frame (the attach `ptyInfo`). */
    | { type: 'pty.data'; session_id: string; viewers: string[]; data: string; text?: boolean }
    /** exited: the PTY ended; idle: quiet past the owner's threshold; not_live: `viewer` attached to no PTY. */
    | { type: 'session.status'; session_id: string; status: 'exited' | 'idle' | 'not_live'; exit_code?: number | null; viewer?: string };

export type ServerToRunner =
    | { type: 'welcome'; runner_id: string; name: string }
    | { type: 'job.start'; job_id: string; job_type: RunnerJobType; payload: unknown }
    | { type: 'job.cancel'; job_id: string }
    /** The server stored this job's result; the runner may forget it. */
    | { type: 'ack'; job_id: string }
    | { type: 'refused'; reason: 'version' | 'already_connected' | 'revoked'; message: string }
    /** A browser attached: send it the snapshot, then live bytes. */
    | { type: 'pty.attach'; session_id: string; viewer: string }
    | { type: 'pty.detach'; session_id: string; viewer: string }
    /** What the user typed (or a control envelope), UTF-8. */
    | { type: 'pty.input'; session_id: string; data: string }
    /** Re-read the env file, probe again and answer with `capabilities`. */
    | { type: 'probe' };

/** WebSocket close codes the runner acts on (4000–4999 is the application range). */
export const RUNNER_CLOSE = { refused: 4400, replaced: 4409 } as const;
