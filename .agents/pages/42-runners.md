# My runners / Admin → Runners

**Route:** `/runners` (My runners), `/admin/runners` (all runners, org admins) • **Component:** `packages/web/src/pages/Runners.tsx` (`scope="mine" | "all"`) • **Slug:** `42-runners`

## Purpose
A runner (`atlas-runner`) runs the Tasks you own on your machine with your own git, GitHub / GitLab and AI-CLI logins. This page shows your runners and how to add one; org admins see every runner, each person's and the shared ones (no owner), and edit any runner's labels and Tasks at once. A member edits their own personal runner's labels on its Runner page (`PATCH /api/runners/:id`, labels only); only an org admin edits a shared runner or Tasks at once. Members never see shared runners here (the Queue's wait reason tells them a Task is waiting).

Subtitles: mine "Queued Tasks you own run on your runners first. With none free, they wait, or run on a shared runner if the project allows it."; all "Every runner connected to this install: each person’s, and shared runners with no owner."

## States
- **Loading** — spinner (an error replaces it with an alert)
- **No runners** (mine) — `EmptyState` "No runners yet" / "A runner does the work on your machine, with your own git, CLI logins and toolchains." with **Copy install commands** (copies the three commands and scrolls to them in the Add runner card)
- **No runners** (all) — `EmptyState` "No runners connected" / "People add their own runners from My runners. A shared runner keeps Tasks moving when their machines are off. The install guide (docs/guide/install.md, section 6) covers Docker and systemd." with **Add a shared runner** (scrolls to that card; the server serves no docs to link, F24)
- **No runner online** (mine, with runners) — info alert "No runner online. Start `atlas-runner run` on your machine."
- **Loaded** — table of runners (the Add runner card is always shown on My runners)
- **Member on `/admin/runners`** — Not found page

## UI elements
- **Add runner** card (mine): three commands (`RunnerInstallCommands`, shared with the Get started checklist), prefilled with this server's origin — `curl -fsSLo atlas-runner.tgz <origin>/runner/atlas-runner.tgz` then `npm i -g --allow-scripts=node-pty,esbuild ./atlas-runner.tgz` (P5; npm 12 refuses remote tarballs by default, npm 11+ skips install scripts unless allowed, Node 22+), then `atlas-runner configure --url <origin>`, which on a terminal asks for the name (default: short hostname), workspace (default `~/atlas-work`) and proxy port, checks git identity, `gh`/`glab` logins (offering `gh auth login`, or the user's Atlas GitHub connection after approval) and the AI CLIs (Claude Code's login via `claude auth status`), takes optional machine-only `KEY=VALUE` variables, reports after approval whether Jira (Atlassian) is connected (`GET /api/runner/connections`), and offers to start the runner (scripts pass `--name`/`--workspace` and get no questions) — and a note that configure asks for the rest and prints a code to approve as yourself at `/runners/connect`, that it offers to start the runner (later `atlas-runner run --name <name>`), and that agent steps run the real AI CLIs (`ATLAS_AI_ENABLED=false` only for a simulated dry run). `configure` also registers the `atlas` MCP server (the runner's local proxy) for the AI CLIs it finds (the repo bootstrap scripts no longer do).
- **Add a shared runner** card (all): install on an always-on machine (Docker or systemd, install guide section 6), open the link it prints and tick “Shared runner”; turn it on per project under Project → Members.
- **Table** (`aria-label="Runners"`, rows `data-testid="runner-row-<name>"`): Person (admins only; a `Shared` chip for a runner with no owner) · Runner (name, a link to its [Runner page](51-runner-detail.md) `/runners/<id>`, + hostname + one outlined chip per label) · Status chip (Online / Offline / Revoked) · OS · CLIs found (chips for claude, copilot, codex, gemini, opencode, gh, glab, git; `simulated` when the runner was started with `ATLAS_AI_ENABLED=false` (real AI is the default); amber "Your runner isn’t logged into GitHub" when `gh` is installed but logged out, and "Your runner isn’t logged into GitLab" for `glab` likewise; a row from a runner older than protocol 4 has no `glab` field and shows neither; one older than protocol 5 has no `gemini` field) · Current jobs (job types of sent/running `runner_jobs`, else "Idle") · Last seen (mono) · **Edit** (all only, hidden once revoked) · **Revoke** (hidden once revoked) → `DELETE /api/runners/:id`.
- **Edit runner <name>** dialog (mounted while open): **Labels** (comma-separated, parsed by `parseRunnerLabels`, checked against `RunnerLabelsSchema` as you type; the rule shows in red and **Save** disables when bad) and **Tasks at once** (number 1–32, `max_parallel_jobs`, "Queued Tasks this runner works on at the same time") · **Cancel** / **Save** → `PATCH /api/admin/runners/:id {labels, max_parallel_jobs}`; a refusal shows in the dialog.

## Why these affordances exist
- **Polling every 10 s** — a runner's status changes on its own socket, not on anything done here.
- **Revoke, no delete** — the row keeps job history and audit attribution; revoking kills the token and the connection, and the `atlas-runner run` process exits with "This runner was revoked…"; started again on a revoked token it exits with "The server no longer accepts this runner's token…" instead of retrying. Re-running `configure` with the same name rotates the token, reactivates it and disconnects the process still on the old token, but only while the runner is offline: approving it while it is online answers 409 ("…is connected right now. Stop it first, or configure this machine with another name.").

## Hooks used
- `useCurrentUser()`, `useRunners(scope)`, `useRevokeRunner()`, `useUpdateRunner()` (`hooks/useRunners.ts`)

## Permissions / guards
- `GET /api/runners` is personal; `GET /api/admin/runners` org admins; `PATCH /api/admin/runners/:id` org admins; `DELETE /api/runners/:id` the runner's owner or an org admin (a shared runner: org admins only).

## Connectivity
- **Pages**: [Connect runner](43-runner-connect.md), [Runner page](51-runner-detail.md).
- **Entities**: `runners`, `runner_jobs` (`IRunner`, `IRunnerJob`) — see `data-model.md`.

## Coming soon on this page
- Nothing.

## Default git identity (ADR 0066)

My runners only, under the table, once I have a runner: `GitIdentityCard` without a project — **Work as**, saved on change with `PUT /api/me/git-identities`. Projects can override it on their Setup tab.
