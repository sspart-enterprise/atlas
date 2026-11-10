import type { Knex } from 'knex';

// 010_personal_jira added jira_issues.owner_user_id → users without an index,
// so a user delete (ON DELETE SET NULL) scanned jira_issues.
export async function up(knex: Knex): Promise<void> {
    await knex.raw(
        `CREATE INDEX idx_jira_issues_owner_user_id ON jira_issues (owner_user_id) WHERE owner_user_id IS NOT NULL`,
    );
}

export async function down(knex: Knex): Promise<void> {
    await knex.raw(`DROP INDEX idx_jira_issues_owner_user_id`);
}
