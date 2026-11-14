import type { Knex } from 'knex';

// Three pieces of per-process state move to the database so they hold across
// replicas and restarts (ADR 0041 decision 10, amended): the agent test judge
// claim, the break-glass login throttle, and a crashed step's pending retry.
export async function up(knex: Knex): Promise<void> {
    await knex.raw(`
        ALTER TABLE agent_test_runs ADD COLUMN judging_at timestamptz;
        CREATE TABLE login_failures (key text NOT NULL, failed_at timestamptz NOT NULL DEFAULT now());
        CREATE INDEX login_failures_key_idx ON login_failures (key, failed_at);
        CREATE INDEX login_failures_failed_at_idx ON login_failures (failed_at);
        ALTER TABLE agent_runs ADD COLUMN retry_at timestamptz;
        CREATE INDEX agent_runs_retry_at_idx ON agent_runs (retry_at) WHERE retry_at IS NOT NULL;
    `);
}

export async function down(knex: Knex): Promise<void> {
    await knex.raw(`
        ALTER TABLE agent_runs DROP COLUMN retry_at;
        DROP TABLE login_failures;
        ALTER TABLE agent_test_runs DROP COLUMN judging_at;
    `);
}
