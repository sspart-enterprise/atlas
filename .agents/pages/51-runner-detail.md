# Runner page

**Route:** `/runners/:id` • **Component:** `packages/web/src/pages/RunnerDetail.tsx` (lazy) • **Slug:** `51-runner-detail`

## Purpose
What one runner has on its machine (AI CLIs and their logins, toolchains, env-file key names), its labels, its clones and its last runs. The runner's owner and org admins open it (`ownRunner`); anyone else gets Not found. Wave 11 (ADR 0049).

## States
- **Loading** — spinner (an error other than 404 replaces it with an alert)
- **Not found** — a 404 (another member's runner, a shared runner for a member, an unknown id) renders the Not found page
- **Loaded** — header + the sections below
- **Checking…** — after **Re-check**, until the runner's `probed_at` changes (the page polls every 5 s meanwhile, else every 10 s). After 60 s with no answer it stops and shows a warning: "The runner did not answer within 60 seconds. Make sure it runs the latest atlas-runner, then press Re-check again."
- **Old runner** — `probed_at` is empty: Last checked reads "Not reported: start this runner once with the new version"; tools and env keys are empty

## UI elements
- **Breadcrumb**: `My runners › <name>` for the owner, `All runners › <name>` for an admin who does not own it.
- **Header**: `h1` (`PAGE_TITLE_SX`, `dns` glyph) with the runner name · status chip (Online / Offline / Revoked) · **Re-check** (outlined, hidden while offline) → `POST /api/runners/:id/probe` (a 409 shows an alert) · **Edit labels** (owner only, not revoked; admins edit on `/admin/runners`).
- **Git identities** (after AI CLIs, ADR 0066): a chip per identity (`<name> · bot` or `<name> · GitHub login`), or "None: jobs use this machine's own git and GitHub login.", with the `atlas-runner identity add` command. Read only: they are set up on the machine.
- **Machine**: OS `<os> · <arch>`, Hostname, Runner version, Workspace (mono), Tasks at once, Last seen, Last checked (`toLocaleString(probed_at)`).
- **AI CLIs** table: Claude Code, Codex, Copilot, Gemini, OpenCode, GitHub CLI, GitLab CLI · Version (or "Not found") · Login: "Logged in", "Not logged in. On this machine run `<command>`" (the login line comes from the response's `cli_commands`, the server's table, F3), "Login not checked" (`null`), "—" when the CLI is not installed.
- **Toolchains**: each of `RUNNER_PROBED_TOOLS`, then extras the runner reported, with the version line ("Found" when the tool printed none; present means an own key of `tools`, as dispatch checks) or "Not found". Footnote: "Add more with `ATLAS_RUNNER_TOOLS=terraform,kubectl` when you start the runner."
- **Environment file**: the path (mono) and one mono chip per key, "Values stay on this machine. Atlas only sees the names." Empty: "No variables yet. Add KEY=VALUE lines to `<path>` (chmod 600), then press Re-check."
- **Labels**: chips, or "No labels." The owner's inline editor (Labels field, the `RunnerLabelsSchema` rule as you type, **Save** / **Cancel**) → `PATCH /api/runners/:id {labels}`.
- **Checkouts**: Repo · Project (link) · Path (mono) · Status (`CloneStatusChip`; `failed` shows as Error) · Last fetch. Empty: "No checkouts on this runner yet."
- **Recent runs**: Task (link to `/tasks/<id>`, or `/sub-tasks/<id>` when the API's `item_type` is `sub_task`) or the workflow name · status chip · Started · **Open run** → `/workflows/<wf>/runs/<id>`. Empty: "No runs on this runner yet."

## Hooks used
- `useCurrentUser()`; `useRunner(id, recheckPending)`, `useUpdateOwnRunnerLabels(id)`, `useProbeRunner(id)` (`hooks/useRunnerDetail.ts`, calls in `api/runner-env.ts`: only this lazy page imports them, F20)

## Permissions / guards
- `GET /api/runners/:id` and `POST /api/runners/:id/probe`: owner or org admin (`ownRunner`). `PATCH /api/runners/:id`: the owner of a personal runner only (`ownRunnerOnly`).

## Connectivity
- **Pages**: [My runners](42-runners.md) (the name links here), [Project](03-project-detail.md) (checkouts), [Workflow run](35-workflow-run.md).
- **Tests**: test phase (pending).

## Coming soon on this page
- Nothing.
