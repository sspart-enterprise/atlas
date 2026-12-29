# AGENTS.md — Atlas

Rules of engagement for any AI coding agent operating in this repo (Claude, Codex, Cursor, Aider, Gemini, etc.). **Read this file first.**

**Product:** Atlas
**Architecture:** pnpm monorepo · `@atlas/web` · `@atlas/api` · `@atlas/shared`

---

## 🔴 HARD RULES — Never Violate

### 1. `packages/shared` is PROTECTED
- **Never edit any file in `packages/shared/` without explicit owner instruction and a stated reason.**
- If you think shared needs to change, stop and ask first.
- `@atlas/shared` is the single source of truth for types, constants, status machine, and Zod schemas.
- Both `@atlas/api` and `@atlas/web` import from it — a breaking change here breaks everything.

### 2. Status transition logic lives ONLY in `packages/shared/src/status-machine/`
- Never duplicate status logic in routes, components, or hooks.
- Import `getValidNextStatuses` and `isValidTransition` from `@atlas/shared` wherever you need them.

### 3. DB access is ONLY from `packages/api`
- `packages/web` never imports from `packages/api`, never accesses the DB directly.
- Web talks to the API via typed fetch at `packages/web/src/api/api.ts`.

### 4. API responses must match `@atlas/shared` types exactly
- Never add fields not in the interface.
- Never return snake_case in some routes and camelCase in others — use snake_case throughout (matching Postgres column names).

### 5. TypeScript strict mode everywhere
- No `any` without a comment explaining WHY it's unavoidable.
- No non-null assertions (`!`) without a comment.
- `exactOptionalPropertyTypes` is enabled — don't use `undefined` where a property is required.

### 6. Never commit or push audit/forensic artifacts
- The remote `github.com/sspart-enterprise/atlas` is public. It must never contain audit logs, forensic findings dumps, screenshots, `.har`/`.ndjson` traces, or per-run `.atlas/` files.
- Patterns that stay LOCAL ONLY: `e2e-logs/**` (except `README.md` and the empty `findings-template.md` scaffold), `docs/visual-audit/**`, `.atlas/**`, `playwright-forensic-report/**`, `test-results/**`, `verification-*.png`, loose `findings-*.md` outside the template, and any `*-screenshots/` directory.
- `.gitignore` already covers the common cases (`e2e-logs/*`, `docs/visual-audit/`, `.atlas/`, `verification-*.png`, `playwright-forensic-report/`, `test-results/`). Before `git add`, still eyeball staged + untracked entries — anything matching the patterns above must NOT be added even if it slipped past gitignore.
- If a finding genuinely needs to be persisted, write it as a tracked artifact (ADR under `docs/adr/`, a `.agents/` doc, or a PR description) with prose + `file:line` evidence. The fix goes in code; the rationale goes in a commit message or ADR; the raw evidence stays local.
- Do NOT preemptively add new filename-pattern ignores (e.g. `findings-*.md`) — every cleanup session uses different names, so speculative patterns rot quickly. Surface a new class of file to the Owner first.

---

## Package Responsibilities

```
packages/shared/    → Types, constants, status machine, Zod schemas. Zero runtime deps except zod.
packages/api/       → Express server, Postgres DB, all business logic, REST routes, SSE.
packages/web/       → React UI, `@sspart/ui` components, React Router, TanStack Query.
packages/mcp/       → MCP server (the tools AI CLIs call). See packages/mcp/AGENTS.md.
packages/runner/    → `atlas-runner` (Atlas): runs jobs on a user's machine over one WebSocket. Imports @atlas/shared (protocol) and @atlas/mcp only.
```

### Import rules
- `@atlas/api` imports from `@atlas/shared` ✅
- `@atlas/web` imports from `@atlas/shared` ✅
- `@atlas/web` does NOT import from `@atlas/api` ❌
- `@atlas/shared` has NO imports from api or web ❌

Per-package coding patterns live in `packages/web/AGENTS.md`, `packages/api/AGENTS.md`, `packages/shared/AGENTS.md`, `packages/mcp/AGENTS.md`, `packages/runner/AGENTS.md`.

---

## File Organization Rules

