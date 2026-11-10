import type { Knex } from 'knex';

// Monthly spend caps (Wave 1). One org row, at most one per project and per
// user. `alerted_month` / `alerted_pct` record the last threshold alert sent,
// so a tick that runs every minute alerts once per threshold per month.
export async function up(knex: Knex): Promise<void> {
    await knex.raw(`
        CREATE TABLE budgets (
            id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
            scope text NOT NULL CONSTRAINT budgets_scope_check CHECK (scope IN ('org', 'project', 'user')),
            project_id text REFERENCES projects(id) ON DELETE CASCADE,
            user_id text REFERENCES users(id) ON DELETE CASCADE,
            monthly_usd double precision NOT NULL CONSTRAINT budgets_monthly_usd_check CHECK (monthly_usd > 0),
            alerted_month timestamptz,
            alerted_pct integer NOT NULL DEFAULT 0,
            updated_at timestamptz NOT NULL DEFAULT now(),
            CONSTRAINT budgets_target_check CHECK (
                (scope = 'org' AND project_id IS NULL AND user_id IS NULL)
                OR (scope = 'project' AND project_id IS NOT NULL AND user_id IS NULL)
                OR (scope = 'user' AND user_id IS NOT NULL AND project_id IS NULL))
        )
    `);
    await knex.raw(`CREATE UNIQUE INDEX budgets_org_key ON budgets (scope) WHERE scope = 'org'`);
    await knex.raw(`CREATE UNIQUE INDEX budgets_project_key ON budgets (project_id) WHERE project_id IS NOT NULL`);
    await knex.raw(`CREATE UNIQUE INDEX budgets_user_key ON budgets (user_id) WHERE user_id IS NOT NULL`);
}

export async function down(knex: Knex): Promise<void> {
    await knex.raw(`DROP TABLE budgets`);
}
