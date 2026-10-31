# My runners / Admin → Runners

**Route:** `/runners` (My runners), `/admin/runners` (all runners, org admins) • **Component:** `packages/web/src/pages/Runners.tsx` (`scope="mine" | "all"`) • **Slug:** `42-runners`

## Purpose
A runner (`atlas-runner`) runs the Tasks you own on your machine with your own git, GitHub and AI-CLI logins. This page shows your runners and how to add one; admins see every runner by person.

## States
- **Loading** — spinner (an error replaces it with an alert)
- **No runner online** (mine) — info alert "No runner online. Start `atlas-runner run` on your machine."
- **Loaded** — table of runners (none listed when you have none; the Add runner card is always shown on My runners)
- **Member on `/admin/runners`** — Not found page

## UI elements
- **Add runner** card (mine): three commands, prefilled with this server's origin — `npm i -g --allow-scripts=node-pty,esbuild <origin>/runner/atlas-runner.tgz` (P5; npm 11 skips install scripts unless allowed, Node 22+), `atlas-runner configure --url <origin> --name laptop --workspace <folder>` then `atlas-runner run --name laptop` — and a note that configure prints a code to approve at `/runners/connect` and that agent steps run the real AI CLIs (`ATLAS_AI_ENABLED=false` only for a simulated dry run). `configure` also registers the `atlas` MCP server (the runner's local proxy) for the AI CLIs it finds (the repo bootstrap scripts no longer do).
- **Table** (`aria-label="Runners"`, rows `data-testid="runner-row-<name>"`): Person (admins only) · Runner (name + hostname) · Status chip (Online / Offline / Revoked) · OS · CLIs found (chips for claude, copilot, gh, git; `simulated` when the runner was started with `ATLAS_AI_ENABLED=false` (real AI is the default); amber "Your runner isn’t logged into GitHub" when `gh` is installed but logged out) · Current jobs (job types of sent/running `runner_jobs`, else "Idle") · Last seen (mono) · **Revoke** (hidden once revoked) → `DELETE /api/runners/:id`.

## Why these affordances exist
- **Polling every 10 s** — a runner's status changes on its own socket, not on anything done here.
- **Revoke, no delete** — the row keeps job history and audit attribution; revoking kills the token and the connection, and the `atlas-runner run` process exits with "This runner was revoked…"; started again on a revoked token it exits with "The server no longer accepts this runner's token…" instead of retrying. Re-running `configure` with the same name rotates the token and reactivates it.

## Hooks used
- `useCurrentUser()`, `useRunners(scope)`, `useRevokeRunner()` (`hooks/useRunners.ts`)

## Permissions / guards
- `GET /api/runners` is personal; `GET /api/admin/runners` org admins; `DELETE /api/runners/:id` the runner's owner or an org admin.

## Connectivity
- **Pages**: [Connect runner](43-runner-connect.md).
- **Entities**: `runners`, `runner_jobs` (`IRunner`, `IRunnerJob`) — see `data-model.md`.

## Coming soon on this page
- Nothing.
