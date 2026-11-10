# Wave 2 — Always-on Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A queued Task finishes when its owner's laptop is closed, by falling back to a shared, headless `atlas-runner` that an org admin registered.

**Architecture:** A shared runner is an ordinary `runners` row with `user_id` NULL. Dispatch (`runnerFit`) tries the Task owner's runners first, then shared runners, and only for projects an org admin has opted in. Workflows can require runner labels. Nothing changes in the runner protocol: a headless machine registers with the existing device-code flow (the code is printed to the log, an org admin approves it as shared in the browser).

**Tech Stack:** TypeScript strict, Fastify + Kysely + Knex + Postgres (`@atlas/api`), React + MUI (`@atlas/web`), `@atlas/runner` (Node 22), Vitest, Docker, systemd.

**Spec:** `docs/superpowers/specs/2026-11-10-enterprise-ready-campaign.md` (Wave 2). Waves 0 and 1 have landed: line numbers below are from before them, so find each place by the quoted name, not the number.

## Shared changes (approving this plan approves these)

`packages/shared/src/runner-protocol/index.ts`
- `IRunner.user_id: string | null` (was `string`); `IRunner.user_display_name: string | null` (was `string`); new `IRunner.labels: string[]`.
- `RUNNER_PROTOCOL_VERSION` stays `2`: no message or payload changes.

`packages/shared/src/schemas/index.ts`
- New `RunnerLabelsSchema = z.array(z.string().regex(/^[a-z0-9][a-z0-9._-]{0,39}$/)).max(10)`.
- `RunnerApproveSchema` gains `shared: z.boolean().optional()` and `labels: RunnerLabelsSchema.optional()`, with `.refine((b) => !b.labels || b.shared === true, 'labels are for shared runners')`.
- New `UpdateRunnerSchema = z.object({ labels: RunnerLabelsSchema.optional(), max_parallel_jobs: z.number().int().min(1).max(32).optional() }).strict()` and `type UpdateRunnerInput`.
- `UpdateProjectSchema` gains `shared_runners: z.boolean().optional()`.

`packages/shared/src/workflows/index.ts`
- `IWorkflow.runner_labels: string[]`; `WorkflowFieldsSchema.runner_labels: RunnerLabelsSchema` (so both Create and Update accept it, optional).

`packages/shared/src/types/index.ts`
- `IProject.shared_runners: boolean`.
- `AuditAction` gains `'runner.update'` and `'project.shared_runners'`.

## Decisions made here (change any)

1. **PRs from a shared runner are authored by the account logged in on that machine** (a bot), commits carry that machine's git identity, and AI usage bills to that machine's key. Atlas still records the run's cost against the Task and its owner (the run token acts as the Task owner, unchanged).
2. **Shared runners are off per project until an org admin turns them on** (`projects.shared_runners`, default false; only an org admin may change it, not a project admin). Reason: every project that can land on a shared machine shares one OS user there, so a Script step from one project can read another's clone and the bot's tokens. No per-team or per-runner allow-list in this wave.
3. **Which work may use a shared runner:** queued Tasks, a manual "Start now" of a Task, and scheduled project runs (all three go through `runnerFit`). **Never:** terminals, Run-now, agent tests, manual memory regeneration, reveal, the folder picker. Those are one person's interactive work; on a shared machine they would be a shell holding the org's GitHub token and other projects' code. Memory regeneration that follows a run keeps using that run's runner, shared or not.
4. **Owner first:** among runners that can take the Task and have a free slot, the owner's always wins over a shared one, then fewest running Tasks. A busy owner runner does not hold the Task back when a shared one is free.
5. **A Task with no owner** runs on a shared runner when its project allows them; otherwise it waits as today.
6. **Labels are set by org admins only**, on any runner (shared or personal). A workflow's required labels must all be present on the runner. Labels steer; they are not an access control (a project admin can type any label on a workflow).
7. **`max_parallel_jobs` means "Tasks running at once on this runner"** (top-level workflow runs in `running`). Interactive work never counts against it and is never limited by it. Org admins can now edit it (1–32); the UI calls it "Tasks at once".
8. **Members do not see shared runners** on My runners. Org admins see them on Admin → Runners. The Queue's wait reason is how a member learns a Task is waiting.
9. **Headless registration reuses the device code:** `configure` prints the link and code to stdout (`docker logs` / the SSH session) and waits 10 minutes; an org admin opens the link on any machine and ticks "Shared runner". No registration token, no new endpoint.
10. **PR state with no server credential:** read through the owner's runner, else through the runner that ran the Task's latest run (the shared one), when online.
11. **CLI availability** (`/api/cli/availability`) now also counts online shared runners, so a member with no runner of their own is not told every CLI is missing.
12. **Workflow export bundles do not carry `runner_labels`** (labels are install-specific).
13. `configure`'s last line becomes `Runner "<name>" is connected. Config: <file>` (it said "connected to your account", untrue for a shared runner).

## Global Constraints

- Branch: `feat/wave-2-always-on` off `main` after Wave 1 merged. One commit per task.
- `packages/shared` changes are exactly the list above. Anything else in shared: stop and ask.
- Migration and ADR numbers: take the next free number at the time (`ls packages/api/src/db/migrations docs/adr`). Written here as `0NN_shared_runners.ts` and ADR `00NN`. Never edit an existing migration.
- Do not touch Wave 1's `assertWithinBudget()` gate, `dispatchOrder`, or the shape of its per-Task wait reasons. Only the reason *strings* that `runnerFit` returns change here.
- No new dependency. No pools, autoscaling or runner priorities.
- No `any` or `!` without a WHY comment; named exports only; no comments that say what code does.
- `.agents/` docs change in the same commit as the behaviour they describe.
- Tests: only the changed files' tests plus the one e2e named in the task. API unit tests need their own DB: set `DATABASE_URL` and `TEST_DATABASE_URL=…/atlas_wave2_test`. e2e runs one at a time. Never kill processes by port or name; ports 4100/4101 are the user's dev servers.
- Never stage `e2e-logs/`, `test-results/`, `.atlas/` or screenshots.
- End every commit message with `Co-Authored-By: Claude <noreply@anthropic.com>`.

## Dropped

- **A one-time registration token for headless machines.** `configure` already prints the code and polls for 10 minutes without a TTY (`packages/runner/src/configure.ts`), and `runner-process.e2e.ts` drives it exactly that way (reads the code from stdout). Decision 9.
- **A `RUNNER_PROTOCOL_VERSION` bump.** The runner behaves identically whether or not it has an owner; the server alone decides what to send it.
- **A new audit action for register and revoke.** `runner.register` gains `detail.shared` and `detail.labels`; `runner.revoke` is unchanged (the actor is the org admin). Only label / slot edits and the project switch need new actions.
- **Per-team or per-runner project allow-lists, and an alert to admins when a shared runner goes offline.** Admin → Runners shows status; add when a customer asks.

## Every reader of a runner's owner (audited 2026-11-10)

