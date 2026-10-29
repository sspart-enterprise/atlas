import type { Knex } from 'knex';

// Owner ruling 2026-10-29: analytics spend follows the reporting line. A user's
// manager sees the projects that user (and everyone below them) owns. Set by an
// org admin; deleting a manager leaves their reports with no one above them.
export async function up(knex: Knex): Promise<void> {
    await knex.raw(`
        ALTER TABLE users
            ADD COLUMN manager_id text REFERENCES users(id) ON DELETE SET NULL,
            ADD CONSTRAINT users_manager_not_self CHECK (manager_id IS NULL OR manager_id <> id)
    `);
    await knex.raw(`CREATE INDEX idx_users_manager_id ON users (manager_id)`);
}

export async function down(knex: Knex): Promise<void> {
    await knex.raw(`ALTER TABLE users DROP COLUMN manager_id`);
}
