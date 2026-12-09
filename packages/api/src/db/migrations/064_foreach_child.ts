import type { Knex } from 'knex';

// `workflow_runs.foreach_child` marks a For-each repo child. `repo_id` cannot
// tell the kinds apart: deleting the repo sets it NULL (ON DELETE SET NULL),
// which made such a child look like a sub-task's run (stopping it stopped its
// parent). Backfilled from the parent run's step: a child whose
// `parent_node_id` names a `foreach` node.
export async function up(knex: Knex): Promise<void> {
    await knex.raw(`ALTER TABLE workflow_runs ADD COLUMN foreach_child boolean NOT NULL DEFAULT false`);
    await knex.raw(`UPDATE workflow_runs c SET foreach_child = true
        FROM workflow_runs p
        WHERE c.parent_workflow_run_id = p.id
          AND (c.repo_id IS NOT NULL OR EXISTS (
              SELECT 1 FROM jsonb_array_elements(p.graph_snapshot->'nodes') n
              WHERE n->>'id' = c.parent_node_id AND n->>'type' = 'foreach'))`);
}

export async function down(knex: Knex): Promise<void> {
    await knex.raw(`ALTER TABLE workflow_runs DROP COLUMN foreach_child`);
}
