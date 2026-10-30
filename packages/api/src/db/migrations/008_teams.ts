import type { Knex } from 'knex';

// Teams: a user holds a role on a team, and the team's projects inherit it.
// `project_access` is the one place a person's effective project role is
// computed: the higher of their direct `project_members` role and their role
// on the project's team. Every authz / SSE / notification reader goes through it.
export async function up(knex: Knex): Promise<void> {
    await knex.raw(`
        CREATE TABLE teams (
            id text PRIMARY KEY,
            name text NOT NULL UNIQUE,
            created_at timestamptz NOT NULL DEFAULT now()
        )
    `);
    await knex.raw(`
        CREATE TABLE team_members (
            team_id text NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
            user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            role text NOT NULL CHECK (role IN ('admin', 'member', 'viewer')),
            PRIMARY KEY (team_id, user_id)
        )
    `);
    await knex.raw(`CREATE INDEX idx_team_members_user ON team_members (user_id)`);
    await knex.raw(`ALTER TABLE projects ADD COLUMN team_id text REFERENCES teams(id) ON DELETE SET NULL`);
    await knex.raw(`CREATE INDEX idx_projects_team_id ON projects (team_id)`);
    await knex.raw(`
        CREATE VIEW project_access AS
        SELECT project_id, user_id,
               (ARRAY['viewer', 'member', 'admin'])[MAX(CASE role WHEN 'admin' THEN 3 WHEN 'member' THEN 2 ELSE 1 END)] AS role
        FROM (
            SELECT project_id, user_id, role FROM project_members
            UNION ALL
            SELECT p.id, tm.user_id, tm.role FROM team_members tm JOIN projects p ON p.team_id = tm.team_id
        ) grants
        GROUP BY project_id, user_id
    `);
}

export async function down(knex: Knex): Promise<void> {
    await knex.raw(`DROP VIEW project_access`);
    await knex.raw(`ALTER TABLE projects DROP COLUMN team_id`);
    await knex.raw(`DROP TABLE team_members`);
    await knex.raw(`DROP TABLE teams`);
}