| Place | Today | Wave 2 |
|---|---|---|
| `services/runners.ts` `approveDeviceCode` (lookup + insert) | `user_id = approver` | Task 2: shared branch, `user_id` NULL |
| `services/runners.ts` `RunnerRow.user_id` | `string` | Task 1: `string \| null` |
| `services/runners.ts` `runnerByToken` | inner join `users`, user active | Task 2: left join; owner-less passes |
| `services/runners.ts` `listRunners` | inner join `users` | Task 1: left join (else shared rows vanish) |
| `services/runners.ts` `revokeRunnersOf` | `user_id = deactivated user` | unchanged: never matches NULL (Task 2 test) |
| `services/runner-exec.ts` `runnerFit` | `r.user_id = userId` | Task 3: owner's, then shared |
| `services/runner-exec.ts` `userRunner` | `r.user_id = userId` | unchanged: personal only (Task 4 test) |
| `services/runner-local.ts` `revealOnRunner` | `r.user_id = userId` | unchanged: personal only |
| `services/runner-local.ts` `runnerCliAvailability` | `user_id = userId` | Task 3: also `user_id IS NULL` |
| `services/authz.ts` `store.userId = p.runner.user_id` | `string` | unchanged code; the store already holds `string \| null` (confirm by typecheck) |
| `services/authz-routes.ts` `ownRunner` (`DELETE /api/runners/:id`) | owner or org admin | unchanged code: NULL owner leaves org admin only (Task 2 test) |
| `services/authz-routes.ts` `ownRunnerOnly` (`GET /api/runners/:id/fs`) | owner only | unchanged code: NULL owner means nobody, 404 (Task 4 test) |
| `services/external-links.ts` `syncPrStates` (`userRunner(item.owner_user_id)`) | owner's runner | Task 4: then the latest run's runner |
| `services/workflow-engine.ts` three `pickRunner` calls (`startWorkflowRun`, scheduled project run, `startReadyItems`) | owner / starter / `run_as_user_id` | Task 3: pass the project id |
| `services/workflow-queue.ts` `runnerFit(owner, workflow)` | per owner | Task 3: pass the Task's project id |
| `packages/api/tests/_fake-runner.ts` `makeRunner` | always a user | Task 1: `makeSharedRunner` |
| `packages/web/src/pages/Runners.tsx` `r.user_display_name` | string | Task 6 |

`routes/cli-sessions.ts` and `routes/cli-availability.ts` match a grep for `user_id` near "runner" but read `cli_sessions.user_id` and the run token's user, not a runner's owner. No change.

## Review Focus

1. Owner's runner online but full, project allows shared, a shared runner is free: the Task starts on the shared runner instead of waiting (Task 3, test b).
2. A member posts `approve` with `shared: true`: 403, no runner row, the code stays pending (Task 2, test b).
3. A Task with no owner: runs on a shared runner in an allowed project, waits with `no runner online` in any other (Task 3, test e).
4. The org admin who approved a shared runner is deactivated: the runner still connects and is not revoked (Task 2, test e).
5. A member names a shared runner for a terminal, the folder picker, or Run-now: 404 / "No runner online", never a shell on the shared machine (Task 4, tests c and d; Task 3, "userRunner is personal").

---

### Task 1: Storage and types (no behaviour change)

**Files:**
- Create: `packages/api/src/db/migrations/0NN_shared_runners.ts`
- Modify: `packages/api/src/db/types.ts` (`RunnersTable`, `WorkflowsTable`, `ProjectsTable`), the five shared files listed under "Shared changes", `packages/api/src/services/runners.ts` (`RunnerRow`, `listRunners`), `packages/api/src/services/workflows.ts` (row mapper ~line 40, `create` ~line 333), `packages/api/src/services/projects.ts` (row mapper), `packages/api/tests/_fake-runner.ts`, `packages/web/src/test-utils/workflowFixtures.ts`, runner/project fixtures in `packages/web/src/pages/Runners.test.tsx` and `packages/web/src/components/RunnerPicker.test.tsx`
- Test: `packages/shared/src/schemas/schemas.test.ts`
- Docs: `.agents/data-model.md` (runners, workflows, projects, `AuditAction` list), `.agents/api-surface.md` (migrations index)

**Interfaces:**
- Produces: the shared types and schemas above; `RunnerRow { id: string; user_id: string | null; name: string; max_parallel_jobs: number }`; `makeSharedRunner(name = 'build-01', labels: string[] = []): Promise<RunnerRow>` in `_fake-runner.ts` (inserts with `user_id: null`).

- [ ] **Step 1: Write the failing shared tests** in `schemas.test.ts`:

```ts
describe('runner labels', () => {
    it('accepts lowercase labels', () => expect(RunnerLabelsSchema.parse(['linux', 'gpu-a10', 'eu.west_1'])).toHaveLength(3));
    it.each([['GPU'], ['has space'], ['-lead'], ['']])('rejects %j', (bad) => expect(RunnerLabelsSchema.safeParse([bad]).success).toBe(false));
    it('rejects more than 10', () => expect(RunnerLabelsSchema.safeParse(Array.from({ length: 11 }, (_, i) => `l${i}`)).success).toBe(false));
    it('approve: labels need shared', () => {
        expect(RunnerApproveSchema.safeParse({ user_code: 'AAAA-BBBB', approve: true, labels: ['x'] }).success).toBe(false);
        expect(RunnerApproveSchema.safeParse({ user_code: 'AAAA-BBBB', approve: true, shared: true, labels: ['x'] }).success).toBe(true);
        expect(RunnerApproveSchema.safeParse({ user_code: 'AAAA-BBBB', approve: true }).success).toBe(true);
    });
    it('UpdateRunnerSchema bounds max_parallel_jobs to 1–32 and refuses unknown keys', () => {
        expect(UpdateRunnerSchema.safeParse({ max_parallel_jobs: 33 }).success).toBe(false);
        expect(UpdateRunnerSchema.safeParse({ max_parallel_jobs: 0 }).success).toBe(false);
        expect(UpdateRunnerSchema.safeParse({ name: 'x' }).success).toBe(false);
    });
    it('workflow and project schemas take the new fields', () => {
        expect(UpdateWorkflowSchema.parse({ runner_labels: ['gpu'] })).toEqual({ runner_labels: ['gpu'] });
        expect(UpdateProjectSchema.parse({ shared_runners: true })).toEqual({ shared_runners: true });
    });
});
```

- [ ] **Step 2:** Run `pnpm -F @atlas/shared exec vitest run src/schemas/schemas.test.ts -t "runner labels"`. Expected: FAIL (names not exported).
- [ ] **Step 3:** Make the shared changes exactly as listed. Run the same command. Expected: PASS.
- [ ] **Step 4: Migration.** `up`:

```sql
ALTER TABLE runners ALTER COLUMN user_id DROP NOT NULL;
ALTER TABLE runners ADD COLUMN labels text[] NOT NULL DEFAULT '{}';
CREATE UNIQUE INDEX runners_shared_name_unique ON runners (name) WHERE user_id IS NULL;
ALTER TABLE workflows ADD COLUMN runner_labels text[] NOT NULL DEFAULT '{}';
ALTER TABLE projects ADD COLUMN shared_runners boolean NOT NULL DEFAULT false;
```

`runners_user_name_unique UNIQUE (user_id, name)` stays: Postgres treats NULLs as distinct, so it keeps guarding personal runners and the partial index guards shared ones. A personal and a shared runner may share a name. `down`, in this order: `DELETE FROM runners WHERE user_id IS NULL`; drop `projects.shared_runners`, `workflows.runner_labels`, the index and `runners.labels`; `ALTER COLUMN user_id SET NOT NULL`. Header comment says why the delete (an owner-less row cannot exist under the old schema).
- [ ] **Step 5:** `db/types.ts`: `RunnersTable.user_id: StrN`, `labels: ColumnType<string[], string[] | undefined, string[]>` (the `oidc_allowed_domains` pattern); same type for `WorkflowsTable.runner_labels`; `ProjectsTable.shared_runners` like the other booleans there.
- [ ] **Step 6:** Mappers only: `listRunners` uses `leftJoin('users as u', …)` and selects `r.labels`; the workflow row mapper adds `runner_labels`, `workflowsService.create` inserts `runner_labels: input.runner_labels ?? []`; the project mapper adds `shared_runners`. Add `makeSharedRunner`. Add the new fields to the web fixtures so web typechecks.
- [ ] **Step 7:** Run `pnpm -r typecheck`. Expected: clean. A type error at any other reader of `RunnerRow.user_id` or `IRunner.user_id` is a reader missing from the audit table above: stop and report it.
- [ ] **Step 8:** Update the two docs. Commit: `feat: storage for shared runners, runner labels and the project switch`.

