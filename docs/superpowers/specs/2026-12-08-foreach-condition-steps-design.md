# Design: For-each-repo and Condition steps, plus step outputs

> Approved 2026-12-08. Where the Engine section and the review calls below differ, the calls win.

## Context / why
Today a workflow moves one Task through agent, script, owner and sub-task steps, in one worktree, with only pass/fail routing. That means "do X to every repo in this project" can't be one workflow. The driving case is **migrating hundreds of .NET 8 repos to .NET 10**:
- The Owner, or an AI through chat or MCP, starts one workflow.
- Atlas works out which repos in the project need the change.
- Atlas runs the migration in each repo, in parallel, and opens one PR per repo.
- The Owner watches it all from one run page.

The broader aim is an "n8n / Copilot Studio" feel, with step types beyond agents. This design adds the smallest set that delivers it:
- **For each repo**: fan-out.
- **Condition**: branching.
- **Step outputs**: data passing between steps.

## Goals
- A `foreach` step runs a sub-workflow once per repo in the run's project. Each child run gets its own branch, worktree and PR, and children run in parallel up to a cap.
- Repo selection is automatic. A child's first step can be a Script check such as `grep -rq 'net8.0' --include=*.csproj .`. If it fails, the child goes straight to End with no changes, which counts as **skipped**.
- A `condition` step branches on a value an earlier step produced, using a tiny, non-eval expression.
- Steps can publish outputs: Script steps write `key=value` lines to `$ATLAS_OUTPUT`, and agents add `outputs` to their outcome block. Later steps read them as env vars (scripts) or in `.atlas/current-task.md` (agents).
- Everything can be driven from MCP and chat. `create_workflow` / `update_workflow` and the `steps` builder accept the new step types, and `get_workflow_run` reports per-repo child progress.

- Two more Copilot-Studio-style action steps (the Owner asked for "extract content from a file" and "if something is 200 OK"):
  - **HTTP request**: method, URL, headers and body, with `{{var}}` templating. It writes `<label>.status`, `<label>.body` (truncated to 4 KB) and any JSON fields picked by path into vars. It routes pass on 2xx and fail otherwise, or always pass when `route_on_status: false`.
  - **Extract**: reads a file in each repo, by path or glob. It pulls a value with a regex (first capture group), a JSON path or an XML path (for `.csproj`), and writes it to a var. It passes when found and fails when not found.
- Every step type works inside the loop body: agent, script ("run a program"), owner ("human review"), condition (if/else), HTTP, extract and sub-tasks.

## Non-goals
- Parallel branches or fan-in inside one run (ADR 0014 still defers these).
- For-each over arbitrary lists (files, Atlas projects, query results). Only repos, for now.
- An inline loop box on the canvas. The loop body is a separate workflow, as the Owner chose.
- A general expression language or JavaScript-in-steps. Incoming webhook triggers. Both can come later as more node types on the same switch.
- For-each on a Task workflow (`input_kind: item`). v1 allows it only on project-level parents (`input_kind: none`), my call (see the calls list below).

## Anti-goals (failure even if it "works")
- One repo waiting on the Owner blocks the other 99.
- A filter that couldn't run counts as "skipped" or "passed". That repeats ADR 0020's rule: absence of evidence is not green.
- Existing workflows and templates change behaviour, or fail to validate.

## Approaches considered
| | Approach | Trade-off |
|---|---|---|
| **A (picked)** | New `foreach` + `condition` node types; child run per repo, reusing the sub-workflow parent/child machinery; simple run vars | Medium change, fits the engine and ADR 0014's own "add when needed" list. |
| B | n8n-style rewrite: typed node I/O, expressions, parallel branches | Most flexible; rewrites engine and validator, risks every existing workflow. |
| C | "Run across repos" launcher creating one Task per repo | Cheapest; no batch view, no after-all step, no conditions. |

The Owner picked A.

## Design

