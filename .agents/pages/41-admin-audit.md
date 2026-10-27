# Admin → Audit log

**Route:** `/admin/audit` • **Component:** `packages/web/src/pages/AdminAudit.tsx` • **Slug:** `41-admin-audit`

## Purpose
Org admins read the append-only audit trail (spec §3.4): sign-ins, people and membership changes, SSO and licence changes, secret and credential writes and reveals, project deletion, workflow start/stop and status overrides.

## States
- **Member** — Not found page
- **Loading** — spinner
- **Empty** — "No audit entries."
- **Loaded** — table of the latest 50 entries for the chosen filter, newest first

## UI elements
- **Action** filter (header select): All actions, or one `AuditAction`
- **Table** (`aria-label="Audit log"`): When (mono, local time) · Who (display name from `GET /admin/users`, the raw id if unknown, `System` when null) · Action (mono) · Target (`<type> <id>`) · Detail (JSON, mono; never a secret value)

## Why these affordances exist
- **Read-only** — the table is append-only by trigger; nothing on the page edits or deletes.

## Hooks used
- `useCurrentUser()`, `useAuditLog(action)`, `useAdminUsers()` (`hooks/useTeam.ts`)

## Permissions / guards
- Org admins only (`GET /api/admin/audit` is `org_admin`).

## Edge cases / quirks
- Only the first page (50) is shown; the API pages with `before` / `next_before` but the page has no "Load more" yet.

## Connectivity
- **Pages**: [Admin → Users](40-admin-users.md), [Admin → License](39-admin-license.md).
- **Entities**: `audit_log` (`IAuditEntry`, `IAuditPage`) — see `data-model.md`.

## Coming soon on this page
- Load more (older pages) — see `coming-soon.md`.
