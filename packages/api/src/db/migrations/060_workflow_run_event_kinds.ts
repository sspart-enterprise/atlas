import type { Knex } from 'knex';

// `workflow_run_events.kind` gains `vars_capped` (a step wrote past the run's
// 256-variable cap) and `condition` (a Condition step's decision).
export async function up(knex: Knex): Promise<void> {
    // 059's `repo_id` FK had no leading index (hot-path-indexes test).
    await knex.raw(`CREATE INDEX workflow_runs_repo_id_idx ON workflow_runs (repo_id)`);
    await knex.raw(`ALTER TABLE workflow_run_events DROP CONSTRAINT workflow_run_events_kind_check`);
    await knex.raw(
        `ALTER TABLE workflow_run_events ADD CONSTRAINT workflow_run_events_kind_check CHECK (kind = ANY (ARRAY['parked', 'resumed', 'vars_capped', 'condition']))`
    );
}

export async function down(knex: Knex): Promise<void> {
    await knex.raw(`DROP INDEX workflow_runs_repo_id_idx`);
    await knex.raw(`DELETE FROM workflow_run_events WHERE kind IN ('vars_capped', 'condition')`);
    await knex.raw(`ALTER TABLE workflow_run_events DROP CONSTRAINT workflow_run_events_kind_check`);
    await knex.raw(
        `ALTER TABLE workflow_run_events ADD CONSTRAINT workflow_run_events_kind_check CHECK (kind = ANY (ARRAY['parked', 'resumed']))`
    );
}
