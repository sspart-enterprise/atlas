import type { Knex } from 'knex';

// Wave 5a — every table and column the multi-replica work needs (ADR 0041).
// No foreign key to api_replicas: a dead replica's row is deleted while its
// id is still needed on the rows it owned.
export async function up(knex: Knex): Promise<void> {
    await knex.raw(`
        CREATE TABLE api_replicas (
            id text PRIMARY KEY,
            hostname text NOT NULL,
            execution text NOT NULL,
            started_at timestamptz NOT NULL DEFAULT now(),
            heartbeat_at timestamptz NOT NULL DEFAULT now(),
            claimed_by text,
            claimed_at timestamptz
        );
        CREATE TABLE cluster_ticks (name text PRIMARY KEY, last_run_at timestamptz NOT NULL);
        CREATE TABLE runner_device_codes (
            device_code_hash text PRIMARY KEY,
            user_code text NOT NULL UNIQUE,
            pending_enc text NOT NULL,
            expires_at timestamptz NOT NULL
        );
        CREATE INDEX runner_device_codes_expires_at_idx ON runner_device_codes (expires_at);
        ALTER TABLE runners ADD COLUMN connected_replica text, ADD COLUMN connected_instance text;
        ALTER TABLE runner_jobs ADD COLUMN replica_id text;
        CREATE INDEX runner_jobs_live_replica_idx ON runner_jobs (replica_id) WHERE status IN ('queued', 'sent', 'running');
        ALTER TABLE agent_runs ADD COLUMN replica_id text;
        CREATE INDEX agent_runs_live_replica_idx ON agent_runs (replica_id) WHERE status IN ('queued', 'in_progress');
    `);
}

export async function down(knex: Knex): Promise<void> {
    await knex.raw(`
        ALTER TABLE agent_runs DROP COLUMN replica_id;
        ALTER TABLE runner_jobs DROP COLUMN replica_id;
        ALTER TABLE runners DROP COLUMN connected_replica, DROP COLUMN connected_instance;
        DROP TABLE runner_device_codes;
        DROP TABLE cluster_ticks;
        DROP TABLE api_replicas;
    `);
}
