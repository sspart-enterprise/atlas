# Admin → Org settings, Shared secrets, Model registry

**Routes:** `/admin/org` (`packages/web/src/pages/AdminOrg.tsx`), `/admin/secrets`, `/admin/models` (`packages/web/src/pages/AdminSettings.tsx`, `section` prop) • **Slug:** `admin-org-settings`

## Purpose
lists "Org settings" under `/admin/*`: `/admin/org` edits the org-wide values that used to be settable only in `/setup` (and over `PATCH /api/settings`).
the org-level tabs that used to live in Settings (Shared Secrets, Model Registry) are Admin pages. Each page is a `PageHeader` (icon `token` / `memory`, title, one-line subtitle) above the same tab component Settings used to render. Sidenav → Admin opens the [Admin hub](47-admin-hub.md) (also in the mobile More sheet, for org admins); these are sections of it. The old `/settings?tab=secrets|models` links redirect here. **Jira left Admin (2026-11, `010_personal_jira`):** each user connects their own Jira in **Settings → Jira** ([19-settings](19-settings.md)); `/admin/jira` redirects there for everyone (outside the `AdminOnly` guard, so a member's old link works too).

## Permissions / guards
- Org admins only. A member gets the Not found page (hidden, never greyed out); the sidenav and More sheet never show the Admin entry to members. Every `/admin/*` route sits under one `AdminOnly` layout route in `App.tsx`, which renders Not found for a member before the page mounts — so a member's browser never fires an admin-only request (it used to: `/admin/users` and `/admin/audit` asked for `GET /api/admin/users` and got a 403 in the console). The API already refused member writes (org-library writes are org admin, P2).

## `/admin/org` — Org settings (`AdminOrg`)
`PageHeader` (icon `enterprise`, "Org settings", "Organisation-wide values. Changes are audited.") above one form:
- **Organisation name** (required, ≤ 200; trimmed on save). Shown on the sign-in page and the Preferences header.
- **Scheduling timezone**: an Autocomplete over `Intl.supportedValuesOf('timeZone')`, plus the saved zone when V8's canonical list lacks it (`UTC`, `Asia/Kolkata`). Scheduled workflows fire on this clock; saving a new zone re-times every schedule's next run on the server.
- **Save** is disabled until a field differs from the saved value (and while the name is blank or a save is pending). Only the changed fields are sent (`PATCH /api/settings`); the reply replaces the `['settings']` cache, so the form is clean again and "Org settings saved." shows. A refusal (e.g. 400 `Unknown IANA time zone`) shows in an error alert and keeps the edit.
- Deliberately absent: licence (Admin → License), SSO and local login (Admin → SSO), `public_url` (nothing reads or writes it yet).
- The API audits a real change as `org.update` with `{ field: { from, to } }`; a no-op save writes nothing.

## `/admin/secrets` — Shared secrets (`SharedSecretsTab`)
Org-wide `${variable.KEY}` values project setup scripts reference — only scripts an org admin saved (`project_repos.setup_by_org_admin`, migration 057) read them; a project admin's script sees project and repo secrets only (`GET/PUT /api/environment-secrets`, reveal via `GET /api/environment-secrets/:key/value`). Rows: UPPER_SNAKE_CASE key + masked value; **Add secret**, delete, **Save** (untouched rows keep their stored value). A failed save says "Could not save shared secrets" and keeps the edit.

## `/admin/models` — Model registry (`ModelRegistryTab`)
Six `CliCard` sections (Claude / Copilot / Ollama / OpenAI Codex CLI, seeded `gpt-5.3-codex` and `gpt-5.4` / Gemini CLI, seeded `gemini-2.5-pro` and `gemini-3.5-flash` / OpenCode, seeded `ollama/qwen2.5:7b`), rendered from `AGENT_CLIS`. Each model row: `model_name` + optional note + Remove button. Add row commits via `useCreateCliModel` (Enter key in either input triggers Add). Remove opens a confirmation dialog (`ConfirmRemoveModelDialog`); only the confirm button fires `useRemoveCliModel`. Cancel/X close without mutation.

**Removal is guarded (2026-09-12).** `DELETE /api/cli-models/:id` returns `409 MODEL_IN_USE` while any installed agent OR any `marketplace_agents` catalog entry still names the `(cli, model)` pair, and the dialog now surfaces that message in a toast instead of closing silently. `agents` has a composite FK with `ON DELETE RESTRICT`, so the installed case was always blocked - by Postgres, as an opaque error. `marketplace_agents` has no FK, so removing a model that only catalog entries referenced used to succeed and then made every one of those entries permanently uninstallable (the install hit the FK as a raw 500). The dialog copy previously promised the removal was dropdown-only; it now says what actually happens.

## Hooks used
- `useCurrentUser`
- `useSettings`, `useUpdateOrgSettings` (Org settings)
- `useEnvironmentSecrets`, `useSaveEnvironmentSecrets`
- `useCliModels`, `useCreateCliModel`, `useRemoveCliModel`

## API endpoints touched
- `GET/PATCH /api/settings` (Org settings)
- `GET/PUT /api/environment-secrets`, `GET /api/environment-secrets/:key/value`
- `GET/POST/DELETE /api/cli-models`

## Connectivity
- **Pages**: [Preferences](19-settings.md) (where these tabs used to be); [Agents](15-agents.md) — the Model registry feeds its dropdowns; [Project Detail](03-project-detail.md) — project secrets.

## Coming soon on this page
- None.