---

### Task 2: An org admin registers, labels and revokes a shared runner

**Files:**
- Modify: `packages/api/src/services/runners.ts` (`approveDeviceCode`, `runnerByToken`; new `updateRunner`), `packages/api/src/routes/runners.ts` (approve handler; new PATCH), `packages/api/src/services/authz-routes.ts` (one rule)
- Test: `packages/api/src/routes/runners.test.ts`
- Docs: `.agents/api-surface.md` (`routes/runners.ts` table, services index row for `runners.ts`)

**Interfaces:**
- Consumes: `RunnerApproveSchema`, `UpdateRunnerSchema`, `makeSharedRunner` (Task 1).
- Produces:
  - `approveDeviceCode(code: string, userId: string, approve: boolean, ip: string | null, shared: { labels: string[] } | null = null): Promise<{ runner_id: string } | null>`
  - `updateRunner(id: string, patch: UpdateRunnerInput, actorUserId: string, ip: string | null): Promise<IRunner>` (404 `Runner not found` when missing)
  - `PATCH /api/admin/runners/:id` → `IRunner`, rule `org_admin`.

- [ ] **Step 1: Write the failing tests** in a new `describe('shared runners')`, reusing the file's `deviceCode`, `poll` and `approve` helpers (give `approve` an optional `extra` payload argument):

```ts
it('a) an org admin approves a code as shared: no owner, labels kept, audited', async () => {
    const { user: admin, cookie } = await createTestUser({ org_role: 'admin' });
    const code = await deviceCode('build-01');
    expect((await approve(cookie, code.user_code, true, { shared: true, labels: ['linux', 'gpu'] })).statusCode).toBe(200);
    const row = await testDb.selectFrom('runners').selectAll().where('name', '=', 'build-01').executeTakeFirstOrThrow();
    expect(row).toMatchObject({ user_id: null, labels: ['linux', 'gpu'] });
    const audit = await testDb.selectFrom('audit_log').select(['action', 'user_id', 'target_id', 'detail']).execute();
    expect(audit).toEqual([{ action: 'runner.register', user_id: admin.id, target_id: row.id, detail: { name: 'build-01', shared: true, labels: ['linux', 'gpu'] } }]);
});
it('b) a member cannot approve as shared', async () => {
    const { cookie } = await createTestUser();
    const code = await deviceCode('build-01');
    const res = await approve(cookie, code.user_code, true, { shared: true });
    expect(res.statusCode).toBe(403);
    expect(await testDb.selectFrom('runners').select('id').execute()).toEqual([]);
    expect(await poll(code)).toEqual({ status: 'pending' });
});
it('c) re-approving a shared name rotates its token: one row, new labels, un-revoked', async () => { /* approve build-01 twice as shared, revoke between; expect 1 row, revoked_at null, labels of the 2nd call, old token → 401 on GET /api/runners/connect */ });
it('d) a shared and a personal runner may share a name', async () => { /* admin approves "box" personal, then "box" shared → 2 rows */ });
it('e) deactivating the approving admin leaves the shared runner connected-capable', async () => {
    // approve as shared, then a second org admin deactivates the first through the admin users route (the path that calls `revokeRunnersOf` in services/users.ts)
    expect(await runnerByToken(token)).toMatchObject({ user_id: null });
    expect((await testDb.selectFrom('runners').select('revoked_at').executeTakeFirstOrThrow()).revoked_at).toBeNull();
});
it('f) only an org admin revokes a shared runner', async () => { /* member DELETE → 404 'Runner not found'; admin DELETE → 204, audit runner.revoke */ });
it('g) PATCH /api/admin/runners/:id sets labels and slots, audited; members get 403', async () => {
    const res = await app.inject({ method: 'PATCH', url: `/api/admin/runners/${id}`, headers: { cookie: adminCookie, origin: TEST_ORIGIN }, payload: { labels: ['mac'], max_parallel_jobs: 6 } });
    expect(res.json()).toMatchObject({ id, labels: ['mac'], max_parallel_jobs: 6 });
    // audit row: action 'runner.update', target_id id, detail { labels: { from: ['linux'], to: ['mac'] }, max_parallel_jobs: { from: 2, to: 6 } }
    // payload { labels: ['BAD LABEL'] } → 400; unknown id → 404; member cookie → 403
});
it('h) GET /api/runners (mine) never lists a shared runner; GET /api/admin/runners lists it with user_id null and user_display_name null', async () => {});
```

- [ ] **Step 2:** Run `pnpm -F @atlas/api exec vitest run src/routes/runners.test.ts -t "shared runners"`. Expected: FAIL.
- [ ] **Step 3:** Implement.
  - Route `POST /api/runners/approve`: `const user = body.shared ? requireOrgAdmin(req) : requireUser(req)`; pass `body.shared ? { labels: body.labels ?? [] } : null`.
  - `approveDeviceCode` with `shared`: the existing-row lookup is `user_id IS NULL AND name = pending.name`; insert with `user_id: null, labels`; the rotate branch also sets `labels`. Audit detail is `{ name }` for personal (unchanged) and `{ name, shared: true, labels }` for shared.
  - `runnerByToken`: `leftJoin` users; `where((eb) => eb.or([eb('r.user_id', 'is', null), eb('u.status', '=', 'active')]))`. Update its doc comment: an owner-less runner depends on no user.
  - `updateRunner`: writes only the given fields; audit `runner.update` with a `{ from, to }` pair per changed field (the `org.update` shape); kicks dispatch (`kickWorkflowDispatch('runner_updated')`, lazily imported as `revokeRunner` imports `runner-rpc`) because more slots or a new label can start a waiting Task; returns the row through `listRunners`.
  - `authz-routes.ts`: `'PATCH /api/admin/runners/:id': 'org_admin'`.
- [ ] **Step 4:** Run `pnpm -F @atlas/api exec vitest run src/routes/runners.test.ts src/routes/auth-matrix.test.ts`. Expected: PASS (the matrix test fails on an unclassified route, so it proves the rule exists).
- [ ] **Step 5:** Update `.agents/api-surface.md`. Commit: `feat(api): org admins register, label and revoke shared runners`.

---

### Task 3: Dispatch falls back to a shared runner; labels; one meaning for slots

**Files:**
- Modify: `packages/api/src/services/runner-exec.ts` (`RUNNER_WAIT`, `runnerFit`, `pickRunner`, `userRunner`), `packages/api/src/services/workflow-engine.ts` (the three `pickRunner` calls and the manual-start error), `packages/api/src/services/workflow-queue.ts` (the `runnerFit` call), `packages/api/src/services/runner-local.ts` (`runnerCliAvailability`), `packages/api/src/services/workflows.ts` (`update`: also kick dispatch when `patch.runner_labels !== undefined`)
- Test: `packages/api/src/services/runner-exec.test.ts`, `packages/api/src/services/workflow-engine-runner.test.ts`, `packages/api/src/routes/workflow-queue.test.ts`, `packages/api/src/services/runner-local.test.ts`
- Docs: `.agents/architecture.md` (Runners: the dispatch block and the "P4" bullet), `.agents/api-surface.md` (`runner-exec.ts` services row, `/api/workflow-queue` row, `/api/cli/availability` row), `.agents/pages/13-queue.md`

