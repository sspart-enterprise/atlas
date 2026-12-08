# 0059. For-each, Condition, HTTP and Extract Workflow Steps

**Date:** 2026-12-08
**Status:** Accepted

## Context

ADR 0014 decided "there is no for-each node" and listed "For-each node inside one run" under *Skipped (add when needed)*. ADR 0015 added one fan-out, the Sub-tasks step, but it works on the sub-tasks of one Task, one at a time, on one branch. A change that must reach every repo of a project (a framework upgrade, a licence header, a CI file) had no home: the Owner would create one Task per repo by hand. Real use also needed to skip a repo that does not apply, which a workflow could not express: every path through the graph ended in a delivery.

The design is `docs/superpowers/specs/2026-12-08-foreach-condition-steps-design.md`. Its eleven "calls" are recorded below, as built. Where the build differs from the spec, the code wins.

## Decision

Four new workflow step types and one new workflow input kind.

- **Run variables.** `workflow_runs.vars` (jsonb, migration 059) holds named strings. A Script step writes `KEY=value` lines to the file named by `$ATLAS_OUTPUT`; an agent's `atlas-outcome` block may carry `outputs:`; HTTP and Extract steps write theirs. A step with a `label` sets `<label>.<key>` and `<key>`. Later Script steps get them as `ATLAS_VAR_*`, agents read them in `.atlas/current-task.md` (on a runner too, and in a For-each child run that has no item, where the file holds just the variables), and `{{var}}` is replaced in HTTP and Condition text. At most 256 keys of 4096 characters; the first drop records a `vars_capped` run event (migration 060). Values are redacted with the project's and org's secrets.
- **Condition** (`<var> <op> <value>` or `<var> exists`; `== != contains > < >= <=`) routes to its pass edge when true and to its fail edge when false. A variable no step has set parks the run (`missing_var`) instead of quietly taking the false branch (call 10). Each evaluation is a `condition` run event.
- **HTTP** and **Extract** are steps with no AI and no cost. HTTP takes a method, URL, headers (`{{secret:NAME}}` allowed), body, a 1-300 s timeout (default 30), optional `pick` of JSON paths into vars; 2xx takes pass, anything else fail, unless `route_on_status` is off. It does not follow redirects (`redirect: 'manual'`, a 3xx is an ordinary non-2xx answer). Extract reads a value from a repo file by regex, JSON path or XML tag; it skips files over 1 MiB and node_modules/.git, and never leaves the repo. Both run where the run runs: in the API process, or, for a runner-pinned run, through the new `step.exec` runner job (call 10), so local-network URLs and local files work. A runner's secrets never reach `runner_jobs.payload_redacted`.
- **For-each** (input kind `none`, node type `foreach`) starts one child run of a workflow with the new input kind `repo` per repo, at most `max_parallel` at once (1-50, default 5). Children carry `repo_id` and no `item_id` (call 8: `runRepos` uses exactly that repo; branch `<prefix>/wf/<child run id>`); a child ending on an End with `result: 'skipped'` is **skipped**: no push, no PR, worktree removed. Only reaching that End counts as skipped; a child that ran its agent and changed nothing is completed "no changes" (call 5, ADR 0020).

The eleven calls, as built:

1. **A stuck repo never blocks the batch.** A child that parks releases its slot and counts as *needs attention*. Parked children do not hold a repo's per-repo limit against Tasks.
2. **When the parent finishes:** once every child is completed, skipped, cancelled or needs attention. All completed or skipped, the pass edge; otherwise the fail edge, or the parent parks `foreach_failed` ("12 of 40 repos need you").
3. **Resume re-runs only repos that need attention or were cancelled.** Each gets a new child; the replaced rows get `superseded_at` (migration 062), stay in `repo_children` for history and leave the step's plan and progress. Entering the For-each step again through the graph (a fail edge to an Owner step whose pass edge leads back) does the same: re-entry means "retry failed", and completed or skipped repos stay done.
4. **Bulk actions:** `POST /api/workflow-runs/:id/foreach/cancel-waiting` and `.../retry-failed`, the run page's "Cancel all waiting" and "Retry failed" (shown only while the run is live and on that step), and the MCP tools `cancel_foreach_waiting` and `retry_foreach_failed`. `get_workflow_run` takes `children_status` to list the repos in one state.
5. **Skipped is explicit** (`workflow_runs.result = 'skipped'`, migration 059).
6. **No free runner or capacity: the child stays pending.** Dispatch's minute tick and every child finish try again. The step's latest wait reason is kept (`workflow_runs.foreach_waiting`, migration 063) and shown on the run page as "Waiting: <reason>" (`IForeachProgress.waiting_reason`). A refusal for budget on every pending repo with nothing running parks the parent `foreach_failed` with "Budget reached: N repos not started". So does a refusal only the Owner can fix (a missing CLI, tool or login, no runner with a label; not "busy" or "no runner online") on every repo tried with nothing running: "N repos cannot start: <reason>", and a resume after the fix retries.
7. **Children follow the project's runner rules and the loop workflow's `runner_labels`, and respect each repo's `max_concurrent_tasks`** by waiting. Running children count toward the limit, so a Task waits for them too ("Waiting for <workflow> to finish in the same repo"); LIVE_RUNS counts them. A child's vars start as the parent's plus `repo_id`, `repo_name`, `repo_url`.
8. **Linking a child to its repo** is `workflow_runs.repo_id` (migration 059, FK `ON DELETE SET NULL`, indexed in 060). What makes a run a For-each child is `workflow_runs.foreach_child` (migration 064), not `repo_id`: a repo deleted mid-batch leaves its child a For-each child (stopping it does not stop the parent; its End delivers and reports to the parent).
9. **Child outputs do not merge into the parent's vars.** The parent gets `foreach.<node>.completed|skipped|failed` counts; each child shows its own vars. The loop workflow's Runs tab lists no children.
10. **Runner protocol 7** (`RUNNER_PROTOCOL_VERSION`; older runners are refused with "Update your runner"): `command.run` takes an `env` and returns `outputs` from a 0600 `$ATLAS_OUTPUT` file, and the `step.exec` job (`runner_jobs.type`, migration 061) carries HTTP and Extract.
11. **Notifications are rolled up:** one when the parent finishes or parks. A child's park shows on the parent's run page and notifies no one. Stopping the parent cancels its children; a stopped child delivers committed work with `openPr: false` (a push, no PR).

The `migrate-all-repos` template pair (`Migrate all repos` for project runs, `Migrate one repo` for `input_kind: repo`) ships as the worked example: a Script filter `grep -rqE '<TargetFrameworks?>[^<]*net8\.0' --include=*.csproj --include=*.props .` (no match: skipped End), Coder, Script `dotnet build && dotnet test` (red goes back to the Coder), End with a PR. The filter is a Script step, not Extract and Condition: Extract reads one value from the first matching file, which missed `Directory.Build.props`, `<TargetFrameworks>` (plural) and a repo whose first csproj targets netstandard, and so skipped repos that needed the migration.

## Consequences

- The "no for-each node" decision of ADR 0014 is reversed for project runs only: a For-each belongs to an `input_kind: none` workflow, and a loop workflow (`repo`) is never dispatched, scheduled or queued for an item. ADR 0014's *Skipped* list points here.
- Every graph validator, builder and MCP builder (`create_workflow` steps `foreach`, `condition`, `http`, `extract`) learns four node types; existing workflows validate unchanged. The steps builder (`buildWorkflowGraph`) takes `on_fail: 'skip'` and `else_step: 'skip'` for "this repo does not apply": it adds one skipped End (`end-skipped`) only when a step names it.
- Saving a workflow checks each For-each step's loop workflow: it must exist, be a `repo` workflow and be in the same project (as a Sub-tasks step's sub-workflow is checked). Workflow bundles carry the loop workflow as they carry sub-workflows.
- Runs that hold many children cost many worktrees. The per-parent advisory lock (`foreach:<id>`) is a session lock on its own pool, not a transaction lock, so waiting children never exhaust the main pool.
- Extract and HTTP I/O exist twice (`services/workflow-actions.ts` in the API and `packages/runner/src/step-exec.ts`): a change to a safety rule must be made in both. Pure parts live in `@atlas/shared` (`workflows/actions.ts`, `condition.ts`, `template.ts`).
- A runner older than protocol 7 cannot return Script outputs or run HTTP and Extract steps, so it is refused at connect.
- HTTP can reach any host the API (or runner) can reach; the URL is Owner-written, the same trust as a Script step. There is no SSRF guard beyond refusing redirects.
- Variables are strings, capped, and redacted; they are not a data store.
