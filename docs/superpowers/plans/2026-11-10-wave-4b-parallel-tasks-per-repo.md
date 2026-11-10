# Wave 4b — Parallel Tasks per Repo Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let an admin allow more than one Task at a time in a repo, and make that safe by merging the moved default branch into a Task's branch before its pull request is opened or updated.

**Architecture:** `project_repos.max_concurrent_tasks` (default 1) replaces the fixed "one" inside the single repo-busy SQL condition Wave 0 left, so dispatch, the manual-start check and the Queue's wait reason all follow it. At End, `deliver()` gains one built-in step per repo, before the "has changes" check and the push: fetch the default branch and `git merge` it into the Task branch. A conflict aborts the merge and parks the run at End on the existing `delivery_failed` path; nothing is pushed.

**Tech Stack:** TypeScript strict, Fastify + Kysely + Postgres (`@atlas/api`), React + MUI (`@atlas/web`), Vitest, Playwright, git.

**Spec:** `docs/superpowers/specs/2026-11-10-enterprise-ready-campaign.md` (Wave 4 item 2). Supersedes the first decision of `docs/adr/0029-one-task-per-repo-and-idempotent-resume.md`.

## Shared changes (approving this plan approves these)

- `packages/shared/src/types/index.ts` — `IProjectRepo` gains `max_concurrent_tasks: number`.
- `packages/shared/src/schemas/index.ts` — `UpdateProjectRepoSchema` gains `max_concurrent_tasks: z.number().int().min(1).max(10).optional()`.
- No runner-protocol change: the merge uses the existing `git.op` `exec` operation (`packages/shared/src/runner-protocol/index.ts:169`), so `RUNNER_PROTOCOL_VERSION` stays and no runner reinstall is needed.
- No new `WorkflowParkKind`: a conflict parks as `delivery_failed`.

## Decisions made here (change any)