**Interfaces:**
- Consumes: `makeSharedRunner`, `projects.shared_runners`, `workflows.runner_labels`, `runners.labels`.
- Produces:
  - `type FitWorkflow = { graph: IWorkflowGraph; raises_pr: boolean; push_code: boolean; runner_labels: string[] }`
  - `runnerFit(userId: string | null, workflow: FitWorkflow, projectId: string | null): Promise<{ runner_id: string } | { reason: string }>`
  - `pickRunner(userId: string | null, workflow: FitWorkflow, projectId: string | null): Promise<string | null>`
  - `RUNNER_WAIT.labels: (missing: string[]) => string` returning `` `no runner labelled ${missing.join(', ')}` ``. The four existing strings do not change.
  - `userRunner` signature unchanged.

The rule, in the order `runnerFit` applies it:

1. Shared runners are candidates only when `projectId` is set and that project has `shared_runners = true`.
2. Candidates = online, not revoked, and (`user_id = userId` when `userId` is set) or (`user_id IS NULL` when rule 1 allows). No candidates → `RUNNER_WAIT.none`.
3. Per candidate, the first thing it lacks: no capabilities → `none`; a required label it does not carry → `RUNNER_WAIT.labels(the missing ones)`; then, unless simulated, a missing CLI → `cli(name)`; then `gh` → `gh`. The label check comes before the `simulated` shortcut.
4. Among candidates lacking nothing and with `live < max_parallel_jobs`: an owned runner before a shared one, then fewest live runs.
5. No pick: `busy` if any candidate lacks nothing; else the first candidate's reason, owned candidates first.

- [ ] **Step 1: Write the failing tests.** `runner-exec.test.ts`: change the helper to `wf(graph = EMPTY, raises_pr = false, push_code = false, runner_labels: string[] = [])` and pass `'p1'` as the third argument in existing calls (insert project `p1` in `beforeEach`). New `describe('shared runners')` with `const allow = () => testDb.updateTable('projects').set({ shared_runners: true }).where('id', '=', 'p1').execute()`:

```ts
it('a) owner has no runner: a shared runner takes it only when the project allows', async () => {
    const s = await makeSharedRunner(); await connectFake(s);
    expect(await runnerFit(userId, wf(), 'p1')).toEqual({ reason: RUNNER_WAIT.none });
    await allow();
    expect(await runnerFit(userId, wf(), 'p1')).toEqual({ runner_id: s.id });
});
it('b) owner runner full, shared free: shared takes it', async () => {
    // owner runner max_parallel_jobs 1 with one running run; allow(); shared online
    expect(await pickRunner(userId, wf(), 'p1')).toBe(s.id);
});
it('c) both free: the owner’s runner wins even with more live runs', async () => {
    // owner runner max 5 with 2 running runs; shared with 0; allow()
    expect(await pickRunner(userId, wf(), 'p1')).toBe(own.id);
});
it('d) both full: busy', async () => { expect(await runnerFit(userId, wf(), 'p1')).toEqual({ reason: RUNNER_WAIT.busy }); });
it('e) a Task with no owner uses a shared runner in an allowed project and waits elsewhere', async () => {
    expect(await runnerFit(null, wf(), 'p1')).toEqual({ reason: RUNNER_WAIT.none });
    await allow();
    expect(await runnerFit(null, wf(), 'p1')).toEqual({ runner_id: s.id });
    expect(await runnerFit(null, wf(), null)).toEqual({ reason: RUNNER_WAIT.none });
});
it('f) a revoked or offline shared runner is not a candidate', async () => {});
it('g) required labels: every one must be on the runner', async () => {
    // own runner labels [], shared labels ['linux'], allow()
    expect(await runnerFit(userId, wf(EMPTY, false, false, ['linux']), 'p1')).toEqual({ runner_id: s.id });
    expect(await runnerFit(userId, wf(EMPTY, false, false, ['linux', 'gpu']), 'p1')).toEqual({ reason: 'no runner labelled gpu' });
    // SIMULATED_CAPS runners are still filtered by label (both runners here are simulated)
});
it('h) another person’s runner is never a candidate', async () => {});
```

  New `describe('userRunner is personal')`:

```ts
it('never returns a shared runner, named or not', async () => {
    const s = await makeSharedRunner(); await connectFake(s); await allow();
    await expect(userRunner(userId)).rejects.toMatchObject({ statusCode: 409, details: { code: 'no_runner' } });
    await expect(userRunner(userId, s.id)).rejects.toMatchObject({ statusCode: 404 });
});
it('ranks a person’s runners by running Tasks, the number max_parallel_jobs limits', async () => {
    // a: one running top-level workflow run, no runner_jobs; b: none, but 3 runner_jobs in 'running' (terminals)
    expect(await userRunner(userId)).toBe(b.id);
});
```

  (Check the `ApiError` field names against `utils/errors.ts` and match them; the existing tests in this file show the shape.)

  `workflow-engine-runner.test.ts`:

```ts
it('queued Task of an owner with no runner starts on a shared runner once the project allows it', async () => {
    // shared runner online with autoReply; Task ready + queued; dispatch → no run; set shared_runners true; dispatch
    expect(run).toMatchObject({ runner_id: shared.id, started_by_user_id: owner.id });
});
it('manual start names the real reason', async () => {
    // owner has no runner; allowed project; shared runner lacks the workflow's label
    await expect(startWorkflowRun(wfId, taskId)).rejects.toMatchObject({ code: 'conflict', message: 'No runner can take this now: no runner labelled gpu.' });
});
```

  The existing `'No runner online for Pat. Start `atlas-runner run` on their machine.'` assertion in that file must still pass unchanged.

  `workflow-queue.test.ts`: one test that an owner with no runner in an allowed project with a free shared runner has **no** wait reason, and one that a label nobody carries gives `no runner labelled gpu`. Use whatever field Wave 1 reports the reason in.

  `runner-local.test.ts`: `runnerCliAvailability(userId)` reports `claude` available when only an online shared runner has it.

- [ ] **Step 2:** Run `pnpm -F @atlas/api exec vitest run src/services/runner-exec.test.ts src/services/workflow-engine-runner.test.ts src/routes/workflow-queue.test.ts src/services/runner-local.test.ts`. Expected: the new tests FAIL (most at compile: third argument).
- [ ] **Step 3: Check first.** Open `workflow-queue.ts` as Wave 1 left it. If the wait reason is still produced by calling `runnerFit` (per owner or per Task), pass that Task's `project_id` and continue. If Wave 1 computes runner reasons anywhere other than `runnerFit`, stop and report: there must be one check.
- [ ] **Step 4:** Implement `runnerFit` per the five rules. Write the live-run count once as a module constant and use it in both `runnerFit` and `userRunner`:

```ts
/** What `max_parallel_jobs` limits: top-level workflow runs running on the runner. */
const LIVE_RUNS = sql<string>`(select count(*) from workflow_runs w where w.runner_id = r.id and w.status = 'running' and w.parent_workflow_run_id is null)`;
```

  `userRunner` keeps its filter (`r.user_id = userId`) and only swaps its `runner_jobs` count for `LIVE_RUNS`. Update both doc comments.
