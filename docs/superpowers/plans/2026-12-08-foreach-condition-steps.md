# For-each, Condition, HTTP and Extract Workflow Steps: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let one workflow loop over every repo in a project, running each repo in its own child run with its own PR, in parallel. Inside that loop, any step type works: agent, script, owner, condition, HTTP and extract. Steps pass values to each other through run variables.

**Architecture:**
- **Shared types** gain four node types (`foreach`, `condition`, `http`, `extract`), a `repo` input kind, and pure helpers: the condition parser and evaluator, `{{var}}` templating, and output-line parsing.
- **The engine** (`workflow-engine.ts`) gets four new `goTo` branches. The pure logic lives in focused files: `workflow-vars.ts`, `workflow-actions.ts` and `workflow-foreach.ts`. The engine keeps only the DB and routing glue.
- **For-each children** are ordinary top-level-style runs that carry `parent_workflow_run_id`, `parent_node_id` and `repo_id`. Each one delivers its own PR and reports back to its parent through `onForeachChildDone`.

**Tech Stack:** TypeScript, Zod, Kysely and Knex on Postgres, Fastify, React 19 with `@xyflow/react`, Vitest, and the `atlas-runner` WebSocket protocol.

**Spec:** `docs/superpowers/specs/2026-12-08-foreach-condition-steps-design.md`. Read its "Calls I made" list too; where it differs from the Engine section, the calls win.

## Global Constraints
- `packages/shared` is protected. The Owner approved these edits by approving the spec. Touch only `src/workflows/index.ts`, `src/types/index.ts` (park kinds) and `src/runner-protocol/index.ts`, plus their tests.
- Coverage floors: shared and mcp **100%**, api and web about **95%** (`.agents/testing.md`). `pnpm -w run gate` must pass before every commit that ends a task.
- `.agents/` docs and an ADR land in the same change (Task 12).
- New park kinds: `foreach_failed` and `missing_var`. Both are added to `WORKFLOW_PARK_KINDS` and to the DB check constraint.
- Var names match `^[A-Za-z_][A-Za-z0-9_.]{0,127}$`. User keys match `^[A-Za-z_][A-Za-z0-9_]{0,63}$`, and dots appear only in prefixes the engine adds. Limits: at most **64 keys** written by one step, values cut to **4096 chars**, and at most **256 keys** per run (keys past that are dropped, and a run event records it).
- `foreach.max_parallel` is 1–50, default **5**. HTTP `timeout_s` is 1–300, default **30**. HTTP response body is kept to **4096 chars**.
- `RUNNER_PROTOCOL_VERSION` goes from **6** to **7**.
- Commit messages are conventional (`feat(shared): …`) and end with the attribution lines given in the session.

## Review Focus
1. **A repo whose child can't start because no runner is free or the repo is at its Task limit.** It must stay *pending*, not be marked failed, and start on a later tick. Pinned in Task 7, test `keeps a repo pending when its child cannot start yet`.
2. **The parent is stopped while children are running or pending.** Every live child is cancelled, no new child starts, and pending repos stay unstarted. Pinned in Task 8, test `stopping the parent cancels live children and starts no more`.
3. **Two children finish at the same moment, on two replicas.** The parent starts exactly one replacement per freed slot and routes once. Pinned in Task 7, test `concurrent child finishes start one replacement each and route once`, which uses `pg_advisory_xact_lock` on the parent id.
4. **A project has zero repos, or `repo_ids` names a repo that has since been deleted.** Zero targets → the run parks `foreach_failed` with "No repos to run on". Unknown ids are dropped. Pinned in Task 7, test `parks when there are no repos to loop over`.
5. **A Condition compares a number against a non-numeric value** (`build.warnings > 3` where the var is `"n/a"`). It evaluates to false rather than throwing, and the run event records it. Pinned in Task 1, test `numeric ops on non-numbers are false`.

---

### Task 1: Shared types, validation, condition and template helpers

**Files:**
- Modify: `packages/shared/src/workflows/index.ts`
- Modify: `packages/shared/src/types/index.ts:2712` (add `'foreach_failed', 'missing_var'` to `WORKFLOW_PARK_KINDS`)
- Create: `packages/shared/src/workflows/condition.ts`
- Create: `packages/shared/src/workflows/template.ts`
- Test: `packages/shared/src/workflows/workflows.test.ts`, `condition.test.ts`, `template.test.ts`

**Interfaces (Produces):**
- `WORKFLOW_NODE_TYPES`: `[...existing, 'foreach', 'condition', 'http', 'extract']`.
- `WORKFLOW_INPUT_KINDS`: `[...existing, 'repo']`.
- New `IWorkflowNode` fields, all optional:
  - **`foreach`:** `repo_ids?: string[]`, `max_parallel?: number`. It also uses the existing `sub_workflow_id`.
  - **`condition`:** `expression?: string`.
  - **`http`:** `http?: { method: 'GET'|'POST'|'PUT'|'PATCH'|'DELETE'; url: string; headers?: Record<string,string>; body?: string; timeout_s?: number; route_on_status?: boolean; pick?: Record<string,string> }`.
  - **`extract`:** `extract?: { file: string; mode: 'regex'|'json'|'xml'; pattern: string; var: string }`.
  - **`end`:** `result?: 'skipped'`.
  - **`label`:** now also allowed on `http`, `extract` and `foreach`. On `http` and `extract` it is required, because it namespaces their vars.
