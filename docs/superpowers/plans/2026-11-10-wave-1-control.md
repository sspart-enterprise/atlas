# Wave 1 — Control Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give an org admin the controls asked for in a first meeting: monthly budgets with alerts, a priority queue that says why a Task waits, bulk queueing, an audit CSV, Slack notifications, and a run receipt on every pull request.

**Architecture:** One new table (`budgets`) and one new service (`services/budgets.ts`) whose gate sits beside the licence gate and sums spend with the helpers Analytics already uses. Everything else extends an existing seam: `dispatchOrder`, `workflowQueueService.get`, `setItemWorkflow`, `listAuditPage`, the `transports` map, and the PR body that `deliver()` already writes. No runner-protocol change.

**Tech Stack:** TypeScript strict, Fastify + Kysely + Knex + Postgres (`@atlas/api`), React + MUI + TanStack Query (`@atlas/web`), Zod (`@atlas/shared`), Vitest, Playwright. No new dependency.

**Spec:** `docs/superpowers/specs/2026-11-10-enterprise-ready-campaign.md` (Wave 1), plus the item Wave 0 deferred (`docs/superpowers/plans/2026-11-10-wave-0-truth.md`, end of Task 3). Line numbers below were checked on `a3c8504` (before Wave 0 lands); re-check a line before editing if the file has moved.

## Global Constraints

- Wave 0 is merged first. Branch: `feat/wave-1-control` from `main`. One commit per task.
- `packages/shared` is protected. The only edits allowed are the ones listed under "Shared changes" below; anything else: stop and ask.
- No `any` or `!` without a WHY comment; named exports only; no comments that say what code does.
- API responses are snake_case and match `@atlas/shared` types exactly. No DB calls in route handlers.
- Every new route gets one rule in `packages/api/src/services/authz-routes.ts`; `routes/auth-matrix.test.ts` must pass.
- Migrations are new numbered Knex `.ts` files (`011`, `012`; take the next free number if one has landed). Never edit an existing migration. Add each new table/column to `packages/api/src/db/types.ts` by hand.
- Web: MUI + `sx` + theme tokens only; all calls through `packages/web/src/api/api.ts`; a control a role lacks is hidden, never greyed out; dialogs render only while open.
- `.agents/` docs change in the same commit as the behaviour they describe.
- Tests: run only the changed files' tests plus the one e2e spec named in the task. No full suites until the wave gate.
- API unit tests need their own DB: `DATABASE_URL=… TEST_DATABASE_URL=…/atlas_wave1_test` (see `.agents/release-readiness.md`).
- e2e runs one at a time on this machine. Never kill processes by port or name; ports 4100/4101 belong to the user's own dev servers.
- Never stage `e2e-logs/`, `test-results/`, `.atlas/` or screenshots.
- End every commit message with `Co-Authored-By: Claude <noreply@anthropic.com>`.

## Shared changes (approving this plan approves these)

`packages/shared/src/types/index.ts`
- New: `export type BudgetScope = 'org' | 'project' | 'user';`
- New: `export interface IBudget { id: number; scope: BudgetScope; scope_id: string | null; monthly_usd: number; spent_usd: number; updated_at: string; }` (`scope_id` is the project or user id, null for `org`; `spent_usd` is this month so far).
- `AuditAction` gains `'budget.update'`.
- `ExternalNotificationProvider` becomes `'telegram' | 'teams' | 'slack'`.

`packages/shared/src/schemas/index.ts`
- New: `SetBudgetSchema = z.object({ scope: z.enum(['org','project','user']), scope_id: z.string().min(1).max(64).nullable(), monthly_usd: z.number().positive().max(1_000_000).nullable() }).strict().refine((b) => (b.scope === 'org') === (b.scope_id === null))` (`monthly_usd: null` removes the budget).
- New: `SetProjectBudgetSchema = z.object({ monthly_usd: z.number().positive().max(1_000_000).nullable() }).strict()`.
- `'slack'` added to the two provider enums: `UpdatePreferencesSchema.notify_provider` (`:486`) and `ExternalNotificationProviderSchema` (`:779`).

`packages/shared/src/workflows/index.ts`
- `IWorkflowQueue` gains `task_wait_reasons?: Record<string, string>` (why dispatch skips a queued Task right now, by Task id).
- New: `BulkQueueSchema = z.object({ item_ids: z.array(ID).min(1).max(100) })`.
- New: `export interface IBulkQueueResult { queued: string[]; failed: Array<{ id: string; error: string }>; }`.

Not changed: `runner-protocol/` (`RUNNER_PROTOCOL_VERSION` stays 2), `ApiErrorKind`, `NotificationKind`, `ExternalNotificationEventKey`.

## Decisions made here (change any)