- [ ] **Step 5:** Callers. `startWorkflowRun`: call `runnerFit(userId, workflow, item?.project_id ?? workflow.project_id)`; on a reason equal to `RUNNER_WAIT.none` throw the two existing messages unchanged, on any other reason throw `new WorkflowStartError('conflict', `No runner can take this now: ${reason}.`)`. Scheduled project run: `pickRunner(wf.run_as_user_id, wf, wf.project_id)`. `startReadyItems`: add `runner_labels: string[]` to its `wf` parameter type and call `pickRunner(item?.owner_user_id ?? null, wf, item?.project_id ?? null)`. Fix the comments above these three that say "only on its owner's runner". `runnerCliAvailability`: add `user_id IS NULL` to its filter. `workflowsService.update`: add `patch.runner_labels !== undefined` to the condition that kicks dispatch.
- [ ] **Step 6:** Run the Step 2 command. Expected: PASS. Then `pnpm -F @atlas/api typecheck`.
- [ ] **Step 7:** Docs: architecture dispatch block becomes `pickRunner(Task owner, workflow, project) → owner's runners, then shared runners if the project allows · online · not revoked · carries the workflow's labels · running Tasks < max_parallel_jobs · CLIs (+gh logged in)`; list the fifth reason wherever the four are listed; `13-queue.md` states a Task waits only when neither the owner's nor an allowed shared runner fits.
- [ ] **Step 8:** Commit: `feat(api): Tasks fall back to shared runners; workflows can require runner labels`.

---

### Task 4: Project switch, PR follow-through, and the personal-only guards

**Files:**
- Modify: `packages/api/src/routes/projects.ts` (`PATCH /api/projects/:id`), `packages/api/src/services/external-links.ts` (`syncPrStates`, the `ownerRunner` closure)
- Test: `packages/api/src/routes/projects.test.ts`, `packages/api/src/services/external-links.test.ts`, `packages/api/src/routes/runners.test.ts`, `packages/api/src/routes/cli-sessions-runner.test.ts`
- Docs: `.agents/api-surface.md` (`PATCH /api/projects/:id` row; the `pr-state` sentence), `.agents/architecture.md` (the "PR state for a repo with no server credential" clause)

**Interfaces:**
- Consumes: `UpdateProjectSchema.shared_runners`, `requireOrgAdmin` (`services/principal.ts`), `isRunnerOnline` (`services/runner-rpc.ts`).
- Produces: `PATCH /api/projects/:id { shared_runners }` (org admins only for that field).

- [ ] **Step 1: Write the failing tests.**

`projects.test.ts`:

```ts
it('a) only an org admin sets shared_runners, and the change is audited once', async () => {
    // project admin (not org admin) PATCH { shared_runners: true } → 403 'Org admins only', column still false
    // the same project admin PATCH { name: 'x' } → 200 (other fields unaffected)
    // org admin PATCH { shared_runners: true } → 200, body.shared_runners === true
    // audit row: action 'project.shared_runners', target_id project id, detail { from: false, to: true }
    // org admin PATCH { shared_runners: true } again → 200 and no second audit row
});
```

`external-links.test.ts`, beside "no runner online: skipped silently":

```ts
it('b) owner has no runner: the PR is read through the runner that ran the Task', async () => {
    vi.mocked(userRunner).mockRejectedValue(new Error('no runner'));
    // insert a shared runner row and a completed top-level workflow_runs row for the item with runner_id = shared.id; connectFake(shared)
    // callRunner mock answers the gh.prView rpc as merged
    expect(vi.mocked(callRunner).mock.calls[0]?.[0]).toBe(shared.id);
    // link row: pr_state 'merged'
});
it('b2) that runner offline too: skipped, unchecked, retried next tick', async () => { /* no callRunner call, pr_state_checked_at null */ });
```

`runners.test.ts` and `cli-sessions-runner.test.ts`:

```ts
it('c) nobody browses a shared runner’s folders', async () => {
    // GET /api/runners/<shared id>/fs?op=home as member → 404; as org admin → 404
});
it('d) a terminal cannot be started on a shared runner', async () => {
    // POST /api/cli/sessions/standalone { folder_path, runner_id: <shared id> } as org admin → 404 'Runner not found'
});
```

- [ ] **Step 2:** Run `pnpm -F @atlas/api exec vitest run src/routes/projects.test.ts src/services/external-links.test.ts src/routes/runners.test.ts src/routes/cli-sessions-runner.test.ts`. Expected: a, b FAIL; b2, c, d PASS already (they pin behaviour the unchanged code gives; keep them).
- [ ] **Step 3:** Route: before `projectsService.update`, `if (body.shared_runners !== undefined) requireOrgAdmin(req)`; after it, when the value changed, `auditFrom(req, 'project.shared_runners', { type: 'project', id }, { from, to })` (the `project.team` lines just below are the pattern) and `void kickWorkflowDispatch('project_updated')`. If `projectsService.update` whitelists columns, add `shared_runners` to it.
- [ ] **Step 4:** `external-links.ts`: rename the closure to `prRunner`. It resolves to `userRunner(item.owner_user_id)`; when that rejects, to the `runner_id` of the item's most recent top-level `workflow_runs` row (`started_at desc`) if `isRunnerOnline` says so; else null. Rewrite the comment above it to say both.
- [ ] **Step 5:** Run the Step 2 command. Expected: PASS.
- [ ] **Step 6:** Update the docs. Commit: `feat(api): project switch for shared runners; PR state through the run's runner`.

---

### Task 5: A workflow can require runner labels

**Files:**
- Create: `packages/web/src/utils/runnerLabels.ts`, `packages/web/src/utils/runnerLabels.test.ts`
- Modify: `packages/web/src/pages/workflows/StartInspector.tsx` (after "Tasks in parallel"), `packages/web/src/pages/workflows/WorkflowBuilder.tsx` (the payload builder ~line 70)
- Test: `packages/web/src/pages/workflows/StartInspector.test.tsx`, `packages/api/src/routes/workflows.test.ts`
- Docs: `.agents/pages/34-workflow-detail.md` (StartInspector fields), `.agents/api-surface.md` (workflow create/update rows)

**Interfaces:**
- Produces: `parseRunnerLabels(text: string): string[]` — split on commas and whitespace, trim, lowercase, drop empties, dedupe, keep order. `formatRunnerLabels(labels: string[]): string` — `labels.join(', ')`. Task 6 uses both.

- [ ] **Step 1: Write the failing tests.**

```ts
// runnerLabels.test.ts
expect(parseRunnerLabels(' Linux, gpu  gpu,,')).toEqual(['linux', 'gpu']);
expect(parseRunnerLabels('')).toEqual([]);
expect(formatRunnerLabels(['linux', 'gpu'])).toBe('linux, gpu');

// StartInspector.test.tsx
it('edits required runner labels', ...);
//   render with wf.runner_labels ['linux'] → field "Runner labels" has value 'linux'
//   type ', GPU' and blur → onChange called with { runner_labels: ['linux', 'gpu'] }
it('hides Runner labels for a sub-task workflow', ...);
//   input_kind 'sub_task' → queryByLabelText('Runner labels') is null

// routes/workflows.test.ts
it('stores runner_labels and refuses a bad one', ...);
//   PATCH { runner_labels: ['gpu'] } → 200, body.runner_labels ['gpu']; GET returns it
//   PATCH { runner_labels: ['Has Space'] } → 400
//   POST create without the field → runner_labels []
```