### API (`packages/api/src/`)
- `routes/` — One file per resource (`agents.ts`, `projects.ts`, etc.). No inline business logic in routes.
- `services/` — Business logic, CLI spawning, external-notification transport. Called from routes, not the other way.
- `db/` — DB singleton, migrations (`001_baseline.sql`, then numbered `.sql` files), seed data.
- Route files register on the `App` from `packages/api/src/http/app.ts`. Validate inputs with Zod schemas from `@atlas/shared`.

### Web (`packages/web/src/`)
- `theme/` — Atlas's brand colour, status and label colours, passed to `SspartThemeProvider`. Everything else comes from `@sspart/ui`.
- `components/` — Shared UI components, built from `@sspart/ui` parts, not raw HTML+CSS.
- `pages/` — One folder per route. Route-level components only.
- `hooks/` — Custom hooks (`useAgents`, `useSSE`, etc.). Data fetching lives here, not in components.
- `api/api.ts` — Typed fetch wrapper. All API calls go through this file.

---

## Coding Conventions

- **Component naming:** PascalCase (`AgentCard.tsx`)
- **Hook naming:** camelCase with `use` prefix (`useAgents.ts`)
- **Constant naming:** SCREAMING_SNAKE (`AGENT_CATEGORIES`)
- **Type naming:** PascalCase with `I` prefix for interfaces (`IAgent`)
- **File naming:** kebab-case for utilities, PascalCase for components
- **No default exports** — use named exports everywhere
- **No comments explaining what the code does** — only WHY (hidden constraints, workarounds, non-obvious invariants)

---

## UI Rules (Web only)
- Components come from `@sspart/ui`; from MUI, only `Box` and types (ESLint enforces it, ADR 0063)
- Use the `sx` prop over CSS modules or styled-components
- Use `theme.palette.*` and `theme.spacing()` — never hardcode `#hex` or `px` values
- Colours come from `COLOR` in `packages/web/src/theme/colors.ts`; other Atlas values from `theme/tokens.ts`
- No Tailwind, no raw CSS files, no inline `style` attributes (except for dynamic `fontVariationSettings`)

For full UI/data-fetching/status-display patterns, see `packages/web/AGENTS.md`.

---

## Atlas Domain Rules

