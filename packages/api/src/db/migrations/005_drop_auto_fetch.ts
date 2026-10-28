import type { Knex } from 'knex';

// Atlas Enterprise P5 (spec §6.3, §11 item 6): auto-fetch is gone. It kept one
// Owner's server-side checkout fresh; every runner job now fetches before it
// works, so a server timer per repo has nothing left to refresh.
export async function up(knex: Knex): Promise<void> {
    await knex.raw(`DROP TABLE project_schedules`);
}

export async function down(knex: Knex): Promise<void> {
    await knex.raw(`
        CREATE TABLE project_schedules (
            repo_id text PRIMARY KEY REFERENCES project_repos(id) ON DELETE CASCADE,
            project_id text NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
            enabled integer DEFAULT 0 NOT NULL,
            preset text DEFAULT 'daily' NOT NULL,
            cron_expression text NOT NULL,
            time_of_day text DEFAULT '06:00' NOT NULL,
            weekday integer CHECK (weekday IS NULL OR (weekday >= 0 AND weekday <= 6)),
            skip_if_dirty integer DEFAULT 1 NOT NULL,
            pause_while_agents_active integer DEFAULT 0 NOT NULL,
            conflict_policy text DEFAULT 'skip' NOT NULL CHECK (conflict_policy IN ('skip', 'stash', 'abort')),
            last_run_at timestamptz,
            last_run_status text CHECK (last_run_status IS NULL OR last_run_status IN ('success', 'skipped', 'failure', 'conflict')),
            last_run_detail text,
            next_run_at timestamptz,
            auth_failure_count integer DEFAULT 0 NOT NULL,
            created_at timestamptz DEFAULT now() NOT NULL,
            updated_at timestamptz DEFAULT now() NOT NULL
        )
    `);
    await knex.raw(`CREATE INDEX idx_project_schedules_enabled ON project_schedules (enabled)`);
    await knex.raw(`CREATE INDEX idx_project_schedules_project_id ON project_schedules (project_id)`);
    await knex.raw(
        `CREATE TRIGGER project_schedules_set_updated_at BEFORE UPDATE ON project_schedules FOR EACH ROW EXECUTE FUNCTION atlas_set_updated_at()`,
    );
}
