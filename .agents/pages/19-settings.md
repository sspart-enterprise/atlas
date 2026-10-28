# Settings

> **Enterprise P0 (2026-10-27).** Settings splits into the signed-in user's
> **preferences** (`GET/PATCH /api/me/preferences`: display name, accent,
> notification channel, quiet hours, timezone, terminal idle) and **org
> settings** (`GET /api/settings` for everyone, `PATCH /api/settings` for org
> admins: org name, scheduling timezone). `PATCH
> /api/settings/profile`, `/constitution`, `/external-notification*` and
> `/notifications` are gone, and so is the Team config tab. Admin-only controls
> are hidden from members, never greyed out.
>
> **Spec §9 gaps (2026-10-28).** The **Environment** tab (`EnvironmentTab`,
> `EnvVarRow`, `useEnv`, `GET/PATCH /api/settings/env`, `services/env-file.ts`)
> and **Reset Workspace** (`ResetWorkspaceModal`, `POST /api/settings/reset`)
> are gone: deployment env lives in the container, and a reset is a database
> restore. `POST /api/server/restart` (only that tab ever wanted it) went with
> them. `?tab=environment` lands on Profile.

**Route:** `/settings` • **Component:** `packages/web/src/pages/Settings.tsx` • **Slug:** `settings`

## Purpose
6-tab configuration. Tab is URL-controlled via `?tab=profile|secrets|models|notifications|jira|help` (default `profile`; an unknown key, including the removed `environment`, falls back to `profile`). Subtitle: `{display_name} · org admin|member · {org_name}`. The legacy "Allowed Tools" tab was removed by B14 (`d3cc9bf`) — spawned CLIs now inherit Owner's user-level MCP config wholesale. Legacy `?tab=telegram` URLs redirect to `notifications` so old bookmarks still work.

## States
- **Loading**: page-level spinner while `useSettings().isLoading`
- **Populated**: tab bar + selected tab body

## Tab 1 — Profile (`ProfileTab`)
**Your profile** — "How you appear across Atlas."
- **Display Name** TextField — `onBlur` → `useUpdatePreferences.mutate({display_name})` → toast "Display name updated"; blank reverts, a rejected save toasts "Could not save" and reverts
- **Accent Color** picker — clickable swatches → `useUpdatePreferences.mutate({accent_color})` → toast "Accent color updated". The current user's cache (`['auth','me']`) is patched optimistically, so the Sidenav avatar and owner chips update at once.
- **Appearance** — light/dark toggle (browser-local)

**Git credentials**
- **Manage Credentials →** link → `/settings/credentials`
- Status box: count + first 3 hosts (or "No credentials yet")

## Tab 3 — Model Registry (`ModelRegistryTab`)
Three `CliCard` sections (Claude / Copilot / Ollama), rendered from `AGENT_CLIS`. Each model row: `model_name` + optional note + Remove button. Add row commits via `useCreateCliModel` (Enter key in either input triggers Add). Remove opens a confirmation dialog (`ConfirmRemoveModelDialog`); only the confirm button fires `useRemoveCliModel`. Cancel/X close without mutation.

**Removal is guarded (2026-09-12).** `DELETE /api/cli-models/:id` returns `409 MODEL_IN_USE` while any installed agent OR any `marketplace_agents` catalog entry still names the `(cli, model)` pair, and the dialog now surfaces that message in a toast instead of closing silently. `agents` has a composite FK with `ON DELETE RESTRICT`, so the installed case was always blocked - by Postgres, as an opaque error. `marketplace_agents` has no FK, so removing a model that only catalog entries referenced used to succeed and then made every one of those entries permanently uninstallable (the install hit the FK as a raw 500). The dialog copy previously promised the removal was dropdown-only; it now says what actually happens.

## Tab 4 — Notifications (`NotificationsTab`)
Every control on this tab is the signed-in user's own preference (`GET/PATCH /api/me/preferences` via `usePreferences` / `useUpdatePreferences`).

**External Notification Channel** — Atlas sends outbound alerts (reminder fires, agent completions, quiet-hours-respecting notifications) via a provider-agnostic abstraction. This tab is the single UI for picking the provider and filling in its credentials. The dispatcher (`packages/api/src/services/external-notifications.ts`) reads the preference's `notify_provider` at send time and routes to the matching transport under `services/transports/`.

