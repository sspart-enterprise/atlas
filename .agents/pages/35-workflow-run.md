# Workflow Run

**Route:** `/workflows/:id/runs/:runId` • **Component:** `packages/web/src/pages/workflows/WorkflowRunDetail.tsx` • **Slug:** `workflows`

## Purpose
Watch one workflow run move node-by-node: the run's `graph_snapshot` on a read-only canvas with per-node state, a step timeline, the sub-task runs a Task run started, Stop / Resume, and a **Changes** section to review the run's code without going to GitHub. A sub-task's run (ADR 0015) opens on this same page.

## States
- **Loading**: centered spinner.
- **Not found**: "Workflow run not found."
- **Populated**: header, status banner, canvas + Steps panel (side by side on `lg`, stacked below).

## UI elements
**Header**
- Breadcrumb `Workflows › {workflow_name} › Run` (→ `/workflows/:id?tab=runs`); on a sub-task's run it adds **part of the Task run** (on a For-each child's run, **part of the For-each run**) → `/workflows/:workflowId/runs/:parent_workflow_run_id` (the page reads only `:runId`).
- `h1` item title (`PAGE_TITLE_SX`) (Task, sub-task, a For-each child's repo name, or "Project run") + run status chip.
- Metadata: item id (links to the item when found in the project's issue tree), started (relative), duration · cost of the run's steps plus its sub-task runs' steps (`total_cost_usd`) · `N loops` when `loop_count > 0` · branch.
- **Resume** (green, only `waiting_for_owner`) → `POST /api/workflow-runs/:id/resume`.
- **Stop** (outlined error, `running` or `waiting_for_owner`) → `ConfirmActionModal` ("Stop this run?", **Stop run**) → `POST /api/workflow-runs/:id/stop`. Stopping a sub-task's run stops its whole Task run (they share one branch).
- **Pull request** (outlined) when `pr_url` is set.

**Banner**
- Any step whose `outcome_summary` starts with "Simulated run" → warning "Simulated run: its agent steps did not call a real AI CLI. The runner was started with `ATLAS_AI_ENABLED=false`…" above the status banner (the run payload names no runner, so the steps are the signal).
- `waiting_for_owner` → warning led by `park_reason`, then, when the run has a `park_hint` (Wave 11, ADR 0049), `FixHint` (`components/FixHint.tsx`): the hint's message, `Fix: <fix>` with its link (a `RouterLink`; an `/admin` link is hidden from a viewer who is not an org admin, F17), and the command in mono with a **Copy command** button; then "The run is waiting for you. Reply on the item to continue — open {item}." (project runs: "Resume it when you are ready."). A Task run held by a parked sub-task reads `Sub-task <id> is waiting for you: <reason>`; replying on either the sub-task or the Task resumes both.
- `completed` with a PR → success "Delivered — open the pull request".
- `error` → "The run stopped on an error. Check the failed step's log."

**Canvas** (read-only `WorkflowCanvas`)
- Node state from `nodeRunStates(run)` (`pages/workflows/graph.ts`): Start always done; each agent node takes its latest step's status (completed → done / green border + check, error·setup_failed → failed / red + error icon, cancelled → grey + block icon, queued·in_progress → current); `parked_node_id` on a waiting run → parked (amber + hand icon; the warning banner leads with `park_reason`, e.g. a failed checklist or push); `current_node_id` on a running run → current (accent border, pulsing halo, live dot); on a completed run the `current_node_id` (the End) is done. Script, HTTP and Extract nodes, which have no agent step, take their latest `gate-results` row (pass·skipped → done, fail·needs_review·unavailable → failed; visits = rows ÷ repos); a Condition node is done once it has an evaluation in `run.conditions` (either answer). Nodes never reached are dimmed.
- **×N** badge when a node ran more than once (fail loops).
- **Sub-tasks** nodes take their state from `run.children` started at that node (`parent_node_id`): done (cancelled if any child was cancelled) with caption `X of Y sub-tasks done`; the parked / current overlay still applies.

**For-each panel** (`ForeachPanel.tsx`, one per For-each step of the snapshot, below the canvas and Steps, above Changes; `run.foreach`)
- Header "<label> · N repos" ("1 repo" for one) and counts (completed, skipped, running, needs attention / need attention, pending; then "· N cancelled" when any repo run was cancelled). On a finished run (not running or waiting) repos still pending will never start: the count, their badge and the tab read **not started** / **Not started** instead. With repos pending and a reason recorded, an amber line **Waiting: <reason>** (`progress.waiting_reason`, e.g. "No runner can take this now: missing CLI codex."). Filter tabs: All, Needs attention, Running, Skipped, Completed, Pending, and Cancelled when there are cancelled repos. One row per target repo: state badge, the child's PR link, **Open run** → that child's run page (`repo_children`, the latest unsuperseded child per repo by `started_at`, then id, never by list order; pending repos come from `targets`; the badge uses the shared `foreachChildState`). An unsafe PR address shows no PR link. `repo_children` carry no `vars`: a child's vars are on its own run page.
- **Cancel all waiting (n)** → `POST /api/workflow-runs/:id/foreach/cancel-waiting` (children parked for the Owner only) and **Retry failed (n)** → `POST .../foreach/retry-failed` (needs attention or cancelled). Both are hidden unless the user may Stop / Resume this run (`mayAct`) and the run is live (running or waiting for the Owner) with `current_node_id` on this For-each step (`atStep`), and toast the API error.
- A For-each node on the canvas is `current` while repos are pending or running, `failed` when any need attention, and carries a `completed+skipped/total` badge.

**Variables** (collapsible, hidden when empty): the run's `vars`, a name and value per row (secrets already redacted). On a For-each child they include `repo_id`, `repo_name`, `repo_url`; on the parent, `foreach.<node>.completed|skipped|failed` once it has routed.

**Steps panel**
- One row per `agent_runs` step, oldest first: status dot, agent name, status, `outcome: {kind}`, summary — reason, `cli · model · {effort} effort` (the step's snapshot), duration, cost.
- Row click → `/agents/:agentId/runs/:runId` (existing run detail with the event viewer / live tail).
- **Steps · N** and "No steps have started yet." show only when the run has nothing else to list: a run whose work so far is sub-task runs, For-each repo runs, checks or Condition evaluations shows those instead. A For-each run with only repo runs says "This run's work is its repo runs, listed below. Open one for its steps."
- A For-each node is `current` only while the run is live (running or waiting); on a finished run its pending or running repos leave it `cancelled`.
- **Checks · N** lists the `gate-results` rows (Script, HTTP, Extract); it refreshes with every `workflow_run_updated` event. **Conditions · N** lists `run.conditions`: `true`/`false`, the connection it took, and the expression with the value it read.
- A Task run's own steps don't include its sub-tasks' steps. Below them, **Sub-tasks · X of Y done** lists `run.children` (`ChildRow`: sub-task id, title, run status chip), oldest first; a row opens that child run's view.

**Changes** (`RunChangesSection.tsx`, below the canvas; anchor `#changes`)
- `GET /api/workflow-runs/:id/diff`, fetched only once the section is within 200px of the viewport (`IntersectionObserver`) or the URL carries `#changes` — the diff costs several git processes per repo and most visits never scroll past the canvas. Until then, and while loading → skeletons; error → "Could not load the changes. …"; no repos → "This run has no repository checkout, so there are no code changes to review."
- Multi-repo run → a repo tab per repo (first selected); switching resets scope and file.
- A repo whose `source` is `unavailable` → info alert with the server's `reason` (e.g. branch merged and deleted).
- Otherwise a caption says where it read from ("Read from the run's checkout." / "Read from the run's branch — its checkout was removed after delivery.") and the base ref, then the Stop modal's two-pane panel (`StopSessionReviewPanel` with `runRepo`) read-only: **Uncommitted (N)** / **Committed on branch (N)** tabs (defaults to Committed; Uncommitted is 0 in `branch` mode), file list without checkboxes, file pane that lazy-loads one patch per file via `GET /api/workflow-runs/:id/diff/file`, split/unified + wrap toggles persisted in `diffViewPrefs` (shared with the Stop modal).
- The Task / Sub-task rail's **Changes** link (`ItemWorkflowPanel`, when the latest run has a branch) opens `…/runs/:runId#changes`; the section scrolls itself into view.

## Why these affordances exist
- **Snapshot, not the live graph** — the run follows the graph as it was when it started; editing the workflow mid-run must not redraw history.
- **Resume button besides reply-to-continue** — project-level runs have no item to comment on; the API resume endpoint is their only way forward.

## Hooks used
- `useWorkflowRun(runId)` — `['workflow-run', runId]`; `useSSE` invalidates it on `workflow_run_updated` (also under `parentWorkflowRunId`, so a Task run's view follows its sub-task runs) and on every `agent_status` / `run_completed` / `run_error` (step statuses).
- `useStopWorkflowRun`, `useResumeWorkflowRun` — write the returned detail into the cache. `useForeachCancelWaiting`, `useForeachRetryFailed` — invalidate `['workflow-run', id]`.
- `useWorkflowRunDiff(runId)` — `['workflow-run-diff', runId]`; `useWorkflowRunFilePatch` — `['workflow-run-diff-patch', runId, repoId, scope, path, context]`, enabled only for the selected file.
- `useWorkflows(projectId)` (End delivery label + Sub-tasks node titles), `useAgents`, `useIssues({projectId})` (item link).

## API endpoints touched
- `GET /api/workflow-runs/:id` — `IWorkflowRunDetail`: summary (incl. `parent_workflow_run_id` / `parent_node_id`) + `steps` + `children`
- `POST /api/workflow-runs/:id/stop`, `POST /api/workflow-runs/:id/resume`, `POST /api/workflow-runs/:id/foreach/cancel-waiting`, `POST /api/workflow-runs/:id/foreach/retry-failed`
- `GET /api/workflow-runs/:id/gate-results`
- `GET /api/workflow-runs/:id/diff`, `GET /api/workflow-runs/:id/diff/file` (Changes)
- `GET /api/workflows?project_id=`, `GET /api/agents`, `GET /api/issues/tree?project_id=`

## Permissions / guards
- **Resume** / **Stop** follow the own-Task rule (authz-routes `ownTask`) and are hidden, not greyed: project admins (and org admins) on any run; members on runs whose Task they own or nobody owns (`run.item_owner_user_id`, a sub-task run inheriting its Task's owner); viewers never. The API refuses the same writes with 403.
- Signed-in users only (`AuthGate`).

## Edge cases / quirks
- **A For-each child's run page** is an ordinary run page with no item (it has no Task to link); it ends as **completed** with a PR, **completed (skipped)** when it reached a skipping End (no PR, nothing pushed), or parks like any run. A parked child does not park the parent: the parent shows "N repos need you" and notifies once when it finishes or parks (`foreach_failed`, or "Budget reached: N repos not started"). Resuming the parent retries only the repos that need attention.
- A Condition on a variable no step set parks the run (`missing_var`); Condition, HTTP and Extract steps have no agent run, so the Steps panel shows no row for them: HTTP and Extract verdicts are `gate-results` rows (under Checks), a Condition's evaluation is a `condition` run event (under Conditions, from `run.conditions`).
- The run summary has no `item_type`, so the item link is resolved through the project's issue tree; an item outside the tree (e.g. archived) renders as plain mono text.
- Owner nodes have no steps; they only light up while parked.
- **Automatic retry of a crashed step.** A step that errors for a reason that looks transient is retried once, on the same node, about 30 s later (`workflow-engine.ts`, `step-error-retry.ts`). Meanwhile the run stays `running` and the node keeps its `current` overlay (no warning banner, nothing posted to the item); the errored step stays in **Steps** with `[atlas] Retrying this step automatically at <time>.` at the end of its log, and the retry appears as the next step row on the same node (the node's visit count goes up by one). If the retry errors too, the run parks with `The agent step errored again after an automatic retry: …`. Errors a retry cannot fix (CLI not installed, not signed in, no credit, agent missing / inactive) park at once, as before. Stopping the run during the 30 s cancels the retry.

## Connectivity
- **Pages**: [Workflow Detail](34-workflow-detail.md) — Runs tab rows, Run now; [Agent Run Detail](16a-agent-run-detail.md) — step rows; [Task Detail](07-task-detail.md) — the rail's Workflow run chip; [Sub-task Detail](10-sub-task-detail.md).
- **Entities**: `workflow_run`, `agent_run`.

## Coming soon on this page
None.

## Whose work (ADR 0058)

- Another member's run answers 404 to a member outside its work scope (owner: its item's owner, else who started it); the workflow's run list is scoped the same way. a member sees their own Tasks and runs plus every project they (or anyone below them in the reporting line) are project admin of; project and org admins see the whole project / everything. The page has no control for it; the API scopes the rows.