- [ ] **Step 2:** Run `pnpm -F @atlas/web exec vitest run src/utils/runnerLabels.test.ts src/pages/workflows/StartInspector.test.tsx` and `pnpm -F @atlas/api exec vitest run src/routes/workflows.test.ts -t "runner_labels"`. Expected: web FAIL; the API test passes if Task 1 and Task 3 are in (keep it as the pin).
- [ ] **Step 3:** Implement. The field is a `TextField` (`label="Runner labels"`, `size="small"`, `fullWidth`) shown when `wf.input_kind !== 'sub_task'` (a sub-task's run uses its Task's runner). It holds its text in local state and calls `onChange({ runner_labels: parseRunnerLabels(text) })` on blur. Helper text, exact: `Only runners that carry every label run this workflow. Empty: any runner. Labels are set by an org admin on Admin → Runners.` Add `runner_labels: w.runner_labels` to the builder's payload.
- [ ] **Step 4: Export check.** Find the workflow export code (`grep -rn "bundle" packages/api/src/services/workflow*.ts`). If the exported workflow object is built field by field, `runner_labels` is already absent: add one assertion to its existing export test that the bundle JSON has no `runner_labels`. If it serialises the whole row, delete the key before writing and add the same assertion.
- [ ] **Step 5:** Run the Step 2 commands, then `pnpm -F @atlas/web typecheck && pnpm -F @atlas/web lint`. Expected: PASS.
- [ ] **Step 6:** Update the docs. Commit: `feat(web): workflows can require runner labels`.

---

### Task 6: Web — connect as shared, manage on Admin → Runners, project switch, Queue copy

**Files:**
- Modify: `packages/web/src/api/api.ts` (`runners.approve`, new `runners.update`), `packages/web/src/hooks/useRunners.ts` (`useApproveRunner`, new `useUpdateRunner`), `packages/web/src/pages/RunnerConnect.tsx`, `packages/web/src/pages/Runners.tsx`, `packages/web/src/pages/project/MembersTab.tsx`, `packages/web/src/hooks/useTeam.ts` (new `useSetProjectSharedRunners`, beside `useSetProjectTeam`), `packages/web/src/pages/Queue.tsx`
- Test: `packages/web/src/pages/Runners.test.tsx` (holds the Connect runner tests too), `packages/web/src/pages/project/MembersTab.test.tsx`, `packages/web/src/pages/Queue.test.tsx`, `e2e/pages/runners.spec.ts`
- Docs: `.agents/pages/42-runners.md`, `.agents/pages/43-runner-connect.md`, `.agents/pages/03-project-detail.md` (Members tab row and endpoints), `.agents/pages/13-queue.md`, `.agents/routes-map.md` (`/admin/runners` and `/runners/connect` rows: new hook and endpoint), `.agents/glossary.md` (add "Shared runner")

**Interfaces:**
- Consumes: `parseRunnerLabels`, `formatRunnerLabels` (Task 5); `PATCH /api/admin/runners/:id`, `approve` with `shared`/`labels` (Task 2); `shared_runners` on the project PATCH (Task 4).
- Produces: `api.runners.approve(userCode: string, approve: boolean, shared?: { labels: string[] })`; `api.runners.update(id: string, patch: UpdateRunnerInput): Promise<IRunner>`; `useUpdateRunner()` (invalidates `['runners']`).

Exact copy:

| Where | Text |
|---|---|
| Connect, checkbox (org admins only, hidden for members) | `Shared runner: no owner, runs Tasks for projects that allow shared runners` |
| Connect, labels field (only when ticked) | label `Labels`, helper `Comma-separated, for example: linux, gpu` |
| Connect, question when ticked | `Connect runner “<name>” on <hostname> as a shared runner?` |
| Connect, explanation when ticked | `It will run Tasks from every project that allows shared runners, with this machine’s git, GitHub and AI logins. Pull requests it opens are authored by the account logged in there. Only approve a code you just saw in that machine’s log.` |
| After a shared approve | navigate to `/admin/runners` (personal stays `/runners`) |
| Admin table, Person cell for a shared runner | Chip `Shared` |
| Admin table, under the runner name | one outlined Chip per label |
| Admin table, row button (admin scope only, hidden once revoked) | `Edit` |
| Edit dialog | title `Edit runner <name>`; fields `Labels` (same helper) and `Tasks at once` (number, 1–32, helper `Queued Tasks this runner works on at the same time`); buttons `Cancel`, `Save` |
| Admin page subtitle | `Every runner connected to this install: each person’s, and shared runners with no owner.` |
| Admin page, new card above the table | title `Add a shared runner`; body `A shared runner keeps Tasks moving when their owner’s machine is off. Install it on an always-on machine (Docker or systemd: see the install guide, section 6), then open the link it prints and tick “Shared runner”. Turn it on per project under Project → Members.` |
| My runners subtitle | `Queued Tasks you own run on your runners first. With none free, they wait, or run on a shared runner if the project allows it.` |
| Members tab, org admin | Switch `Allow shared runners`, helper `Tasks whose owner has no runner free run on the org’s shared runners. That machine then receives this project’s secrets for those Tasks, and its pull requests are authored by the shared account.` |
| Members tab, everyone else, only when on | `Shared runners may run this project’s Tasks.` |
| Queue alert | replace `Waiting for <owner>’s runner` with `Waiting for a runner for <owner>`, and the sentence after the reasons with `Their queued Tasks start when one of their runners, or a shared runner the project allows, is online and free` |

- [ ] **Step 1: Check first.** Read `Queue.tsx` and the Task rail as Wave 1 left them. If the two Queue strings above no longer exist in that form, apply the same wording change to whatever replaced them (owner-possessive → "a runner for <owner>"; mention shared runners once) and note the final strings in the commit body. Do not restructure Wave 1's UI.
- [ ] **Step 2: Write the failing tests.**

```ts
// Runners.test.tsx — Connect runner
it('a member sees no Shared runner checkbox', ...);            // queryByRole('checkbox', { name: /shared runner/i }) is null
it('an org admin approves as shared with labels', ...);
//   tick the checkbox, type 'Linux, gpu' in Labels, click Connect
//   expect(api.runners.approve).toHaveBeenCalledWith('KQ7M-2XPD', true, { labels: ['linux', 'gpu'] })
//   and the router lands on /admin/runners
it('a personal approve sends no shared argument', ...);        // toHaveBeenCalledWith('KQ7M-2XPD', true, undefined)
// Runners.test.tsx — All runners
it('shows a shared runner with a Shared chip and its labels', ...);   // row for user_id null: 'Shared', 'linux'
it('Edit saves labels and Tasks at once', ...);
//   click Edit on the row, set Labels 'mac', Tasks at once 6, Save
//   expect(api.runners.update).toHaveBeenCalledWith('r1', { labels: ['mac'], max_parallel_jobs: 6 })
it('My runners has no Edit button', ...);
// MembersTab.test.tsx
it('org admin toggles Allow shared runners', ...);             // api.projects.update called with (projectId, { shared_runners: true })
it('a project admin who is not an org admin sees no switch; sees the sentence only when on', ...);
// Queue.test.tsx
it('names the owner without calling the runner theirs', ...);  // getByText(/Waiting for a runner for Pat: no runner online/)
```

- [ ] **Step 3:** Run `pnpm -F @atlas/web exec vitest run src/pages/Runners.test.tsx src/pages/project/MembersTab.test.tsx src/pages/Queue.test.tsx`. Expected: new tests FAIL.
- [ ] **Step 4:** Implement with MUI components and theme tokens only. The edit dialog lives in `Runners.tsx` (one file, one use). The Members switch uses the project-update mutation `useSetProjectTeam` already wraps (`api.projects.update`); add a sibling `useSetProjectSharedRunners(projectId)` next to it in the same hook file, invalidating the same keys.
- [ ] **Step 5:** Run the Step 3 command, then `pnpm -F @atlas/web typecheck && pnpm -F @atlas/web lint`. Expected: PASS.
- [ ] **Step 6:** Add one e2e test to `e2e/pages/runners.spec.ts`, following the existing device-code test there: request a device code named `build-01`, open `/runners/connect?code=…` as the admin, tick **Shared runner**, type `linux`, **Connect**; expect `/admin/runners` to show row `runner-row-build-01` with `Shared` and `linux`. Run `pnpm exec playwright test e2e/pages/runners.spec.ts --project=chromium`. Expected: PASS.
- [ ] **Step 7:** Update the five docs. Commit: `feat(web): shared runners on Connect, Admin → Runners, project Members and the Queue`.

