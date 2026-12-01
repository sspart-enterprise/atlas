import type { Knex } from 'knex';

// Nothing used to write `workflows.run_as_user_id`, so a scheduled run carried
// no user and fell back to the oldest active org admin wherever it acted for
// someone. That fallback is gone for personal writes (reminders,
// send-external), which left existing schedules unable to notify anyone.
// Backfill self-starting workflows to that same admin, so they keep acting for
// whom they effectively did; any later save that switches one on or changes
// when it fires records the person who did it.
export async function up(knex: Knex): Promise<void> {
    await knex.raw(`
        UPDATE workflows
        SET run_as_user_id = (
            SELECT id FROM users WHERE org_role = 'admin' AND status = 'active' ORDER BY created_at LIMIT 1
        )
        WHERE run_as_user_id IS NULL AND trigger = 'schedule'
    `);
}

export async function down(): Promise<void> {
    // Data only: the backfilled ids are indistinguishable from ones set by a save.
}