- `IWorkflowRun` gains `vars: Record<string,string>`, `repo_id: string | null` and `result: 'skipped' | null`.
- `IForeachProgress = { node_id: string; total: number; pending: number; running: number; needs_attention: number; completed: number; skipped: number; cancelled: number; targets: Array<{ repo_id: string; repo_name: string }> }`.
- `IWorkflowRunDetail` gains `foreach: IForeachProgress[]` and `repo_children: IWorkflowRunSummary[]`. Each summary also carries `repo_name: string | null`.
- `condition.ts`:
  - `type ConditionOp = '=='|'!='|'contains'|'>'|'<'|'>='|'<='|'exists'`
  - `interface ICondition { var: string; op: ConditionOp; value: string | null }`
  - `parseConditionExpression(src: string): ICondition | { error: string }`
  - `evaluateCondition(c: ICondition, vars: Record<string,string>): { result: boolean; missing: boolean }`
- `template.ts`:
  - `renderTemplate(src: string, vars: Record<string,string>): { text: string; missing: string[] }`. It replaces `{{name}}`, leaves `{{secret:NAME}}` untouched, and lists unknown names in `missing`.
  - `secretRefs(src: string): string[]`.
  - `parseOutputLines(text: string): Record<string,string>`. It accepts `KEY=value` lines; later lines win; lines that don't match the user-key regex are ignored; it enforces the 64-key and 4096-char caps.
- `WorkflowStepSchema` gains four step shapes:
  - `{ foreach: ID, repo_ids?: ID[], max_parallel?: number }`
  - `{ condition: string, else_step: number }` (a required index)
  - `{ http: <http schema>, label: string, on_fail?: number }`
  - `{ extract: <extract schema>, label: string, on_fail?: number }`

- [ ] **Step 1: Write the failing tests**

`condition.test.ts`:
- `parseConditionExpression('build.status == 200')` → `{var:'build.status', op:'==', value:'200'}`.
- `'repo_name contains "api"'` → value `api`, with the quotes stripped.
- `'tf exists'` → `{op:'exists', value:null}`.
- `'== 3'` → `{error}`.
- `'a ~= b'` → `{error}`.
- `evaluateCondition({var:'w',op:'>',value:'3'},{w:'5'})` → `{result:true, missing:false}`.
- The test `numeric ops on non-numbers are false`: `{w:'n/a'}` with `>` → `{result:false, missing:false}`.
- A missing var with `==` → `{result:false, missing:true}`.
- `exists` on a missing var → `{result:false, missing:false}`.

`template.test.ts`:
- `renderTemplate('{{a}}/x/{{b}}', {a:'1'})` → `{text:'1/x/', missing:['b']}`.
- `'{{secret:TOKEN}}'` stays unchanged, and `secretRefs` returns `['TOKEN']`.
- `parseOutputLines('a=1\nbad line\nA_2=x=y\na=2')` → `{a:'2', A_2:'x=y'}`.
- 70 lines yield 64 keys.
- A 5000-char value is cut to 4096.

`workflows.test.ts`:
- `condition` without a fail edge → error "Needs a false (fail) connection".
- `condition` with an unparseable expression → the parser's error.
- `foreach` without `sub_workflow_id` → "Choose the loop workflow".
- `foreach` in an `input_kind:'item'` graph → "Only project workflows can loop over repos".
- `foreach` with `max_parallel: 0` fails the schema.
- `http` without a label → error.
- `http`, `extract` and `foreach` accept a fail edge; `owner` still rejects one.
- `result:'skipped'` on a non-End node → error.
- `buildWorkflowGraph([{foreach:'wf-child'}])` → node `step-1` of type foreach.
- `buildWorkflowGraph([{script:'x'},{condition:'a == 1', else_step:0}])` → a fail edge `step-2 → step-1`.

- [ ] **Step 2: Run and see them fail**

Run: `pnpm -F @atlas/shared exec vitest run src/workflows`
Expected: FAIL (missing exports and type errors).

- [ ] **Step 3: Implement**

- Implement the helpers and the schema changes.
- In `validateWorkflowGraph`:
  - `canFail` becomes `['agent','script','http','extract','foreach'].includes(type)`.
  - `condition` needs exactly one pass edge and one fail edge.
  - Extend the "Only X takes Y" checks for the new fields.
  - Keep `findPassLoop` unchanged.
- Export the new modules from the shared barrel the same way `workflows/index.ts` is exported.

- [ ] **Step 4: Run the tests and the coverage**

Run: `pnpm -F @atlas/shared test -- --coverage`
Expected: PASS, 100% coverage.

