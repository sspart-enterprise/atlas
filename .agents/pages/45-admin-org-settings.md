# Admin → Org settings, Shared secrets, Model registry, Jira

**Routes:** `/admin/org` (`packages/web/src/pages/AdminOrg.tsx`), `/admin/secrets`, `/admin/models`, `/admin/jira` (`packages/web/src/pages/AdminSettings.tsx`, `section` prop) • **Slug:** `admin-org-settings`

## Purpose
Spec §9 lists "Org settings" under `/admin/*`: `/admin/org` edits the org-wide values that used to be settable only in `/setup` (and over `PATCH /api/settings`).
Spec §9: the org-level tabs that used to live in Settings (Shared Secrets, Model Registry, Jira) are Admin pages. Each page is a `PageHeader` (icon `token` / `memory` / `sync`, title, one-line subtitle) above the same tab component Settings used to render. Sidenav → Admin (and the mobile More sheet, for org admins). The old `/settings?tab=secrets|models|jira` links redirect here, and Jira sync notifications link to `/admin/jira` (`notificationLinkUrl` in `@atlas/shared`).

## Permissions / guards
- Org admins only. A member gets the Not found page (hidden, never greyed out); the sidenav and More sheet never show the Admin group to members. Every `/admin/*` route sits under one `AdminOnly` layout route in `App.tsx`, which renders Not found for a member before the page mounts — so a member's browser never fires an admin-only request (it used to: `/admin/users` and `/admin/audit` asked for `GET /api/admin/users` and got a 403 in the console). The API already refused member writes (org-library writes are org admin, P2).

## `/admin/org` — Org settings (`AdminOrg`)
`PageHeader` (icon `enterprise`, "Org settings", "Organisation-wide values. Changes are audited.") above one form:
- **Organisation name** (required, ≤ 200; trimmed on save). Shown on the sign-in page and the Preferences header.
- **Scheduling timezone**: an Autocomplete over `Intl.supportedValuesOf('timeZone')`, plus the saved zone when V8's canonical list lacks it (`UTC`, `Asia/Kolkata`). Scheduled workflows fire on this clock; saving a new zone re-times every schedule's next run on the server.
- **Save** is disabled until a field differs from the saved value (and while the name is blank or a save is pending). Only the changed fields are sent (`PATCH /api/settings`); the reply replaces the `['settings']` cache, so the form is clean again and "Org settings saved." shows. A refusal (e.g. 400 `Unknown IANA time zone`) shows in an error alert and keeps the edit.
- Deliberately absent: licence (Admin → License), SSO and local login (Admin → SSO), `public_url` (nothing reads or writes it yet).
- The API audits a real change as `org.update` with `{ field: { from, to } }`; a no-op save writes nothing.

## `/admin/secrets` — Shared secrets (`SharedSecretsTab`)
Org-wide `${variable.KEY}` values project setup scripts reference (`GET/PUT /api/environment-secrets`, reveal via `GET /api/environment-secrets/:key/value`). Rows: UPPER_SNAKE_CASE key + masked value; **Add secret**, delete, **Save** (untouched rows keep their stored value). A failed save says "Could not save shared secrets" and keeps the edit.

## `/admin/models` — Model registry (`ModelRegistryTab`)
Three `CliCard` sections (Claude / Copilot / Ollama), rendered from `AGENT_CLIS`. Each model row: `model_name` + optional note + Remove button. Add row commits via `useCreateCliModel` (Enter key in either input triggers Add). Remove opens a confirmation dialog (`ConfirmRemoveModelDialog`); only the confirm button fires `useRemoveCliModel`. Cancel/X close without mutation.

**Removal is guarded (2026-09-12).** `DELETE /api/cli-models/:id` returns `409 MODEL_IN_USE` while any installed agent OR any `marketplace_agents` catalog entry still names the `(cli, model)` pair, and the dialog now surfaces that message in a toast instead of closing silently. `agents` has a composite FK with `ON DELETE RESTRICT`, so the installed case was always blocked - by Postgres, as an opaque error. `marketplace_agents` has no FK, so removing a model that only catalog entries referenced used to succeed and then made every one of those entries permanently uninstallable (the install hit the FK as a raw 500). The dialog copy previously promised the removal was dropdown-only; it now says what actually happens.

## `/admin/jira` — Jira (`JiraTab`, ADR 0016)
Configures the Jira bridge. Every field saves on blur (or on change for selects and switches) through `PUT /api/integrations/jira` and shows a toast.
- **Jira connection**
  - Site URL (https; http only on loopback), Email, and API token (a password field). Saving the token also saves the typed site and email in the same request; changing a saved site or email alone clears the stored token; filling in a blank one keeps it, so the three fields can be entered in any order. The token is write-only *over the config read*: once stored, the field is empty with the placeholder "Stored. Type to replace.", and the GET never returns it. An **eye button** in the field (`Show Jira API token` / `Hide Jira API token`) fetches it on demand from `POST /api/integrations/jira/reveal-token`, which is MCP-token gated and writes a `secret_reveal` audit line; the field is read-only while revealed, and the button is disabled when no token is stored. There is deliberately no local unmask mode — every field on this form saves on blur, so clicking the eye commits what you typed first.
  - **Test connection** button → `POST /api/integrations/jira/test`. It toasts "Connected to Jira as <name>" or the error, and is disabled until a token is stored.
- **Import**
  - Header switch **Jira sync enabled**: the minute tick only syncs while it is on.
  - **Poll every** N minutes (≥ 5; an invalid value reverts), and **Extra fields** (comma-separated Jira field names or ids).
  - A footer line shows "Last sync <time> · <message>" (danger colour when the last sync failed) or "Not synced yet".
  - **Sync now** button → `POST /api/integrations/jira/sync`. It toasts the counts, invalidates every query, and is disabled until a token is stored **and the Import switch is on**. G-014: a manual sync writes comments to live Jira issues, so it honours the same switch the poller does — it used to run from a switched-off bridge, posting one comment and then falling silent because only `tick` checked `enabled`. The API returns 409 `conflict` for the same case; credentials are checked first, so a blank config still gives 400 `credentials_missing`.
- ~~**Sources**~~ — **moved to the project** (migration 010). A source is one JQL + workflow + repos combo and now lives on Project Detail's **Jira** tab (`ProjectJiraCard`, see [`03-project-detail`](03-project-detail.md)). The Import subtitle points there. Only the connection, the poll interval, the extra fields and **Sync now** remain here, because there is one self-hosted site and one poller. `PUT /api/integrations/jira` no longer accepts `sources` at all — the schema is `.strict()`, so a stale caller gets a 400.

## Hooks used
- `useCurrentUser`
- `useSettings`, `useUpdateOrgSettings` (Org settings)
- `useEnvironmentSecrets`, `useSaveEnvironmentSecrets`
- `useCliModels`, `useCreateCliModel`, `useRemoveCliModel`
- `useJiraConfig`, `useUpdateJiraConfig`, `useTestJira`, `useSyncJira`

## API endpoints touched
- `GET/PATCH /api/settings` (Org settings)
- `GET/PUT /api/environment-secrets`, `GET /api/environment-secrets/:key/value`
- `GET/POST/DELETE /api/cli-models`
- `GET/PUT /api/integrations/jira`, `POST /api/integrations/jira/{test,sync,reveal-token}`

## Connectivity
- **Pages**: [Preferences](19-settings.md) (where these tabs used to be); [Agents](15-agents.md) — the Model registry feeds its dropdowns; [Project Detail](03-project-detail.md) — Jira sources and project secrets.

## Coming soon on this page
- None.
