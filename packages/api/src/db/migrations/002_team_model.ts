import type { Knex } from 'knex';

// Atlas Enterprise P2 — the team model (spec §5, §6.2).
//
// 1. Notifications are one row per recipient. P0 wrote "system" rows with a
//    null user_id that every user read; each becomes one copy per active
//    user (their read state and delivery state start from the shared row),
//    then the column is NOT NULL.
// 2. A P0 database had no memberships and showed every project to everyone:
//    each active non-admin user becomes a `member` of each project, so
//    nobody loses access on upgrade. A fresh install has nothing to copy.
// 3. Tasks get an owner: the oldest active org admin for rows that predate
//    owners (sub-tasks follow their Task).
export async function up(knex: Knex): Promise<void> {
    await knex.raw(`
        INSERT INTO notifications (
            event_type, message, item_id, sent_external, kind, agent_id, external_status, failure_reason,
            read_at, project_id, created_at, push_status, push_failure_reason, link_url, external_deferred_at,
            reminder_id, external_event_key, external_claimed_at, external_reclaimed, in_app, push_deferred_at, user_id
        )
        SELECT n.event_type, n.message, n.item_id, n.sent_external, n.kind, n.agent_id, n.external_status, n.failure_reason,
               n.read_at, n.project_id, n.created_at, n.push_status, n.push_failure_reason, n.link_url, n.external_deferred_at,
               n.reminder_id, n.external_event_key, n.external_claimed_at, n.external_reclaimed, n.in_app, n.push_deferred_at, u.id
          FROM notifications n
          CROSS JOIN users u
         WHERE n.user_id IS NULL AND u.status = 'active'
    `);
    await knex.raw(`DELETE FROM notifications WHERE user_id IS NULL`);
    await knex.raw(`ALTER TABLE notifications ALTER COLUMN user_id SET NOT NULL`);

    await knex.raw(`
        INSERT INTO project_members (project_id, user_id, role)
        SELECT p.id, u.id, 'member'
          FROM projects p
          CROSS JOIN users u
         WHERE u.status = 'active' AND u.org_role = 'member'
        ON CONFLICT DO NOTHING
    `);

    await knex.raw(`
        UPDATE items SET owner_user_id = (
            SELECT id FROM users WHERE org_role = 'admin' AND status = 'active' ORDER BY created_at LIMIT 1
        )
         WHERE owner_user_id IS NULL
    `);
}

export async function down(knex: Knex): Promise<void> {
    // The fan-out and backfills are not reversed (ADR 0019: the backup is the rollback).
    await knex.raw(`ALTER TABLE notifications ALTER COLUMN user_id DROP NOT NULL`);
}
