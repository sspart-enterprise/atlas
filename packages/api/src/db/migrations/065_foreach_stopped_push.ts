import type { Knex } from 'knex';

// A stopped For-each child keeps its committed work: its branch is pushed in
// the background. `stopped_push` makes that queue durable (ADR 0059):
// 'pending' when the child is stopped, 'pushed' or 'failed' once tried.
// `stopped_push_claimed_at` is the lease of the API process pushing it; the
// reconcile tick requeues a 'pending' row whose lease is free or stale, so a
// restart loses no push and two processes never push the same child at once.
export async function up(knex: Knex): Promise<void> {
    await knex.raw(`ALTER TABLE workflow_runs ADD COLUMN stopped_push text CHECK (stopped_push IN ('pending', 'pushed', 'failed'))`);
    await knex.raw(`ALTER TABLE workflow_runs ADD COLUMN stopped_push_claimed_at timestamptz`);
    await knex.raw(`CREATE INDEX workflow_runs_stopped_push_pending_idx ON workflow_runs (id) WHERE stopped_push = 'pending'`);
}

export async function down(knex: Knex): Promise<void> {
    await knex.raw(`DROP INDEX workflow_runs_stopped_push_pending_idx`);
    await knex.raw(`ALTER TABLE workflow_runs DROP COLUMN stopped_push_claimed_at`);
    await knex.raw(`ALTER TABLE workflow_runs DROP COLUMN stopped_push`);
}