- [ ] **Step 5: Commit**

Message: `feat(shared): foreach, condition, http and extract workflow node types`

---

### Task 2: Migration, DB types and repo-scoped runs

**Files:**
- Create: `packages/api/src/db/migrations/059_workflow_foreach_vars.ts`
- Modify: `packages/api/src/db/types.ts` (`WorkflowRunsTable` around `:1296`, `AgentRunsTable` around `:997`)
- Modify: `packages/api/src/services/run-repos.ts:29`
- Test: `packages/api/src/services/run-repos.test.ts` (create it, or extend the existing one)

**Interfaces (Produces):**
- `workflow_runs.vars jsonb NOT NULL DEFAULT '{}'`
- `workflow_runs.repo_id text NULL REFERENCES project_repos(id) ON DELETE SET NULL`
- `workflow_runs.result text NULL CHECK (result IN ('skipped'))`
- Index on `(parent_workflow_run_id, parent_node_id, repo_id)`.
- `agent_runs.outcome_outputs jsonb NULL`
- `workflows_input_kind_check` is rebuilt to include `'repo'`.
- `workflow_run_events_park_kind_check` is rebuilt with the full current kind list plus `foreach_failed` and `missing_var`. Use the `parkKindCheck` pattern from `003_runners.ts:21`.
- `runRepos(run)` accepts an optional `repo_id`. When it is set, the result is exactly that repo, regardless of `item_id` and `repo_ids`.

- [ ] **Step 1: Write the failing test**

`runRepos({project_id:'p1', item_id:null, branch:'b', repo_id:'r2'})` returns only `r2`, even when the project has `r1` and `r2`.

- [ ] **Step 2: Run it and see it fail**

Run: `pnpm -F @atlas/api exec vitest run src/services/run-repos.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement**

Write the migration (`up` and `down`), update the Kysely types, and add the `repo_id` branch to `runRepos`.

- [ ] **Step 4: Migrate, then run the test**

Run: `pnpm db:migrate && pnpm -F @atlas/api exec vitest run src/services/run-repos.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

Message: `feat(api): workflow run vars, repo scope and skipped result columns`

---

### Task 3: Run variables, script outputs and agent outputs

**Files:**
- Create: `packages/api/src/services/workflow-vars.ts`
- Modify:
  - `packages/api/src/services/workflow-engine.ts` (`executeScriptCheck`, `onStepFinished`)
  - `packages/api/src/services/verification-gate.ts:179` (`runNamedCommand` accepts `extraEnv` and `outputFile`)
  - `packages/api/src/services/run-outcome-parser.ts:209` (parse `outputs:`)
  - `packages/shared/src/types/index.ts:113` (`IRunOutcome.outputs?: Record<string,string>`)
  - `packages/api/src/services/agent-runner.ts:1635` (persist `outcome_outputs`)
  - `packages/api/src/services/current-task-writer.ts:61` (add a "Run variables" section when `vars` is non-empty)
  - `packages/api/src/services/prompt-builder.ts` (one line in the outcome contract that documents `outputs:`)
- Test:
  - `workflow-vars.test.ts`
  - `run-outcome-parser.test.ts`
  - `verification-gate.test.ts`
  - `workflow-engine.integration.test.ts` (new `describe('run variables')`)

**Interfaces:**
- Consumes: `parseOutputLines` and `renderTemplate` (Task 1).
- Produces:
  - `mergeRunVars(runId: string, entries: Record<string,string>, opts?: { prefix?: string; alsoUnprefixed?: boolean }): Promise<Record<string,string>>`. It updates in one SQL statement (`vars = vars || $1::jsonb`), enforces the 256-key cap, and returns the new vars.
  - `loadRunVars(runId): Promise<Record<string,string>>`
  - `varsEnv(vars): Record<string,string>`. It maps each key to `ATLAS_VAR_<KEY uppercased, '.'→'_'>`.
- How outputs are written:
  - A Script step writes `<label>.<k>` and also writes `k` unprefixed.
  - With several repos, it also writes `<repo_name>.<k>`.
  - An agent step's outputs are written unprefixed.

- [ ] **Step 1: Write the failing tests**

- `varsEnv({'build.status':'200'})` → `{ATLAS_VAR_BUILD_STATUS:'200'}`.
- The 256-key cap: merging 10 keys into a run that already has 250 keeps 256.
- The parser reads a block with `outputs:\n  tf: net10.0\n  count: "3"` as `outputs` `{tf:'net10.0', count:'3'}`.
- `runNamedCommand` with `outputFile`: running `echo tf=net10.0 >> "$ATLAS_OUTPUT"` puts `tf=net10.0` in the returned `outputs`. Running `echo "$ATLAS_VAR_X"` with `extraEnv:{ATLAS_VAR_X:'hi'}` prints `hi`.
- Engine test: a script node labelled `probe`, with the mock `runNamedCommand` returning `outputs:{tf:'net10.0'}`, leaves the run's vars at `{tf:'net10.0','probe.tf':'net10.0'}`.
- Engine test: an agent step finished with `outcome_outputs {x:'1'}` leaves `x='1'` in the vars.

