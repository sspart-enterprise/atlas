import type { Knex } from 'knex';

// Whether the repo's setup script was last saved by an org admin in person:
// only then does it substitute org shared secrets. A project admin's script
// reads project and repo secrets only, so a reference planted before the org
// secret exists, or written before the save-time check, cannot read it.
// Existing non-empty scripts are grandfathered as an org admin's.
export async function up(knex: Knex): Promise<void> {
    await knex.raw(`ALTER TABLE project_repos ADD COLUMN setup_by_org_admin boolean NOT NULL DEFAULT false`);
    await knex.raw(`UPDATE project_repos SET setup_by_org_admin = true WHERE btrim(setup_sh_body) <> '' OR btrim(setup_ps1_body) <> ''`);
}

export async function down(knex: Knex): Promise<void> {
    await knex.raw(`ALTER TABLE project_repos DROP COLUMN setup_by_org_admin`);
}
