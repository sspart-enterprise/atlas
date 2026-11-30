import type { Knex } from 'knex';

// Measured on a 200k-row audit log and 200k notifications (see the 045 block in
// hot-path-indexes.test.ts):
// - Admin → Audit filtered by action (`listAuditPage`) parallel-seq-scanned the
//   log and sorted it: 46 ms → 0.04 ms. Filtered by user it used the bare
//   (user_id) index and sorted every row of that user.
// - The bell list (`notificationsService.list`) walked the org-wide
//   (created_at, id) index and dropped other users' rows: 4.4 ms → 0.05 ms for a
//   user with 1k of the 200k rows, growing with the org. Its unread count ANDed
//   the user's rows with every unread row in the org: 9.5 ms → 0.35 ms.
// The (user_id, created_at, id) indexes start with user_id, so they replace the
// single-column ones, which also served the users FKs.
export async function up(knex: Knex): Promise<void> {
    await knex.raw(`CREATE INDEX IF NOT EXISTS idx_audit_log_action_created ON audit_log (action, created_at DESC, id DESC)`);
    await knex.raw(`CREATE INDEX IF NOT EXISTS idx_audit_log_user_created ON audit_log (user_id, created_at DESC, id DESC)`);
    await knex.raw(`DROP INDEX IF EXISTS idx_audit_log_user`);
    await knex.raw(`CREATE INDEX IF NOT EXISTS idx_notifications_user_created ON notifications (user_id, created_at DESC, id DESC)`);
    await knex.raw(`DROP INDEX IF EXISTS idx_notifications_user`);
    await knex.raw(`CREATE INDEX IF NOT EXISTS idx_notifications_user_unread ON notifications (user_id) WHERE read_at IS NULL`);
}

export async function down(knex: Knex): Promise<void> {
    await knex.raw(`DROP INDEX IF EXISTS idx_notifications_user_unread`);
    await knex.raw(`CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications (user_id)`);
    await knex.raw(`DROP INDEX IF EXISTS idx_notifications_user_created`);
    await knex.raw(`CREATE INDEX IF NOT EXISTS idx_audit_log_user ON audit_log (user_id)`);
    await knex.raw(`DROP INDEX IF EXISTS idx_audit_log_user_created`);
    await knex.raw(`DROP INDEX IF EXISTS idx_audit_log_action_created`);
}