### Shared types (`packages/shared/src/workflows/index.ts`, protected: the Owner approved by choosing A)
- `WORKFLOW_NODE_TYPES` gains `foreach`, `condition`, `http` and `extract`.
- The End node gains `result?: 'skipped'`.
- `WORKFLOW_INPUT_KINDS` gains `repo`. A workflow with `input_kind: 'repo'` runs only as a For-each child, on exactly one repo. This mirrors how `sub_task` works.
- New `IWorkflowNode` fields, all optional:
  - **`foreach`**:
    - `sub_workflow_id` (required): a workflow with `input_kind: 'repo'`.
    - `repo_ids?`: limits the loop to these repos. Unset means every repo in the project.
    - `max_parallel?`: 1–50, default 5.
  - **`condition`**:
    - `expression`: `<var> <op> <literal>`, where `op` is one of `== != contains > < >= <= exists`.
    - `true` takes the `pass` edge, `false` takes the `fail` edge.
    - An unknown var is `false`, except under `exists`.
- Validation in `validateWorkflowGraph` and the Zod schema:
  - `condition` must have both a pass edge and a fail edge.
  - `foreach` has a pass edge and may have a fail edge.
  - The expression must parse. A pure parser, `parseConditionExpression`, lives in shared so web, api and mcp all use the same one.
- `WorkflowStepSchema` / `buildWorkflowGraph`:
  - New step kinds `{kind:'foreach', sub_workflow_id, repo_ids?, max_parallel?}` and `{kind:'condition', expression, else_step?}`. `else_step` is an index into the steps list.
  - This lets MCP and the Assistant build these workflows without hand-writing a graph.
- `IWorkflowRun` gains:
  - `vars: Record<string,string>`
  - `repo_id: string | null`, set on a For-each child.
- `IWorkflowRunDetail` gains `foreach_progress` for each For-each node: `{total, pending, running, needs_attention, completed, skipped, cancelled}`.

### DB (new Knex migration `059_*`)
- `workflow_runs.vars jsonb not null default '{}'`.
- `workflow_runs.repo_id uuid null references project_repos`.
- `workflow_runs.result text null`. For now its only value is `skipped`, set when a run reaches an End with `result: 'skipped'`.
- No new tables. Children reuse `parent_workflow_run_id` / `parent_node_id`.
- `runRepos` (`run-repos.ts`) returns exactly `[repo_id]` for a run that has `repo_id` set.

### Engine (`packages/api/src/services/workflow-engine.ts`)
- **`goTo`** (`:512`): add branches for `foreach` → `runForeachNode` and `condition` → `runConditionNode`.
- **`runConditionNode`**:
  - Evaluates the expression against `run.vars`.
  - Records a `workflow_run_events` row with the expression, the value and the result.
  - Follows the pass or fail edge. The loop budget applies to fail edges, as it does today.
- **`runForeachNode`**:
  - Sets `current_node_id`.
  - Works out the target repos: the node's `repo_ids`, or else all project repos.
  - Starts children until `max_parallel` are in flight, one per repo not yet started for this node. "Not yet started" means no child row with this `(parent_workflow_run_id, parent_node_id, repo_id)`, so a restart stays idempotent.
  - The parent stays `running` on the node.
- **Starting a child** (`startWorkflowRun` with a new `foreachParent` option). It differs from a sub-task child:
  - It has **its own branch and worktree**, prepared for that single repo.
  - It **delivers its own PR** at End, so `finishRun` takes the normal delivery path, not `finishChildRun`.
  - It **chooses its own runner**, so a fleet of runners shares the load, filtered by the child workflow's `runner_labels`.
  - It has no `item_id` (call 8).
  - It copies the parent's `vars` and adds `repo_name`, `repo_id` and `repo_url`.
  - It obeys the child workflow's budget check under the parent's starter.
- **When a child finishes, parks or is cancelled** → `onForeachChildDone(parent, nodeId)`. Under the run's advisory lock, it starts the next pending repo. When nothing is left pending or running, it routes the parent according to calls 1–3.
- **A child waiting for the Owner doesn't park the parent** (anti-goal). It counts as `needs_attention` and frees its slot.
- **Stopping the parent** cancels every in-flight child. `reconcileWorkflowRuns` also checks For-each parents whose children are all terminal and routes them, as a safety net against missed callbacks.
- **Filter semantics.** Scripts that the filter step runs keep ADR 0020: `unavailable` parks the child, never skips it. The Owner models "not applicable" with the Script's fail edge → End.

