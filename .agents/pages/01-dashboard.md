# Dashboard

**Route:** `/` • **Component:** `packages/web/src/pages/Dashboard.tsx` • **Slug:** `dashboard`

## Purpose
The post-onboarding home. Shows a greeting with fleet figures, the Running now pipelines, "Awaiting you" worklist, "In motion" queue snapshot, and the agent roster. Empty state takes over until at least one project exists.

## States
- **Loading**: `isPending || data === undefined` → renders `<BrandedFallback />` inside a 60vh flex box (Dashboard.tsx:14-20)
- **Empty**: `(data.kpis?.projectCount ?? 0) === 0` → `DashboardEmptyState` (Dashboard.tsx:22-26)
- **Populated**: `DashboardPopulated` (Dashboard.tsx:28-32)
- **Get started** (Wave 11): a lazy `GetStartedCard` (`Suspense`, `null` fallback) that each branch places after its own `h1` (the populated Dashboard right after the greeting; the empty one first in the hero's supplemental column), so the card's `h2` never precedes the page `h1` (review M9); it renders nothing while loading, when every step is done, or when hidden in this browser

## UI elements
**Get started card (`pages/dashboard/GetStartedCard.tsx`)** — from `useOnboarding()` (`GET /api/onboarding`, polled every 15 s until every step is done, and not fetched at all once the card is hidden in this browser (review M5); every step is worked out by the server from data). Heading `Get started` (`h2`), subtitle "Atlas runs AI CLIs on machines you control, with your own logins and toolchains.", counter `<n> of <total> done` (mono), and a close `IconButton` (`aria-label="Hide the Get started checklist"`) that stores `localStorage['atlas.getStarted.dismissed.<userId>'] = '1'` (per browser; every access in try/catch, so storage that throws still renders the card; Settings → Help & About **Show the Get started checklist** clears it). Each step is a row: a tick (`role="img"`, `aria-label` "Done" / "Not done yet"), title (`h3`), body, and its one action while not done:
- `runner` — Install a runner on your machine · `RunnerInstallCommands` (this origin) + **Approve a connection** → `/runners/connect`
- `cli` — Log in to an AI CLI on that runner · **Check <runner_name>** → `/runners/<runner_id>` (else **My runners** → `/runners`); with `runner_simulated` the extra line about `ATLAS_AI_ENABLED=false`
- `project` — admin: Add your first project · **New project** (lazy `NewProjectModal`); member: Join a project · **Projects** → `/projects`
- `first_pr` — Run your first Task to a pull request · **New Task** → `/tasks/new?workflow=<quick_workflow_id>`; with no Quick change: admin **Add Quick change** → `/agents/marketplace/workflows/quick`, member **New Task** → `/tasks/new`
- Org admins only, under the overline "Your organisation": `sso` (**Admin → SSO** → `/admin/sso`), `license` (**Admin → Licence** → `/admin/license`), `git_credential` (**Service credentials** → `/admin/credentials`)

Members see four steps, org admins seven (the server sends only those).

**Empty state (`pages/dashboard/DashboardEmptyState.tsx`)**
- Description: "Point Atlas at a repository on GitHub, GitLab, Bitbucket or any HTTPS git host. The clone and every Task run on your runner, with your own git and CLI logins."
- **Add your first project** card ("Paste the repository URL. Pick a saved credential, or let your runner's own git login do it.") with **New Project** button → opens `NewProjectModal`.
- **Credentials Alert** → "Add a Personal Access Token or GitHub App in **Admin → Service credentials**"; click navigates to `/admin/credentials`. (SSH keys are not supported.)
- **Agents Alert** — rendered only when `useAgents()` has loaded and returns zero agents: "No agents yet? Install them from **Agents → Marketplace**"; click navigates to `/agents/marketplace`.

**Populated (`pages/dashboard/DashboardPopulated.tsx`)**
- **Greeting block** (`GreetingBlock.tsx`) — "{greeting}, {ownerFirstName}" + awaiting count.
- **Fleet strip** (`FleetStrip.tsx`) — one panel, three cells: **agents** (active count, one dot per agent — green while it has a queued/in-progress run via `useActiveRuns`, working first, capped at 40 with "+N" — plus "N working"/"all idle"); **runs live** (sum of `agentStatsByCategory[cat].running`; green with a `LiveDot` when > 0, muted "All quiet right now" at 0; pulse off under `prefers-reduced-motion`); **this month** spend (`costTotals()` sums `costSummary30d` + `terminalCostSummary30d`, caption "N runs, T tokens"; "—" / "No spend yet this month" when neither is present). The month is the viewer's (`api.counts.dashboard()` sends `?tz=`) and agent-test runs are left out, exactly as Analytics' month Spend — the two figures are equal (see [30-analytics.md](30-analytics.md)). Three columns from `md`, agents on its own row below that.
- **Running now** (`LivePipelines.tsx`) — every Task workflow run in flight (`pipelines.runs` on `GET /api/dashboard`: running + waiting_for_owner top-level runs, oldest first), each drawn as a route map of its workflow's main line: `pipelineView()` (`pipeline.ts`) follows pass edges Start → End (Start/End not drawn) and names each station (agent name, script label, "Sub-tasks: label", "You" for an Owner step). Travelled track and the current station are green while running, amber when `waiting_for_owner` ("Needs you: {park_reason}", placed at `parked_node_id`). A run inside a fail-edge fix-up detour sits at the station the detour hangs off, with "Fixing with {step}, then back to {station}". Lines over 12 stations (and all lines below `md`) name only the current station. Title links to `/workflows/:workflowId/runs/:runId`; elapsed time ticks every 30s; retries shown when `loop_count > 0`. Footer: "Up next: N in {workflow}" from `pipelines.queued` (ready Tasks per workflow, counted in SQL), plus `pipelines.unassigned` (draft/ready Tasks with no workflow). **Open queue** → `/queue`. Empty: "Nothing is running…". Live via SSE: `workflow_run_updated` now also invalidates `['dashboard']`. Empty state: a centred empty route with a light running along it (CSS transform/opacity in a `contain: strict` box; static under `prefers-reduced-motion`).
- **Awaiting You** (left) and **In Motion** (right) sit side by side from `md`; both are hidden when both are empty.
- **Awaiting You panel** — table of items that need the signed-in person: `waiting_for_info` / unowned-by-a-run `in_review` items on Tasks they own (Task owner, sub-tasks via their Task); rows from `data?.awaiting`. Kind filter: All / Tasks / Sub-tasks. When capped: "Showing N of M — open Tasks to see the rest."
- **In Motion panel** — current queue snapshot; rows from `data?.queue`. Same All / Tasks / Sub-tasks filter; empty copy "Assign a task to an agent to get things moving."
- **Your agents room** (`AgentRoom.tsx`) — full-width hall (360px tall on phones, 480px from `md`): wall with windows, whiteboard and clock; wooden floor with sofa, plants, bookshelf, coffee counter, meeting table on a rug and a beanbag (static inline SVG, `FURNITURE`; phones use a separate `phone` placement with fewer, bigger pieces). Each active agent (working first, max 40, then "+N more" → `/agents`) is a robot with its own bright body colour (stable per agent id), a category-coloured chest badge, and a green antenna while working (via `useActiveRuns`). Robots wander the floor and never stand in or behind solid furniture: each piece has a no-go zone sized to a robot's whole body (`blocked()`), straight walks are checked exactly against those zones (`clearPath()`), and blocked walks take the shortest way round via furniture corners (`route()`, Dijkstra over ~26 points; legs chain on `transitionend`). Moves start from a robot's on-screen position, so an action pressed mid-walk is safe; with no way round a robot stays put, in front of/behind pieces by depth; each is a link to `/agents/:id` (name on hover/focus, `aria-label` always). **Fun action** picks a random action, never the last one again, and shows its name as floating text just below the wall (clear of the whiteboard, near the button) for 6s: rotate heads, Avengers assemble (line-up, `lineUp()`), everybody jump, stand-up meeting (ring around the table, `ring()`), coffee break, moonwalk, lights-out nap, wave at the boss. Light for old phones: movement is CSS `transform` only; every animated part (robot heads and arms, the clock's second hand) is its own HTML box, never an element inside an SVG, which would run on the main thread and force a style pass over the hall every frame; on phones (< 600px) only 8 robots, spread through the hall, perform an action's own moves (`PHONE_PERFORMERS`), and the header mascot's Lottie loop stays on its first frame (`HeaderMascot`); one 2.5s interval retargets 1–2 robots and stops when the hall is off-screen, the tab is hidden, during "stay put" actions, or under `prefers-reduced-motion` (robots stand in a line, no animation). Header: "Your agents" on the left with two icon buttons on the right (**Fun action** ✦, **Manage agents** → `/agents`), "N active" below. Robot heads and arms are separate HTML parts so their animations run on the GPU. No active agents → link to `/agents/marketplace`.

Layout: Greeting → Fleet strip → Running now → Awaiting You | In Motion (only when either has rows; stacked below `md`) → Your agents room (full width).

The panels are read-only listings; clicking a row navigates to `/tasks/:id` or `/sub-tasks/:id` (`utils/itemPath.ts`).

## Why these affordances exist
- **Add your first project (empty state)** — Every other surface renders empty without at least one project; the empty state funnels here rather than offering distracting alternatives.
- **Credentials Alert (empty state)** — Surfacing the credential gap before the new-project modal saves a failed clone round-trip on private repos.
- **Awaiting You panel** — Single inbox of items needing Owner input; without it the Owner has to scan every Task and its sub-tasks.
- **In Motion panel** — Live queue snapshot; row click jumps to the issue (the agent runs on behalf of an issue, not vice versa).
- **Running now** — Shows orchestration itself: where each Task is in its workflow, what's being fixed, and what's parked on the Owner — without opening each run.
- **Agent room** — Answers "who's working right now" without leaving the home page.

## Modals / drawers
- `NewProjectModal` (from empty state) — opens via `setNewProjectOpen(true)`, closes via `setNewProjectOpen(false)`.

## Hooks used
- `useSettings()` — owner name + accent (`Dashboard.tsx:11`)
- `useAgents()` — empty state only (Marketplace hint).
- `useOnboarding()` — the Get started card (`hooks/useOnboarding.ts`; the call lives there, not in `api.ts`, F20); `useCurrentUser()` for the role and the per-user storage key.
- `useActiveRuns()` — working/idle state for the agent room and fleet strip (`['runs','active']`: `GET /api/run?status=queued,in_progress`, SSE-invalidated under `['runs']`).
- `useAgentSummaries()` — the agent list without prompts (`['agents','summary']`: `GET /api/agents?view=summary`).
- `useDashboard()` — KPI + awaiting + queue payload (`Dashboard.tsx:12`); staleTime 10s. Refreshed via SSE `counts_changed` / `run_queued` / `run_completed` events (no polling). Drives the empty/populated branch via `data.kpis?.projectCount`.

(`DashboardEmptyState` is presentational; `DashboardPopulated` reads `useSettings` + `useAgents`, and `AgentRoom` and `FleetStrip` read `useActiveRuns`.)

## API endpoints touched
- `GET /api/onboarding` — the Get started card (Wave 11).
- `GET /api/dashboard` — the composite endpoint backing `useDashboard()` (KPIs, awaiting, queue, and `pipelines` for Running now in one payload — `pipelines` comes from `workflowQueueService.dashboardSummary()`, which counts waiting Tasks instead of sending them, so a large backlog doesn't bloat the home page; `kpis.todaysPass` is still sent but the dashboard no longer renders it). Route handler: `packages/api/src/routes/counts.ts:14`. (Note: historical docs called this `/api/counts/dashboard`; the actual path is `/api/dashboard`.)

## Permissions / guards
- Signed-in users only (`AuthGate`).

## Edge cases / quirks
- Empty state takes over when `(data.kpis?.projectCount ?? 0) === 0`. The loading branch beats both — `isPending || data === undefined` always renders `<BrandedFallback />` first, even if `useSettings` has data ready.
- The "Greeting" pulls just the first word of the signed-in user's `display_name` (`useCurrentUser()`, `Dashboard.tsx`).

## Connectivity
- **Pages**: [Projects](02-projects.md) — empty-state CTA opens its New Project modal; [Queue](13-queue.md) — "In motion" rows are the same underlying runs Queue lists; issue detail pages — every awaiting/in-motion row deep-links straight to its entity.
- **Routes**: `GET /api/dashboard` — the only page that consumes this composite endpoint; bundles KPIs + awaiting + in-motion + project count so the home view costs one round-trip and decides empty vs. populated in a single payload.
- **Entities**: aggregates over `task`, `sub_task`, `agent_run`, `notification`. The API's KPI payload also carries `tasks` / `tasksInProgress` (Task counts; formerly `epics` / `storiesInProgress`), which the dashboard doesn't render.

## Coming soon on this page
None.

## Whose work (ADR 0058)

- KPI tiles (Tasks, in progress, done this week, in motion), Running now / queued counts, In motion and Today's pass rows and the agent-category running counts are all scoped by `workScope`: a member sees their own Tasks and runs plus every project they (or anyone below them in the reporting line) are project admin of; project and org admins see the whole project / everything. The page has no control for it; the API scopes the rows. Agents and Projects counts are not (org library, project visibility).