1. **The budget month is the calendar month in the org's scheduling timezone** (`org_settings.scheduling_timezone`, UTC when unset). A viewer in that zone sees the same figure on Analytics `window=month`; a viewer in another zone sees Analytics shifted by the zone difference on the first and last day.
2. **Spend is what Analytics counts:** finished agent runs (agent tests left out) plus finished terminal sessions. Work in flight counts when it ends, so a month can close above its cap by whatever was running.
3. **A parked workflow run still resumes when over budget** (`resumeWorkflowRun`, `workflow-engine.ts:1014`, and the reply path in `comments.ts:187` are not gated). This differs from the campaign's call-site list. Reason: a parked run is work already started and it holds its repo (ADR 0029) until it ends; refusing the reply would also be silent. A paused **terminal** does not resume (`cli-sessions.ts:840` is gated): a terminal has no end.
4. **Who is charged:** the same user and project Analytics charges (`runSpendCols`): the person who started the run, else the Task owner, else the workflow's run-as user; the Task's project.
5. **User budgets are per named user.** No "default for everyone" budget.
6. **A project admin can set their own project's budget.** The org budget still caps it.
7. **Alerts:** org budget → org admins; project budget → that project's admins (org admins if it has none); user budget → that user. Sent once per threshold per month; changing a budget re-arms both thresholds. Jumping from under 80% straight past 100% sends only the 100% alert. No per-event Settings toggle (it fires at most twice a month); quiet hours still hold it.
8. **Priority order:** `urgent`, `high`, `normal`, `low`, then oldest-updated. A Task with no priority ranks as `normal`, which is how `PriorityChip` already shows it.
9. **One wait reason per Task**, first that applies: over budget, unmet dependency, repo busy. Runner reasons stay in the existing per-owner alert.
10. **Bulk queue works on Tasks from one project at a time** in the UI (the workflow picker lists one project's workflows). The API takes any ids and reports each failure.
11. **Audit export is not itself audited** (reading the audit log is not audited today). It exports the Action filter currently selected.
12. **The run receipt is a section of the PR description, not a separate comment.** `deliver()` already writes the description and both `openPr` paths already rewrite it when the PR exists, so the receipt updates in place with no runner-protocol change and no forced runner reinstall. A comment would need a new `git.op`, a protocol bump to 3, and find-or-update logic in two places.
13. **The receipt shows cost on the PR**, visible to anyone who can read the repo. There is no switch to hide it.
14. **Only Task runs get a receipt.** A project run (no Task) keeps today's description.

## Dropped from the campaign text

- **"Queue shows over budget using the `RUNNER_WAIT` pattern."** `RUNNER_WAIT` reasons are per owner; a budget can be per project, so the reason is per Task (`task_wait_reasons`), which is the field Wave 0 deferred anyway.
- **A budget check in `comments.ts` and `resumeWorkflowRun`.** See decision 3.
- **`RUNNER_PROTOCOL_VERSION` bump.** Not needed, see decision 12.

## Review Focus

1. A run already in flight when its budget is crossed: its next steps and its sub-task runs still start, and it delivers (Task 2, test d).
2. The minute tick running many times over the same over-cap month: one 80% alert and one 100% alert, never one per tick (Task 3, tests a and b).
3. Bulk queue with a Sub-task id, a done Task and a missing id among good ones: the good ones queue, each bad one is named; an id in a project the caller cannot see fails the whole request as 404 (Task 7, tests b and c).
4. An audit detail holding commas, quotes, a newline, or starting with `=`: one CSV cell, and a spreadsheet does not run it as a formula (Task 8, test b).
5. A receipt for a Task whose runs have no cost (Copilot rows) or whose agent was deleted: `n/a` and the stamped `agent_name`, never `$NaN` or a blank row (Task 10, test c).

---

### Task 1: Budgets table, spend sum and the gate

**Files:**
- Create: `packages/api/src/db/migrations/011_budgets.ts`, `packages/api/src/services/budgets.ts`, `packages/api/src/services/budgets.test.ts`
- Modify: `packages/api/src/db/types.ts` (add `budgets`), `packages/shared/src/types/index.ts` (`BudgetScope`, `IBudget`)
- Docs: `.agents/data-model.md` (new `budgets` entity), `.agents/api-surface.md` (migrations index, services index)

**Interfaces (all in `services/budgets.ts`):**
- `interface IBudgetSubject { userId: string | null; projectId: string | null }`
- `class OverBudgetError extends ApiError` — `kind: 'forbidden'`, `status: 403`.
- `monthSpend(scope: ISpendScope | null, monthStart: string): Promise<number>` — exported for the parity test.
- `budgetBlock(who: IBudgetSubject, now?: Date): Promise<string | null>` — the reason, or null. Checks the org budget, then `who.projectId`'s, then `who.userId`'s; first one at or over its cap wins.
- `assertWithinBudget(who: IBudgetSubject, now?: Date): Promise<void>` — throws `OverBudgetError`.

Migration, exactly:

```sql
CREATE TABLE budgets (
    id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    scope text NOT NULL CONSTRAINT budgets_scope_check CHECK (scope IN ('org', 'project', 'user')),
    project_id text REFERENCES projects(id) ON DELETE CASCADE,
    user_id text REFERENCES users(id) ON DELETE CASCADE,
    monthly_usd double precision NOT NULL CONSTRAINT budgets_monthly_usd_check CHECK (monthly_usd > 0),
    alerted_month timestamptz,
    alerted_pct integer NOT NULL DEFAULT 0,
    updated_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT budgets_target_check CHECK (
        (scope = 'org' AND project_id IS NULL AND user_id IS NULL)
        OR (scope = 'project' AND project_id IS NOT NULL AND user_id IS NULL)
        OR (scope = 'user' AND user_id IS NOT NULL AND project_id IS NULL))
);
CREATE UNIQUE INDEX budgets_org_key ON budgets (scope) WHERE scope = 'org';
CREATE UNIQUE INDEX budgets_project_key ON budgets (project_id) WHERE project_id IS NOT NULL;
CREATE UNIQUE INDEX budgets_user_key ON budgets (user_id) WHERE user_id IS NOT NULL;
```

`down`: `DROP TABLE budgets`.

Rules the tests do not fully determine:
- Month start: `(await resolveWindow(tz, 'month', now)).start` with `tz` = `org_settings.scheduling_timezone` (row `id = 1`) or `'UTC'`.
- `monthSpend` is two sums: `agent_runs` with `finishedRun()`, `notTestRun('agent_runs.item_id')`, `completed_at >= monthStart`, `spendWhere(scope, ...runSpendCols('agent_runs'))`; and `cli_sessions` with `finishedSession()`, `closed_at >= monthStart`, `spendWhere(scope, 'cli_sessions.user_id', 'cli_sessions.project_id')`. These are the predicates of `countsService.getDashboardKpis` (`services/counts.ts:320-352`). Import them; do not restate them.
- Scope per budget: org → `null`; project → `{ userId: null, projectIds: [id] }`; user → `{ userId: id, projectIds: [] }`.
- Reason copy: `Over budget: ${label} has spent ${usd(spent)} of its ${usd(cap)} monthly budget`, where `label` is `the organisation`, `project ${project.name}` or the user's `display_name`, and `usd(n)` is `` `$${n.toFixed(2)}` ``.
- `OverBudgetError` message: `${reason}. New work starts next month, or when an admin raises the budget.`

- [ ] **Step 1: Write the migration and the `db/types.ts` entry.** Run `pnpm -F @atlas/api exec vitest run src/db/migrations.test.ts src/db/migrations-rollback.test.ts`. Expected: PASS.
- [ ] **Step 2: Write the failing tests** in `budgets.test.ts`. Seed finished runs and sessions the way `routes/analytics.test.ts` does.

```ts
it('a) no budgets: nothing is blocked', async () => {
    expect(await budgetBlock({ userId: u1, projectId: p1 })).toBeNull();
});
it('b) org budget reached blocks everyone, with the exact reason', async () => {
    // org budget 10; one completed run of 12.5 this month
    expect(await budgetBlock({ userId: null, projectId: null })).toBe(
        'Over budget: the organisation has spent $12.50 of its $10.00 monthly budget');
    await expect(assertWithinBudget({ userId: u1, projectId: p1 })).rejects.toMatchObject({
        status: 403,
        message: 'Over budget: the organisation has spent $12.50 of its $10.00 monthly budget. New work starts next month, or when an admin raises the budget.',
    });
});
it('c) a project budget blocks only that project', async () => {
    // p1 budget 5, p1 spent 6; p2 has spend but no budget
    expect(await budgetBlock({ userId: u1, projectId: p1 })).toContain('project ');
    expect(await budgetBlock({ userId: u1, projectId: p2 })).toBeNull();
});
it('d) a user budget counts that user\'s runs and terminal sessions, in any project', async () => {
    // u1 budget 5: run 3 (p1, triggered_by u1) + closed session 2.5 (p2, user u1); u2 run 9
    expect(await budgetBlock({ userId: u1, projectId: null })).toContain('$5.50 of its $5.00');
    expect(await budgetBlock({ userId: u2, projectId: null })).toBeNull();
});
it('e) exactly at the cap is over; one cent under is not', async () => { /* 10.00 vs 10 → reason; 9.99 → null */ });
it('f) in-flight runs, agent-test runs and last month do not count', async () => {
    // in_progress run 50; completed run 50 on an is_test item; completed run 50 last month
    const start = (await resolveWindow('UTC', 'month')).start;
    expect(await monthSpend(null, start)).toBe(0);
});
it('g) the month starts in the org timezone', async () => {
    // scheduling_timezone = 'Pacific/Auckland'; now = 2026-11-30T12:00:00Z (already 1 Dec there); org budget 5
    // a run of 9 completed 2026-11-30T10:00:00Z (still November there) and a run of 4 at 11:30Z (December there)
    expect(await budgetBlock({ userId: null, projectId: null }, now)).toBeNull();   // 4 < 5; under UTC it would be 13
});
it('h) equals the Dashboard month spend for the same data', async () => {
    const kpis = await countsService.getDashboardKpis(tz, null, null, null);
    expect(await monthSpend(null, start)).toBeCloseTo(/* kpis' agent + terminal month cost */, 6);
});
```

For h, `start` and `tz` are the same UTC month as in f; read the return block of `getDashboardKpis` (`counts.ts:~365`) for the two cost field names.

- [ ] **Step 3:** Run `pnpm -F @atlas/api exec vitest run src/services/budgets.test.ts`. Expected: FAIL (module missing).
- [ ] **Step 4:** Implement `budgets.ts` (gate and spend only; alerts are Task 3, CRUD is Task 4). `budgetBlock` loads its candidate rows in one query (`scope = 'org' OR project_id = ? OR user_id = ?`) and returns null without summing when there are none.
- [ ] **Step 5:** Run the same command. Expected: PASS.
- [ ] **Step 6:** Update the two docs.
- [ ] **Step 7:** Commit: `feat(api): budgets table, month spend and the budget gate`.

---

### Task 2: The gate blocks new work, and only new work

**Files:**
- Modify: `packages/api/src/routes/run.ts:41`, `packages/api/src/routes/cli-sessions.ts:353,675,840`, `packages/api/src/services/workflow-engine.ts` (`startWorkflowRun` `:267`, `dispatchPass` `:1734`, `startReadyItems` just below it)
- Test: `packages/api/src/services/workflow-engine.integration.test.ts`, `packages/api/src/routes/run.test.ts`, `packages/api/src/routes/cli-sessions.test.ts`
- Docs: `.agents/architecture.md` (beside the read-only licence paragraph), `.agents/api-surface.md` (403 on the four start routes)

**Interfaces:**
- Consumes: `assertWithinBudget`, `budgetBlock`, `OverBudgetError` from Task 1.

Where each call goes and who it charges:

| Site | Call |
|---|---|
| `run.ts` `POST /api/run`, after the body is read | `await assertWithinBudget({ userId: <the value passed as triggered_by_user_id at :86>, projectId: project_id ?? null })` |
| `cli-sessions.ts:353` create | `{ userId: user.id, projectId: body.project_id }`, after the schema parse |
| `cli-sessions.ts:675` standalone | `{ userId: user.id, projectId: null }` |
| `cli-sessions.ts:840` resume | `{ userId: session.user_id, projectId: session.project_id }`, after the session loads |
| `startWorkflowRun`, top-level runs only, after the item block (after Wave 0's repo-busy check) | `if (!parent) await assertWithinBudget({ userId: opts.startedByUserId ?? item?.owner_user_id ?? workflow.run_as_user_id ?? null, projectId: item?.project_id ?? workflow.project_id ?? null })` |
| `dispatchPass`, right after the licence line | `if (await budgetBlock({ userId: null, projectId: null }, now)) return 0;` (org budget only: nothing starts, nothing is reported) |
| `startReadyItems` catch, and the per-workflow catch in `dispatchPass` | `if (err instanceof OverBudgetError)`: skip the Task (`skip.push(itemId); continue;`) / `continue` — before `reportDispatchFailure`. Over budget is a wait, not a failed dispatch. |

Not gated: `resumeWorkflowRun` (`:1014`), `comments.ts:187`, any call with `parent` set.

- [ ] **Step 1: Write the failing tests.**

`workflow-engine.integration.test.ts`, new `describe('budgets')`:

```ts
it('a) a manual start over the project budget is refused', async () => {
    await expect(startWorkflowRun(wf.id, task.id)).rejects.toMatchObject({ status: 403, message: expect.stringContaining('Over budget: project ') });
});
it('b) dispatch leaves an over-budget Task queued and reports no failure', async () => {
    expect(await tickWorkflowDispatch()).toBe(0);
    // task still 'ready'; no notification row with event_type 'workflow_dispatch' (match the type reportDispatchFailure writes)
});
it('c) dispatch starts the Task of another project behind it', async () => {
    // taskA (p1, over budget, older) and taskB (p2, no budget) on a global workflow
    expect(await tickWorkflowDispatch()).toBe(1); // taskB running, taskA ready
});
it('d) a run in flight when the cap is crossed keeps going', async () => {
    // start under budget; insert spend past the cap; finish the first step
    // → the next step's agent run is created, and a Sub-tasks step still starts its sub-task run
});
it('e) a parked run still resumes over budget', async () => {
    await expect(resumeWorkflowRun(parked.id)).resolves.toBeUndefined();
});
it('f) an org budget over cap: the pass returns 0 before reading any workflow', async () => { /* expect(await tickWorkflowDispatch()).toBe(0) */ });
```

`run.test.ts`: `POST /api/run` over the caller's user budget → 403, body `error` starts `Over budget: `. `cli-sessions.test.ts`: create → 403 with no worktree created; resume of a paused session → 403; an `active` session is untouched (its row is still `active`).

- [ ] **Step 2:** Run `pnpm -F @atlas/api exec vitest run src/services/workflow-engine.integration.test.ts -t "budgets"` and the two route files with `-t "budget"`. Expected: a, b, c, f and the route tests FAIL; d, e pass.
- [ ] **Step 3:** Add the calls in the table.
- [ ] **Step 4:** Run the three files whole. Expected: PASS.
- [ ] **Step 5:** Update the docs: over budget blocks new workflow runs, ad-hoc runs and terminals (new and resumed) with 403 and the message above; running and parked work continues.
- [ ] **Step 6:** Commit: `feat(api): over budget blocks new work`.

---

### Task 3: Alerts at 80% and 100%

**Files:**
- Modify: `packages/api/src/services/budgets.ts`, `packages/api/src/services/agent-schedule-registry.ts` (a `runJob('budgets', …)` after `workflow-dispatch`, `:84-87`)
- Test: `packages/api/src/services/budgets.test.ts`
- Docs: `.agents/api-surface.md` (`agent-schedule-registry` section: the new job), `.agents/pages/17-notifications.md` (new `budget` event type)

**Interfaces:**
- Produces: `checkBudgetAlerts(now?: Date): Promise<number>` — alerts sent this call.

How:
- For every budget row: `pct = spent >= cap ? 100 : spent >= 0.8 * cap ? 80 : 0`. When `pct > 0`, claim it with one statement and alert only if a row came back: `UPDATE budgets SET alerted_month = :start, alerted_pct = :pct WHERE id = :id AND (alerted_month IS DISTINCT FROM :start OR alerted_pct < :pct) RETURNING id`.
- Notify with `notificationsService.create({ event_type: 'budget', event_key: 'budget.alert', kind: 'system', message, link_url, … })` then `sendExternalForEach(rows, 'budget.alert')`. Recipients come from the existing rules: org → no `user_id`, no `project_id`; project → `project_id`; user → `user_id`.
- `link_url`: org → `/admin/budgets`; project → `/projects/${id}?tab=setup`; user → `/analytics`.
- Messages:
  - 80: `Budget alert: ${label} has spent ${usd(spent)} of its ${usd(cap)} monthly budget (80%).`
  - 100: `Budget reached: ${label} has spent ${usd(spent)} of its ${usd(cap)} monthly budget. New work waits until next month or until the budget is raised.`
- A failed notification is logged and does not stop the loop. Leave `// ponytail: two spend queries per budget per minute; group by project and user in one query when an org sets hundreds`.

- [ ] **Step 1: Write the failing tests.**

```ts
it('a) 80% alerts once, however many ticks run', async () => {
    // org budget 10, spent 8
    expect(await checkBudgetAlerts()).toBe(1);
    expect(await checkBudgetAlerts()).toBe(0);
    // every org admin has one row: 'Budget alert: the organisation has spent $8.00 of its $10.00 monthly budget (80%).'
});
it('b) then 100% alerts once', async () => { /* spend to 10 → 1, then 0; message starts 'Budget reached: ' */ });
it('c) under 80% straight to over 100% sends only the 100% alert', async () => { /* one row, 'Budget reached: …' */ });
it('d) a new month alerts again', async () => { /* now = next month, spend 9 in it → 1 */ });
it('e) a project budget goes to that project\'s admins, a user budget to that user', async () => { /* user_id of the rows */ });
it('f) one failing send does not stop the others', async () => { /* two budgets over; first create() rejects once → returns 1 */ });
```

- [ ] **Step 2:** Run `pnpm -F @atlas/api exec vitest run src/services/budgets.test.ts -t "alert"`. Expected: FAIL.
- [ ] **Step 3:** Implement `checkBudgetAlerts` and the tick job (log line `sent N budget alert(s)` through `ifAny`).
- [ ] **Step 4:** Run `pnpm -F @atlas/api exec vitest run src/services/budgets.test.ts src/services/agent-schedule-registry.test.ts`. Expected: PASS.
- [ ] **Step 5:** Update the two docs.
- [ ] **Step 6:** Commit: `feat(api): budget alerts at 80% and 100%`.

---

### Task 4: Set budgets — API, Admin → Budgets, project Setup card

**Files:**
- Create: `packages/api/src/routes/budgets.ts`, `packages/api/src/routes/budgets.test.ts`, `packages/web/src/pages/AdminBudgets.tsx`, `packages/web/src/pages/AdminBudgets.test.tsx`, `packages/web/src/pages/project/ProjectBudgetCard.tsx`, `packages/web/src/pages/project/ProjectBudgetCard.test.tsx`, `packages/web/src/hooks/useBudgets.ts`, `e2e/pages/admin-budgets.spec.ts`, `.agents/pages/49-admin-budgets.md`
- Modify: `packages/api/src/services/budgets.ts`, `packages/api/src/server.ts` (register), `packages/api/src/services/authz-routes.ts`, `packages/shared/src/schemas/index.ts`, `packages/shared/src/types/index.ts` (`AuditAction`), `packages/web/src/api/api.ts`, `packages/web/src/App.tsx` (lazy `/admin/budgets` inside the admin layout route, like `/admin/audit` at `:647`), `packages/web/src/pages/AdminLayout.tsx:12-21`, `packages/web/src/pages/AdminAudit.tsx` (`ACTIONS`), `packages/web/src/pages/project/SetupTab.tsx` (or wherever `BranchPrefixCard` is rendered)
- Docs: `.agents/api-surface.md`, `.agents/routes-map.md`, `.agents/README.md`, `.agents/pages/47-admin-hub.md`, `.agents/pages/03-project-detail.md` (Setup row), `.agents/pages/41-admin-audit.md`, `.agents/data-model.md` (audit actions)

**Routes and rules:**

| Route | Rule | Body → reply |
|---|---|---|
| `GET /api/budgets` | `'org_admin'` | → `IBudget[]` (org first, then projects, then users) |
| `PUT /api/budgets` | `'org_admin'` | `SetBudgetSchema` → 204 |
| `GET /api/projects/:id/budget` | `admin(P)` | → `IBudget \| null` |
| `PUT /api/projects/:id/budget` | `admin(P)` | `SetProjectBudgetSchema` → 204 |

**Interfaces:**
- `budgetsService.list(): Promise<IBudget[]>`, `budgetsService.forProject(projectId: string): Promise<IBudget | null>`, `budgetsService.set(req: FastifyRequest, scope: BudgetScope, scopeId: string | null, monthlyUsd: number | null): Promise<void>`.
- `set` replaces the row in one transaction (delete the target's row, insert when `monthlyUsd !== null`), which also clears `alerted_*`. Unknown project or user → 404 `Project not found` / `User not found`. It audits a real change with `auditFrom(req, 'budget.update', { type: 'budget', id: scopeId ?? 'org' }, { scope, from, to })`; a save that changes nothing writes no audit row.
- Web: `api.budgets.list()`, `api.budgets.set(body)`, `api.budgets.project(id)`, `api.budgets.setProject(id, monthlyUsd)`; hooks `useBudgets()` (`['budgets']`), `useSetBudget()`, `useProjectBudget(id)` (`['budgets', 'project', id]`), `useSetProjectBudget(id)`. Mutations invalidate `['budgets']` and `['workflow-queue']`.

**Admin → Budgets (`/admin/budgets`)** — hub entry `{ key: 'admin-budgets', icon: 'target', label: 'Budgets', path: '/admin/budgets' }` placed after Runners (`target` is already in `theme/icons.ts`).
- `PageHeader`: icon `target`, title `Budgets`, subtitle `Monthly spend caps. Over a cap, new work waits; running work finishes.` Action: **Add budget** (green, primary).
- Table `aria-label="Budgets"`: **For** (`Organisation`, `Project · <name>`, `User · <display name>`) · **Monthly budget** (mono) · **Spent this month** (mono, with the percentage) · a determinate `LinearProgress` capped at 100 · **Edit** / **Remove**. A row at or over its cap shows a chip `Over budget`.
- Empty: `No budgets yet. Spend is not capped.`
- Dialog (lazy, rendered only while open), title `Add budget` / `Edit budget`: **For** select (`Organisation`, `Project`, `User`; locked when editing), a **Project** or **User** select for those scopes (`useProjects`, `useAdminUsers`), **Monthly budget (USD)** number field. **Save** is disabled until the amount is a positive number and a target is picked. Toasts: `Budget saved`, `Budget removed`. An API refusal shows in an `Alert` inside the dialog.

**Project → Setup → `ProjectBudgetCard`** (after `BranchPrefixCard`, rendered only for a project admin via `useProjectRole`; it fetches nothing for anyone else):
- Title `Monthly budget`. Copy: `New work in this project waits once its spend this month reaches this amount. Leave it empty for no cap.`
- Field **Monthly budget (USD)**, a line `Spent this month: $X.XX` (mono) when a budget exists, **Save** (disabled until changed and valid). Toast `Project budget saved`. Emptying the field and saving removes the budget.

- [ ] **Step 1: Write the failing API tests** (`routes/budgets.test.ts`):

```ts
it('a) an org admin sets, lists and removes an org budget', ...);
//    PUT {scope:'org',scope_id:null,monthly_usd:500} → 204; GET → [{scope:'org',scope_id:null,monthly_usd:500,spent_usd:0, id:expect.any(Number), updated_at:expect.any(String)}]
//    PUT {…, monthly_usd:null} → 204; GET → []
it('b) refuses a mismatched body', ...);            // {scope:'org',scope_id:'x'} → 400; {scope:'user',scope_id:null} → 400; monthly_usd 0 → 400
it('c) unknown project → 404', ...);
it('d) a member gets 403 on /api/budgets', ...);
it('e) a project admin sets their project budget; a project member gets 403; a non-member 404', ...);
it('f) a change writes budget.update with from and to; a no-op save writes nothing', ...);
//    audit detail toEqual({ scope:'project', from:null, to:25 })
it('g) setting a budget re-arms alerts', ...);      // alert at 80, PUT same scope with a new cap still ≥80% spent → checkBudgetAlerts() === 1
```

- [ ] **Step 2:** Run `pnpm -F @atlas/api exec vitest run src/routes/budgets.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Add the shared schemas and `'budget.update'`, the service methods, the routes and the four rules. Run the file and `src/routes/auth-matrix.test.ts`. Expected: PASS.
- [ ] **Step 4: Write the failing web tests.** `AdminBudgets.test.tsx`: renders a row per budget with `Organisation` first; the empty copy; Add → pick Project + amount `250` → `PUT` body `{ scope: 'project', scope_id: 'p1', monthly_usd: 250 }`; Save disabled for `0` and for an empty amount; Remove sends `monthly_usd: null`; a row with `spent_usd >= monthly_usd` shows `Over budget`. `ProjectBudgetCard.test.tsx`: hidden for a member (and no request made); admin saves `40` → `PUT { monthly_usd: 40 }`; clearing the field saves `null`.
- [ ] **Step 5:** Run `pnpm -F @atlas/web exec vitest run src/pages/AdminBudgets.test.tsx src/pages/project/ProjectBudgetCard.test.tsx`. Expected: FAIL. Implement. Run again plus `src/pages/AdminAudit.test.tsx` and `src/pages/AdminLayout.test.tsx` (if it exists). Expected: PASS. Then `pnpm -F @atlas/web typecheck && pnpm -F @atlas/web lint`.
- [ ] **Step 6: e2e** `e2e/pages/admin-budgets.spec.ts`, one test: as admin, add an org budget of `0.01` on a stack that has finished-run spend (seed with `e2e/fixtures/analytics-seed.ts`); the row shows `Over budget`; on `/queue`, **Start now** on a queued Task toasts text containing `Over budget: the organisation`; remove the budget and the row is gone. Run `pnpm exec playwright test e2e/pages/admin-budgets.spec.ts --project=chromium`. Also run `e2e/pages/admin-hub-about.spec.ts` (it lists the hub sections). Expected: PASS.
- [ ] **Step 7:** Write `49-admin-budgets.md` and update the other docs listed.
- [ ] **Step 8:** Commit: `feat: set budgets in Admin and on a project`.

---

### Task 5: Priority ahead of age in dispatch order

**Files:**
- Modify: `packages/api/src/services/dispatch-order.ts` (from Wave 0), `packages/web/src/pages/queue/WorkflowQueueCard.tsx` (queued rows)
- Test: `packages/api/src/routes/workflow-queue.test.ts`, `packages/api/src/services/workflow-engine.integration.test.ts`, `packages/web/src/pages/Queue.test.tsx`, `e2e/pages/queue.spec.ts`
- Docs: `.agents/pages/13-queue.md` (Queued bullet and the first Edge-cases bullet), `.agents/architecture.md` (dispatch order), `.agents/functional-checklist.md` ("Known limits": delete "queue order is oldest-updated first, not priority")

**Interfaces:**
- `dispatchOrder(q)` keeps its name and callers and now orders by `case i.priority when 'urgent' then 0 when 'high' then 1 when 'low' then 3 else 2 end asc`, then `i.updated_at asc`, then `i.id asc`. If Wave 0's structural parameter type cannot take an expression, type it as Kysely's `SelectQueryBuilder` (the `AnySelect` alias and its WHY comment in `services/authz.ts:133-136` are the precedent).

- [ ] **Step 1: Write the failing tests.**

```ts
// workflow-queue.test.ts
it('lists queued Tasks urgent, high, normal, low, then oldest first', async () => {
    // inserted oldest→newest: low, normal, (null priority), high, urgent, urgent2
    expect(titles).toEqual(['urgent', 'urgent2', 'high', 'normal', 'no priority', 'low']);
});
// workflow-engine.integration.test.ts
it('dispatch starts the urgent Task before an older low one', async () => {
    // max_parallel_runs 1, different repos
    await tickWorkflowDispatch();
    // the running run's item_id is the urgent Task
});
```

`Queue.test.tsx`: a queued `urgent` Task's row shows the `PriorityChip`; a `low` one shows none.

- [ ] **Step 2:** Run each with `-t`. Expected: FAIL.
- [ ] **Step 3:** Implement. In `WorkflowQueueCard`, render the existing `PriorityChip` on queued rows whose priority is `urgent` or `high`, so the order explains itself.
- [ ] **Step 4:** Run `pnpm -F @atlas/api exec vitest run src/routes/workflow-queue.test.ts`, the engine test with `-t "urgent"`, and `pnpm -F @atlas/web exec vitest run src/pages/Queue.test.tsx`. Expected: PASS (Wave 0's tie-break test included).
- [ ] **Step 5:** e2e, one test added to `e2e/pages/queue.spec.ts`: a paused workflow with a `low` Task queued first and an `urgent` Task queued second lists the urgent one as #1. Run that spec on chromium. Expected: PASS.
- [ ] **Step 6:** Update the docs.
- [ ] **Step 7:** Commit: `feat: dispatch and Queue order by priority, then age`.

---

### Task 6: The Queue says why a Task is skipped

**Files:**
- Modify: `packages/shared/src/workflows/index.ts` (`IWorkflowQueue.task_wait_reasons`), `packages/api/src/services/workflow-queue.ts`, `packages/api/src/services/workflow-engine.ts` (export the repo-busy fragment), `packages/web/src/pages/queue/WorkflowQueueCard.tsx`, `packages/web/src/pages/Queue.tsx`
- Test: `packages/api/src/routes/workflow-queue.test.ts`, `packages/web/src/pages/Queue.test.tsx`, `e2e/pages/queue.spec.ts`
- Docs: `.agents/pages/13-queue.md` (Queued bullet, Edge cases; replace Wave 0's "also lists Tasks dispatch will skip" sentence), `.agents/api-surface.md` (`routes/workflow-queue.ts`)

**Interfaces:**
- Consumes: `budgetBlock` (Task 1); the one repo-busy SQL fragment Wave 0 Task 2 wrote in `workflow-engine.ts` (find it with `grep -n "repo_ids ?|" packages/api/src/services/workflow-engine.ts`).
- Produces, in `workflow-queue.ts`: `taskWaitReasons(queued: ITask[]): Promise<Record<string, string>>`, not exported; `get()` returns it as `task_wait_reasons`.
- `WorkflowQueueCard` gains the prop `waitReasons: Record<string, string>`.

Reasons, first that applies per Task:
1. `budgetBlock({ userId: task.owner_user_id ?? null, projectId: task.project_id })` — the reason string as is. Call it once per distinct owner + project pair.
2. Unmet `depends_on` (the same join `oldestReadyItem` uses): `Waiting for ${id} to be done`, or `Waiting for ${id} and ${n} more to be done` (`id` = the lowest target id).
3. Another Task holds its repo: `Waiting for ${holderId} to finish in the same repo`.

Two queries for 2 and 3 over all queued ids, not one per Task. A Task with none of the three has no entry.

- [ ] **Step 1: Check first.** If the grep finds the busy predicate written out twice (Wave 0 did not leave one fragment), stop and report: this task must not add a third copy.
- [ ] **Step 2: Write the failing tests** (`workflow-queue.test.ts`):

```ts
it('a) names the unmet dependency', ...);
//    B depends_on A (A in_progress) → reasons[B.id] === `Waiting for ${A.id} to be done`
it('b) names the Task holding the repo', ...);
//    A running in repo R, B queued in R → reasons[B.id] === `Waiting for ${A.id} to finish in the same repo`
it('c) over budget wins over the other two', ...);
//    B also over its project budget → reasons[B.id] starts 'Over budget: project '
it('d) a Task that is only waiting its turn has no entry', ...);
//    expect(reasons).not.toHaveProperty(C.id)
it('e) two queued Tasks in one free repo: neither has a reason', ...);
it('f) a dependency that is done gives no reason', ...);
```

`Queue.test.tsx`: a queued row whose id is in `task_wait_reasons` shows the reason text under its title; a row without one shows none.

- [ ] **Step 3:** Run with `-t`. Expected: FAIL.
- [ ] **Step 4:** Implement. In the card, show the reason the way `park_reason` is shown on a waiting row (`flexBasis: '100%'`, 12px, `slate70`).
- [ ] **Step 5:** Run `pnpm -F @atlas/api exec vitest run src/routes/workflow-queue.test.ts` and `pnpm -F @atlas/web exec vitest run src/pages/Queue.test.tsx`. Expected: PASS.
- [ ] **Step 6:** e2e, one test added to `e2e/pages/queue.spec.ts`: Task B depends on Task A (not done), both queued → B's row shows `Waiting for <A id> to be done`. Run that spec on chromium. Expected: PASS.
- [ ] **Step 7:** Update the docs.
- [ ] **Step 8:** Commit: `feat: Queue shows why a queued Task waits`.

---

### Task 7: Queue many Tasks at once

**Files:**
- Modify: `packages/shared/src/workflows/index.ts` (`BulkQueueSchema`, `IBulkQueueResult`), `packages/api/src/services/workflows.ts`, `packages/api/src/routes/workflows.ts` (beside the `PUT` at `:371`), `packages/api/src/services/authz-routes.ts` (beside `:551`), `packages/web/src/api/api.ts`, `packages/web/src/hooks/useWorkflows.ts`, `packages/web/src/components/TaskTable.tsx`, `packages/web/src/pages/Tasks.tsx`
- Test: `packages/api/src/routes/workflows.test.ts`, `packages/web/src/components/TaskTable.test.tsx`, `packages/web/src/pages/Tasks.test.tsx`, `e2e/pages/tasks.spec.ts`
- Docs: `.agents/api-surface.md` (`routes/workflows.ts`), `.agents/pages/05-tasks.md` (UI elements, Hooks, API endpoints, Permissions), `.agents/routes-map.md`, `.agents/functional-checklist.md` ("Known limits": delete "there is no bulk queue all")

**Interfaces:**
- `POST /api/workflows/:id/queue`, body `BulkQueueSchema`, reply 200 `IBulkQueueResult`.
- `workflowsService.queueItems(workflowId: string, itemIds: string[]): Promise<IBulkQueueResult>` — de-duplicates ids, calls `this.setItemWorkflow(id, workflowId)` for each in order; an `ApiError` becomes `{ id, error: err.message }`, anything else is rethrown. Unknown workflow → 404 before the loop.
- Access rule: `{ custom }` that applies the single route's rule (`member(ITEM)`) to every id: load the distinct `project_id`s of the body's `item_ids` and call `requireProjectRole(req, pid, 'member')` for each (dynamic import of `./authz.js`, as `agentRunWrite` does at `:253`). Ids that match no item are left for the handler to report.
- Web: `api.workflows.queueItems(workflowId, itemIds)`, `useQueueItems()` (invalidates `['tasks']`, `['issues']`, `['workflow-queue']`).
- `TaskTable` gains optional `selectedIds?: ReadonlySet<string>`, `onToggleSelect?: (id: string) => void`, `selectable?: (row: ITaskListItem) => boolean`. With `onToggleSelect` set it renders a leading checkbox column (`aria-label="Select <id>"`); a click on the checkbox does not open the row. Other callers (`TasksTabContent`) pass nothing and look as today.

**Tasks page (table view, desktop only):**
- Rows are selectable where the caller can write (`roleOf(project_id).canWrite`).
- With one or more selected, a bar above the table (`role="region"`, `aria-label="Bulk actions"`): `N selected` (mono count) · **Workflow** select listing the `input_kind === 'item'` workflows that are global or belong to the selection's project · **Queue** (disabled until a workflow is picked or while pending) · **Clear**.
- Selection spanning projects: the bar shows `Select Tasks from one project to queue them together.` and no picker.
- `useWorkflows` is fetched only while something is selected (`enabled`).
- Result toast: all queued → `Queued N Tasks for <workflow name>`; some failed → `Queued N of M. <first failed id>: <its error>`. Selection clears on a full success and keeps only the failed ids otherwise.

- [ ] **Step 1: Write the failing API tests** (`workflows.test.ts`, `describe('bulk queue')`):

```ts
it('a) queues every Task and promotes drafts to ready', ...);
//    reply { queued: [t1, t2], failed: [] }; both rows workflow_id = wf.id, status 'ready'
it('b) reports each bad id and still queues the good ones', ...);
//    [task, subTask, 'NOPE-1', taskNoRepos] → queued [task]; failed toEqual([
//      { id: subTask, error: 'Only Tasks are queued for workflows' },
//      { id: 'NOPE-1', error: 'Item not found' },
//      { id: taskNoRepos, error: 'This Task has no repos — add one to the project first' }])
it('c) an id in a project the caller cannot see fails the whole request with 404 and queues nothing', ...);
it('d) a viewer of the project gets 403', ...);
it('e) duplicate ids are queued once', ...);
it('f) rejects an empty list and more than 100 ids with 400', ...);
it('g) a Task of another project than the workflow is reported, not queued', ...);
//    error: 'That workflow belongs to a different project'
```

- [ ] **Step 2:** Run `pnpm -F @atlas/api exec vitest run src/routes/workflows.test.ts -t "bulk queue"`. Expected: FAIL.
- [ ] **Step 3:** Implement schema, service, route and rule. Run the same command and `src/routes/auth-matrix.test.ts`. Expected: PASS.
- [ ] **Step 4: Write the failing web tests.** `TaskTable.test.tsx`: no checkbox column without `onToggleSelect`; with it, clicking `Select ATL-1` calls it with `'ATL-1'` and does not navigate; a row for which `selectable` is false has no checkbox. `Tasks.test.tsx`: select two Tasks of one project → bar shows `2 selected` and the Workflow select; pick + Queue → `POST /workflows/wf1/queue` with `{ item_ids: [a, b] }` and toast `Queued 2 Tasks for Delivery`; a partial failure toasts `Queued 1 of 2. ATL-2: Item not found` and leaves ATL-2 selected; two projects selected → the one-project sentence and no select; no workflows request before anything is selected.
- [ ] **Step 5:** Run `pnpm -F @atlas/web exec vitest run src/components/TaskTable.test.tsx src/pages/Tasks.test.tsx`. Expected: FAIL. Implement. Run again, then `pnpm -F @atlas/web typecheck && pnpm -F @atlas/web lint`. Expected: PASS.
- [ ] **Step 6:** e2e, one test added to `e2e/pages/tasks.spec.ts`: select two draft Tasks, queue them for a paused workflow, open `/queue`, both are listed under it. Run that spec on chromium. Expected: PASS.
- [ ] **Step 7:** Update the docs.
- [ ] **Step 8:** Commit: `feat: queue many Tasks for a workflow at once`.

---

### Task 8: Audit log CSV export

**Files:**
- Modify: `packages/api/src/services/audit.ts`, `packages/api/src/routes/users.ts:10-50`, `packages/web/src/api/api.ts` (beside `admin.audit`, `:435`), `packages/web/src/pages/AdminAudit.tsx`
- Test: `packages/api/src/services/audit.test.ts` (create if absent), `packages/api/src/routes/users.test.ts`, `packages/web/src/pages/AdminAudit.test.tsx`, `e2e/pages/admin-users.spec.ts` (it already covers the audit page)
- Docs: `.agents/api-surface.md` (`routes/users.ts`), `.agents/pages/41-admin-audit.md`

**Interfaces:**
- `GET /api/admin/audit?format=csv[&action=][&user_id=]` — same route, same `'org_admin'` rule, no new rule. `AuditQuerySchema` gains `format: z.enum(['csv']).optional()`. With it the reply is `content-type: text/csv; charset=utf-8`, `content-disposition: attachment; filename="atlas-audit-<YYYY-MM-DD>.csv"`, body `Readable.from(auditCsv(filter))`. `before` and `limit` are ignored.
- `csvCell(v: string | null): string` and `auditCsv(filter: { action?: string; user_id?: string }): AsyncGenerator<string>` in `services/audit.ts`. `auditCsv` yields the header, then walks `listAuditPage({ limit: 200, before, ...filter })` until `next_before` is null, one chunk per page. User emails come from one `listUsers({ activeOnly: false })` call.
- Columns, in order: `created_at,user_id,user_email,action,target_type,target_id,detail,ip`. `detail` is `JSON.stringify(detail)`; a null user gives two empty cells. Lines end `\r\n`.
- `csvCell`: null → empty; a value starting with `=`, `+`, `-`, `@`, tab or CR gets a leading `'`; a value containing `"`, `,`, CR or LF is wrapped in `"` with `"` doubled.
- Web: `api.admin.auditCsvUrl(action?: string): string` (built with `apiUrl` and `URLSearchParams`, like `license.usageReportUrl`), and an **Export CSV** button in the page header: outlined, `component="a"`, `href`, `download`, icon `download`.

- [ ] **Step 1: Write the failing tests.**

```ts
// audit.test.ts
it('a) csvCell leaves plain text alone and empties null', () => {
    expect(csvCell('workflow.start')).toBe('workflow.start');
    expect(csvCell(null)).toBe('');
});
it('b) csvCell quotes and neutralises', () => {
    expect(csvCell('a,b')).toBe('"a,b"');
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
    expect(csvCell('line1\nline2')).toBe('"line1\nline2"');
    expect(csvCell('=HYPERLINK("x")')).toBe('"\'=HYPERLINK(""x"")"');
    expect(csvCell('-1')).toBe("'-1");
});
it('c) auditCsv streams every row across pages, newest first, header once', async () => {
    // 450 rows → header + 450 lines; first data line is the newest row; the header appears once
});
it('d) auditCsv honours the action filter', ...);
// users.test.ts
it('GET /api/admin/audit?format=csv downloads the log', async () => {
    expect(res.headers['content-type']).toBe('text/csv; charset=utf-8');
    expect(res.headers['content-disposition']).toMatch(/^attachment; filename="atlas-audit-\d{4}-\d{2}-\d{2}\.csv"$/);
    expect(res.body.split('\r\n')[0]).toBe('created_at,user_id,user_email,action,target_type,target_id,detail,ip');
});
it('a member gets 403 for format=csv', ...);
it('format=xml is a 400', ...);
```

`AdminAudit.test.tsx`: the **Export CSV** link's `href` ends `/admin/audit?format=csv`; after choosing action `workflow.start` it ends `format=csv&action=workflow.start`.

- [ ] **Step 2:** Run `pnpm -F @atlas/api exec vitest run src/services/audit.test.ts src/routes/users.test.ts -t "csv"` (use `-t "audit"` if names differ) and the web file. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run the three files whole. Expected: PASS.
- [ ] **Step 5:** e2e, one test added to `e2e/pages/admin-users.spec.ts`: on `/admin/audit` click **Export CSV**, `page.waitForEvent('download')`, the suggested filename matches `atlas-audit-…csv`. Run that spec on chromium. Expected: PASS.
- [ ] **Step 6:** Update the docs (the page doc gains the button under UI elements and loses nothing).
- [ ] **Step 7:** Commit: `feat: export the audit log as CSV`.

---

### Task 9: Slack notifications

**Files:**
- Create: `packages/api/src/services/transports/slack.ts`, `packages/api/src/services/transports/slack.test.ts`, `packages/api/src/services/transports/index.ts`, `packages/api/src/db/migrations/012_notify_provider_slack.ts`
- Modify: `packages/shared/src/types/index.ts:967`, `packages/shared/src/schemas/index.ts:486,779`, `packages/api/src/db/types.ts:50`, `packages/api/src/services/external-notifications.ts:3-4,30-33`, `packages/api/src/services/user-preferences.ts:65-67`, `packages/web/src/pages/settings/NotificationsTab.tsx` (`:342-343`, `:452`, `:475`, `:608`, `:615`, `:668`, `:837`), `packages/web/src/hooks/usePreferences.ts:15`, `packages/web/src/components/NotificationStatusPopover.tsx:17`, `packages/web/src/pages/Notifications.tsx:141`
- Test: `slack.test.ts`, `packages/api/src/services/user-preferences.test.ts`, `packages/web/src/pages/settings/NotificationsTab.test.tsx`, `e2e/flows/settings-notifications.spec.ts`
- Docs: `.agents/pages/19-settings.md` (Notifications tab), `.agents/pages/17-notifications.md`, `.agents/api-surface.md` (services index, migrations index), `.agents/data-model.md` (`users.notify_provider`), `packages/api/AGENTS.md` (the `transports/*.ts` line: add Slack)

**Interfaces:**
- `slackTransport: ExternalNotificationTransport` — `isConfigured: (c) => !!c.webhook_url`; `send` POSTs `{ text: message }` as JSON to `c.webhook_url` with `AbortSignal.timeout(TRANSPORT_TIMEOUT_MS)` and throws `Slack webhook error ${status}: ${body}` on a non-2xx; `test` sends `Atlas test notification — external channel is connected.` and returns `endpoint_label: 'Slack (incoming webhook)'`, or `{ ok: false, error: 'No webhook URL configured' }`. Model it on `transports/teams.ts`.
- `transports/index.ts` exports `transports: Record<ExternalNotificationProvider, ExternalNotificationTransport>` (moved out of `external-notifications.ts`, which imports it; `user-preferences.ts` imports it too — the transports import only a type from `user-preferences.ts`, so there is no runtime cycle).
- `channelConfigured(c)` becomes `transports[c.provider].isConfigured(c)`.
- Migration `up`: drop `users_notify_provider_check`, add it back as `CHECK (notify_provider = ANY (ARRAY['telegram'::text, 'teams'::text, 'slack'::text]))`. `down`: `UPDATE users SET notify_provider = 'telegram' WHERE notify_provider = 'slack'`, then restore the two-value check.
- Web: one `PROVIDER_LABEL: Record<ExternalNotificationProvider, string>` = `{ telegram: 'Telegram', teams: 'Microsoft Teams', slack: 'Slack' }` exported from `hooks/usePreferences.ts`; the four places that spell a provider name read it. The picker gains `<MenuItem value="slack">Slack</MenuItem>`. The webhook field renders for `teams` and `slack` (`provider !== 'telegram'`) with `aria-label` `Teams webhook URL` / `Slack webhook URL`. Copy that names the channels becomes `Telegram, Teams or Slack`.

- [ ] **Step 1: Check first.** `grep -rn "'teams'" packages/api/src packages/web/src --include='*.ts' --include='*.tsx' | grep -v "test\|migrations\|From('teams')\|Into('teams')\|Table('teams')"`: every hit that branches on the provider must be in the Files list above. If one is not, add it to this task before starting.
- [ ] **Step 2: Write the failing tests.**

```ts
// slack.test.ts (stub global fetch, as teams.test.ts does)
it('posts { text } as JSON to the webhook', async () => {
    await slackTransport.send('hello', channel);
    expect(fetch).toHaveBeenCalledWith('https://hooks.slack.com/services/T/B/x', expect.objectContaining({
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: 'hello' }),
    }));
});
it('throws with the status and body on a refusal', ...);   // 404 'no_service' → 'Slack webhook error 404: no_service'
it('is configured only with a webhook URL', ...);
it('test() reports the endpoint label, or the missing URL', ...);
// user-preferences.test.ts
it('a Slack user with a webhook is a notify recipient; without one is not', ...);
it('saving notify_provider "slack" is accepted by the schema and the database', ...);
```

`NotificationsTab.test.tsx`: choosing **Slack** shows a field labelled `Slack webhook URL` and no Telegram fields; saving sends `notify_provider: 'slack'` and `notify_webhook`.

- [ ] **Step 3:** Run `pnpm -F @atlas/api exec vitest run src/services/transports/slack.test.ts src/services/user-preferences.test.ts` and `pnpm -F @atlas/web exec vitest run src/pages/settings/NotificationsTab.test.tsx -t "Slack"`. Expected: FAIL.
- [ ] **Step 4:** Implement: shared enum, migration + `db/types.ts`, transport, registry move, `channelConfigured`, web.
- [ ] **Step 5:** Run those files whole, plus `src/services/external-notifications.test.ts`, `src/db/migrations.test.ts`, `src/db/migrations-rollback.test.ts`. Expected: PASS. Then `pnpm -r typecheck` (a missed `Record<ExternalNotificationProvider, …>` fails here).
- [ ] **Step 6:** e2e, one test added to `e2e/flows/settings-notifications.spec.ts`: pick Slack, save a webhook URL, reload: Slack is still selected and the field shows the stored-value placeholder. Run that spec on chromium. Expected: PASS.
- [ ] **Step 7:** Update the docs.
- [ ] **Step 8:** Commit: `feat: Slack as a notification channel`.

---

### Task 10: Run receipt on the pull request

The server never calls `gh` for a runner-pinned run: `deliver()` (`workflow-engine.ts:1275`) builds the PR title and body and hands them to `ops.openPr` (`:1324`, again at `:1363` for sibling links), which is `runnerGitOp(… { op: 'openPr' … })` on a runner (`packages/runner/src/git.ts:167`) or `openPullRequest` locally (`worktree-orchestrator.ts:983`). Both rewrite the body when the PR already exists. So the receipt is more lines in that body.

**Files:**
- Create: `packages/api/src/services/run-receipt.ts`, `packages/api/src/services/run-receipt.test.ts`
- Modify: `packages/api/src/services/workflow-engine.ts` (`deliver`, the `body` array at `:1286-1292`)
- Test: `packages/api/src/services/workflow-engine.integration.test.ts` (the PR-body test at `:1100`)
- Docs: `.agents/architecture.md` (delivery / PR paragraph), `docs/adr/0015-one-task-one-pr.md` (one line under Consequences), `.agents/pages/35-workflow-run.md` only if it describes the PR description

**Interfaces:**
- `runReceiptLines(run: { id: string; item_id: string | null }): Promise<string[]>` — `[]` when `item_id` is null. Never throws: on an error it logs through `appLog().warn` and returns `[]` (a receipt is evidence about the run, not part of delivery; `recordGateResult` sets the precedent).
- `deliver` appends `...(await runReceiptLines(run))` after `...(await subtaskSummaryLines(run))`.

Content rules:
- Agent rows: `agent_runs` whose item is the Task or one of its Sub-tasks (`items.id = task OR items.parent_id = task`), `finishedRun('r.status')`, grouped by `agent_name` and `model`, ordered by cost descending then name. A null `agent_name` prints `Deleted agent`; a null `model` prints `default`.
- Cost cell: `$` + two decimals; `n/a` when every run in the group has a null cost.
- Total: `costRollupForRoot(taskId).totals` (`services/item-cost-tree.ts:113`), so it equals Analytics → Task.
- Checks: `listGateResultsForRun` for this run and its child runs (`parent_workflow_run_id = run.id`), keeping the last verdict per `command ?? script_id` + repo. Omit the Checks block when there are none.
- Exact shape:

```md

## Run receipt

| Agent | Model | Runs | Cost |
|---|---|---|---|
| Coder | claude-sonnet-4-5 | 2 | $1.20 |
| Code Reviewer | default | 1 | n/a |

**Total: $1.20** across 3 agent runs.

Checks: 1 passed, 1 failed.
- `pnpm test` — pass
- `pnpm lint` (web) — fail

_Costs are this Task's finished agent runs; checks are from this run. Updated by Atlas each time it pushes to this pull request._
```

The counts line is `Checks: N passed, M failed.` with `, K other` appended when any verdict is neither `pass` nor `fail`; each bullet prints the verdict word as stored. A Task with no finished agent run prints `No agent runs.` in place of the table and total. Pipes and backticks in an agent name or command are escaped (`\|`) or the command is truncated to 80 characters, so a cell cannot break the table.

- [ ] **Step 1: Write the failing tests** (`run-receipt.test.ts`):

```ts
it('a) lists agents and models with run counts and cost, and the Task total', async () => {
    // Task: Coder ×2 (0.70 + 0.50, claude-sonnet-4-5); Sub-task: Tester ×1 (0.30, model null)
    const md = (await runReceiptLines(run)).join('\n');
    expect(md).toContain('| Coder | claude-sonnet-4-5 | 2 | $1.20 |');
    expect(md).toContain('| Tester | default | 1 | $0.30 |');
    expect(md).toContain('**Total: $1.50** across 3 agent runs.');
});
it('b) the total equals the Analytics rollup', async () => {
    const total = (await costRollupForRoot(task.id)).totals.total_cost_usd;
    expect(md).toContain(`**Total: $${total.toFixed(2)}**`);
});
it('c) null costs print n/a and a deleted agent keeps its stamped name', async () => {
    expect(md).toContain('| Reviewer | gpt-5 | 1 | n/a |');     // total_cost_usd null
    expect(md).not.toMatch(/NaN|\| \| /);
});
it('d) checks show the last verdict per command, from this run and its sub-task runs', async () => {
    // `pnpm test`: fail then pass on the Task run; `pnpm lint` fail on a child run in repo web
    expect(md).toContain('Checks: 1 passed, 1 failed.');
    expect(md).toContain('- `pnpm test` — pass');
    expect(md).toContain('- `pnpm lint` (web) — fail');
});
it('e) in-flight and agent-less: still a receipt', async () => {
    // only an in_progress agent run and one gate result → 'No agent runs.' and the Checks block
});
it('f) a project run (no Task) has no receipt', async () => {
    expect(await runReceiptLines({ id: run.id, item_id: null })).toEqual([]);
});
it('g) a query failure returns [] instead of throwing', ...);
it('h) a pipe in an agent name does not add a column', ...);   // every table line has exactly 5 '|' that are not escaped
```

In the integration test at `:1100`, add `expect(prBody).toContain('## Run receipt')` and, in the test that continues a Task onto its existing PR, that the second body's total is larger than the first.

- [ ] **Step 2:** Run `pnpm -F @atlas/api exec vitest run src/services/run-receipt.test.ts`. Expected: FAIL (module missing).
- [ ] **Step 3:** Implement `run-receipt.ts` and the one-line change in `deliver`.
- [ ] **Step 4:** Run that file and `pnpm -F @atlas/api exec vitest run src/services/workflow-engine.integration.test.ts -t "PR"` (use the `describe` name around `:1100` if `-t "PR"` is too wide). Expected: PASS.
- [ ] **Step 5: e2e, check first.** `grep -rn "gh" e2e/fixtures e2e/flows/sdlc-full-chain.spec.ts | grep -i "stub\|body"`: if the stubbed `gh` records the PR body, add `expect(body).toContain('## Run receipt')` to `e2e/flows/sdlc-full-chain.spec.ts` and run that spec on chromium. If it does not record the body, add nothing and say in the commit body that the integration test is the proof.
- [ ] **Step 6:** Update the docs: the PR description carries a run receipt (agents, models, checks, Task cost), rewritten on every delivery; a hand edit to the description is overwritten, as it already was.
- [ ] **Step 7:** Commit: `feat(api): run receipt in the pull request description`.

---

### Task 11: ADR and the golden path

No code.

**Files:**
- Create: `docs/adr/0034-budgets-gate-new-work.md` (from `docs/adr/_template.md`; take the next free number if 0034 is used)
- Modify: `docs/adr/README.md` (index row), `.agents/functional-checklist.md`, `.agents/release-readiness.md`

- [ ] **ADR 0034 records:** budgets are checked when work starts, beside the licence gate, and never stop running or parked work (decisions 2 and 3); spend is the Analytics definition, summed by `spendWhere` with a synthetic scope, so there is one meaning of "spend"; the month runs on the org scheduling timezone (decision 1); alerts are claimed in the `budgets` row so one tick or many send one alert. Alternatives rejected: a hard stop of running runs (loses paid-for work and wedges a repo), reserving an estimate per run (no reliable estimate exists), a per-viewer month (a cap needs one clock). Consequence: a month can end above its cap by whatever was in flight.
- [ ] **`functional-checklist.md`:** add a golden-path row after G10: `G11 | Budget | admin, member | with the org budget below this month's spend, a queued Task stays queued and the Queue shows "Over budget: the organisation …"; Start now and a new terminal are refused with the same sentence; a parked run still resumes; raising the budget starts the Task within a tick | routes/budgets.test.ts, services/budgets.test.ts, workflow-engine.integration.test.ts ("budgets"), admin-budgets.spec.ts`. In "Known limits", delete "no budgets or spend alerts" (the priority and bulk phrases went in Tasks 5 and 7) and add: "a budget is checked when work starts, so a month can end above its cap". Add `/admin/budgets` to the Wave D route table.
- [ ] **Verify:** `grep -n "not priority\|no budgets\|bulk \"queue all\"" .agents/functional-checklist.md` returns nothing.
- [ ] **Commit:** `docs: ADR 0034 budgets, golden path G11`.

---

## Wave gate

After Task 11, on the branch: `pnpm -r typecheck && pnpm typecheck:e2e && pnpm -r lint && pnpm lint:knip`, then `pnpm -F @atlas/web bundle:check` (one new lazy admin route; the Tasks page gains a bar, not a dependency). The full release-readiness gates (`.agents/release-readiness.md`) run once before the PR is opened, with the "Last run" table updated in that PR. Runners need no update: the protocol version did not change.
