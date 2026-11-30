# Queue

**Route:** `/queue` • **Component:** `packages/web/src/pages/Queue.tsx` • **Slug:** `search_queues`

## Purpose
What each workflow is running, what is parked on me, and which ready Tasks it picks up next (ADR 0015). Work is queued for **workflows**, not agents: a ready Task with `items.workflow_id` is started by that workflow's dispatch, up to `workflows.max_parallel_runs` Task runs at once; a parked run doesn't hold a slot; a Task's sub-tasks run inside its run, so they never appear here on their own.

## Sections
1. **Workflow cards** (`pages/queue/WorkflowQueueCard.tsx`) — one per workflow from `GET /api/workflow-queue`, 1 column (2 from `lg`). Paused workflows are listed too; a project-run (`none`) workflow only while one of its runs is live; sub-workflows never.
2. **Needs a workflow** (`pages/queue/UnassignedTasks.tsx`) — `draft` **and** `ready` Tasks with no `workflow_id`, which nothing will start. A draft row is marked `· Draft` next to its project. Drafts are listed because a Jira source with no workflow imports its Task as a draft on purpose (ADR 0016) and it used to appear nowhere in the UI at all; picking a workflow promotes it to `ready` in the same call (`setItemWorkflow`). Dispatch is unaffected — `oldestReadyItem` still only ever takes `ready`. Hidden when empty.

The old per-agent cards, agent drawer, "Pause All Agents" and the "Waiting on You" table are gone. Parked runs show on their workflow's card; `in_review` Tasks awaiting my sign-off live on the Dashboard's Awaiting You panel.

## States
- **Loading**: two rounded `Skeleton` cards.
- **Error**: `Alert` "Couldn't load the queue: …".
- **No workflows**: dashed `EmptyState` "No workflows yet" + **Go to workflows** (`/workflows`). The Needs a workflow section still renders under it.
- **Idle card**: "Nothing running or queued. Set a ready Task's workflow to this one to queue it."

## UI elements
**Page header**
- "Queue" (`h2`) and the counter strip (mono): `N running · N queued · N waiting on you · N need a workflow` — sums over the cards plus the unassigned count.
- **Project** select (`All projects` + each project) → refetches with `?project_id=`. The only filter; the status chips went with the agent cards.

**Waiting for a runner** (Atlas Enterprise P3) — an info alert "Waiting for a runner for <owner>: <reason> · … Their queued Tasks start when one of their runners, or a shared runner the project allows, is online and free (My runners)" when `IWorkflowQueue.owners_without_runner` names owners of queued Tasks that neither their own runners nor a shared runner the Task's project allows can start (a Task waits only then); the reason is `runner_wait_reasons[owner]` (no runner online · all runners busy (max_parallel_jobs) · missing CLI <name> · GitHub CLI not logged in · no runner labelled <labels>) — the same check dispatch makes (always empty under `ATLAS_EXECUTION=local`). A queued Task with no owner shows the same reason on its own row (`task_wait_reasons`). Names come from `useUserNames()`; the link goes to `/runners`. Each owner's line is followed by `FixHint` for `runner_wait_hints[owner]` (Wave 11, ADR 0049): message, `Fix: …`, the command with **Copy command**, the link (an `/admin` link hidden from non-admins). The server already narrows another owner's hint (F16, `hintForOthers`): the copy follows the hint's kind (`Waiting for <owner>'s runner` / `They need to start it.` for an offline runner; `<owner>'s runner has no <tool>` / `They need to install it…` for a missing tool or CLI; and so on), with no runner name, command or link; the page renders what it gets. An ownerless Task's hint says `Shared runners` (never `Your runner`).

