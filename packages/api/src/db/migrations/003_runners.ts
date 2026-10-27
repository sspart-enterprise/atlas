import type { Knex } from 'knex';

// Atlas Enterprise P3 — runners (spec §6.1, §6.2, §7).
//
// 1. `runners`: one row per configured runner name; the token is stored as a
//    sha256 hash. `runner_checkouts`: where each runner keeps its clone of a
//    repo. `runner_jobs`: every job sent to a runner (audit, resend after a
//    reconnect, "what is my runner doing"); its payload is stored without
//    secrets, run tokens or staged file bodies.
// 2. A workflow run is pinned to one runner for life (its worktree is there);
//    an agent run records the runner that executed it.
// 3. `park_kind` gains `runner_offline`.
// 4. `org_settings.workspace_path` goes: the workspace folder is runner
//    configuration now (P0 kept it as an interim until this phase).
const PARK_KINDS = [
    'question', 'no_outcome', 'review_requested', 'rejected', 'checklist_failed', 'gate_failed',
    'check_unavailable', 'loop_limit', 'step_error', 'setup_failed', 'delivery_failed', 'lost_step',
    'missing_agent', 'dispatch_failed', 'wiring_gap', 'subtask_waiting', 'other',
];

function parkKindCheck(kinds: string[]): string {
    return `ALTER TABLE workflow_run_events ADD CONSTRAINT workflow_run_events_park_kind_check CHECK (
        ((kind = 'parked') = (park_kind IS NOT NULL))
        AND (park_kind IS NULL OR park_kind = ANY (ARRAY[${kinds.map((k) => `'${k}'`).join(', ')}]))
    )`;
}

export async function up(knex: Knex): Promise<void> {
    await knex.raw(`
        CREATE TABLE runners (
            id text PRIMARY KEY,
            user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            name text NOT NULL,
            hostname text,
            os text,
            version text,
            capabilities jsonb,
            workspace_path text,
            token_hash text NOT NULL UNIQUE,
            max_parallel_jobs integer NOT NULL DEFAULT 2 CHECK (max_parallel_jobs BETWEEN 1 AND 32),
            status text NOT NULL DEFAULT 'offline' CHECK (status IN ('online', 'offline')),
            last_seen_at timestamptz,
            revoked_at timestamptz,
            created_at timestamptz NOT NULL DEFAULT now(),
            CONSTRAINT runners_user_name_unique UNIQUE (user_id, name)
        )
    `);
    await knex.raw(`
        CREATE TABLE runner_checkouts (
            runner_id text NOT NULL REFERENCES runners(id) ON DELETE CASCADE,
            repo_id text NOT NULL REFERENCES project_repos(id) ON DELETE CASCADE,
            path text NOT NULL,
            clone_status text NOT NULL DEFAULT 'ready' CHECK (clone_status IN ('cloning', 'ready', 'failed')),
            last_fetch_at timestamptz,
            PRIMARY KEY (runner_id, repo_id)
        )
    `);
    await knex.raw(`CREATE INDEX runner_checkouts_repo_id_idx ON runner_checkouts (repo_id)`);
    await knex.raw(`
        CREATE TABLE runner_jobs (
            id text PRIMARY KEY,
            runner_id text NOT NULL REFERENCES runners(id) ON DELETE CASCADE,
            type text NOT NULL CHECK (type IN ('checkout.prepare', 'agent.run', 'command.run', 'git.op')),
            status text NOT NULL DEFAULT 'queued'
                CHECK (status IN ('queued', 'sent', 'running', 'done', 'failed', 'lost', 'cancelled')),
            payload_redacted jsonb NOT NULL DEFAULT '{}'::jsonb,
            result jsonb,
            workflow_run_id text REFERENCES workflow_runs(id) ON DELETE SET NULL,
            agent_run_id text REFERENCES agent_runs(id) ON DELETE SET NULL,
            cli_session_id text REFERENCES cli_sessions(id) ON DELETE SET NULL,
            created_at timestamptz NOT NULL DEFAULT now(),
            started_at timestamptz,
            finished_at timestamptz
        )
    `);
    await knex.raw(`CREATE INDEX runner_jobs_runner_id_status_idx ON runner_jobs (runner_id, status)`);
    await knex.raw(`CREATE INDEX runner_jobs_workflow_run_id_idx ON runner_jobs (workflow_run_id)`);
    await knex.raw(`CREATE INDEX runner_jobs_agent_run_id_idx ON runner_jobs (agent_run_id)`);
    await knex.raw(`CREATE INDEX runner_jobs_cli_session_id_idx ON runner_jobs (cli_session_id)`);

    await knex.raw(`ALTER TABLE workflow_runs ADD COLUMN runner_id text REFERENCES runners(id) ON DELETE SET NULL`);
    await knex.raw(`CREATE INDEX workflow_runs_runner_id_idx ON workflow_runs (runner_id)`);
    await knex.raw(`ALTER TABLE agent_runs ADD COLUMN runner_id text REFERENCES runners(id) ON DELETE SET NULL`);
    await knex.raw(`CREATE INDEX agent_runs_runner_id_idx ON agent_runs (runner_id)`);

    await knex.raw(`ALTER TABLE workflow_run_events DROP CONSTRAINT workflow_run_events_park_kind_check`);
    await knex.raw(parkKindCheck([...PARK_KINDS.slice(0, -1), 'runner_offline', 'other']));

    await knex.raw(`ALTER TABLE org_settings DROP COLUMN workspace_path`);
}

export async function down(knex: Knex): Promise<void> {
    await knex.raw(`ALTER TABLE org_settings ADD COLUMN workspace_path text DEFAULT '' NOT NULL`);
    await knex.raw(`UPDATE workflow_run_events SET park_kind = 'other' WHERE park_kind = 'runner_offline'`);
    await knex.raw(`ALTER TABLE workflow_run_events DROP CONSTRAINT workflow_run_events_park_kind_check`);
    await knex.raw(parkKindCheck(PARK_KINDS));
    await knex.raw(`ALTER TABLE agent_runs DROP COLUMN runner_id`);
    await knex.raw(`ALTER TABLE workflow_runs DROP COLUMN runner_id`);
    await knex.raw(`DROP TABLE runner_jobs`);
    await knex.raw(`DROP TABLE runner_checkouts`);
    await knex.raw(`DROP TABLE runners`);
}
