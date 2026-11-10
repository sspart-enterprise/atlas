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
| **SSO group → team** | — (not built) | [`46-admin-teams`](pages/46-admin-teams.md) | None: team membership is set by hand on Admin → Teams | Map an OIDC group claim to a team at sign-in, as `oidc_admin_group` does for the org admin role | An IdP to test group claims against |

---

## Notes on simulated mode

`packages/api/src/services/agent-runner.ts:197` â€” when `ATLAS_AI_ENABLED !== 'true'`, agent-runner emits canned output instead of spawning the real CLI. The simulated `output_text` is prefixed with the literal marker `[SIMULATED â€” set ATLAS_AI_ENABLED=true to use real CLI]`. The UI surfaces this state in three places so it can never be mistaken for real output:

- A "Simulated" pill in the topbar when `ai_enabled === false` (visible across the whole app).
- A "Simulated" chip on the run-detail hero next to the status pill.
- A small "Simulated" chip next to each simulated row in the agent's Runs tab.

Detection lives at `packages/web/src/utils/isSimulatedRun.ts`: sniffs `output_text.startsWith('[SIMULATED')` for completed runs, falls back to the global `ai_enabled === false` flag for queued / in-progress runs without output yet. The flag is exposed at `GET /api/settings` (`ai_enabled: boolean`, sourced from `process.env.ATLAS_AI_ENABLED` at every read â€” never persisted).

This is intentional, not a stub; it's used so devs can play with the app without burning CLI credits. `.env.example` ships `ATLAS_AI_ENABLED=true` (real CLI); set it to `false` in the repo-root `.env` and restart the API for simulated mode. Back on `true`, new runs will spawn the real `claude` / `gh copilot` binary; old simulated runs keep their `[SIMULATED â€¦]` chip because the marker persists in their `output_text`.

---

## How to add a new entry here

1. Find or write the stub trigger in the UI.
2. Add a row to the table above with: feature name Â· file:line Â· page doc link Â· trigger description Â· intended behavior Â· what's blocking it.
3. Add a one-liner under the affected page doc's "Coming soon on this page" section that links back here.

