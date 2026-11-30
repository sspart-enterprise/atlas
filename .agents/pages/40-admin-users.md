# Admin → Users

**Route:** `/admin/users` • **Component:** `packages/web/src/pages/AdminUsers.tsx` • **Slug:** `40-admin-users`

## Purpose
Org admins manage who can sign in to this install ("Users & seats"): list everyone, add a person, change org roles, deactivate and reactivate. Every change is audited (`user.create`, `user.update`).

## States
- **Loading** — spinner until `GET /auth/me` and `GET /admin/users` resolve
- **Member** — Not found page (the sidenav Admin entry is hidden from members)
- **Loaded** — subtitle `N of M seats in use. Deactivating someone frees their seat; their history and Tasks stay.` (from `GET /license` detail), then the table

## UI elements
- **Add user** — header button → `AddUserDialog`
- **Table** (`aria-label="Users"`, one `data-testid="user-row-<email>"` per person): Person (name + email) · **Org role** select (Member / Admin; `aria-label="Org role for <name>"`) · **Reports to** select (No one + every other user; `aria-label="<name> reports to"`; sets `manager_id`, which scopes analytics spend) · Sign-in (`Local` when the account has a password, else `SSO`) · Status (Active / Deactivated) · Last sign-in (mono, or "Never") · **Deactivate** / **Reactivate** (not on your own row). An API refusal shows its message under the button

## Modals / drawers
- **SetPasswordDialog** — **Set password** on a `Local` row (including your own): New password (≥ 12, `type=password`) → `PATCH /api/admin/users/:id { password }`; the person is signed out everywhere and must choose their own password at next sign-in (not you, for your own: no sign-out, no forced change). There is no self-service reset: a break-glass account that lost its password is recovered here.
- **AddUserDialog** — Email · Name · Org role · Password (optional; helper: empty = an SSO account that links on the person's first sign-in, else at least 12 characters). **Add user** is disabled until email + name are set and a non-empty password is ≥ 12. Errors (no seat, duplicate email) show inline; success closes and refreshes users, people and licence seats.

## Why these affordances exist
- **Deactivate, never delete** — deactivated people keep their history, attribution and owned Tasks; the seat frees up.
- **Password optional** — SSO installs pre-create people so their first sign-in lands with the right role; break-glass local accounts need a password.

## Hooks used
- `useCurrentUser()`, `useAdminUsers()`, `useCreateUser()`, `useUpdateUser()` (`hooks/useTeam.ts`), `useLicenseStatus()`

## Permissions / guards
- Org admins only (server rule `org_admin` in `services/authz-routes.ts`). Server refuses: no free seat (add, reactivate), the last active org admin (demote, deactivate), deactivating yourself.

## Edge cases / quirks
- With an SSO admin group configured, an SSO account's org role is re-read from the group claim at each sign-in, overriding the role set here; without one (or for a local account) this page decides.
- Deactivating someone ends their access immediately, on every API replica: their sessions, open live-update streams, live terminals (paused, sockets closed) and runners (revoked); their run and terminal tokens stop working.
- With SCIM provisioning on, the identity provider may deactivate someone (they show Deactivated here, like any other). Reactivating them by hand here is allowed (it needs a seat), but the IdP may deactivate them again at its next sync. People with a local password (break-glass accounts) are never touched by SCIM.

## Connectivity
- **Pages**: [Admin → License](39-admin-license.md) (seat count), [Admin → Teams](46-admin-teams.md) (give people a role on a group of projects), [Admin → Audit log](41-admin-audit.md), Project Detail → Members ([03-project-detail.md](03-project-detail.md)).
- **Entities**: `users`, `sessions`, `audit_log` — see `data-model.md`.

## Coming soon on this page
None.