- [ ] **Step 2: Run them and see them fail**

Run: `pnpm -F @atlas/api exec vitest run src/services/workflow-vars.test.ts src/services/run-outcome-parser.test.ts src/services/verification-gate.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement**

- `GateResult` gains `outputs?: Record<string,string>`.
- `runNamedCommand` creates a temp file, sets `ATLAS_OUTPUT`, reads it after the command with `parseOutputLines`, and deletes it.
- The engine passes `varsEnv(await loadRunVars(run.id))` as `extraEnv`.
- `onStepFinished` merges `outcome_outputs` before routing.

- [ ] **Step 4: Run the tests**

Same command, plus `src/services/workflow-engine.integration.test.ts -t "run variables"`.
Expected: PASS.

- [ ] **Step 5: Commit**

Message: `feat(api): workflow run variables from script output files and agent outcomes`

---

### Task 4: Condition step

**Files:**
- Modify: `packages/api/src/services/workflow-engine.ts:512` (`goTo`), and add `runConditionNode`.
- Test: `workflow-engine.integration.test.ts` (`describe('condition step')`)

**Interfaces:**
- Consumes: `parseConditionExpression` and `evaluateCondition` (Task 1), and `loadRunVars` (Task 3).
- Produces: `goTo` handles `condition`. `recordRunEvent` gets a new overload for kind `'condition'` (it stores the expression, the value and the result in the event's `reason` text).

- [ ] **Step 1: Write the failing tests**

- Vars `{status:'200'}` with the expression `status == 200` → the next node is the pass target.
- Vars `{status:'500'}` → the fail target, and `loop_count` goes up by 1.
- Missing var → the run is `waiting_for_owner` with `parkKind === 'missing_var'` and a reason naming `status`.
- Past `max_loops` → a `loop_limit` park.

- [ ] **Step 2: Run them**

Expected: FAIL.

- [ ] **Step 3: Implement `runConditionNode(run: RunRow, node: IWorkflowNode): Promise<void>`**

- Set `current_node_id`.
- Evaluate the condition.
- On a missing var, call `park(..., 'missing_var')`.
- On false, follow the fail edge using the same loop-budget block as `executeScriptCheck`. Extract that block into `followFail(run, node, why)` and reuse it in both places.
- On true, `goTo(passTarget)`.

- [ ] **Step 4: Run the tests**

Expected: PASS.

- [ ] **Step 5: Commit**

Message: `feat(api): condition workflow step`

---

### Task 5: HTTP and Extract steps (in-process)

**Files:**
- Create: `packages/api/src/services/workflow-actions.ts`
- Modify: `workflow-engine.ts` (`goTo` → `runActionNode`)
- Test: `workflow-actions.test.ts` (uses a real local `http.createServer` and temp files) and `workflow-engine.integration.test.ts` (`describe('http and extract steps')`, with `workflow-actions.js` mocked)

**Interfaces:**
- Consumes: `renderTemplate` and `secretRefs` (Task 1), and `mergeRunVars` (Task 3).
- Produces:
  - `type ActionResult = { kind: 'pass'|'fail'; vars: Record<string,string>; summary: string } | { kind: 'unavailable'; reason: string }`
  - `runHttpAction(spec: NonNullable<IWorkflowNode['http']>, vars: Record<string,string>, secrets: Record<string,string>): Promise<ActionResult>`:
    - It writes the vars `status` and `body`, plus every `pick` key from a dot-path into the JSON body.
    - It returns pass on 2xx, or always pass when `route_on_status === false`.
    - A network error or timeout returns `unavailable`. That follows ADR 0020: it is never `fail`.
  - `runExtractAction(spec: NonNullable<IWorkflowNode['extract']>, repoPath: string): Promise<ActionResult>`:
    - It globs `file` with `node:fs` `glob`, limited to the repo, and rejects `..` and absolute paths.
    - Mode `regex`: the first capture group of the first match.
    - Mode `json`: a dot-path.
    - Mode `xml`: the text of the first element whose tag name equals `pattern` (a tag name, not full XPath; the label in the inspector says so).
    - Found → pass with `{[var]: value}`. Not found → fail.
  - `resolveSecrets(projectId: string, names: string[]): Promise<Record<string,string>>`. It reads project credentials by name. An unknown name returns `unavailable`.
- How the engine handles these steps:
  - It merges the result vars with prefix `node.label` and `alsoUnprefixed: true`.
  - Extract runs once per repo in `runRepos`. With several repos, the vars are also prefixed by repo, and the step fails on the first repo where the value is not found.
  - It routes `pass` and `fail` through `followFail`, and parks on `unavailable` with `check_unavailable`.
  - It records a `run_gate_results` row (`command` = a one-line summary such as `GET https://…` or `extract TargetFramework from **/*.csproj`), so the run page shows it like a Script step.
  - It never logs secrets: the values are added to the redact list used by the script log.

