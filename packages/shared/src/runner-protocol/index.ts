// Runner protocol (Atlas Enterprise spec §7.3, §7.4). One outbound WebSocket
// per runner at `/api/runners/connect`, JSON text frames. Both the API and
// `@atlas/runner` import these, so a field added on one side cannot be
// forgotten on the other.

/** Bumped on an incompatible change; the server refuses a runner whose major differs. */
export const RUNNER_PROTOCOL_VERSION = 1;

/** What a runner found on its machine (`hello`). */
export interface IRunnerCapabilities {
    claude: boolean;
    copilot: boolean;
    ollama: boolean;
    gh: boolean;
    git: boolean;
    versions: Record<string, string>;
    logged_in: { gh: boolean | null };
    /** ATLAS_AI_ENABLED is off on the runner: agent steps are simulated, so any CLI will do. */
    simulated: boolean;
}

export type RunnerStatus = 'online' | 'offline';

/** A registered runner as the API returns it. Never carries its token. */
export interface IRunner {
    id: string;
    user_id: string;
    /** Display name of the runner's user (Admin → Runners). */
    user_display_name: string;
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

export type RunnerJobType = 'checkout.prepare' | 'agent.run' | 'command.run' | 'git.op';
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
    agent: { id: string; slug: string; cli: 'claude' | 'copilot' | 'ollama'; model: string; effort: string | null };
    item_attached: boolean;
    /** The run's checkout; null runs in a throwaway folder. */
    checkout: IRunnerCheckoutRef | null;
    /** Files written into the cwd before the CLI starts, relative path → content. */
    bundle: Record<string, string>;
    /** Files written under the user's home directory for this run (Copilot agent body), removed after. */
    home_files: Record<string, string>;
    /** Per-repo setup scripts with secrets already substituted, for the runner's OS. */
    setup: Array<{ repo_id: string; script: string }>;
    /** Secret values to mask in any output. */
    redact: string[];
    run_token: string;
    /** Checklist ids a simulated run ticks in its outcome block. */
    checklist_ids: number[];
}

export type IAgentRunResult =
    | { exit: number | null; output: string }
    | { setup_failed: { kind: 'nonzero' | 'timeout' | 'spawn_failed'; output: string; exit_code?: number } };

export interface ICommandRunPayload extends IRunnerCheckoutRef {
    repo_id: string;
    command: string;
    timeout_ms: number;
    redact: string[];
    /** Where the step's log goes under `.atlas/checks/` (and the per-attempt copy). */
    log: { step_id: string; step_label: string; repo_name?: string };
}

export type ICommandRunResult =
    | { kind: 'pass' | 'skipped' | 'fail' | 'needs_review'; output: string; exit_code?: number; log_path: string | null }
    | { kind: 'unavailable'; reason: string };

export type IGitOpPayload = IRunnerCheckoutRef & { repo_id: string } & (
        | { op: 'commitPending'; message: string }
        | { op: 'hasChanges'; base: string }
        | { op: 'push'; target: string }
        | { op: 'openPr'; base: string; title: string; body: string }
        | { op: 'cleanup' }
    );

export interface IGitOpResult {
    /** commitPending: what happened; push/openPr: the error when it failed. */
    message?: string | null;
    changed?: boolean;
    pushed?: boolean;
    already_up_to_date?: boolean;
    url?: string | null;
}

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
    | { type: 'job.event'; job_id: string; stream: 'stdout' | 'stderr' | 'progress'; lines: string[] }
    | { type: 'job.result'; job_id: string; ok: true; result: unknown }
    | { type: 'job.result'; job_id: string; ok: false; error: string };

export type ServerToRunner =
    | { type: 'welcome'; runner_id: string; name: string }
    | { type: 'job.start'; job_id: string; job_type: RunnerJobType; payload: unknown }
    | { type: 'job.cancel'; job_id: string }
    /** The server stored this job's result; the runner may forget it. */
    | { type: 'ack'; job_id: string }
    | { type: 'refused'; reason: 'version' | 'already_connected' | 'revoked'; message: string };

/** WebSocket close codes the runner acts on (4000–4999 is the application range). */
export const RUNNER_CLOSE = { refused: 4400, replaced: 4409 } as const;
