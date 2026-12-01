import type { Knex } from 'knex';

// 046 added jira_user_queries.workflow_id without the index its Linear, Asana and
// Azure DevOps siblings got: deleting a workflow scanned the table for its SET NULL.
export async function up(knex: Knex): Promise<void> {
    await knex.raw(`CREATE INDEX IF NOT EXISTS jira_user_queries_workflow_id_idx ON jira_user_queries (workflow_id)`);
}

export async function down(knex: Knex): Promise<void> {
    await knex.raw(`DROP INDEX IF EXISTS jira_user_queries_workflow_id_idx`);
}