### Org, users and runners
- Atlas is one server per organisation (Docker image from the root `Dockerfile`, on-prem kit `deploy/docker-compose.yml`, install guide `docs/guide/install.md`). The server never browses its own disk for a user, never keeps a git checkout fresh on a timer, and never exports secrets: there is no server folder picker (`/api/fs`), no auto-fetch, no secrets bundle. Folders, clones and CLIs belong to runners. One exception (ADR 0056): the **config repo** (Admin → Config repo) pushes the server's configuration to a git repo an org admin picks, on a timer, with secrets as their sealed ciphertext; it keeps no checkout between runs
- Users sign in: a break-glass email + password account, or single sign-on (OIDC or SAML 2.0, one at a time). An IdP's SCIM 2.0 client may create, update and deactivate people (ADR 0044). A fresh install runs `/setup` (setup token → first org admin) before anything else; `/login` is the only other public page
- Sessions exist: the `atlas_session` cookie gates every `/api` route; the web client sends a 401 to `/login`
- Org roles are `admin | member`. Admin-only controls (the sidenav Admin entry, which opens the Admin hub: org settings, users, teams, SSO, email, OAuth apps, runners, service credentials, shared secrets, model registry, audit) are hidden from members, never greyed out. Settings is personal **Preferences** (profile, notifications, connections (Atlassian, GitHub, Azure DevOps, Linear and Asana OAuth, ADR 0057), Jira, help)
- Projects are shared by members with roles `admin | member | viewer` (`project_members`), directly or through a **team** (`team_members` + `projects.team_id`; Admin → Teams); the effective role is the higher of the two, computed only by the `project_access` view, which every role check reads. Org admins hold `admin` on every project. Every `/api` route has one access rule in `packages/api/src/services/authz-routes.ts` (an unclassified route is refused), every cross-project list filters by `visibleProjectIds`, every item/run list, count and detail route also by `workScope` (a member sees their own Tasks and runs plus projects they or their reports admin; out of scope is 404, ADR 0058), and every `broadcastSSE` call names its audience. Controls a role lacks are hidden (`useProjectRole`), never greyed out
- Tasks have a human owner (`items.owner_user_id`, "Task owner" in the UI): workflows park for them and notify them; notifications are one row per recipient
- Execution runs on **runners** (`atlas-runner`): a queued Task runs on its owner's online runner, or, when none is free and an org admin has turned shared runners on for the project, on a **shared runner** (no owner, registered by an org admin, ADR 0035); its run is pinned there (`workflow_runs.runner_id`); engine git/script/agent steps for such a run go through `services/runner-exec.ts` / `runner-rpc.ts`, never straight to `child_process`. Terminals, Run-now, agent tests, memory regeneration, reveal and folder browsing go to the caller's **own** runner, never a shared one (memory regeneration after a run uses that run's runner when it is personal and is skipped on a shared one; CLI availability also counts online shared runners). `ATLAS_EXECUTION=local` (tests, e2e, single-machine dev) keeps the in-process executor and the server's own clones (`project_repos.git_path`); new features target the runner path first
- Users install the runner from their server (`GET /runner/atlas-runner.tgz`, public, built from `packages/runner` with `@atlas/shared` + `@atlas/mcp` bundled at the server's version). A runner-protocol change bumps `RUNNER_PROTOCOL_VERSION`; old runners are refused with an "Update your runner" message
- A runner reports its OS, CLIs and logins, toolchains and env-file key names (`IRunnerCapabilities`); its env file `~/.atlas-runner/<name>/env` never leaves the machine, and its values are masked in all the runner reports. A project may require tools; dispatch waits with `missing tool X` (ADR 0049).
- The API may run as several replicas (ADR 0041). Module-level state in `packages/api` must be one of: a per-request cache; state owned by one replica and stamped with `replica_id` so a survivor can clean it up; or published on the replica bus (`services/replica-bus.ts`). A new timer that must fire once uses `claimTick`; a new `broadcastSSE` call needs nothing extra
- Git hosts: GitHub, GitLab and generic git are `GitProvider` records in `packages/api/src/services/git-providers/`, chosen by `providerFor(git_url)` / `prProviderFor(url)`. Branch on the record (`provider.pr === null` for push-only; `opensOnServer(pr, repo)` decides server vs runner CLI), never on a host string. A new host is a new record (ADR 0042).
- Personal surfaces stay first person ("Your profile", your notifications, your reminders). "Owner" in older code and docs means the signed-in user

### Workflows own routing
- Two item kinds: a **Task** (top level) and its **Sub-tasks**. There are no epics, stories or bugs
- Workflows escalate ONLY to the Owner: a workflow run parks (item → `waiting_for_info`) and resumes on the Owner's reply
- Tasks are queued for workflows (`items.workflow_id`); sub-tasks never are. A project run may fan out over the project's repos with a **For-each** step: one child run of a `repo` workflow per repo, up to `max_parallel` at once, a repo that cannot apply ending on a skipped End; repos that need the Owner never block the others (ADR 0059; with the Condition, HTTP and Extract steps and run variables). A Task's sub-tasks run inside the Task's run through its **Sub-tasks** steps: one at a time, each through a sub-workflow, on the Task's branch and worktree. One Task = one branch = one PR per repo it changed (or one push to the default branch). A Project holds several repos (its own git fields are the primary); a Task picks one or more (`items.repo_ids`), worked side by side in one run (ADR 0017)
- Agents never route items — no agent assigns, changes status, pushes or opens PRs. Every agent ends with an `atlas-outcome` block and the workflow graph decides the next step
- While a workflow run is working an item, the API rejects status / assign PATCHes with 409 (`services/workflow-lock.ts`) — stop the run to take the item back
- Design: `docs/adr/0014-workflows-replace-agent-handoffs.md`, `docs/adr/0015-one-task-one-pr.md` (Tasks, Sub-tasks steps, one PR per Task), `docs/adr/0016-jira-bridge.md` (the Jira bridge; a source with no workflow leaves its Task a draft on purpose), `docs/adr/0039-github-issues-bridge.md` (GitHub Issues as a second tracker: labelled issues, the repo's credential, milestone comments, closed at Task done), `docs/adr/0042-git-providers.md` (GitHub, GitLab and generic git as provider records; GitLab MRs and GitLab Issues; push-only generic hosts; the credential↔provider gate), `docs/adr/0046-linear-bridge.md` (Linear as a tracker: an org key, team sources, issues keyed by UUID, moved to done at Done), `docs/adr/0053-asana-bridge.md` (Asana, copied from Linear: an org token + workspace, Asana-project sources with an optional section and tags, tasks keyed by gid, completed at Done), `docs/adr/0054-azure-boards-bridge.md` (Azure DevOps Boards as a tracker: a copy of the Linear bridge on an org PAT, area-path sources, the done state set at Done), `docs/adr/0059-foreach-condition-http-extract-steps.md` (For-each over repos, Condition, HTTP and Extract steps, run variables, runner protocol 7), `docs/adr/0017-multi-repo-projects.md` (multi-repo projects and Tasks), `docs/adr/0018-repos-without-a-primary.md` (no repo is primary), `docs/adr/0028-script-steps-no-ai-checks.md` (verification is the workflow's Script steps; ADR 0020's pre-push gate is retired), `docs/adr/0040-parallel-tasks-per-repo.md` (a per-repo Task limit; above 1, End merges the default branch before the PR and a conflict parks for the owner), `docs/adr/0049-runner-environment.md` (the per-runner env file, masking and its exemptions, toolchain probing, required tools, labels as a routing hint, the setup test)

### Status transitions
- The UI must HIDE invalid transitions from the normal picker — not grey them out, not list them as if they were legal moves
- Valid transitions come from `getValidNextStatuses()` in `@atlas/shared`
- The one sanctioned exception is the **OVERRIDE** group in `StatusPickerPopover`: statuses outside the legal set are rendered under their own heading and route through `PATCH /api/tasks/:id/status?override=1`, never through the normal path. This is the Owner's escape hatch and is deliberate — do not "fix" it by deleting the group
- Never hardcode a list of statuses in a component — always derive from the status machine

### No invented data
- No fields not in the `@atlas/shared` types (no story points, no tracker links). The exceptions are the `jira_issue` external link, which only the Jira bridge writes (ADR 0016), the `github_issue` and `gitlab_issue` external links, which only the GitHub Issues and GitLab Issues bridges write (ADR 0039, ADR 0042), the `linear_issue` external link, which only the Linear bridge writes (ADR 0046), the `asana_task` external link, which only the Asana bridge writes (ADR 0053), and the `azdo_work_item` external link, which only the Azure DevOps bridge writes (ADR 0054)
- **`priority` IS a real field — do not remove it.** *(corrected 2026-09-22; this rule previously listed priority as invented data.)* `IssuePriority = 'low' | 'normal' | 'high' | 'urgent'` lives in `@atlas/shared` (`types/index.ts:149`), is validated by the Zod item schemas, and is persisted as `items.priority` behind a CHECK constraint. It is rendered by `PriorityChip` / `PriorityPickerPopover` and set on the create form (which defaults to `low` by design — see `.agents/pages/06-task-new.md`). Deleting it to satisfy the bullet above would destroy a working feature
- Empty states use spec-compliant copy — do not invent placeholder text
- Counts, dates, and IDs use `JetBrains Mono` font via `sx={{ fontFamily: 'mono' }}`

---

## Agents & Seed Data
- No agents are seeded. Agent definitions live in the marketplace catalog (`packages/api/src/marketplace/catalog/<id>/`: `manifest.json`, `prompt.md`, `checklists.json`); `db/seed.ts` only syncs it into `marketplace_agents`, and the Owner installs from there — never hardcode agent info in components
- 28 catalog agents (SDLC performers, reviewers, gate checks, fixers, autonomous), all at `version: 1` since ADR 0025, with categories: `software-dev` | `marketing` | `content` | `design`
- Starter workflow templates (`delivery`, `quick`, `build`, `test`, `docs`, `ai-readiness`, `migrate-all-repos` with its loop workflow `migrate-all-repos-loop`) live in `packages/api/src/marketplace/workflows/*.json`; `build`, `test` and `docs` are sub-workflows that `delivery`'s Sub-tasks steps run; `migrate-all-repos-loop` is the loop workflow its For-each step runs (a .NET 8 example). `quick` ("Quick change") is the short path for small Tasks: Coder → Code Reviewer → tests gate (coverage fixer + fix reviewer on red) → one PR, no sub-tasks. Creating a workflow from a template installs the agents it references (and creates the sub-workflows it names). Agents carry no schedule, routing or git flags — workflows do
- Each agent has an `accent_color` from the Atlas palette — use it for agent chips and avatars
- CLI values: `claude` | `copilot` | `ollama` | `codex` | `gemini` | `opencode` — these map to real CLI tools (`codex` is the OpenAI Codex CLI, `gemini` Google's Gemini CLI and `opencode` OpenCode, each its own dialect). `ollama` is not a separate binary: it runs Claude Code against Ollama's Anthropic-compatible API. Branch on `CLI_DIALECT` from `@atlas/shared`, never on the raw `cli` value. A new dialect is added by filling `CLI_DIALECTS` (`packages/shared/src/cli/dialects.ts`) and `API_DIALECTS` (`packages/api/src/services/cli-dialects.ts`); never add an `else` that a dialect can fall into

---

## What NOT to Do
- Do not create new packages without asking
- Do not install packages with `--save-dev` in the wrong package
- Do not add Prettier/ESLint ignores without a reason
- Do not modify `pnpm-workspace.yaml` or `tsconfig.base.json` without asking
- Do not add environment variables without updating the settings schema in `@atlas/shared`
- Do not use `console.log` in production code (use `app.log` / `req.log` in API, suppress in web)
- Do not use `git commit --no-verify` to skip the secretlint pre-commit hook unless you have manually reviewed the staged diff for credentials — the hook is the last line of defense before history.

---

## `.agents/` Documentation — Read First, Update Always

This repo ships with `.agents/` — a terse, indexed functional documentation set covering every page, every API endpoint, the data model, the status machine, the SSE catalogue, and every stubbed / coming-soon feature. **Always read the relevant `.agents/` files before answering questions about behavior or making functional changes.** Do not re-explore the codebase to relearn behavior — the docs are the cache.

### Where to look

| Question | File |
|---|---|
| Page behavior, buttons, modals | `.agents/pages/<NN-slug>.md` |
| Route → page → endpoint map | `.agents/routes-map.md` |
| API surface, SSE events, services, migrations | `.agents/api-surface.md` |
| Entities, relationships, status machine | `.agents/data-model.md` |
| System architecture, request + SSE flow | `.agents/architecture.md` |
| Stubs & coming-soon features | `.agents/coming-soon.md` |
| Domain terms | `.agents/glossary.md` |
| How to use & maintain these docs | `.agents/conventions.md` |

Start at `.agents/README.md` for the full index of page docs.

### Self-update rule (non-negotiable)

When you change code that alters page functionality, you **must** update the corresponding `.agents/` files **in the same change**. This is not optional — the docs are useless the moment they go stale.

| If you changed… | Update… |
|---|---|
| Any button, menu item, tab, drawer, modal trigger, filter chip, or other interactive element on a page | That page's `.agents/pages/<NN-slug>.md` (UI elements section) |
| An API route signature, payload, or response shape | `.agents/api-surface.md` and every page doc that calls the endpoint (cross-check via `routes-map.md`) |
| A status transition (added / removed / renamed) | `.agents/data-model.md` (status machine section) |
| An entity field (added / removed) | `.agents/data-model.md` (entity sections) |
| A new page or route | Create `.agents/pages/<NN-slug>.md`, add it to `.agents/README.md` and `.agents/routes-map.md` |
| A coming-soon stub was shipped | Remove the row from `.agents/coming-soon.md` AND update the page doc's "Coming soon on this page" section |
| A new coming-soon stub appeared | Add a row to `.agents/coming-soon.md` and reference it from the page doc |
| An SSE event added / removed | `.agents/api-surface.md` (SSE catalogue) + `.agents/architecture.md` (SSE flow) |
| A new service or runner | `.agents/api-surface.md` (services index) + any pages it affects |
| A migration added | `.agents/api-surface.md` (migrations index) |
| Sidebar / top bar / AppShell | `.agents/routes-map.md` (sidebar structure section) |

If you genuinely cannot update the doc in the same change, leave a single-line `TODO(.agents):` comment pointing at the file to update. Reviewers should flag any bare `TODO(.agents):` older than a week.

Detailed maintenance protocol lives in `.agents/conventions.md`.

---

## Quick links for unfamiliar agents

- New to this repo? Read this file → `.agents/README.md` → `.agents/architecture.md`.
- About to change a page? Read `.agents/pages/<NN-slug>.md` first.
- About to add an endpoint? Update `.agents/api-surface.md` in the same change.
- Found a stubbed feature? Cross-check `.agents/coming-soon.md` before "fixing" it — it may be intentional and tracked.
- Per-package coding patterns (UI, hooks, data fetching, etc.): `packages/<pkg>/AGENTS.md`.