### Step outputs
- **Script steps:**
  - The engine sets `ATLAS_OUTPUT=<tmp file>` for local runs. On a runner, it's a new optional `output_file` field in `ICommandRunPayload` / its result in `packages/shared/src/runner-protocol`; older runners just return no outputs.
  - After the command, lines matching `^[A-Za-z_][A-Za-z0-9_]{0,63}=` are merged into `run.vars`, capped at 64 keys and 4 KB per value.
  - With several repos, the keys are also stored prefixed with `<repo_name>.`.
  - A Script step's vars are namespaced by its label, `<label>.<key>`, and also written unprefixed. The last value written wins.
- **Agent steps:** the `atlas-outcome` block accepts an optional `outputs: {k: v}`, parsed in the outcome parser and merged the same way.
- **Using outputs:**
  - Scripts get `ATLAS_VAR_<KEY>` env vars.
  - `.atlas/current-task.md` gets a "Run variables" section, written by `worktree-stage.ts`.
  - `prompt-builder` notes the section.

### Web (`packages/web/src/pages/workflows/`)
- **`NodePalette.tsx`:** add "For each repo", "Condition", "HTTP request" and "Extract" chips.
- **`WorkflowNodes.tsx`:** four new node components. HTTP and Extract follow the Script node's look.
  - For-each shows the sub-workflow name and an `n/N` progress badge during a run.
  - Condition shows its expression, with "true" and "false" handles drawn on the existing pass and fail edge kinds.
- **`WorkflowInspector.tsx`:**
  - For-each: a sub-workflow picker (filtered to `input_kind: 'repo'`), a repo multi-select (default "All repos"), and max parallel.
  - Condition: an expression field with inline parse errors from the shared parser.
- **`StartInspector.tsx`:** offer the `repo` input kind ("Runs once per repo, from a For-each step").
- **`WorkflowRunDetail.tsx`:**
  - A For-each panel listing a row per repo, with its status, PR link, skipped/failed badge and a link to the child run.
  - Filters for All, Failed, Waiting and Skipped.
  - Run variables shown in a collapsible block.
- **`graph.ts` / `labels.ts`:** the new types.

### MCP (`packages/mcp/src/tools/workflows.ts`)
- `create_workflow` / `update_workflow` take the new step kinds and node fields through the shared schema.
- `get_workflow_run` includes `vars` and `foreach_progress`. It also gets a `children_status?` filter, so the AI can list failed repos.
- Add a catalog row in `tools/catalog.test.ts` for each changed tool.

### Template
- Add a `migrate-all-repos` marketplace workflow pair in `packages/api/src/marketplace/workflows/`:
  - **Parent:** `input_kind: none`, Start → For each repo → End (no delivery).
  - **Child:** `input_kind: repo`, Script "applies?" (the fail edge goes to End, meaning skipped) → Agent "Migrator" → Script "build+test" (the fail edge goes back to Migrator) → End (PR).
- The Owner edits the filter command and the agent prompt. For .NET: `grep -rq '<TargetFramework>net8.0' --include=*.csproj .` and `dotnet build && dotnet test`.

### Docs (required by AGENTS.md, in the same change)
- A new ADR `docs/adr/00NN-foreach-and-condition-steps.md` that amends ADR 0014's Skipped list.
- `.agents/data-model.md` (IWorkflow, IWorkflowRun, engine transitions).
- `.agents/api-surface.md`.
- Pages 34 and 35 under `.agents/pages/`.

### HTTP and Extract steps
- **New node types:** `http` and `extract`.
- **New fields:**
  - `http`: `method`, `url`, `headers?`, `body?`, `timeout_s?` (default 30), `route_on_status?` (default true), `pick?: {var: jsonPath}`.
  - `extract`: `file` (path or glob), `mode: regex|json|xml`, `pattern`, `var`.