- [ ] **Step 1: Write the failing tests**

- A local server returning 200 `{"version":{"name":"10"}}` with `pick:{ver:'version.name'}` → pass, and vars `{status:'200', body:…, ver:'10'}`.
- 500 → fail.
- 500 with `route_on_status:false` → pass.
- A closed port → `unavailable`.
- `timeout_s:1` against a server that sleeps 2 s → `unavailable`.
- A header `Authorization: Bearer {{secret:TOK}}` reaches the server with the secret's value, and the secret appears in none of the vars.
- Extract `xml` with `TargetFramework` on a fixture `.csproj` → `net8.0`.
- Regex `Version="([^"]+)"` → the captured value.
- JSON `sdk.version` on `global.json` → the value.
- No match → fail.
- `file:'../x'` → `unavailable` ("path leaves the repo").
- Engine test: an http node labelled `ping`, with the mock returning pass and `{status:'200'}`, leaves `ping.status` and `status` in the vars and advances to the pass target.

- [ ] **Step 2: Run them**

Expected: FAIL.

- [ ] **Step 3: Implement** using the interfaces above. HTTP uses global `fetch` with an `AbortSignal.timeout`.

- [ ] **Step 4: Run the tests**

Expected: PASS.

- [ ] **Step 5: Commit**

Message: `feat(api): HTTP request and Extract workflow steps`

---

### Task 6: Runner protocol v7: outputs and `step.exec`

**Files:**
- Modify: `packages/shared/src/runner-protocol/index.ts`
  - `RUNNER_PROTOCOL_VERSION = 7`
  - `ICommandRunPayload` gains `env?: Record<string,string>`
  - `ICommandRunResult` (non-`unavailable` variant) gains `outputs?: Record<string,string>`
  - `RunnerJobType` gains `'step.exec'`
  - New `IStepExecPayload = IRunnerCheckoutRef & { repo_id: string; action: { kind:'http'; spec; vars; secrets } | { kind:'extract'; spec } }` and `IStepExecResult = ActionResult` (copy the type into shared and have api import it from there)
- Modify:
  - `packages/runner/src/command.ts` (set `ATLAS_OUTPUT`, apply `env`, return `outputs`)
  - Create `packages/runner/src/step-exec.ts`. Move the pure `runHttpAction` and `runExtractAction` into `packages/shared/src/workflows/actions.ts` if they need no Node-only API beyond `fetch` and `fs`. Otherwise keep the copies in api and runner, both tested against the same fixtures. Choose the shared move if the shared coverage and test setup allow `fs`; check `packages/shared/vitest.config.ts`.
  - `packages/runner/src/jobs.ts` (dispatch `step.exec`)
  - `packages/api/src/services/runner-exec.ts` (`runnerStepExec(run, repo, action)`)
  - `workflow-engine.ts` (when `run.runner_id` is set, the action and script paths use the runner)
- Test: `packages/runner/src/command.test.ts`, `step-exec.test.ts`, `jobs.test.ts`; `packages/api/src/services/workflow-engine-runner.test.ts` (uses `tests/_fake-runner.ts`)

- [ ] **Step 1: Write the failing tests**

- The runner `command.run` with a command that writes `a=1` to `$ATLAS_OUTPUT` returns `outputs:{a:'1'}`.
- `step.exec` extract on a fixture checkout returns the value.
- Engine-runner test: a script step on a pinned runner (the fake runner returns `outputs:{x:'y'}`) leaves `x` in the vars.
- A runner that reports protocol 6 is refused, using the existing version-gate test pattern.

- [ ] **Step 2: Run them**

