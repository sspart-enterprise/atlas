import type { Knex } from 'knex';

// For-each waits (ADR 0059): `workflow_runs.foreach_waiting` holds, per
// For-each step of a parent run (node id → text), why its last pass could not
// start a pending repo. The run page shows it; it is dropped once a pass
// starts every repo it tried.
export async function up(knex: Knex): Promise<void> {
    await knex.raw(`ALTER TABLE workflow_runs ADD COLUMN foreach_waiting jsonb NOT NULL DEFAULT '{}'::jsonb`);
}

export async function down(knex: Knex): Promise<void> {
    await knex.raw(`ALTER TABLE workflow_runs DROP COLUMN foreach_waiting`);
}
