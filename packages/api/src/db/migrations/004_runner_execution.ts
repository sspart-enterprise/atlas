import type { Knex } from 'knex';

// Atlas Enterprise P4 — the rest of execution on the runner (spec §7.4, §11 item 5).
//
// 1. A terminal session can live on a runner: `cli_sessions.runner_id` (its
//    PTY, checkout and transcript are there).
// 2. An agent test's checkout can live on a runner: `agent_test_runs.runner_id`
//    says where `worktree_path` is, so evidence is collected there.
// 3. `runner_jobs.type` gains the P4 job types.
const P3_TYPES = ['checkout.prepare', 'agent.run', 'command.run', 'git.op'];
const P4_TYPES = [...P3_TYPES, 'terminal', 'prompt.oneshot', 'local.rpc', 'repo.op'];

function typeCheck(types: string[]): string {
    return `ALTER TABLE runner_jobs ADD CONSTRAINT runner_jobs_type_check CHECK (type = ANY (ARRAY[${types.map((t) => `'${t}'`).join(', ')}]))`;
}

export async function up(knex: Knex): Promise<void> {
    await knex.raw(`ALTER TABLE cli_sessions ADD COLUMN runner_id text REFERENCES runners(id) ON DELETE SET NULL`);
    await knex.raw(`CREATE INDEX cli_sessions_runner_id_idx ON cli_sessions (runner_id)`);
    await knex.raw(`ALTER TABLE agent_test_runs ADD COLUMN runner_id text REFERENCES runners(id) ON DELETE SET NULL`);
    await knex.raw(`CREATE INDEX agent_test_runs_runner_id_idx ON agent_test_runs (runner_id)`);
    await knex.raw(`ALTER TABLE runner_jobs DROP CONSTRAINT runner_jobs_type_check`);
    await knex.raw(typeCheck(P4_TYPES));
}

export async function down(knex: Knex): Promise<void> {
    await knex.raw(`DELETE FROM runner_jobs WHERE type <> ALL (ARRAY[${P3_TYPES.map((t) => `'${t}'`).join(', ')}])`);
    await knex.raw(`ALTER TABLE runner_jobs DROP CONSTRAINT runner_jobs_type_check`);
    await knex.raw(typeCheck(P3_TYPES));
    await knex.raw(`ALTER TABLE agent_test_runs DROP COLUMN runner_id`);
    await knex.raw(`ALTER TABLE cli_sessions DROP COLUMN runner_id`);
}
