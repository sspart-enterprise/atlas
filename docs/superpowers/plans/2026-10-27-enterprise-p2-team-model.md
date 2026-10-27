# Atlas Enterprise P2 — Team model Implementation Plan

**Spec:** `docs/superpowers/specs/2026-10-27-atlas-enterprise.md` §11 item 3, with §5 (roles, enforcement), §6.2 (`items.owner_user_id`, comment / event authorship, `notifications.user_id NOT NULL`), §8 (personal vs team), §9 (Admin pages, Members tab, role-aware UI, copy), §12 (auth matrix, SSE). ADR 0032.
**Ledger:** `.superpowers/sdd/2026-10-27-enterprise-p2-team-model/progress.md`. Test DB `atlas_test_p2`.

**Goal:** projects are shared by members with roles `admin | member | viewer`; org admins are implicit project admins; every route is authorised through one table, every cross-project list and every SSE event is scoped; notifications become one row per recipient; Tasks have a human owner; admins manage users and read the audit log in `/admin`.

## Interfaces

- `@atlas/shared` (ADR 0032 approval): `ProjectRole`, `PROJECT_ROLES`, `IProjectMember`, `AddProjectMemberSchema`, `UpdateProjectMemberSchema`, `AdminCreateUserSchema`, `AdminUpdateUserSchema`, `AuditAction += user.create | user.update | member.add | member.update | member.remove`, `IAuditPage`, `ITask.owner_user_id`, `ISubTask.owner_user_id`, `IComment.author_user_id`, `IIssueEvent.actor_user_id`; `UpdateTeamConfigSchema` deleted.
- `services/authz.ts`:
  - `subjectOf(req)` — the user a request acts as (a run token acts as its run's user, confined to the run's project).
  - `projectRole(subject, projectId)`, `requireProjectRole(req, projectId, min)` (no role → 404, too low → 403), `requireOrgAdmin` (re-exported), `visibleProjectIds(req)` (`null` = every project, for org admins), `scopeProjects(qb, column, ids)`.
  - `ROUTE_RULES` — every registered `/api` route → `public | personal | list | org_read | org_admin | { project resolver, min } | custom`. A global `preHandler` applies it; a route without a rule answers 403 (fail closed).
  - Request context (AsyncLocalStorage): `currentUserId()` for attribution, cleared once the response is sent so background work is never attributed to whoever kicked it.
- `routes/events.ts`: `broadcastSSE(event, scope)` — `scope` is required: `{ projectId }`, `{ userId }`, `'org'` (every signed-in user: org-library changes), `'admins'`.
- Migration `002_team_model.ts`: per-recipient notification fan-out of P0 system rows, `notifications.user_id SET NOT NULL`; backfill `project_members` (every active user as `member` of every existing project, preserving P0 visibility) and `items.owner_user_id` (oldest active admin) on old dev data.
- Routes: `GET /api/users` (people picker), `GET|POST /api/admin/users`, `PATCH /api/admin/users/:id`, `GET /api/admin/audit`, `GET|POST /api/projects/:id/members`, `PATCH|DELETE /api/projects/:id/members/:userId`.

## Tasks

1. Shared types + schemas; delete team-config remnants.
2. `services/authz.ts` + rule table + hook + request context. Tests: `services/authz.test.ts` (roles, run principal), `routes/auth-matrix.test.ts` (every route classified, no stale rule; non-member → 404 on every project route; viewer → 403 on every project write; no GET leaks a canary project's data to a non-member).
3. List filtering in every cross-project list (projects, tasks, sub-tasks, tree, search, counts, dashboard, analytics, workflows, queue, runs, repos, schedules, labels, cli sessions = own, agent runs).
4. SSE scope (required arg at all call sites) + per-connection filter. Test: member receives a project event, non-member none.
5. Notifications per recipient + migration 002. Recipient = Task owner, else project admins, else org admins.
6. Authorship: `owner_user_id` (creator; sub-tasks inherit; Jira imports use the source's owner), `reporter_user_id`, `comments.author_user_id`, `issue_events.actor_user_id`; run token user = Task owner for dispatch runs.
7. Users admin + audit API, members API (project creator becomes admin). Audited.
8. Web: `/admin` area (Users, Audit log, License) + sidenav Admin section, Project Members tab, `useProjectRole` gating of write actions, people names in activity, copy sweep.
9. Docs (`.agents/*`), e2e: two-user spec (A creates a Task in a shared project, viewer B cannot queue it), admin users spec.
