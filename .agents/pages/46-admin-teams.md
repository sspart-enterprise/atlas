# Admin → Teams

**Route:** `/admin/teams` • **Component:** `packages/web/src/pages/AdminTeams.tsx` • **Slug:** `46-admin-teams`

## Purpose
Org admins give people access to a group of projects at once. A team has people, each with a role (`admin | member | viewer`), and projects (`projects.team_id`). Everyone on the team holds their team role on every project of the team; a direct project role (Project Detail → Members) can raise it, and the higher one counts (the `project_access` view). Every change is audited (`team.*`).

## States
- **Loading** — spinner until `GET /auth/me` and `GET /admin/teams` resolve
- **Member** — Not found page (the sidenav Admin group is hidden from members; `AdminOnly` guards the URL)
- **Empty** — "No teams yet."
- **Loaded** — one card per team, by name

## UI elements
- **New team** — header button → `TeamNameDialog` (create)
- **Team card** (`data-testid="team-<name>"`):
  - Name + **Rename** (→ `TeamNameDialog`, rename) + **Delete** (→ `ConfirmActionModal` "Delete <name>?" / "Its people lose the access this team gave them. Its projects stay, with no team." / **Delete team**)
  - **People** table (`aria-label="<name> people"`): name + email · **Team role** select (`aria-label="Team role for <name>"`) → `PUT /admin/teams/:id/members/:userId` · **Remove** → `DELETE …/members/:userId`. "No one on this team yet." when empty
  - Add row: **Person** select (active people not on the team, from `GET /admin/users`; "Everyone is already on this team" when none) · **Role** (Admin / Member / Viewer, default Member) · **Add to team** → `PUT /admin/teams/:id/members/:userId`
  - **Projects**: one chip per project, a link to `/projects/:id?tab=members`. "No projects yet. Pick this team on a project's Members tab." when empty
  - A refusal shows in an `Alert` on the card

## Modals / drawers
- **TeamNameDialog** — one **Team name** field; **Create team** / **Save** disabled while empty. A duplicate name (409) shows inline.
- **ConfirmActionModal** — delete confirmation (destructive).

## Why these affordances exist
- Projects join a team from their own Members tab (project admins can do it too), so this page lists them rather than picking them.
- Delete keeps the projects: only the access the team granted goes.

## Hooks used
- `useCurrentUser()`, `useAdminTeams()`, `useAdminUsers()`, `useCreateTeam()`, `useRenameTeam()`, `useDeleteTeam()`, `useSetTeamMember()`, `useRemoveTeamMember()` (`hooks/useTeam.ts`). Mutations invalidate `['admin','teams']`, `['teams']` and `['projects']`.

## API endpoints touched
- `GET /api/admin/teams`, `POST /api/admin/teams`, `PATCH /api/admin/teams/:id`, `DELETE /api/admin/teams/:id`, `PUT /api/admin/teams/:id/members/:userId`, `DELETE /api/admin/teams/:id/members/:userId`, `GET /api/admin/users`

## Permissions / guards
- Org admins only (server rule `org_admin` in `services/authz-routes.ts`); `GET /api/teams` (names only) is `org_read` for the project Team picker.

## Edge cases / quirks
- Removing someone from a team (or a project from it) takes effect at once: their lists and project pages lose it (404) and their live-update streams are re-scoped.
- Org admins are admin everywhere; putting one on a team changes nothing for them.

## Connectivity
- **Pages**: [Project Detail → Members](03-project-detail.md) (Team select, via-team rows), [Projects](02-projects.md) (team chip + filter), [Admin → Users](40-admin-users.md), [Admin → Audit log](41-admin-audit.md).
- **Entities**: `teams`, `team_members`, `projects.team_id`, `project_access` — see `data-model.md`.

## Coming soon on this page
- SSO group → team mapping — see [`coming-soon.md`](../coming-soon.md).
