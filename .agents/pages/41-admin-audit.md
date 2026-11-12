# Admin → Audit log

**Route:** `/admin/audit` • **Component:** `packages/web/src/pages/AdminAudit.tsx` • **Slug:** `41-admin-audit`

## Purpose
Org admins read the append-only audit trail: sign-ins, people and membership changes, SSO and licence changes, secret and credential writes and reveals, project create/delete, repo add/remove, agent create/delete/prompt edit, workflow create/update/delete and start/stop, run and terminal-session deletes, transcript downloads (`transcript.export`: a run's Download log or a Task's Export transcripts), guard-rail create/update/delete (global and project), audit exports (`audit.export`), log-sink changes (`log_sink.create|update|delete|test`), budget changes (`budget.update`), mail-server changes (`email.update`), and status overrides.

## States
- **Member** — Not found page
- **Loading** — spinner
- **Empty** — "No audit entries."
- **Loaded** — table of entries for the chosen filter, newest first, 50 at a time

## UI elements
- **Action** filter (header select): All actions, or one `AuditAction`
- **From** / **To** (header, native date inputs): local days, inclusive. Sent as `from` = local midnight of From and `to` = local midnight after To (ISO with offset); either may be empty. They narrow the table and both downloads
- **Download** (header, outlined button with `download` icon): opens a menu with **CSV** (`atlas-audit-<date>.csv`) and **JSON (NDJSON)** (`atlas-audit-<date>.ndjson`), links to `GET /api/admin/audit?format=csv|json` with the same Action, From and To. Each download is audited (`audit.export`)
- **Load more** (outlined, under the table): shown while the last page had a `next_before`; fetches the next 50 older entries (`?before=`) and appends them
- **Table** (`aria-label="Audit log"`): When (mono, local time) · Who (display name from `GET /admin/users`, the raw id if unknown, `System` when null) · Action (mono) · Target (`<type> <id>`) · Detail (JSON, mono; never a secret value)

## Why these affordances exist
- **Read-only** — the table is append-only by trigger; nothing on the page edits or deletes.

## Hooks used
- `useCurrentUser()`, `useAuditLog({action, from, to})` (infinite query keyed by all three, paged by `next_before`), `useAdminUsers()` (`hooks/useTeam.ts`)

## Permissions / guards
- Org admins only (`GET /api/admin/audit` is `org_admin`).

## Edge cases / quirks
- Changing the Action, From or To filter starts again from the newest page.
- `agent.prompt_update` is written only when a PATCH carries `prompt_md` (a colour or model change is not a prompt edit); a guard-rail toggle is a `guardrail.update` with `enabled`. Coverage: `routes/audit-actions.test.ts`.

## Connectivity
- **Pages**: [Admin → Users](40-admin-users.md), [Admin → License](39-admin-license.md).
- **Entities**: `audit_log` (`IAuditEntry`, `IAuditPage`) — see `data-model.md`.

## Coming soon on this page
- None.
