# Preferences (Settings)

> **Enterprise P0 (2026-10-27).** Settings splits into the signed-in user's
> **preferences** (`GET/PATCH /api/me/preferences`: display name, accent,
> notification channel, quiet hours, timezone, terminal idle) and **org
> settings** (`GET /api/settings` for everyone, `PATCH /api/settings` for org
> admins: org name, scheduling timezone). `PATCH
> /api/settings/profile`, `/constitution`, `/external-notification*` and
> `/notifications` are gone, and so is the Team config tab. Admin-only controls
> are hidden from members, never greyed out.
>
> **gaps (2026-10-28).** The **Environment** tab (`EnvironmentTab`,
> `EnvVarRow`, `useEnv`, `GET/PATCH /api/settings/env`, `services/env-file.ts`)
> and **Reset Workspace** (`ResetWorkspaceModal`, `POST /api/settings/reset`)
> are gone: deployment env lives in the container, and a reset is a database
> restore. `POST /api/server/restart` (only that tab ever wanted it) went with
> them. `?tab=environment` lands on Profile.
>
> **Settings becomes Preferences (2026-10-28).** The page (route still
> `/settings`) is titled **Preferences** and holds only personal tabs: Profile,
> Notifications, Jira. The org-level tabs moved under Admin (org admins
> only, hidden from members): Shared Secrets → `/admin/secrets`, Model Registry
> → `/admin/models` ([45-admin-org-settings](45-admin-org-settings.md));
> an old `?tab=secrets|models` link redirects there. Jira went to Admin → Jira
> then, and came back as a personal **Jira** tab in 2026-11 (`010_personal_jira`). Profile's **Git
> credentials** card went with the Credentials page, now **Admin → Service
> credentials** ([20-credentials](20-credentials.md)).

**Route:** `/settings` • **Component:** `packages/web/src/pages/Settings.tsx` • **Slug:** `settings`

## Purpose
4 personal tabs: Profile, Notifications, Connections, Jira. Tab is URL-controlled via `?tab=profile|notifications|connections|jira` (default `profile`; the old `?tab=help` redirects to [`/about`](48-about.md); an unknown key, including the removed `environment`, falls back to `profile`; `secrets|models` redirect to their Admin page; the old `/admin/jira` redirects to `?tab=jira`, and Jira sync-failure notifications link here). Subtitle: `{display_name} · org admin|member · {org_name}`. The legacy "Allowed Tools" tab was removed by B14 (`d3cc9bf`) — spawned CLIs now inherit Owner's user-level MCP config wholesale. Legacy `?tab=telegram` URLs redirect to `notifications` so old bookmarks still work.

## States
- **Loading**: page-level spinner while `useSettings().isLoading`
- **Populated**: tab bar + selected tab body

## Tab 1 — Profile (`ProfileTab`)
**Your profile** — "How you appear across Atlas."
- **Display Name** TextField — `onBlur` → `useUpdatePreferences.mutate({display_name})` → toast "Display name updated"; blank reverts, a rejected save toasts "Could not save" and reverts
- **Accent Color** picker — clickable swatches → `useUpdatePreferences.mutate({accent_color})` → toast "Accent color updated". The current user's cache (`['auth','me']`) is patched optimistically, so the Sidenav avatar and owner chips update at once.
- **Appearance** — light/dark toggle (browser-local)

## Tab 2 — Notifications (`NotificationsTab`)
Every control on this tab is the signed-in user's own preference (`GET/PATCH /api/me/preferences` via `usePreferences` / `useUpdatePreferences`).

**External Notification Channel** — Atlas sends outbound alerts (reminder fires, agent completions, quiet-hours-respecting notifications) via a provider-agnostic abstraction. This tab is the single UI for picking the provider and filling in its credentials. The dispatcher (`packages/api/src/services/external-notifications.ts`) reads the preference's `notify_provider` at send time and routes to the matching transport under `services/transports/`.

- **Provider** dropdown — currently supports **Telegram**, **Microsoft Teams**, **Slack** and **Email**. Switching commits via `useUpdatePreferences.mutate({ notify_provider })`. The server clears `notify_last_test_ok` + `notify_endpoint_label` so the connection pill flips back to Untested for the new transport.
- **Telegram provider fields** — **Bot Token** (masked, Reveal toggle) + **Chat ID**; both `onBlur` commit (`notify_token`, `notify_chat_id`; an untouched token field is never sent, so a stored token is never nulled). Token is encrypted at rest. The eye on an empty field with a stored value calls `POST /api/me/preferences/reveal-token` (30 s reveal); the webhook's calls `/reveal-webhook`. **While a value is revealed the field is `readOnly`** — the Owner must hide it or wait for the 30s auto-mask before editing. That guard must live in `slotProps.input`, never `InputProps`: MUI 7 discards `InputProps` outright when `slotProps` is also present (and it is, for the reveal adornment), so the read-only silently did nothing until 2026-09-21. Without it, one keystroke on a revealed token commits a mangled credential on blur (G-014). The Teams **Webhook URL** field is identical.
- **Teams and Slack provider field** — **Webhook URL** (masked, Reveal toggle, `aria-label` `Teams webhook URL` / `Slack webhook URL`) `onBlur` commits; encrypted at rest with the same helper. Slack takes an incoming-webhook URL (`https://hooks.slack.com/services/…`); Atlas POSTs `{ text }` as JSON (`transports/slack.ts`).
- **Email provider** — no token or webhook field and no reveal buttons. One read-only **Sent to** row shows the signed-in user's address (mono, from `useCurrentUser`) and the helper "Uses the mail server your admin set under Admin → Email. Send a test to confirm it works." Send Test is always enabled; with no mail server the 400 sentence "Email is not set up yet. Ask an admin to add the mail server under Admin → Email." shows in the toast. Email counts as connected only after a passed test (`notify_last_test_ok === 1`), because the org's SMTP state is not visible to the web client.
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