- **Where they run:** on the run's machine. On a runner, that's a new `step.exec` runner job, so local-network URLs and local files work, which matters because the Owner runs Atlas locally. Otherwise they run in-process. No AI is involved and nothing is charged.
- **Secrets:** HTTP headers may use `{{secret:NAME}}`, resolved from existing project credentials and never written to vars or logs.
- **Templating:** `{{var}}` replacement uses a shared pure helper, also used for script env and agent context.

### Calls I made from the design review (check these)
1. **Failed or stuck repos never block the batch.** A child that parks (waiting for the Owner, a failed check with no fail edge, a delivery failure or a lost runner) releases its parallel slot and counts as **needs attention**.
2. **When the parent finishes.** The parent routes once every child is completed, skipped, cancelled or needs attention:
   - all completed or skipped → pass edge;
   - otherwise → fail edge, or park with a summary like "12 repos need you".
3. **Resuming the parent** re-runs only the repos that need attention or were cancelled (each gets a new child, while the old one is kept for history). Then it re-routes.
4. **Bulk actions on the run page:** "Cancel all waiting" and "Retry failed".
5. **Skipped is explicit.** An End node gets `result: 'skipped'`, and only reaching that End counts as skipped. A child that ran its agent but changed nothing counts as completed with "no changes", not skipped (ADR 0020).
6. **When no runner is free**, the child stays pending (not started). The one-minute dispatch tick and every child finish try again, so the batch never fails for lack of capacity.
7. **Children follow the project's existing runner and shared-runner rules,** and the loop workflow's `runner_labels`. They also respect each repo's `max_concurrent_tasks` by waiting.
8. **Linking a child to its repo.** Children carry `repo_id` and no `item_id`. `runRepos` is changed so that a run with `repo_id` uses exactly that repo. The branch is `<prefix>/wf/<child run id>`.
9. **Child outputs** don't merge into the parent's vars. The parent gets the counts `foreach.<node>.completed|skipped|failed`, and per-repo vars are shown on each child.
10. **Runner protocol:** the output file and `step.exec` bump `RUNNER_PROTOCOL_VERSION`, as AGENTS.md requires. A Condition on a var no step set parks instead of quietly taking the false branch.
11. **Notifications are rolled up:** one when the parent finishes or parks. Child parks show on the parent's run page and don't notify one by one.

## Left to the builder
- Exact component styling. Follow the existing node and inspector patterns.
- Migration number and ADR number.
- Whether For-each children show in the existing Runs tab list or only under their parent.

## Verification
- Shared: unit tests for the new node validation, `parseConditionExpression`, and `buildWorkflowGraph` with the new kinds (keeping 100% coverage).
- API integration tests, next to `workflow-engine.integration.test.ts`, against a real Postgres (`pnpm db:up && pnpm db:migrate`):
  - A For-each over 3 repos with `max_parallel: 2` runs two children, then the third, and passes when all three complete.
  - A child whose filter Script fails reaches End with no commits and counts as skipped, with no PR.
  - A child that errors sends the parent down the fail edge, or parks it with `foreach_failed` when there's no fail edge.
  - A child waiting for the Owner doesn't park its siblings or the parent.
  - Stopping the parent cancels its children.
  - Restarting or reconcile doesn't start a duplicate child.
  - A Condition step routes correctly on a var set through `$ATLAS_OUTPUT`, and on agent `outputs`.
  - A parked child frees its slot. The parent routes to fail when some children need attention. Resuming the parent retries only those repos.
  - HTTP step against a local test server: 200 takes pass, 500 takes fail, and `pick` sets vars. Extract step: regex, JSON and XML (`<TargetFramework>`) on fixture files, with a not-found case.
  - The runner path is covered with `_fake-runner.ts`.
- Web: tests for the inspector and nodes (`WorkflowInspector.test.tsx`, `WorkflowBuilder.test.tsx`).
- MCP: catalog rows, plus a test for `create_workflow` with foreach/condition steps.
- End to end: `pnpm -w run gate`. Then a manual run on the dev stack (`pnpm prod`, see memory) with a project holding 3 small test repos: watch the For-each panel fill in, see the PRs open, and confirm one repo is skipped by the filter.
