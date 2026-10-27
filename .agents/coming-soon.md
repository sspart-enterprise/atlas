# Coming Soon / Stubbed Features

Single source of truth for everything that currently lies about being functional. Every stub has: where it lives, what it claims to do, what's missing, and which page doc covers it.

When a stub is shipped (or removed), delete its row here AND update the page doc's "Coming soon on this page" section.

---

## UI elements that toast / disable instead of working

| Feature | Location (file:line) | Page doc | Trigger UI | What it should do | Blocking on |
|---|---|---|---|---|---|
| **SSH key credential** | `CredentialModal.tsx:415-432` | [`20-credentials`](pages/20-credentials.md) | Kind picker radio (disabled) | Add an SSH key as a credential kind | Backend support for ssh kind |
| **Prompt formatting toolbar** | `PromptTab.tsx:157-183` | [`16-agent-detail`](pages/16-agent-detail.md) | Toolbar icons not wired | Markdown formatting actions in the prompt editor | Editor library decision |
| **Search → "Create from search"** | `Search.tsx:138-140` (`createType`) | [`14-search`](pages/14-search.md) | Empty state's **Create a Task / Sub-task** button → toast "Create from search is not wired up yet." | One-click create with prefilled fields | New item creation from search |
| **Atlas MCP from interactive terminals / Copilot runs** | `packages/api/src/services/agent-runner.ts` (`claudeIsolationArgs`), `services/cli-session-host.ts` | [`23-terminal`](pages/23-terminal.md) | Atlas MCP tool calls answer 401 | Session-scoped token for terminals; runner-local MCP proxy for every dialect | Atlas Enterprise P3 (runner proxy) / P4 (terminal tokens) |
| **License step in /setup (P1)** | `pages/Setup.tsx` (step 3, "License") | [`37-setup`](pages/37-setup.md) | Step shows "Licensing is coming in the next release. Continue to finish setup." with only **Continue** | Enter / validate a license key during first-run setup | Atlas Enterprise P1 (licensing) |
| **Audit log beyond sign-in/setup/SSO** | `packages/api/src/services/audit.ts`, `AuditAction` in `@atlas/shared` | — | Not written yet for secret create/update/delete/reveal, service credentials, project deletion, workflow start/stop/override (spec §3.4) | `writeAudit` at each of those sites | Out of the P0 brief (which named login, logout, setup, SSO); scheduled with P2 admin pages |
| **e2e specs still driving removed settings routes** | `e2e/flows/settings-*.spec.ts`, `push-delivery`, `zz-settings-reset`, `credentials-crud`, `a11y/settings-keyboard`, `pages/notifications-full`, `pages/reminders-full`, `live/quiet-hours-live`, `guide/capture-guide-screenshots` | — | Fail at runtime (they typecheck) | Rewrite against `/api/me/preferences` and the P0 settings split | Not part of `pnpm gate`; follow-up to Atlas Enterprise P0 |

---

## Notes on simulated mode

`packages/api/src/services/agent-runner.ts:197` â€” when `ATLAS_AI_ENABLED !== 'true'`, agent-runner emits canned output instead of spawning the real CLI. The simulated `output_text` is prefixed with the literal marker `[SIMULATED â€” set ATLAS_AI_ENABLED=true to use real CLI]`. The UI surfaces this state in three places so it can never be mistaken for real output:

- A "Simulated" pill in the topbar when `ai_enabled === false` (visible across the whole app).
- A "Simulated" chip on the run-detail hero next to the status pill.
- A small "Simulated" chip next to each simulated row in the agent's Runs tab.

Detection lives at `packages/web/src/utils/isSimulatedRun.ts`: sniffs `output_text.startsWith('[SIMULATED')` for completed runs, falls back to the global `ai_enabled === false` flag for queued / in-progress runs without output yet. The flag is exposed at `GET /api/settings` (`ai_enabled: boolean`, sourced from `process.env.ATLAS_AI_ENABLED` at every read â€” never persisted).

This is intentional, not a stub; it's used so devs can play with the app without burning CLI credits. To use the real CLI: set `ATLAS_AI_ENABLED=true` in `packages/api/.env` and restart the API. New runs will spawn the real `claude` / `gh copilot` binary; old simulated runs keep their `[SIMULATED â€¦]` chip because the marker persists in their `output_text`.

---

## How to add a new entry here

1. Find or write the stub trigger in the UI.
2. Add a row to the table above with: feature name Â· file:line Â· page doc link Â· trigger description Â· intended behavior Â· what's blocking it.
3. Add a one-liner under the affected page doc's "Coming soon on this page" section that links back here.

---

## Sweep — 2026-09-20 (campaign task-21)

Four rows were **deleted, not re-dated**: *Verify credential*, *Check expiries (bulk)*, *Bulk edit / assign on Project Detail* and the external-notification *Chat-ID detect* button. None of those controls exists in the source any more — they were **removed**, not deferred, and their `Location` columns pointed at code that had moved on. `CredentialRowMenu.tsx:14-23` now has exactly Edit and Delete; `Credentials.tsx:182-194` has only Add credential.

This is the sweep `conventions.md` prescribes when a UI file is deleted, and it had not been run — the same drift the B14 autonomous-tab rip-out produced. A stale row here is worse than a missing one: the triage rule tells a tester *"a stub is not a bug"*, so a row for a deleted control teaches them to ignore a real absence.

**6 rows remain.** Anything citing this file's count should use that number, not the "eleven" several docs still repeat.
