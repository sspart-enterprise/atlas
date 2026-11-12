import type { Knex } from 'knex';

// ADR 0049: a project names the toolchains its Tasks need (dispatch waits for a runner
// that reports them), and a failed park stores the fix it computed once.
export async function up(knex: Knex): Promise<void> {
    await knex.raw(`ALTER TABLE projects ADD COLUMN required_tools text[] NOT NULL DEFAULT '{}'`);
    await knex.raw(`ALTER TABLE workflow_runs ADD COLUMN park_hint jsonb NULL`);
}

export async function down(knex: Knex): Promise<void> {
    await knex.raw(`ALTER TABLE workflow_runs DROP COLUMN park_hint`);
    await knex.raw(`ALTER TABLE projects DROP COLUMN required_tools`);
}
