import type { Knex } from 'knex';

// Each project names the first segment of the branches Atlas creates
// (`<prefix>/wf/<id>`, `<prefix>/terminal/<id>`). One segment, no slash, so
// every branch keeps the `<prefix>/<role>/<id>` shape the validators expect.
export async function up(knex: Knex): Promise<void> {
    await knex.raw(`
        ALTER TABLE projects
            ADD COLUMN branch_prefix text NOT NULL DEFAULT 'atlas'
            CONSTRAINT projects_branch_prefix_shape CHECK (branch_prefix ~ '^[a-z0-9][a-z0-9._-]{0,39}$')
    `);
}

export async function down(knex: Knex): Promise<void> {
    await knex.raw(`ALTER TABLE projects DROP COLUMN branch_prefix`);
}