**Workflow card**
- Name → `/workflows/:id`; sub-line `project · trigger` (`Scheduled · next <time>` when scheduled).
- **Active / Paused** switch (`aria-label "<name> active"`) → `PATCH /api/workflows/:id {status}`.
- **Running meter** — `running / max_parallel_runs` (mono) + a determinate `LinearProgress` (`aria-label "<name> running slots"`).
- **Running** — each live Task run: Task id + title → `/tasks/:id`, the current step (the node's agent name from `graph_snapshot` via `agentLabel`, or `Sub-tasks` / `Owner` / `Starting` / `Delivering`), **Open run** → `/workflows/:wid/runs/:rid`. A project run shows "Project run" instead of a Task.
- **Waiting on you** — each parked run: Task → `/tasks/:id` (where I reply), `Waiting for you` chip, **Open run**, its `park_reason`, and `FixHint` for its `park_hint` when it has one.
- **Queued** — ready Tasks in dispatch order (numbered): urgent, high, normal, low, then oldest first; urgent and high rows carry the `PriorityChip` so the order explains itself. A row dispatch skips right now says why under its title (12px, `slate70`, like a waiting row's park reason), from `task_wait_reasons`: one reason, the first that applies — "Over budget: …" (the `budgetBlock` text for who the run would charge), "Waiting for ATL-4 to be done" / "Waiting for ATL-4 and 2 more to be done" (lowest unmet `depends_on` target), "Waiting for ATL-7 to finish in the same repo" (repo limit 1) / "Waiting for core: 2 Tasks are already running there." (a repo whose `max_concurrent_tasks` is above 1). A row only waiting its turn says nothing. Under the reason, `FixHint` for `task_wait_hints[task_id]` (e.g. a budget hint: an admin gets the **Budgets** link, a member the admins' names and no link). **Start now** → `POST /api/workflows/:id/runs {item_id}`, shown only while `running < max_parallel_runs`. On a paused or manual workflow a line explains that these wait for me ("Paused: these wait until you turn it back on." / "Manual: these wait until you start them.").

**Needs a workflow**
- Each Task → `/tasks/:id`, its project, and a workflow picker (`aria-label "Workflow for <id>"`) listing that project's Task workflows → `PUT /api/items/:id/workflow {workflow_id}`. No workflow in the project → **Create a workflow** link (`/workflows`).

Every action toasts on failure and invalidates `['workflow-queue']` on success.

## Why these affordances exist
- **One card per workflow** — parallelism, pausing and ordering are workflow settings now; the card shows exactly what dispatch will do next.
- **Slot meter + Start now only with a free slot** — starting past `max_parallel_runs` by hand would defeat the cap the Owner set.
- **Pause switch on the card** — pausing one misbehaving workflow is the common case; it sits next to what it would stop.
- **Needs a workflow** — a ready Task without a workflow otherwise sits forever with nothing telling me why.

## Modals / drawers
None.

## Hooks used
- `useWorkflowQueue(projectId)` (`['workflow-queue', projectId]`) — no polling. `useSSE` invalidates `['workflow-queue']` on `workflow_run_updated` and `counts_changed`.
- `useProjects`, `useAgents` (step names).
- `useUpdateWorkflow`, `useStartWorkflowRun`, `useSetItemWorkflow` (from `hooks/useWorkflows.ts`).

## API endpoints touched
- `GET /api/workflow-queue?project_id=`
- `PATCH /api/workflows/:id`
- `POST /api/workflows/:id/runs`
- `PUT /api/items/:id/workflow`

## Permissions / guards
- Role gating (`useProjectRoles`): the workflow card's Active switch needs admin on the workflow's project (org admins for an org workflow); **Start now** shows only where the API would allow it — project admins, or members on their own / unowned Tasks; a viewer's "Needs a workflow" rows have no workflow picker.
- Signed-in users only (`AuthGate`). Writes need a signed-in session like every route.

## Edge cases / quirks
- Queued is in the same order dispatch picks (priority, then `updated_at`, then id; `dispatchOrder`), and the Tasks dispatch skips for now stay in place, each with its reason (over budget, a `depends_on` target not done, a repo of the Task has no free slot, `max_concurrent_tasks`). So the next one to start is the first row without a reason, not always #1. An eval Task (`is_test`) never waits for a repo. Runner reasons stay in the per-owner alert above the cards.
- A queued Task on an active `item_ready` workflow with a free slot starts as soon as it is queued or turns Ready (`kickWorkflowDispatch`; the minute tick is the fallback); **Start now** matters for manual, scheduled and paused workflows.
- The sidenav **Queue** badge (`GET /api/counts` → `queue`) counts the same queued + running Tasks this page lists, across all projects.

## Connectivity
- **Pages**: [Workflows](33-workflows.md), [Workflow detail](34-workflow-detail.md), [Workflow run](35-workflow-run.md), Task detail (`/tasks/:id`).
- **Routes**: `GET /api/workflow-queue` (`services/workflow-queue.ts`).
- **Entities**: `workflow`, `workflow_run`, `task`.

## Coming soon on this page
None.

## Whose work (ADR 0058)

- Queued Tasks, running and waiting runs and Unassigned are scoped by `workScope`: a member sees their own Tasks and runs plus every project they (or anyone below them in the reporting line) are project admin of; project and org admins see the whole project / everything. The page has no control for it; the API scopes the rows. Queue positions are numbered within what the viewer sees.