**Per-event notifications** — Switch per key in `EXTERNAL_NOTIFICATION_EVENT_KEYS`; commits → `useUpdatePreferences.mutate({ notify_event_toggles })` (an object, not a JSON string). Default ON (Terminal idle defaults OFF). Includes **Jira Sync Failed** (`jira.sync_failed`) and **Workflow Failed** (`workflow.failed`), added 2026-10-16. Added 2026-10-17: **Task Finished** (`workflow.finished`), **Agent Run Failed (no item)** (`agent.failed_no_item`, split from run-finished), **CI Failed** (`ci.failed`), **Reminders** (`reminder.fired`). Added 2026-11 (Wave 4b): **GitHub Issues sync failed** (`github.sync_failed`, after Jira Sync Failed). Wave 6a: **GitLab Issues sync failed** (`gitlab.sync_failed`, after it). Wave 10: **Linear sync failed** (`linear.sync_failed`, after it). Each switch gates both the outward send and web push for its events; see `17-notifications.md` § dispatch model for the event → key map.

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

## Tab 3 — Connections (`ConnectionsTab`, ADR 0057, `?tab=connections`)
One card per provider from `GET /api/me/connections` (`useConnections`), always all five:
- **Atlassian** — "Jira reads your issues and posts progress as you. Connecting replaces the API token in Settings → Jira." **GitHub** — "Lets Atlas browse the repos you can see, and lets your runner sign the gh CLI in as you." **Azure DevOps** — "Sign in with your work Microsoft account so Atlas can read Azure Boards work items as you." **Linear** — "Lets Atlas read your Linear issues as you." **Asana** — "Lets Atlas read your Asana tasks, including the ones assigned to you, and comment on and complete the ones it imports for you."
- Status line: "Connected as <account> · <site>", "Not connected", or (no org app) "Not available yet: an org admin sets up the OAuth app in Admin → OAuth apps."
- **Connect <Provider>** (Atlassian, GitHub, Azure DevOps, Linear, Asana) — a plain link (`href`) to `/api/me/connections/:provider/start`; shown only when the org app is configured and you're not connected. The provider sends you back here.
- **Jira site** select — only when the Atlassian grant reaches more than one site; picking one navigates to `…/atlassian/start?site=<cloud id>` (a reconnect for that site).
- **Disconnect** (outlined, error) → `DELETE /api/me/connections/:provider` (audited `connection.remove`; a finished Connect is `connection.add`). The row goes either way; for GitHub, Linear and Asana the server also revokes the grant there (best effort, `revoked` in the audit metadata). Toast: "<Provider> disconnected"; Azure DevOps (no revoke API) "Azure DevOps disconnected. To remove Atlas there too, open myapps.microsoft.com."; Atlassian (no revoke API) "Atlassian disconnected. To remove Atlas there too, open your Atlassian account → Connected apps."
- Return alerts from the callback's query: `?connected=<provider>` → success "<Provider> connected."; `?error=not_configured` → "An org admin has not set up that OAuth app yet (Admin → OAuth apps)."; `?error=oauth_failed` (or anything else) → "The connection did not complete. Try again, or ask an org admin to check the server log."

## Tab 4 — Jira (`JiraTab`, ADR 0016, `?tab=jira`)
An alert on top points to Connections: success "Jira uses your Atlassian connection (<account>) on <site>." when connected with OAuth, else info "Connect Atlassian with one click instead of pasting an API token."; both end with an **Open Connections** link (`/settings?tab=connections`). **Test connection** and **Sync now** count an Atlassian connection as connected (ADR 0057).
**Your own Jira connection** (2026-11, `010_personal_jira`; it was the org-wide Admin → Jira). Every source you add on a project syncs as you: its issues are read, and progress posted, with your account. Members and admins alike. Every field saves on blur (or on change for selects and switches) through `PUT /api/me/jira` and shows a toast.
- **Your Jira connection** (hidden while Atlassian is connected with OAuth: the connection replaces the token)
  - Site URL (https; http only on loopback), Email, and API token (a password field). Saving the token also saves the typed site and email in the same request; changing a saved site or email alone clears the stored token; filling in a blank one keeps it, so the three fields can be entered in any order. The token is write-only *over the config read*: once stored, the field is empty with the placeholder "Stored. Type to replace.", and the GET never returns it. An **eye button** in the field (`Show Jira API token` / `Hide Jira API token`) fetches it on demand from `POST /api/me/jira/reveal-token`, which writes a `secret_reveal` audit line; the field is read-only while revealed, and the button is disabled when no token is stored. There is deliberately no local unmask mode — every field on this form saves on blur, so clicking the eye commits what you typed first.
  - **Test connection** button → `POST /api/me/jira/test`. It toasts "Connected to Jira as <name>" or the error, and is disabled until a token is stored.