- **Provider** dropdown — currently supports **Telegram** and **Microsoft Teams**. Switching commits via `useUpdatePreferences.mutate({ notify_provider })`. The server clears `notify_last_test_ok` + `notify_endpoint_label` so the connection pill flips back to Untested for the new transport.
- **Telegram provider fields** — **Bot Token** (masked, Reveal toggle) + **Chat ID**; both `onBlur` commit (`notify_token`, `notify_chat_id`; an untouched token field is never sent, so a stored token is never nulled). Token is encrypted at rest. The eye on an empty field with a stored value calls `POST /api/me/preferences/reveal-token` (30 s reveal); the webhook's calls `/reveal-webhook`. **While a value is revealed the field is `readOnly`** — the Owner must hide it or wait for the 30s auto-mask before editing. That guard must live in `slotProps.input`, never `InputProps`: MUI 7 discards `InputProps` outright when `slotProps` is also present (and it is, for the reveal adornment), so the read-only silently did nothing until 2026-09-21. Without it, one keystroke on a revealed token commits a mangled credential on blur (G-014). The Teams **Webhook URL** field is identical.
- **Teams provider field** — **Webhook URL** (masked, Reveal toggle) `onBlur` commits; encrypted at rest with the same helper.
- Connection status pill: ok (green) / bad (red) / unknown (gray)
- **Send Test Message** → `POST /api/me/preferences/notify-test` → invalidates `['preferences']` + toast

**Microsoft Teams (Power Automate) flow setup**
Atlas's Teams transport POSTs a v1.4 Adaptive Card JSON object as the entire HTTP body — `packages/api/src/services/transports/teams.ts#buildAdaptiveCard`. The user's Power Automate flow has to deserialize that body and feed it to the `PostCardToConversation` action. Minimal working recipe:

1. **Trigger:** *When an HTTP request is received* — leave the request body schema blank (Power Automate accepts any JSON).
2. **Action 1:** *Initialize variable* — Name `Body`, Type `String`, Value `@{string(triggerBody())}`. (Stringify the WHOLE incoming object, not a sub-field — older guides that map `triggerBody()?['text']` break under the Adaptive Card payload.)
3. **Action 2:** *Post card in a chat or channel* (`PostCardToConversation`) — Post as: Flow bot, Post in: Group chat (or Channel), Recipient: the chat/channel ID, **Adaptive Card**: `@{variables('Body')}`.
4. Save the flow's HTTP POST URL into Settings → External Notification → Webhook URL and hit **Send Test Message**.