1. **Merge, not rebase.** A Task branch is usually already on the remote before End (`push_upstream` publishes it at checkout, and a continued Task already has a PR). Rebasing rewrites those commits, so the push would need a force-push onto a branch under review, which Atlas never does today and which discards review anchors. A merge is one new commit, pushes fast-forward, and shows a conflict once instead of once per replayed commit. Teams that squash-merge never see the merge commit.
2. **Built-in engine step at End, not a workflow node.** A node would have to be added to every existing workflow and template, and raising the limit on a repo whose workflow lacks it would silently bring back conflicting PRs. In `deliver()` it cannot be forgotten.
3. **It runs for every PR delivery, at any limit.** The default branch also moves when people merge by hand. So at limit 1 one thing does change: a run whose branch conflicts with the default branch now parks at End instead of opening a PR GitHub marks as conflicting. If "nothing changes at limit 1" must be literal, gate Task 4's call on `repo.max_concurrent_tasks > 1`.
4. **A conflict parks for the Task owner; no agent resolves it.** The run parks at End (`delivery_failed`), the checkout is kept, the owner merges by hand in it and resumes. An agent conflict-fixer is not built.
5. **A clean merge is pushed without re-running the workflow's Script steps.** The PR's own CI is the check on the merged result. Sending the run back to its gates needs a rule for "which step" that the graph does not give.
6. **Limit is per repo, 1–10, default 1.** A parked run still holds its slot (ADR 0029's rule, kept). A multi-repo Task waits until every one of its repos has a free slot.
7. **`workflows.max_parallel_runs` still applies.** Both limits must have room.
8. **Left alone:** `push_to_default` workflows (their push already rebases on a non-fast-forward), the rebase `prepareWorktree` does when a parked run resumes, and stop/cancel delivery (`deliver({ openPr: false })` does not merge).

## Global Constraints

- Branch: `feat/wave-4-parallel-tasks`. One commit per task.
- `packages/shared/` changes are exactly the two lines above.
- Migrations are append-only: use the next free number in `packages/api/src/db/migrations/` (written `NNN` below). The ADR takes the next free number in `docs/adr/` (written `00NN`).
- No `any` or `!` without a WHY comment; named exports only; no comments that say what code does.
- `.agents/` docs change in the same commit as the behaviour they describe.
- Tests: only the changed files' tests plus the one e2e spec named. No full suites.
- API unit tests need their own DB: `DATABASE_URL` and `TEST_DATABASE_URL=…/atlas_wave4b_tasks_test`.
- e2e runs one at a time. Never kill processes by port or name; ports 4100/4101 belong to the user's dev servers.
- Git helpers take `withProjectGitLock`, which is not re-entrant: never call one from inside another.
- Never stage `e2e-logs/`, `test-results/`, `.atlas/` or screenshots.
- End every commit message with `Co-Authored-By: Claude <noreply@anthropic.com>`.

## Review Focus

1. Two Tasks finish in one clone and the second's `git fetch` moves `origin/<base>` under the first: a multi-repo Task's untouched repo must still log "no changes" and get no PR (Task 4, test d).
2. A conflict at End: the checkout is left clean (no `MERGE_HEAD`, no conflict markers) and nothing is pushed (Task 3 test c, Task 4 test b).
3. A multi-repo Task where one repo has room and the other is full: it waits (Task 2, test c).
4. A Task with empty `repo_ids`: it keeps whatever Wave 0 decided for it; the limit must not start blocking or unblocking it (Task 2, Step 1 and test f).
5. The default branch cannot be fetched at End (network, credential): the run parks with the fetch error, it does not push an unmerged branch (Task 3 test d).

---

### Task 1: The limit is stored on the repo

**Files:**
- Create: `packages/api/src/db/migrations/NNN_repo_max_concurrent_tasks.ts`
- Modify: `packages/shared/src/types/index.ts:334-346`, `packages/shared/src/schemas/index.ts:746-755`, `packages/api/src/services/project-repos.ts` (`fromRow`, `update` at ~152), `packages/web/src/test-utils/factories.ts` (repo factory)
- Test: `packages/api/src/services/project-repos.test.ts`, `packages/shared/src/schemas/schemas.test.ts`
- Docs: `.agents/data-model.md` (project repo entity), `.agents/api-surface.md` (`PATCH /api/projects/:id/repos/:repoId` row; migrations index)

**Interfaces:**
- Produces: column `project_repos.max_concurrent_tasks integer NOT NULL DEFAULT 1 CONSTRAINT project_repos_max_concurrent_tasks_check CHECK (max_concurrent_tasks BETWEEN 1 AND 10)`; `IProjectRepo.max_concurrent_tasks`; `projectReposService.update(projectId, repoId, patch)` accepts `max_concurrent_tasks?: number | undefined`.

- [ ] **Step 1: Write the failing tests.**

```ts
// project-repos.test.ts
it('a new repo allows one Task at a time', async () => {
    expect((await projectReposService.list(projectId))[0]?.max_concurrent_tasks).toBe(1);
});
it('update stores max_concurrent_tasks', async () => {
    const r = await projectReposService.update(projectId, repoId, { max_concurrent_tasks: 3 });
    expect(r.max_concurrent_tasks).toBe(3);
});
// schemas.test.ts
it('UpdateProjectRepoSchema bounds max_concurrent_tasks to 1–10 integers', () => {
    expect(UpdateProjectRepoSchema.safeParse({ max_concurrent_tasks: 3 }).success).toBe(true);
    for (const bad of [0, 11, 1.5, '2']) expect(UpdateProjectRepoSchema.safeParse({ max_concurrent_tasks: bad }).success).toBe(false);
});
```

- [ ] **Step 2:** Run `pnpm -F @atlas/shared exec vitest run src/schemas/schemas.test.ts -t "max_concurrent_tasks"` and `pnpm -F @atlas/api exec vitest run src/services/project-repos.test.ts -t "max_concurrent_tasks"`. Expected: FAIL.
- [ ] **Step 3:** Write the migration (`up` adds the column with the constraint above; `down` drops it), the shared type and schema lines, and pass the field through `fromRow` and `update`'s patch type. The route already parses with `UpdateProjectRepoSchema`, so it needs no change.
- [ ] **Step 4:** Run both commands again, then `pnpm -r typecheck`. Expected: PASS; fix any fixture that builds an `IProjectRepo` by hand by adding `max_concurrent_tasks: 1`.
- [ ] **Step 5:** Update the two docs. Commit: `feat(api): per-repo limit on concurrent Tasks (stored, default 1)`.

---

### Task 2: Dispatch, manual start and the Queue follow the limit

**Files:**
- Modify: `packages/api/src/services/workflow-engine.ts` (the repo-busy fragment and `taskHoldingRepoOf` Wave 0 added near `oldestReadyItem`; `startWorkflowRun`), `packages/api/src/services/workflow-queue.ts` (the repo-busy wait reason Wave 1 added)
- Test: `packages/api/src/services/workflow-engine.integration.test.ts` (beside "one Task at a time per repo", ~line 1372), `packages/api/src/routes/workflow-queue.test.ts`
- Docs: `.agents/architecture.md` (the "One Task at a time per repo" sentence, ~line 282), `.agents/swarm-architecture.md:109`, `.agents/pages/13-queue.md` (wait reasons), `.agents/functional-checklist.md:84` (known limits)

**Interfaces:**
- Consumes: `project_repos.max_concurrent_tasks` (Task 1); Wave 0's single busy fragment and `dispatchOrder`.
- Produces: `repoAtLimitFor(itemId: string): Promise<{ repo_name: string; limit: number; holder_title: string } | null>` in `workflow-engine.ts`, exported for the Queue. It replaces `taskHoldingRepoOf`. `holder_title` is the title of the oldest other Task holding a slot in that repo.

- [ ] **Step 1: Check first.** Read the fragment Wave 0 landed and how it treats a Task with empty `repo_ids` (note `projectReposService.forTask` falls back to the project's first repo, `project-repos.ts:108-112`). Keep that treatment exactly. If Wave 0 changed dispatch to resolve empty `repo_ids` to the first repo, apply the same resolution wherever the SQL below says `i.repo_ids`; if you cannot tell which it did, stop and report.
- [ ] **Step 2: Write the failing tests** in `describe('per-repo Task limit')`, with the fixtures of the test at ~1372 (`r1`, `r2` are repo ids; set limits with a direct `UPDATE project_repos`):

```ts
it('a) limit 1 is unchanged: the second Task in the repo waits', async () => {
    expect(await tickWorkflowDispatch()).toBe(1);
});
it('b) limit 2 starts two Tasks and holds the third', async () => {
    // three ready Tasks on r1, workflow max_parallel_runs = 5, r1 limit 2
    expect(await tickWorkflowDispatch()).toBe(2);
    expect(await tickWorkflowDispatch()).toBe(0);
});
it('c) a multi-repo Task waits when any of its repos is full', async () => {
    // r1 limit 2, r2 limit 1; Task A runs on [r2]; Task B is ready on [r1, r2]
    expect(await tickWorkflowDispatch()).toBe(0);
});
it('d) a parked run still holds its slot', async () => {
    // r1 limit 2; A and B on r1, A parked (waiting_for_owner), B running; C ready on r1
    expect(await tickWorkflowDispatch()).toBe(0);
});
it('e) a manual start over the limit is refused, naming the repo', async () => {
    // r1 (name "core") limit 2 with two Tasks running
    await expect(startWorkflowRun(wf.id, taskC.id)).rejects.toMatchObject({
        code: 'conflict',
        message: 'core already has 2 Tasks running. Wait for one to finish, or stop one.',
    });
});
it('f) a Task with no repos behaves as it did before this change', async () => {
    // assert the same outcome Wave 0's test c asserts for taskC.repo_ids = []
});
it('g) raising the limit lets the waiting Task start on the next pass', async () => {
    // from (a): UPDATE project_repos SET max_concurrent_tasks = 2, then
    expect(await tickWorkflowDispatch()).toBe(1);
});
```

`workflow-queue.test.ts`:

```ts
it('names the repo and its limit when a queued Task waits for a slot', async () => {
    // r1 "core" limit 2, two running, one queued
    // the queued Task's wait reason (the field Wave 1 added) equals:
    expect(reason).toBe('Waiting for core: 2 Tasks are already running there.');
});
```

- [ ] **Step 3:** Run `pnpm -F @atlas/api exec vitest run src/services/workflow-engine.integration.test.ts -t "per-repo Task limit"`. Expected: b, e, g fail; the rest pass or fail on fixtures only.
- [ ] **Step 4:** Replace the body of the single busy fragment with the count form. It is true when some repo of Task `i` already has its limit of *other* live Tasks:

```sql
exists (
    select 1 from project_repos r
    where i.repo_ids ? r.id
      and (select count(*) from workflow_runs busy
           join items bi on bi.id = busy.item_id
           where busy.status in ('running', 'waiting_for_owner')
             and busy.parent_workflow_run_id is null
             and busy.item_id <> i.id
             and bi.repo_ids ? r.id) >= r.max_concurrent_tasks
)
```

`oldestReadyItem` uses `not (…)`. `repoAtLimitFor` runs the same fragment for one item and returns the first full repo (by `project_repos.position`) with its limit and the oldest holder's title. Do not write the condition twice.
- [ ] **Step 5:** In `startWorkflowRun`, call `repoAtLimitFor` where `taskHoldingRepoOf` was called. Message: when `limit === 1`, Wave 0's sentence unchanged (`` `${holder_title} is running in the same repo. Wait for it to finish, or stop it.` ``); otherwise the sentence in test e.
- [ ] **Step 6:** In `workflow-queue.ts`, build the repo-busy reason from `repoAtLimitFor`: Wave 1's sentence unchanged when `limit === 1`, the sentence in the queue test otherwise. If Wave 1 typed the reason text as a literal union in `@atlas/shared`, stop and report (that would be a third shared change).
- [ ] **Step 7:** Run both test files whole: `pnpm -F @atlas/api exec vitest run src/services/workflow-engine.integration.test.ts src/routes/workflow-queue.test.ts`. Expected: PASS, Wave 0's "manual start and one Task per repo" tests included.
- [ ] **Step 8:** Update the four docs: the rule is now "at most `max_concurrent_tasks` Tasks per repo, default 1"; a multi-repo Task needs a slot in each repo; a parked run holds its slot. Commit: `feat(api): dispatch and manual start honour the per-repo Task limit`.

Known and unchanged: a manual start does not go through the dispatch chain, so a manual start racing a dispatch pass can exceed a limit by one. True since Wave 0; Wave 5's advisory lock is the fix.

---

### Task 3: `syncWithBase` — merge the default branch, or say why not

One algorithm for both execution modes: it only needs "run git with these args in the checkout".

**Files:**
- Create: `packages/api/src/services/sync-base.ts`
- Test: `packages/api/src/services/sync-base.test.ts`

**Interfaces:**
- Produces:

```ts
export type GitRun = (args: string[]) => Promise<{ code: number; stdout: string; stderr: string }>;
export type SyncBaseResult =
    | { ok: true; merged: boolean }                       // merged: HEAD moved
    | { ok: false; conflicts: string[]; detail: string }; // conflicts empty = fetch or merge failed for another reason
export async function syncWithBase(git: GitRun, base: string): Promise<SyncBaseResult>;
```

Sequence: `rev-parse HEAD` → `fetch origin <base>` (non-zero → `ok: false`, no conflicts, `detail` = stderr trimmed to 300 chars) → `merge --no-edit origin/<base>` → on non-zero: `diff --name-only --diff-filter=U` gives `conflicts`, then `merge --abort` always → `rev-parse HEAD` again to set `merged`.

- [ ] **Step 1: Write the failing tests.** Each builds a bare "remote" and a clone in `mkdtempSync` with real git (`git init --bare`, clone, branch `atlas/wf/T-1`), and passes a `GitRun` that runs `execFile('git', ['-C', clone, ...args])` and never rejects.

```ts
it('a) default branch unchanged: ok, merged false, HEAD unchanged', ...);
it('b) default branch moved, no overlap: ok, merged true, both files present, HEAD has two parents', ...);
it('c) conflict: ok false, conflicts ["a.txt"], and the checkout is clean', async () => {
    expect(r).toEqual({ ok: false, conflicts: ['a.txt'], detail: expect.any(String) });
    expect(await out(['status', '--porcelain'])).toBe('');
    expect(existsSync(join(clone, '.git', 'MERGE_HEAD'))).toBe(false);
    expect(await out(['rev-parse', 'HEAD'])).toBe(headBefore);
});
it('d) fetch fails (remote folder removed): ok false, conflicts [], detail carries git stderr', ...);
it('e) the branch is behind only (no own commits): fast-forwards, merged true, one parent', ...);
```

- [ ] **Step 2:** Run `pnpm -F @atlas/api exec vitest run src/services/sync-base.test.ts`. Expected: FAIL (module missing).
- [ ] **Step 3:** Implement `syncWithBase` as the sequence above.
- [ ] **Step 4:** Run the same command. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(api): syncWithBase merges the default branch into a checkout`.

---

### Task 4: End merges the default branch before push and PR

**Files:**
- Modify: `packages/api/src/services/worktree-orchestrator.ts` (new export beside `pushWorktree`, ~824), `packages/api/src/services/workflow-engine.ts` (`DeliveryOps` ~1225, `deliveryOps` ~1231, `deliver` ~1297-1310)
- Create: `docs/adr/00NN-parallel-tasks-per-repo.md`
- Test: `packages/api/src/services/workflow-engine.integration.test.ts` (the `git` mock at line ~41 gains `syncWorktreeWithBase`), `packages/api/src/services/workflow-engine-runner.test.ts`
- Docs: `docs/adr/0029-one-task-per-repo-and-idempotent-resume.md` (Status line), `docs/adr/README.md` (index), `.agents/api-surface.md` (the `workflow-engine.ts` row's `deliver` sentence and the "At End" multi-repo bullet, ~778-781; `worktree-orchestrator.ts` row; new `sync-base.ts` row), `.agents/architecture.md:282`, `packages/api/AGENTS.md` ("Worktree Lifecycle" paragraph), `AGENTS.md` (Design list: add the ADR)

**Interfaces:**
- Consumes: `syncWithBase`, `GitRun`, `SyncBaseResult` (Task 3); `runnerGitOp(run, repoId, { op: 'exec', args })`, which returns `{ code, stdout_b64, stderr }`.
- Produces:
  - `syncWorktreeWithBase(worktreePath: string, base: string, credentialId: string | null, projectId: string): Promise<SyncBaseResult>` in `worktree-orchestrator.ts`. It takes `withProjectGitLock(projectId, …)`, builds the git env the way `pushWorktreeInner` does (credential config for the fetch and the merge commit's identity; clean it up in `finally`), and calls `syncWithBase`.
  - `DeliveryOps.syncBase(repo: RunRepo, path: string, base: string): Promise<SyncBaseResult>`: local → `syncWorktreeWithBase(path, base, repo.credential_id, repo.id)`; runner → `syncWithBase` with a `GitRun` that calls `runnerGitOp(run, repo.id, { op: 'exec', args })` and decodes `stdout_b64`.

- [ ] **Step 1: Write the failing tests** in `describe('workflow engine — End merges the default branch')`:

```ts
it('a) a PR delivery merges before it pushes', async () => {
    // order of calls: syncWorktreeWithBase, then pushWorktree, then openPullRequest
    expect(git.syncWorktreeWithBase).toHaveBeenCalledWith('/tmp/atlas-wf-test', 'main', null, 'p1');
    expect(git.syncWorktreeWithBase.mock.invocationCallOrder[0]).toBeLessThan(git.pushWorktree.mock.invocationCallOrder[0]);
});
it('b) a conflict parks at End and pushes nothing', async () => {
    git.syncWorktreeWithBase.mockResolvedValueOnce({ ok: false, conflicts: ['src/a.ts', 'src/b.ts'], detail: 'CONFLICT' });
    expect(await runOf(runId)).toMatchObject({
        status: 'waiting_for_owner',
        park_reason:
            'atlas/wf/ATL-2 conflicts with main (src/a.ts, src/b.ts). In the run\'s checkout run `git merge origin/main`, fix the conflicts and commit. Resume the run to retry delivery.',
    });
    expect(git.pushWorktree).not.toHaveBeenCalled();
    expect(git.openPullRequest).not.toHaveBeenCalled();
    expect(git.cleanupWorktreeAfterPush).not.toHaveBeenCalled();
});
it('c) resuming after the owner merged by hand delivers', async () => {
    // from (b): next syncWorktreeWithBase resolves { ok: true, merged: false }; resumeWorkflowRun(runId)
    expect((await runOf(runId)).status).toBe('completed');
});
it('d) multi-repo: a repo the Task did not change is merged first, then skipped', async () => {
    // fixtures of "multi-repo Tasks (ADR 0017/0018)"; hasChanges false for web
    // syncWorktreeWithBase called for both repos; pushWorktree only for core; log has "web: no changes"
});
it('e) a failed fetch parks with the reason', async () => {
    git.syncWorktreeWithBase.mockResolvedValueOnce({ ok: false, conflicts: [], detail: 'could not read from remote' });
    expect((await runOf(runId)).park_reason).toBe(
        'Could not merge main into atlas/wf/ATL-2: could not read from remote. Resume the run to retry delivery.',
    );
});
it('f) no merge for push_to_default, for keep-local (push_code off), or when stopping a run', async () => {
    expect(git.syncWorktreeWithBase).not.toHaveBeenCalled();
});
it('g) more than five conflicting files are counted, not listed', async () => {
    // seven files → "(a, b, c, d, e and 2 more)"
});
```

`workflow-engine-runner.test.ts`:

```ts
it('a runner-pinned run merges through git.op exec', async () => {
    // the runner mock records git.op payloads; expect, in order, exec args:
    // ['rev-parse','HEAD'], ['fetch','origin','main'], ['merge','--no-edit','origin/main'], ['rev-parse','HEAD']
    // and then op 'push'
});
```

- [ ] **Step 2:** Run `pnpm -F @atlas/api exec vitest run src/services/workflow-engine.integration.test.ts -t "End merges the default branch"`. Expected: FAIL.
- [ ] **Step 3:** Add `syncWorktreeWithBase` and `DeliveryOps.syncBase`.
- [ ] **Step 4:** In `deliver`, inside `if (workflow.push_code)`, right after `commitPending` and **before** the `hasChanges` skip, when `opts.openPr && workflow.raises_pr && !workflow.push_to_default`: call `ops.syncBase(repo, path, base)`. On `ok: false`: set `result.failure ??=` the sentence from test b (conflicts; first five files, then `and N more`) or test e (no conflicts), prefixed with `tag`; push a matching `log` line; `continue` to the next repo without pushing. On `ok: true` with `merged`, log `` `${tag}merged ${base}` ``. `finishRun` already parks on `result.failure` and appends "Resume the run to retry delivery."; the existing rule that any failure skips cleanup keeps every checkout.

The order matters: with several Tasks in one clone, another Task's fetch moves `origin/<base>`, and `hasChanges` (`git diff origin/<base> HEAD`) would then report an untouched repo as changed. After the merge the diff is the Task's own changes again.
- [ ] **Step 5:** Run both test files whole: `pnpm -F @atlas/api exec vitest run src/services/workflow-engine.integration.test.ts src/services/workflow-engine-runner.test.ts`. Expected: PASS. Existing delivery tests need the mock's default `syncWorktreeWithBase: vi.fn(async () => ({ ok: true, merged: false }))`.
- [ ] **Step 6:** Write the ADR (`00NN. Several Tasks per Repo, Merged Before the PR`; Status `Accepted`; Supersedes the first decision of 0029). Context: ADR 0029's Apple Shop conflict. Decision: Decisions 1–8 above. Consequences: a conflict stops at End for the owner; merge commits appear in PRs; a clean merge is not re-verified by Atlas; the other three decisions of 0029 stand. Change ADR 0029's Status to `Accepted; "one Task at a time per repo" superseded by 00NN`. Update the docs listed above.
- [ ] **Step 7:** Commit: `feat(api): merge the default branch into a Task branch before its PR (ADR 00NN)`.

---

### Task 5: The setting in the Edit repo dialog

**Files:**
- Modify: `packages/web/src/pages/project/ProjectReposCard.tsx` (`EditRepoDialog`, ~274-359; repo row ~179)
- Test: `packages/web/src/pages/project/ProjectReposCard.test.tsx`, `e2e/flows/project-tabs-full.spec.ts`
- Docs: `.agents/pages/03-project-detail.md` (Repos tab → Edit repo dialog)

**Interfaces:**
- Consumes: `IProjectRepo.max_concurrent_tasks`; the existing update mutation, whose payload type follows `UpdateProjectRepoSchema`.

Copy:
- Field label: `Tasks at once`. `type="number"`, `inputProps={{ min: 1, max: 10, step: 1 }}`.
- Helper text: `How many Tasks may run in this repo at the same time. Each Task merges the default branch into its branch before its pull request; one that conflicts stops for its owner to resolve.`
- Out of range or not a whole number: helper text `Enter a whole number from 1 to 10.`, error state, **Save** disabled.
- Repo row: when the value is above 1, a mono caption after the default-branch chip: `up to {n} Tasks at once`. Nothing at 1.

- [ ] **Step 1: Write the failing tests** in `ProjectReposCard.test.tsx`:

```ts
it('a) the dialog shows the saved limit and saves a new one', ...);
//    repo with max_concurrent_tasks: 1 → field value '1'; type 3 → Save →
//    the update call body contains { max_concurrent_tasks: 3 }
it('b) 0, 11 and 1.5 disable Save and show "Enter a whole number from 1 to 10."', ...);
it('c) the row says "up to 3 Tasks at once" only above 1', ...);
it('d) an untouched limit is not sent', ...);
//    change only Default branch → body has no max_concurrent_tasks key
```

- [ ] **Step 2:** Run `pnpm -F @atlas/web exec vitest run src/pages/project/ProjectReposCard.test.tsx`. Expected: the four new tests FAIL.
- [ ] **Step 3:** Implement with MUI `TextField` and theme tokens only.
- [ ] **Step 4:** Run the same command, then `pnpm -F @atlas/web typecheck && pnpm -F @atlas/web lint`. Expected: PASS.
- [ ] **Step 5:** Add one e2e test to `e2e/flows/project-tabs-full.spec.ts`: Repos tab → Edit a repo → set **Tasks at once** to 2 → Save → reload → the row shows `up to 2 Tasks at once`; set it back to 1. Run `pnpm exec playwright test e2e/flows/project-tabs-full.spec.ts --project=chromium`. Expected: PASS.
- [ ] **Step 6:** Update the page doc. Commit: `feat(web): per-repo "Tasks at once" setting`.

---

## Wave gate

On the branch: `pnpm -r typecheck && pnpm -r lint && pnpm lint:knip`. Add a golden-path row to `.agents/functional-checklist.md`: "two Tasks run at once in a repo set to 2; the second's PR contains the first's merged change; a conflicting Task parks at End". The full release-readiness gates run once for Wave 4, with the "Last run" table updated in that PR.