- **Import**
  - Header switch **Jira sync enabled**: the minute tick only syncs your sources while it is on. It is **on by default** for new people (migration 048), and saving your own query on a personal source (`PUT …/my-query`) switches it on, so a member's import never waits on a hidden switch.
  - **Poll every** N minutes (≥ 5; an invalid value reverts), and **Extra fields** (comma-separated Jira field names or ids).
  - A footer line shows "Last sync <time> · <message>" (danger colour when the last sync failed) or "Not synced yet".
  - **Sync now** button → `POST /api/me/jira/sync` (every source you own). It toasts the counts, invalidates every query, and is disabled until a token is stored **and the Import switch is on**. G-014: a manual sync writes comments to live Jira issues, so it honours the same switch the poller does — it used to run from a switched-off bridge, posting one comment and then falling silent because only `tick` checked `enabled`. The API returns 409 `conflict` for the same case; credentials are checked first, so a blank config still gives 400 `credentials_missing`.
- ~~**Sources**~~ — **moved to the project** (migration 010). A source is one JQL + workflow + repos combo and now lives on Project Detail's **Jira** tab (`ProjectJiraCard`, see [`03-project-detail`](03-project-detail.md)). The Import subtitle points there. Only your connection, poll interval, extra fields and **Sync now** live here. `PUT /api/me/jira` no longer accepts `sources` at all — the schema is `.strict()`, so a stale caller gets a 400.
- **Disconnect** (confirm dialog "Disconnect Jira?") → `DELETE /api/me/jira`: forgets your site, email and token and stops syncing your sources; imported Tasks, your sources, the poll interval and extra fields stay.

## Help & About
Moved out of Preferences to its own page, [`/about`](48-about.md), the last sidenav row.

## Why these affordances exist
- **Preferences vs org settings** — Notification channels, quiet hours and how you look are yours; org settings change the install for everyone, so only org admins change them.
- **`onBlur` save on Profile** — Per-field commit feels instantaneous and removes the "remember to click Save" tax common in settings pages.
- **Send Test Message (external notification)** — External notification silently fails (token revoked, chat-id changed); the test turns "is it working?" into a deterministic check.

## Modals / drawers
- None.

## Hooks used
- `useSettings` (org name in the subtitle), `useCurrentUser` (role + name)
- `usePreferences`, `useUpdatePreferences` (Profile name/accent, Notifications tab)
- `useJiraConfig`, `useUpdateJiraConfig`, `useTestJira`, `useSyncJira`, `useRevealJiraToken`, `useDisconnectJira`, `useConnections` (Jira tab)
- `useConnections`, `useDisconnect` (Connections tab, `hooks/useConnections.ts`)
- `useToast`

## API endpoints touched
- `GET /api/settings`; (the Profile tab no longer writes org settings: the workspace folder moved to each runner, P3)
- `GET /api/auth/me`
- `GET/PATCH /api/me/preferences`, `POST /api/me/preferences/{notify-test,reveal-token,reveal-webhook}`
- `GET/PUT/DELETE /api/me/jira`, `POST /api/me/jira/{test,sync,reveal-token}` (Jira tab)
- `GET /api/me/connections`, `DELETE /api/me/connections/:provider`, navigation to `GET /api/me/connections/:provider/start` (Connections tab)

## Permissions / guards
- Signed-in users only (`AuthGate`).

## Edge cases / quirks
- Quiet hours support cross-midnight ranges (e.g., 22:00 → 08:00).
- External-notification test result persists in preferences (`notify_last_test_ok`); reload preserves the connection pill state.
- Editing token or chat_id resets the pill to "Untested" on the server side.

## Connectivity
- **Pages**: [Notifications](17-notifications.md) — Notifications tab edits what that page consumes; [Admin org settings](45-admin-org-settings.md) — Shared secrets and Model registry moved there; [Project Detail](03-project-detail.md) — the Jira sources that sync with this tab's connection; [Credentials](20-credentials.md) — now Admin → Service credentials.
- **Entities**: `org_settings` (single row; read for the subtitle), `users` (preferences live on the user row).

## Coming soon on this page
- External-notification Chat-ID detect — see [coming-soon.md](../coming-soon.md).

## Password (Profile tab)
- **Password** section (local accounts only, `has_password`): Current password · New password (≥ 12) · Confirm → `POST /api/auth/password`; toast "Password changed"; other devices are signed out.
- **Forced change**: when `must_change_password` is set (an admin created the account with a password or reset it), `AuthGate` renders only a "Set a new password" card (same form + Sign out) until it is changed; the API refuses everything else meanwhile.
