# Admin → Audit log

**Route:** `/admin/audit` • **Component:** `packages/web/src/pages/AdminAudit.tsx` • **Slug:** `41-admin-audit`

## Purpose
Org admins read the append-only audit trail: sign-ins, people and membership changes, SSO and licence changes, secret and credential writes and reveals, project create/delete, repo add/remove, agent create/delete/prompt edit, workflow create/update/delete and start/stop, run and terminal-session deletes, transcript downloads (`transcript.export`: a run's Download log or a Task's Export transcripts), guard-rail create/update/delete (global and project), audit exports (`audit.export`), log-sink changes (`log_sink.create|update|delete|test`), budget changes (`budget.update`), mail-server changes (`email.update`), and status overrides.

## States
- **Member** — Not found page
- **Loading** — spinner
- **Empty** — "No audit entries." with no filter set; with an action or date filter, `EmptyState` "No audit entries match" / "Change the filters or the date range." with **Clear filters** (clears action, From and To)
- **Loaded** — table of entries for the chosen filter, newest first, 50 at a time

## UI elements
- **Action** filter (header select): All actions, or one `AuditAction` (the `ACTIONS` list in `AdminAudit.tsx`; full catalogue in [data-model](../data-model.md), ending with `oauth_app.update`, `connection.add`, `connection.remove` from ADR 0057)
- **From** / **To** (header, native date inputs): local days, inclusive. Sent as `from` = local midnight of From and `to` = local midnight after To (ISO with offset); either may be empty. They narrow the table and both downloads
- **Download** (header, outlined button with `download` icon): opens a menu with **CSV** (`atlas-audit-<date>.csv`) and **JSON (NDJSON)** (`atlas-audit-<date>.ndjson`), links to `GET /api/admin/audit?format=csv|json` with the same Action, From and To. Each download is audited (`audit.export`)
- **Log streaming** (section between the header and the table, `AdminLogStreaming.tsx`): title, caption, **Add sink** (disabled at 10 sinks). Empty: "No sinks yet. Events are kept in the audit log either way." Table `aria-label="Log sinks"`: Name · Target (mono URL or `host:port`) · Status chip (`Delivering` / `Failing` / `Off` / `No events yet`; a failing row shows `last_error` under it) · Last delivered (relative) · Waiting (`pending`, plus a `· N dead` link that opens the dead-letter dialog) · actions **Send test event** (`send` icon; toast `Test event delivered` or `Test failed: <error>`), **Edit**, **Turn off / Turn on**, **Delete** (confirm modal). The add/edit dialog has Name, Kind (create only), Webhook URL and write-only Signing secret (never shown; edit leaves it out unless typed), or Syslog Host and Port (6514), a multiline CA certificate, and Start from (Now / A date and time → `backfill_from`). A refused save shows the API error in an Alert. The dead-letter dialog lists id, action, when, attempts and last error, 1,000 at a time: while more remain, `N of M shown` (M is the sink's `dead` count) and **Load more** fetch the next page (`?after=` the last id). **Retry all** / **Discard all** act on every dead letter, loaded or not. Polled every 10 s
- **Load more** (outlined, under the table): shown while the last page had a `next_before`; fetches the next 50 older entries (`?before=`) and appends them
- **Table** (`aria-label="Audit log"`): When (mono, local time) · Who (display name from `GET /admin/users`, the raw id if unknown, `System` when null) · Action (mono) · Target (`<type> <id>`) · Detail (JSON, mono; never a secret value)

## Why these affordances exist
- **Read-only** — the table is append-only by trigger; nothing on the page edits or deletes.

## Hooks used
- `useCurrentUser()`, `useAuditLog({action, from, to})` (infinite query keyed by all three, paged by `next_before`), `useAdminUsers()` (`hooks/useTeam.ts`), `useLogSinks()` (polled 10 s) and the sink mutations and dead-letter hooks (`hooks/useLogSinks.ts`; `useLogSinkDeadLetters` is an infinite query paged by audit id)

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
