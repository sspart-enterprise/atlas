import type { Knex } from 'knex';

// For-each, Condition, HTTP and Extract steps.
//
// 1. `workflow_runs.vars`: the values Extract / HTTP steps set, read as `{{vars.x}}`.
// 2. `workflow_runs.repo_id`: a For-each repo child works exactly that repo.
//    `result = 'skipped'`: a Condition ended the run on purpose.
// 3. `agent_runs.outcome_outputs`: the `outputs` of an atlas-outcome block.
// 4. `workflows.input_kind` gains `repo`; `park_kind` gains `foreach_failed`
//    and `missing_var`.
const PARK_KINDS = [
    'question', 'no_outcome', 'review_requested', 'rejected', 'checklist_failed', 'gate_failed',
    'check_unavailable', 'loop_limit', 'step_error', 'setup_failed', 'delivery_failed', 'lost_step',
    'missing_agent', 'dispatch_failed', 'wiring_gap', 'subtask_waiting', 'runner_offline', 'other',
];
const NEW_PARK_KINDS = ['foreach_failed', 'missing_var'];

function parkKindCheck(kinds: string[]): string {
    return `ALTER TABLE workflow_run_events ADD CONSTRAINT workflow_run_events_park_kind_check CHECK (
        ((kind = 'parked') = (park_kind IS NOT NULL))
        AND (park_kind IS NULL OR park_kind = ANY (ARRAY[${kinds.map((k) => `'${k}'`).join(', ')}]))
    )`;
}

function inputKindCheck(kinds: string[]): string {
    return `ALTER TABLE workflows ADD CONSTRAINT workflows_input_kind_check CHECK (
        input_kind = ANY (ARRAY[${kinds.map((k) => `'${k}'`).join(', ')}])
    )`;
}

export async function up(knex: Knex): Promise<void> {
    await knex.raw(`ALTER TABLE workflow_runs ADD COLUMN vars jsonb NOT NULL DEFAULT '{}'::jsonb`);
    await knex.raw(`ALTER TABLE workflow_runs ADD COLUMN repo_id text REFERENCES project_repos(id) ON DELETE SET NULL`);
    await knex.raw(`ALTER TABLE workflow_runs ADD COLUMN result text CHECK (result IN ('skipped'))`);
    await knex.raw(
        `CREATE INDEX workflow_runs_parent_node_repo_idx ON workflow_runs (parent_workflow_run_id, parent_node_id, repo_id)`
    );
    await knex.raw(`ALTER TABLE agent_runs ADD COLUMN outcome_outputs jsonb`);

    await knex.raw(`ALTER TABLE workflows DROP CONSTRAINT workflows_input_kind_check`);
    await knex.raw(inputKindCheck(['item', 'none', 'sub_task', 'repo']));

    await knex.raw(`ALTER TABLE workflow_run_events DROP CONSTRAINT workflow_run_events_park_kind_check`);
    await knex.raw(parkKindCheck([...PARK_KINDS.slice(0, -1), ...NEW_PARK_KINDS, 'other']));
}

export async function down(knex: Knex): Promise<void> {
    await knex.raw(`UPDATE workflow_run_events SET park_kind = 'other' WHERE park_kind = ANY (ARRAY['foreach_failed', 'missing_var'])`);
    await knex.raw(`ALTER TABLE workflow_run_events DROP CONSTRAINT workflow_run_events_park_kind_check`);
    await knex.raw(parkKindCheck(PARK_KINDS));

    await knex.raw(`UPDATE workflows SET input_kind = 'item' WHERE input_kind = 'repo'`);
    await knex.raw(`ALTER TABLE workflows DROP CONSTRAINT workflows_input_kind_check`);
    await knex.raw(inputKindCheck(['item', 'none', 'sub_task']));

    await knex.raw(`ALTER TABLE agent_runs DROP COLUMN outcome_outputs`);
    await knex.raw(`DROP INDEX workflow_runs_parent_node_repo_idx`);
    await knex.raw(`ALTER TABLE workflow_runs DROP COLUMN result`);
    await knex.raw(`ALTER TABLE workflow_runs DROP COLUMN repo_id`);
    await knex.raw(`ALTER TABLE workflow_runs DROP COLUMN vars`);
}