Run: `pnpm -F @atlas/runner test && pnpm -F @atlas/api exec vitest run src/services/workflow-engine-runner.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement** using the interfaces above.

- [ ] **Step 4: Run the tests**

Expected: PASS.

- [ ] **Step 5: Commit**

Message: `feat(runner): protocol 7 — step outputs and step.exec jobs`

---

### Task 7: For-each: start, schedule and route children

**Files:**
- Create: `packages/api/src/services/workflow-foreach.ts` (pure logic)
- Modify: `workflow-engine.ts`
  - `goTo` → `runForeachNode`
  - `startWorkflowRun` gains `opts.foreach`
  - `finishRun` (repo children deliver normally, then report back)
  - `park` (repo children report back and skip `waitOnChild` and `notifyOwner`)
- Test: `workflow-foreach.test.ts` (pure) and `workflow-engine.integration.test.ts` (`describe('for-each step')`)

**Interfaces:**
- Produces (pure, `workflow-foreach.ts`):
  - `type ChildState = 'pending'|'running'|'needs_attention'|'completed'|'skipped'|'cancelled'`
  - `childState(row: { status: WorkflowRunStatus; result: 'skipped'|null } | undefined): ChildState`. No row → `pending`. `running` → `running`. `waiting_for_owner` or `error` → `needs_attention`. `completed` with `result` → `skipped`. `completed` otherwise → `completed`. `cancelled` → `cancelled`.
  - `latestChildPerRepo(rows): Map<repoId, row>`. The newest by `started_at` wins, so a retried repo is judged by its latest child.
  - `planForeach(targets: string[], latest: Map<string,row>, maxParallel: number): { toStart: string[]; progress: IForeachProgress; done: boolean }`:
    - `toStart` is the pending repos in `targets` order, up to `maxParallel - running`.
    - `done` means no repo is pending or running.
  - `foreachVerdict(p: IForeachProgress): 'pass' | 'fail'`. The verdict is `pass` when `needs_attention + cancelled === 0`.
- Produces (engine):
  - `startWorkflowRun(workflowId, null, undefined, { foreach: { parentRunId, nodeId, repoId }, startedByUserId })`:
    - The workflow must have `input_kind === 'repo'` exactly when `opts.foreach` is set.
    - It inserts with `parent_workflow_run_id`, `parent_node_id`, `repo_id` and `repo_ids:[repoId]`. It copies the parent's `vars` plus `repo_id`, `repo_name` and `repo_url`.
    - It picks its own runner through the existing `!parent` path, prepares its own worktree on branch `<prefix>/wf/<child id prefix>`, and keeps the license and budget checks.
    - When it can't start, it throws `WorkflowStartError('conflict')`.
  - `onForeachChildDone(childRunId: string): Promise<void>`:
    - It holds `pg_advisory_xact_lock(hashtext('foreach:'+parentId))`.
    - It loads the parent. If the parent is not `running` on that node, it does nothing.
    - It calls `runForeachNode(parent, node)` again.
  - `runForeachNode(run, node)`:
    - Targets: `node.repo_ids` that still exist in the project, or else all project repos. Zero targets → park `foreach_failed` with "No repos to run on".
    - It plans with `planForeach` and starts `toStart`. A `conflict` leaves the repo pending (Review Focus 1); any other error marks the parent's park.
    - When `done`, it merges the parent vars `foreach.<node.id>.completed|skipped|failed` (failed = needs_attention + cancelled).
    - On `pass`, it goes to the pass target.
    - On `fail`, it follows the fail edge, or with no fail edge parks `foreach_failed` with `"<n> of <total> repos need you"`. It notifies the Owner once (Call 11).
  - `finishRun` for a repo child (`run.repo_id !== null`):
    - An End with `result:'skipped'` → mark the run `completed`, `result:'skipped'`, no delivery, clean up the worktree.
    - Otherwise use the normal `deliver` path.
    - Either way, call `onForeachChildDone` afterwards. Never call `finishChildRun`.
  - `park` for a repo child: it parks the child as today, without `notifyOwner`, then calls `onForeachChildDone`.
  - `tickWorkflowDispatch` also calls `runForeachNode` for every `running` parent whose current node is a `foreach`. That is the retry for pending repos (Call 6).

- [ ] **Step 1: Write the failing tests**

Pure tests (`workflow-foreach.test.ts`):
- `childState` maps every status as listed above.
- `planForeach` over 3 targets, max 2, nothing started → `toStart` is the first 2.
- With 1 running and 1 completed → `toStart` is the third.
- `foreachVerdict` gives `fail` when there is one `needs_attention`.

Engine tests (a project with repos r1, r2 and r3; parent graph Start → foreach(`wf-child`, max 2) → End; child graph Start → script `probe` (fail → End `result:'skipped'`) → agent → End):
- `runs two children then the third and passes when all complete`.
- `a child whose filter fails is skipped and opens no PR` (`openPullRequest` not called for it, `result === 'skipped'`).
- `a parked child frees its slot and the parent routes to fail when done`: the parent has a fail edge to an owner node.
- `with no fail edge the parent parks foreach_failed with a count`.
- `keeps a repo pending when its child cannot start yet`: mock `startWorkflowRun` for r3 to throw conflict once; after `tickWorkflowDispatch`, r3 has started.
- `concurrent child finishes start one replacement each and route once`: call `onForeachChildDone` for two children with `Promise.all`; exactly one new child starts and the parent leaves the node once.
- `parks when there are no repos to loop over`.
- `child notifications are not sent; parent notifies once` (check `sendExternal` calls).

- [ ] **Step 2: Run them**

Run: `pnpm -F @atlas/api exec vitest run src/services/workflow-foreach.test.ts src/services/workflow-engine.integration.test.ts -t "for-each"`
Expected: FAIL.

- [ ] **Step 3: Implement** using the interfaces above.

- [ ] **Step 4: Run the tests**

Expected: PASS. Then run the whole engine suite to confirm no regressions in sub-tasks or delivery.

- [ ] **Step 5: Commit**

Message: `feat(api): for-each workflow step runs a child per repo in parallel`

---

### Task 8: For-each: stop, resume, retry, reconcile and bulk actions

**Files:**
- Modify:
  - `workflow-engine.ts` (`cancelWorkflowRun:1800`, `resumeWorkflowRun:1140`, `reconcileWorkflowRuns:1865`)
  - `packages/api/src/routes/workflows.ts` (new routes)
  - `packages/api/src/services/workflows.ts` (run detail builder near `:727`)
- Test: `workflow-engine.integration.test.ts` and `routes/workflows.test.ts` (or the existing route test file for workflows)

**Interfaces (Produces):**
- `cancelWorkflowRun(parentId)` also cancels every live child (`running` or `waiting_for_owner`) for which `parent_workflow_run_id = parentId AND repo_id IS NOT NULL`. A cancelled child's `onForeachChildDone` returns early because the parent is no longer running.
- Resuming a parent parked `foreach_failed` starts a new child for each repo whose latest child is `needs_attention` or `cancelled`. Before it does, it cancels any `waiting_for_owner` ones. Then it calls `runForeachNode` again.
- `reconcileWorkflowRuns` calls `runForeachNode` for `running` foreach parents with no live child and no pending repo. That is the safety net for a missed callback.
- `POST /api/workflow-runs/:id/foreach/cancel-waiting` → cancels the parent's `waiting_for_owner` repo children and returns `{cancelled: number}`.
- `POST /api/workflow-runs/:id/foreach/retry-failed` → the same retry path as resume, and returns `{started: number}`.
- Both routes use the same authorization as the existing stop and resume routes. Match the path prefix to the existing run routes in `routes/workflows.ts`.
- The run detail returns `foreach: IForeachProgress[]` (computed with `planForeach`, with `targets` filled in) and `repo_children` (each child's summary plus `repo_name`). Children don't appear in the generic `children` list.

- [ ] **Step 1: Write the failing tests**

- `stopping the parent cancels live children and starts no more`.
- `resuming a foreach_failed parent retries only repos that need attention`: the old child rows stay, and exactly one new child starts for each repo that needs attention.
- `reconcile routes a foreach parent whose children all finished`: insert terminal children directly, run `reconcileWorkflowRuns`, and the parent leaves the node.
- Route tests: `cancel-waiting` returns the count; `retry-failed` without permission → 403.
- The detail shows `foreach[0].skipped === 1` after a skipped child.

- [ ] **Step 2: Run them**

Expected: FAIL.

- [ ] **Step 3: Implement** using the interfaces above.

- [ ] **Step 4: Run the tests**

Expected: PASS.

- [ ] **Step 5: Commit**

Message: `feat(api): stop, resume, retry and reconcile for-each runs`

---

### Task 9: MCP and Assistant

**Files:**
- Modify: `packages/mcp/src/tools/workflows.ts` (`create_workflow` and `update_workflow` descriptions list the new step kinds; `get_workflow_run` returns `vars`, `foreach` and `repo_children`, with an optional `children_status?: 'pending'|'running'|'needs_attention'|'completed'|'skipped'|'cancelled'` filter applied to `repo_children` by `childState`)
- Test: `packages/mcp/src/tools/catalog.test.ts` (update the rows of changed tools) and `packages/mcp/src/tools/workflows.test.ts`

- [ ] **Step 1: Write the failing tests**

- `create_workflow` with `steps:[{foreach:'wf-child', max_parallel:3}]` sends a graph that contains a foreach node with `max_parallel: 3`.
- `get_workflow_run` with `children_status:'needs_attention'` returns only those children.

- [ ] **Step 2: Run them**

Run: `pnpm -F @atlas/mcp test`
Expected: FAIL.

- [ ] **Step 3: Implement**

- [ ] **Step 4: Run with coverage**

Expected: PASS, 100%.

- [ ] **Step 5: Commit**

Message: `feat(mcp): build and inspect for-each, condition, http and extract workflows`

---

### Task 10: Web builder (palette, nodes, inspector)

**Files:**
- Modify (all in `packages/web/src/pages/workflows/`):
  - `NodePalette.tsx:11` (four chips: "For each repo", "Condition", "HTTP request", "Extract")
  - `WorkflowNodes.tsx:477` (`NODE_TYPES` gains four components)
  - `WorkflowInspector.tsx:367` (per-type panels)
  - `StartInspector.tsx` (the `repo` input kind, labelled "Once per repo (from a For-each step)")
  - `graph.ts`, `labels.ts`
- Test: `WorkflowInspector.test.tsx` and `WorkflowBuilder.test.tsx`

**What each piece shows:**
- **For-each node:** the loop workflow's name, "max N at once", and during a run a badge `completed+skipped / total`.
- **Condition node:** its expression, with handles labelled "true" (pass) and "false" (fail).
- **HTTP node:** `METHOD host/path`.
- **Extract node:** `var ← file`.
- **For-each inspector:** a loop-workflow picker listing only `input_kind:'repo'` workflows of the same project, plus a "New loop workflow" link that opens the create flow with `input_kind` preset. Also a repo multi-select (empty = "All repos") and max parallel (1–50).
- **Condition inspector:** an expression input showing `parseConditionExpression` errors inline, with help text listing the operators.
- **HTTP inspector:** method, URL, a headers key/value list, body, timeout, a "Route on status" toggle, and a pick list. Help text: "Use {{var}} for run variables and {{secret:NAME}} for project credentials".
- **Extract inspector:** file, mode, a pattern labelled "Tag name" in xml mode, and the var name.
- **End inspector:** a "Counts as skipped" checkbox, shown only when the workflow's `input_kind` is `repo`.

- [ ] **Step 1: Write the failing tests**

- Dropping a Condition chip adds a node of type `condition`.
- Typing `a ~= b` shows the parser's error.
- The For-each picker lists only repo-kind workflows.
- The End "Counts as skipped" checkbox is hidden for `input_kind:'item'`.

- [ ] **Step 2: Run them**

Run: `pnpm -F @atlas/web exec vitest run src/pages/workflows`
Expected: FAIL.

- [ ] **Step 3: Implement** following the existing Script node and inspector patterns.

- [ ] **Step 4: Run the tests**

Expected: PASS.

- [ ] **Step 5: Commit**

Message: `feat(web): builder support for for-each, condition, http and extract steps`

---

### Task 11: Web run page (For-each panel and variables)

**Files:**
- Modify: `packages/web/src/pages/workflows/WorkflowRunDetail.tsx` and `hooks/useWorkflows.ts` (the two bulk-action mutations)
- Test: `WorkflowRunDetail.test.tsx`

**What it shows:**
- **For-each panel:** one per foreach node.
  - A header with counts, plus "Cancel all waiting" and "Retry failed" buttons, each shown only when its count is above 0.
  - Filter tabs: All, Needs attention, Running, Skipped, Completed, Pending.
  - One row per repo: name, state badge, PR link, and a link to the child run.
  - Pending repos (no child yet) are listed by name from `IForeachProgress.targets` (Task 1), which Task 8's detail builder fills in.
- **Run variables:** a collapsible key/value table, hidden when empty.

- [ ] **Step 1: Write the failing tests**

- The panel renders 3 rows with the correct badges from a fixture.
- "Retry failed" calls the mutation.
- Clicking the "Skipped" tab shows only skipped rows.

- [ ] **Step 2: Run them**

Expected: FAIL.

- [ ] **Step 3: Implement**

- [ ] **Step 4: Run the tests**

Expected: PASS.

- [ ] **Step 5: Commit**

Message: `feat(web): for-each progress panel and run variables on the run page`

---

### Task 12: Template, ADR and docs

**Files:**
- Create:
  - `packages/api/src/marketplace/workflows/migrate-all-repos.json` (the parent)
  - `migrate-all-repos-loop.json` (the child, `input_kind:'repo'`)
  - Wire the pair into the template list the same way `delivery.json` resolves its sub-workflow by `marketplace_source_id`.
- Create: `docs/adr/00NN-foreach-condition-http-extract-steps.md`. Use the next free number, and amend ADR 0014's "Skipped" list with a pointer to it.
- Modify:
  - `.agents/data-model.md` (IWorkflow and IWorkflowRun fields, engine transitions)
  - `.agents/api-surface.md` (the two new routes, the runner protocol 7 job)
  - `.agents/pages/34-workflow-detail.md`
  - `.agents/pages/35-workflow-run.md`
  - The AGENTS.md workflow bullet (line ~122): one sentence on For-each children.
- Test: the existing marketplace template test (it validates every shipped graph). Add an assertion that `migrate-all-repos` instantiates both workflows and that the parent's foreach points at the child.

**The template:**
- **Loop child:**
  - Start → Extract `tf` (xml, `**/*.csproj`, tag `TargetFramework`, var `tf`; fail → End skipped)
  - → Condition `tf contains net8` (false → End skipped)
  - → Agent (the marketplace "Coder"; the prompt is left to the Owner)
  - → Script `build` with command `dotnet build && dotnet test` (fail → Agent)
  - → End.
- The template description tells the Owner to edit the condition, the agent and the command for other upgrades.
- Two different End nodes: the skipped End and the PR End.

- [ ] **Step 1: Write the failing template test**
- [ ] **Step 2: Run it and see it fail**
- [ ] **Step 3: Add the templates and write the ADR and docs**
- [ ] **Step 4: Run the full gate**

Run: `pnpm -w run gate`
Expected: PASS (typecheck, lint, knip, coverage, build).

- [ ] **Step 5: Commit**

Message: `feat: migrate-all-repos template; ADR and docs for new workflow steps`

---

### Final verification (after Task 12)
- `pnpm -w run gate` is green.
- Manual run on the local prod stack (see memory "Prod deploy on this host"):
  - Create a project with 3 small repos, two on `net8.0` and one not.
  - Install `migrate-all-repos` and start it.
  - Expected:
    - The For-each panel shows 2 running and then completed with PRs, and 1 skipped.
    - The parent run completes.
    - `get_workflow_run` over MCP returns the same counts.
