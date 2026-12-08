import type { Knex } from 'knex';

// For-each retry: `workflow_runs.superseded_at` marks a repo child that a
// retry replaced. The row stays for history; the For-each step plans only on
// the rows not superseded, so the repo is pending again until its new child starts.
export async function up(knex: Knex): Promise<void> {
    await knex.raw(`ALTER TABLE workflow_runs ADD COLUMN superseded_at timestamptz`);
}

export async function down(knex: Knex): Promise<void> {
    await knex.raw(`ALTER TABLE workflow_runs DROP COLUMN superseded_at`);
}