The card Atlas sends looks like this — paste into [adaptivecards.io/designer](https://adaptivecards.io/designer/) to preview/tweak:
```json
{
  "type": "AdaptiveCard",
  "$schema": "http://adaptivecards.io/schemas/adaptive-card.json",
  "version": "1.4",
  "body": [{ "type": "TextBlock", "text": "...", "wrap": true }]
}
```
`wrap: true` is required so multi-line agent messages render with line breaks preserved. If the flow run fails with `AdaptiveSerializationException: Property 'type' must be 'AdaptiveCard'`, the Body variable is mapped to a sub-field instead of `string(triggerBody())` — fix step 2 of the recipe.

**Per-event notifications** — Switch per key in `EXTERNAL_NOTIFICATION_EVENT_KEYS`; commits → `useUpdatePreferences.mutate({ notify_event_toggles })` (an object, not a JSON string). Default ON (Terminal idle defaults OFF). Includes **Jira Sync Failed** (`jira.sync_failed`) and **Workflow Failed** (`workflow.failed`), added 2026-10-16. Added 2026-10-17: **Task Finished** (`workflow.finished`), **Agent Run Failed (no item)** (`agent.failed_no_item`, split from run-finished), **CI Failed** (`ci.failed`), **Reminders** (`reminder.fired`). Each switch gates both the outward send and web push for its events; see `17-notifications.md` § dispatch model for the event → key map.

**Quiet hours**
- **Time Zone** row: your zone (`preferences.timezone`, auto-saved from the browser the first time). "(this device's zone)" when it matches the browser; otherwise "(this device is in <zone>)" + **Use <zone>** → `PATCH /api/me/preferences { timezone }` → toast "Time zone set to <zone>". Quiet hours, reminder schedules and every time on the Reminders page use it. (It used to read "(detected from system)" even when the saved zone was a different one.)
- Section copy: Telegram/Teams messages are **held** during the window and sent when it ends, marked with the time they were raised; in-app and push still arrive right away; same From and To = off.
- Enable row helper: off → "deliver at any hour"; on with From == To → "From and To are the same, so there is no quiet window."; otherwise "held between the times below".
- Section copy: Telegram/Teams messages are **held** during the window and sent when it ends, marked with the time they were raised; in-app and push still arrive right away; same From and To = off.
- Enable row helper: off → "deliver at any hour"; on with From == To → "From and To are the same, so there is no quiet window."; otherwise "held between the times below".
- **From** / **To** time inputs (HH:MM, monospace, max 120px)
- **Time Zone** read-only (`preferences.timezone ?? detectedTimezone`)
- **Enable** switch → `{ quiet_hours_enabled: boolean }`
- On first load, if timezone unset, the page auto-saves the detected timezone. The API rejects a zone `Intl.DateTimeFormat` doesn't know (400), and a bad stored zone falls back to server time rather than breaking sends. The API rejects a zone `Intl.DateTimeFormat` doesn't know (400), and a bad stored zone falls back to server time rather than breaking sends.

## Tab 5 — Jira (`JiraTab`, ADR 0016)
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

## Tab 6 — Help & About (`HelpAboutTab`)
**About Atlas** — app version + repository link. **Report a bug** — one **Open GitHub Issues** button to `https://github.com/sspartorg/atlas/issues` (new tab). The `ATLAS_FEEDBACK_URL` override went with the Environment tab (no fetch, nothing to configure).

## Why these affordances exist
- **Preferences vs org settings** — Notification channels, quiet hours and how you look are yours; org settings change the install for everyone, so only org admins change them.
- **`onBlur` save on Profile** — Per-field commit feels instantaneous and removes the "remember to click Save" tax common in settings pages.
- **Model Registry editable** — Models change faster than the app releases; pre-validating here means agent pickers never offer an unsupported value.
- **Send Test Message (external notification)** — External notification silently fails (token revoked, chat-id changed); the test turns "is it working?" into a deterministic check.

## Modals / drawers
- `ConfirmRemoveModelDialog` — Model Registry remove-button companion; busy state disables Cancel/X while `useRemoveCliModel` is pending.

## Hooks used
- `useSettings`, `useUpdateOrgSettings` (org settings), `useCurrentUser` (role + name)
- `usePreferences`, `useUpdatePreferences` (Profile name/accent, Notifications tab)
- `useCliModels`, `useCreateCliModel`, `useRemoveCliModel`
- `useCredentials` (Profile tab)
- `useProjects` (for the workspace-change warning and the Jira source labels)
- `useJiraConfig`, `useUpdateJiraConfig`, `useTestJira`, `useSyncJira`, `useAllRepos`, `useWorkflows` (Jira tab)
- `useToast`

## API endpoints touched
- `GET /api/settings`; (the Profile tab no longer writes org settings: the workspace folder moved to each runner, P3)
- `GET /api/auth/me`
- `GET/PATCH /api/me/preferences`, `POST /api/me/preferences/{notify-test,reveal-token,reveal-webhook}`
- `GET/POST/DELETE /api/cli-models`
- `GET/PUT /api/integrations/jira`, `POST /api/integrations/jira/test`, `POST /api/integrations/jira/sync`, `GET /api/repos`, `GET /api/workflows`

## Permissions / guards
- Signed-in users only (`AuthGate`).

## Edge cases / quirks
- Quiet hours support cross-midnight ranges (e.g., 22:00 → 08:00).
- External-notification test result persists in preferences (`notify_last_test_ok`); reload preserves the connection pill state.
- Editing token or chat_id resets the pill to "Untested" on the server side.

## Connectivity
- **Pages**: [Credentials](20-credentials.md) — Profile tab links here; [Notifications](17-notifications.md) — Notifications tab edits what that page consumes; [Agents](15-agents.md) — Model Registry feeds its dropdowns.
- **Entities**: `org_settings` (single row), `user_preferences` (per user), `users`, `cli_model`.

## Coming soon on this page
- External-notification Chat-ID detect — see [coming-soon.md](../coming-soon.md).
