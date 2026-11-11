# Coming Soon / Stubbed Features

Single source of truth for everything that currently lies about being functional. Every stub has: where it lives, what it claims to do, what's missing, and which page doc covers it.

When a stub is shipped (or removed), delete its row here AND update the page doc's "Coming soon on this page" section.

---

## UI elements that toast / disable instead of working

None today. Add a row here (Feature, Location, Page doc, Trigger UI, What it should do, Blocking on) for any control that toasts or sits disabled on purpose.

---

## Notes on simulated mode

`packages/api/src/services/agent-runner.ts:1934` â€” when `ATLAS_AI_ENABLED !== 'true'`, agent-runner emits canned output instead of spawning the real CLI. The simulated `output_text` is prefixed with the literal marker `[SIMULATED â€” set ATLAS_AI_ENABLED=true to use real CLI]`. The UI surfaces this state in three places so it can never be mistaken for real output:

- A "Simulated" pill in the topbar when `ai_enabled === false` (visible across the whole app). In trial mode (`ATLAS_TRIAL=true`, `GET /api/settings` `trial: true`) the same pill reads **Trial** (`aria-label="Trial mode"`, tooltip: a trial stack, simulated output, nothing pushed, listens on this machine only; points to docs/guide/install.md). The two run-level chips below stay "Simulated".
- A "Simulated" chip on the run-detail hero next to the status pill.
- A small "Simulated" chip next to each simulated row in the agent's Runs tab.

Detection lives at `packages/web/src/utils/isSimulatedRun.ts`: sniffs `output_text.startsWith('[SIMULATED')` for completed runs, falls back to the global `ai_enabled === false` flag for queued / in-progress runs without output yet. The flag is exposed at `GET /api/settings` (`ai_enabled: boolean`, sourced from `process.env.ATLAS_AI_ENABLED` at every read â€” never persisted).

This is intentional, not a stub; it's used so devs can play with the app without burning CLI credits. `.env.example` ships `ATLAS_AI_ENABLED=true` (real CLI); set it to `false` in the repo-root `.env` and restart the API for simulated mode. Back on `true`, new runs will spawn the real `claude` / `copilot` / `codex` binary; old simulated runs keep their `[SIMULATED â€¦]` chip because the marker persists in their `output_text`.

---

## How to add a new entry here

1. Find or write the stub trigger in the UI.
2. Add a row to the table above with: feature name Â· file:line Â· page doc link Â· trigger description Â· intended behavior Â· what's blocking it.
3. Add a one-liner under the affected page doc's "Coming soon on this page" section that links back here.