---

### Task 7: Headless packaging

**Files:**
- Create: `deploy/runner/Dockerfile`, `deploy/runner/entrypoint.sh` (mode 755), `deploy/runner/atlas-runner@.service`
- Modify: `packages/runner/src/configure.ts` (last-but-two log line), `packages/runner/src/configure.test.ts`, `packages/api/tests/runner-e2e/runner-process.e2e.ts` (the `register` helper's `toContain`), `docs/guide/install.md` (§6), `packages/runner/AGENTS.md`
- Docs: `.agents/architecture.md` (the "On-prem kit" and "Runner distribution" bullets), `.agents/release-readiness.md` (one manual row)

**Interfaces:**
- Container environment: `ATLAS_URL` (required), `ATLAS_RUNNER_NAME` (required), `ATLAS_RUNNER_WORKSPACE` (default `/home/node/work`), plus pass-through `GH_TOKEN`, `ANTHROPIC_API_KEY`, `GIT_AUTHOR_NAME`, `GIT_AUTHOR_EMAIL`, `GIT_COMMITTER_NAME`, `GIT_COMMITTER_EMAIL`, `ATLAS_AI_ENABLED`. Volume: `/home/node` (runner config and token, workspace, CLI state).

- [ ] **Step 1:** `configure.ts`: the line becomes `` `Runner "${config.name}" is connected. Config: ${file}` ``. Update the assertion in `configure.test.ts` and the `toContain` in the e2e `register` helper to `` `Runner "${name}" is connected.` ``. Run `pnpm -F @atlas/runner exec vitest run src/configure.test.ts`. Expected: PASS.
- [ ] **Step 2:** `deploy/runner/entrypoint.sh`, exact:

```sh
#!/bin/sh
set -eu
: "${ATLAS_URL:?set ATLAS_URL to your Atlas server, for example https://atlas.acme.com}"
: "${ATLAS_RUNNER_NAME:?set ATLAS_RUNNER_NAME, for example build-01}"
WORKSPACE="${ATLAS_RUNNER_WORKSPACE:-$HOME/work}"
# Installed from the server at every start: restarting after a server upgrade is the runner upgrade.
npm i -g --allow-scripts=node-pty,esbuild "${ATLAS_URL%/}/runner/atlas-runner.tgz"
if [ -n "${GH_TOKEN:-}" ]; then gh auth setup-git; fi
if [ ! -f "$HOME/.atlas-runner/$ATLAS_RUNNER_NAME/config.json" ]; then
    atlas-runner configure --url "$ATLAS_URL" --name "$ATLAS_RUNNER_NAME" --workspace "$WORKSPACE"
fi
exec atlas-runner run --name "$ATLAS_RUNNER_NAME"
```

- [ ] **Step 3:** `deploy/runner/Dockerfile`: `FROM node:22-bookworm-slim`; apt `git ca-certificates curl python3 make g++` (node-pty compiles when no prebuild matches, as the root `Dockerfile` notes) and `gh` from GitHub's apt repository; `ARG AI_CLI_PACKAGES="@anthropic-ai/claude-code"` then `RUN npm i -g $AI_CLI_PACKAGES`; `USER node`; `ENV NPM_CONFIG_PREFIX=/home/node/.npm-global PATH=/home/node/.npm-global/bin:$PATH`; `VOLUME /home/node`; `COPY --chmod=755 entrypoint.sh /usr/local/bin/atlas-runner-entrypoint`; `ENTRYPOINT ["atlas-runner-entrypoint"]`. Header comment: what the image is, that it holds no Atlas code until first start, and the guide section.
- [ ] **Step 4:** `deploy/runner/atlas-runner@.service` (the instance name is the runner name), exact:

```ini
[Unit]
Description=Atlas runner %i
After=network-online.target
Wants=network-online.target
StartLimitIntervalSec=300
StartLimitBurst=5

[Service]
User=atlas
EnvironmentFile=-/etc/atlas-runner/%i.env
ExecStart=/usr/bin/env atlas-runner run --name %i
Restart=on-failure
RestartSec=15

[Install]
WantedBy=multi-user.target
```

  The start limit stops a revoked runner (it exits 1 at once) from restarting for ever.
- [ ] **Step 5: Check first, on a machine with Docker.** `sh -n deploy/runner/entrypoint.sh`; `docker build -t atlas-runner deploy/runner`; then against a runner-mode server (the `scripts/docker-drill.sh` stack or any test install, never the user's dev servers):

```sh
docker run --rm --name atlas-runner-check -v atlas-runner-check:/home/node \
  -e ATLAS_URL=<server> -e ATLAS_RUNNER_NAME=build-01 -e ATLAS_AI_ENABLED=false atlas-runner
```

  Expected in its log: `Open <server>/runners/connect?code=… and enter code  XXXX-XXXX`; after approving as shared: `Runner "build-01" is connected.` then `build-01 is online`. Stop and start the container: it must come online with no new code. Then, with real values, confirm the three things this plan could not prove by reading: `gh auth status` exits 0 with only `GH_TOKEN` set (the probe's `logged_in.gh`); `git push` over HTTPS works after `gh auth setup-git`; `claude -p "say ok"` answers with only `ANTHROPIC_API_KEY` set. **If any of the three fails, stop and report** with the output; do not add credential handling to the runner (`packages/runner/AGENTS.md` forbids it).
- [ ] **Step 6:** `docs/guide/install.md` §6: add a subsection **"Shared runners (always-on)"** after the existing bullets, and change the last bullet ("A queued Task runs only on its owner's online runner…") to the new rule. The subsection covers, in this order: what a shared runner is and when a Task uses one (Decisions 2–5); the consequences in three sentences (bot-authored PRs, org AI key, allowed projects' secrets reach that machine; link ADR 00NN); Docker (`docker build -t atlas-runner deploy/runner`, the `docker run -d --restart unless-stopped -v atlas-runner:/home/node -e …` line with every variable from Interfaces, `docker logs` to read the code, approve as shared, upgrade = `docker restart`); systemd (create user `atlas`, install Node 22, git, gh and the AI CLI, log in as that user, run the three commands from §6 once over SSH and approve as shared, copy the unit to `/etc/systemd/system/`, `systemctl enable --now atlas-runner@build-01`); labels and "Tasks at once" on Admin → Runners; turning it on per project; revoking. Add a troubleshooting row: `A Task waits with "no runner labelled <x>"` → `Add the label to a runner on Admin → Runners, or remove it from the workflow's Start step.`
- [ ] **Step 7:** `packages/runner/AGENTS.md`: the Responsibility paragraph says "each user runs on their own machine … **that user's own** logins". Reword to: a runner uses **the machine's own** logins, a person's on a personal runner and a bot account's on a shared one (ADR 00NN); the "never add a bot identity" rule stays (the identity is the machine's configuration, never something the runner injects). Add `deploy/runner/` to Distribution.
- [ ] **Step 8:** Update the two `.agents` docs (release-readiness: a manual row "Runner image: build `deploy/runner`, register as shared, restart keeps the registration"). Commit: `feat(runner): Docker image and systemd unit for headless runners`.

---

### Task 8: ADR, domain rules, golden path and the real-process test

**Files:**
- Create: `docs/adr/00NN-shared-runners.md`
- Modify: `docs/adr/README.md` (index row), `docs/adr/0032-atlas-enterprise-multi-user.md` (Status line: "Amended by ADR 00NN (shared runners)"), `AGENTS.md` (the "Execution runs on **runners**" bullet), `packages/api/tests/runner-e2e/runner-process.e2e.ts`
- Docs: `.agents/functional-checklist.md` (G8 wording, new G11), `.agents/architecture.md` (Runners intro paragraph and line 3 of the file), `.agents/release-readiness.md` ("Last run" E3 count when the gates are run)

**Interfaces:**
- Consumes: everything above.

- [ ] **Step 1: Write the failing e2e case** in `runner-process.e2e.ts`, directly after `'gives each user’s Task to that user’s runner only'` (the later chaos cases must not see an allowed project or an online shared runner, so this case undoes both at its end). Extend the `register` helper with a last parameter `shared?: { labels: string[] }` that adds `shared: true, labels` to the approve payload.

```ts
it('completes a Task on a shared runner while its owner’s runner is offline', async () => {
    // Cara: a third user, project member, with her own runner that is then killed.
    const cara = /* create via POST /api/admin/users + login, add to project_members, as `member` is in beforeAll */;
    const hers = await register(cara.cookie, 'cara-box', await machine('cara'));
    await hers.proc.kill();
    await until('cara-box offline', () => !isRunnerOnline(hers.runnerId));
    const shared = await register(admin.cookie, 'build-01', await machine('shared'), url, { labels: ['linux'] });
    expect(await testDb.selectFrom('runners').select(['user_id', 'labels']).where('id', '=', shared.runnerId).executeTakeFirstOrThrow()).toEqual({ user_id: null, labels: ['linux'] });

    // Not allowed yet: the Task waits.
    const itemId = await queueTask(projectId, workflowId, cara.id, 'Cara’s task');
    await kickWorkflowDispatch('test');
    await sleep(1500);
    expect(await runOf(itemId)).toBeUndefined();

    // Org admin allows shared runners on the project: dispatch starts it there.
    const allow = await app.inject({ method: 'PATCH', url: `/api/projects/${projectId}`, headers: { cookie: admin.cookie, origin: TEST_ORIGIN }, payload: { shared_runners: true } });
    expect(allow.statusCode).toBe(200);
    const run = await finished(itemId);
    expect(run).toMatchObject({ status: 'completed', runner_id: shared.runnerId, started_by_user_id: cara.id });
    const jobs = await testDb.selectFrom('runner_jobs').select('runner_id').where('workflow_run_id', '=', run.id).execute();
    expect(new Set(jobs.map((j) => j.runner_id))).toEqual(new Set([shared.runnerId]));
    // If the end-to-end case above already reads the pushed branch from the origin repo, also assert here that its
    // last commit's author is 'Runner shared' (the machine's identity, not Cara's). If it does not, leave this out.

    // Interactive work stays personal.
    const terminal = await app.inject({ method: 'POST', url: '/api/cli/sessions/standalone', headers: { cookie: cara.cookie, origin: TEST_ORIGIN }, payload: { folder_path: shared.m.home, runner_id: shared.runnerId } });
    expect(terminal.statusCode).toBe(404);

    // Leave the stack as the later cases expect it.
    await app.inject({ method: 'PATCH', url: `/api/projects/${projectId}`, headers: { cookie: admin.cookie, origin: TEST_ORIGIN }, payload: { shared_runners: false } });
    const revoke = await app.inject({ method: 'DELETE', url: `/api/runners/${shared.runnerId}`, headers: { cookie: admin.cookie, origin: TEST_ORIGIN } });
    expect(revoke.statusCode).toBe(204);
    expect(await shared.proc.exited).toBe(1);
});
```

- [ ] **Step 2:** Run `pnpm -F @atlas/api test:runner-e2e` (the cases are ordered and share state, so the whole file runs; nothing else may be running e2e on this machine). Expected: the new case PASSES if Tasks 1–7 are in, and every later case still passes. If a later case now fails, the cleanup at the end of this case is incomplete: fix the cleanup, not the later case.
- [ ] **Step 3: Write the ADR** (`00NN-shared-runners.md`, Status: Accepted, "Amends ADR 0032"). Context: a Task ran only on its owner's online machine. Decision, one bullet each: Decisions 1–10 above. Consequences, stated plainly:
  - Pull requests and commits from a shared runner belong to the account and git identity configured on that machine. Reviewers see a bot author; the Task, its owner and the run are named in Atlas (and in the PR receipt from Wave 1).
  - AI usage on a shared runner bills to that machine's key. Atlas budgets and cost reports still count it against the Task's project and owner.
  - Every project with shared runners turned on sends its job secrets (setup scripts with secrets substituted, the redaction list) to that machine. Until Wave 3 narrows the redaction list, that list is the project's and the org's full secret set.
  - All allowed projects share one OS user on a shared machine. A Script step or agent from one can read another's clones there and the machine's GitHub and AI credentials. So: only an org admin turns a project on; give the bot account access to those projects' repos and nothing more; put projects that must not see each other on different installs. Labels do not separate projects.
  - Nobody opens an Atlas terminal, Run-now, agent test, folder picker or reveal on a shared runner. Step output and transcripts are stored on the server and follow project roles as before. The CLI's own transcript files and the worktrees on the machine are readable by whoever administers it.
  - A shared runner depends on no user: deactivating whoever approved it changes nothing; only an org admin revokes or relabels it, and both are audited (`runner.register` with `shared`, `runner.update`, `runner.revoke`, `project.shared_runners`).
  - Not done: per-team or per-runner project lists, admin alerts when a shared runner is offline.
- [ ] **Step 4:** `AGENTS.md` bullet, new text: "a queued Task runs on its owner's online runner, or, when none is free and an org admin has turned shared runners on for the project, on a **shared runner** (no owner, registered by an org admin, ADR 00NN); its run is pinned there (`workflow_runs.runner_id`) … Terminals, Run-now, agent tests, memory regeneration, reveal and folder browsing go to the caller's **own** runner, never a shared one". Keep the rest of the bullet.
- [ ] **Step 5:** `.agents/functional-checklist.md`: G8 "dispatched only to the owner's fitting runner" → "to the owner's fitting runner, else an allowed shared runner"; add the fifth wait reason. New row:

  `| G11 | Owner's runner is offline; an org admin has registered a shared runner (Docker or systemd) and turned shared runners on for the project | admin, member | the queued Task starts on the shared runner within a tick and ends with a PR authored by the shared account; with the project switch off it waits and the Queue says "no runner online"; no terminal can be opened on the shared runner | `runner-process.e2e.ts` (shared runner case), `runner-exec.test.ts`, `routes/runners.test.ts`, `e2e/pages/runners.spec.ts` |`

  Update `.agents/architecture.md`: line 3 and the Runners intro no longer say execution is always on the Task owner's machine; add the registration line `org admin ticks "Shared runner" ──POST /api/runners/approve {shared, labels}──▶ runners row with user_id NULL`.
- [ ] **Step 6:** Commit: `docs: ADR for shared runners; golden path G11 with the real runner process`.

---

## Wave gate

After Task 8, on the branch: `pnpm -r typecheck && pnpm -r lint && pnpm lint:knip`. Then every gate in `.agents/release-readiness.md` once (static, unit with coverage floors, build and bundle budget, `pnpm e2e`, `pnpm -F @atlas/api test:runner-e2e`, `scripts/docker-drill.sh`, plus the manual runner-image row from Task 7), with the "Last run" table updated in the PR.
