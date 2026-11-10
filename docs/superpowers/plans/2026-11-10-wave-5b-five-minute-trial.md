# Wave 5b — Try Atlas in Five Minutes Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A prospect runs one `docker compose` command, opens a link, and watches a Task go from queued to a finished workflow run, with no runner, no AI key and no GitHub account.

**Architecture:** A second compose file starts Postgres and the normal server image with three settings: `ATLAS_TRIAL=true`, simulated agents (`ATLAS_AI_ENABLED=false`) and in-process execution (`ATLAS_EXECUTION=local`). The server refuses to boot in trial mode unless all of those hold and the public URL is localhost. When the prospect finishes the normal `/setup` form, the server seeds one project with a small local git repo, the "Quick change" workflow and three Tasks, and queues the first. The existing "Simulated" pill reads "Trial" so the stack cannot be mistaken for a real one. No licence is involved: an unlicensed install already allows the one admin `/setup` creates.

**Tech Stack:** Docker Compose, the existing `Dockerfile` image, Fastify + Kysely, git (already in the image), React + MUI, Vitest, bash (`scripts/docker-drill.sh`).

**Spec:** `docs/superpowers/specs/2026-11-10-enterprise-ready-campaign.md` (Wave 5, item 4).

## Shared changes (approving this plan approves these)

- `packages/shared/src/types/index.ts`, `IOrgSettings`: add `trial: boolean`, with the comment "Reflects the ATLAS_TRIAL env var at read time; never persisted." beside `ai_enabled`. This is how the repo declares a new environment flag the web reads (`AGENTS.md`, "What NOT to Do"). Nothing else.

## Decisions made here (change any)

1. **No trial licence.** Unlicensed mode already gives one seat (`UNLICENSED_SEATS = 1`, `services/license.ts`) and blocks nothing else: `assertLicenseWritable` only refuses writes after an expired licence's grace period. One person is enough to try Atlas. See "Dropped".
2. **`/setup` stays, pre-filled.** The prospect picks their own email and password, so no login credential is generated, stored or printed. In trial mode the server also logs a ready link, `<public url>/setup?token=<token>`, and the setup page reads `?token=` into its first field (for every install, not only trials).
3. **The demo data is seeded when setup completes**, not at boot: the Tasks need an owner, and seeding at that moment means the first Task starts while the prospect is landing on the dashboard.
4. **Secrets.** Postgres password: the default `atlas-trial`, written as `${ATLAS_TRIAL_PG_PASSWORD:-atlas-trial}` in the trial compose file (a literal password inside the connection URL fails the secretlint pre-commit hook); the database has no published port and holds demo data only. `ATLAS_MASTER_KEY`: generated on first start into the trial's own data volume (`/home/node/.atlas/trial-master-key`, mode 600) by the compose command, never written in a file in the repo, so anything a prospect stores is still encrypted under a key nobody else has.
5. **Hard to mistake for production.** The port is published on `127.0.0.1` only; the compose project is named `atlas-trial` with its own volumes; no `restart:` policy; the server exits at boot if `ATLAS_TRIAL=true` is combined with real AI, runner execution or a non-localhost public URL; the top-bar pill reads **Trial** on every page.
6. **The workflow is "Quick change" from the starter template**, with three edits made by the seed: its Tests step runs `node --test` (Node is in the image), and push and pull request are off (there is no remote to push to). The run ends with the Task in **In review**, exactly as a real run ends before its PR merges.
7. **Three Tasks.** `TRY-1` is queued at seed time so there is a run to watch and then read. `TRY-2` and `TRY-3` are Ready and not queued, for the prospect to queue from the Task page.
8. **Trial to real install: start clean.** Nothing in a trial is real work (simulated output, a sample repo, a throwaway key). The doc says to export any workflow the prospect built (Workflow → Export, which exists) and import it after a normal install; everything else is deleted with `docker compose … down -v`.
9. **The image is built locally unless `ATLAS_IMAGE` names a published one.** See "Not settled by reading": five minutes holds for a pulled image, not for a first local build.

## Dropped

**"A built-in trial licence" is not needed.** Evidence: `services/license.ts` — with no licence, `seatLimit()` returns `UNLICENSED_SEATS` (1), which is the admin `/setup` creates, and `currentState` is `unlicensed`, which is not read-only. The setup page already says so: "Without a license only your admin account can sign in; you can add one later." A licence baked into a public compose file would also be reusable by anyone until it expired.

If a multi-seat trial is wanted later, this repo needs no change (`ATLAS_LICENSE` already seeds a token at boot). The License Portal repo would have to issue a token that `verifyLicenseToken` accepts: signed with the production key matching `LICENSE_PUBLIC_KEY_PEM`, `mode: "offline"`, no `install_id`, `tier: "trial"`, `seats: N`, a short `expires_at`. That is an external dependency and a product call (a shared token cannot be revoked per prospect), so it is out of this plan.

## Global Constraints

- Branch: `feat/wave-5-trial`. One commit per task.
- Waves 0–4 have landed. Line numbers below were read on `a3c8504` (2026-11-10); find the named symbol with grep before editing.
- Only the shared change listed above.
- `deploy/docker-compose.yml`, `deploy/.env.example` and the production boot path do not change behaviour: every new branch is behind `ATLAS_TRIAL === 'true'`, except the `?token=` pre-fill on `/setup`.
- The existing log line `[setup] No users yet. Open /setup and enter this one-time setup token: <token>` stays byte for byte: `scripts/docker-drill.sh` parses it.
- The trial must need no agent CLI, no `gh`, and no outbound network call.
- No `any` or `!` without a WHY comment; named exports only; no comments that say what code does; no `console.log` in API code (use the logger).
- `.agents/` docs change in the same commit as the behaviour they describe.
- Web stays inside the bundle budgets (`pnpm -F @atlas/web bundle:check`); the pill is in the startup chunk, so add no import there.
- Tests: only the changed files' tests plus the checks named. API tests need `DATABASE_URL` and `TEST_DATABASE_URL=…/atlas_wave5b_test`. Never kill processes by port or name (4100/4101 are the user's dev servers). The drill uses its own compose project and port.
- Never stage `e2e-logs/`, `test-results/`, `.atlas/` or screenshots.
- End every commit message with `Co-Authored-By: Claude <noreply@anthropic.com>`.

## Review Focus

1. Someone sets `ATLAS_TRIAL=true` on a real install (real AI, runners, or a public hostname): the server exits at boot with one message naming all three conditions (Task 1, tests a–d).
2. The seed fails halfway (git missing, disk full, a template agent's model not in the registry): setup still succeeds, the admin can sign in, and the log says what failed (Task 2, the setup test "a failing seed still completes setup").
3. `docker compose down` then `up` on the same volumes: the same master key is read back, no second seed, the prospect's account still signs in (Task 4, drill check).
4. Port 8080 is taken: `ATLAS_TRIAL_PORT=9090` moves both the published port and `ATLAS_PUBLIC_URL`, so sign-in is not refused as cross-origin (Task 4, the drill runs on a non-default port).
5. A `/setup?token=` link opened after setup is complete: the page's existing "Setup is already complete — sign in instead." path, not a broken form (Task 3, test c).

---

### Task 1: Trial mode flag, boot guard and the Trial pill

**Files:**
- Modify: `packages/shared/src/types/index.ts` (`IOrgSettings`), `packages/api/src/config.ts`, `packages/api/src/main.ts` (a `bootStep` right after the `ATLAS_MASTER_KEY check`), `packages/api/src/services/org-settings.ts` (beside `ai_enabled`), `packages/web/src/components/SimulatedBadge.tsx`, `packages/web/src/components/Topbar.tsx` (~line 96)
- Test: `packages/api/src/config.test.ts` (create if absent), `packages/api/src/routes/settings.test.ts`, `packages/web/src/components/SimulatedBadge.test.tsx` (create if absent)
- Docs: `.agents/coming-soon.md` ("Notes on simulated mode": the pill reads Trial in trial mode), `.agents/api-surface.md` (`GET /api/settings` gains `trial`), `.agents/data-model.md` (org settings fields)

**Interfaces:**
- Produces, in `config.ts`:
  - `isTrial(): boolean` — `process.env['ATLAS_TRIAL'] === 'true'`.
  - `TRIAL_CONFIG_ERROR`, exact: `ATLAS_TRIAL=true is a throwaway demo mode. It needs simulated agents (ATLAS_AI_ENABLED unset or false), ATLAS_EXECUTION=local and an ATLAS_PUBLIC_URL on localhost or 127.0.0.1. For a real install use deploy/docker-compose.yml.`
  - `assertTrialConfig(): void` — no-op unless `isTrial()`; throws `new Error(TRIAL_CONFIG_ERROR)` when `ATLAS_AI_ENABLED === 'true'`, or `ATLAS_EXECUTION` (trimmed, lower-cased) is not `local` (read the env var here; importing `executionMode` from `services/runner-exec.ts` into `config.ts` would create an import cycle), or the hostname of `ATLAS_PUBLIC_URL` (parsed with `new URL`) is not `localhost` or `127.0.0.1` (a missing or unparsable URL also throws).
- `getOrgSettings()` returns `trial: isTrial()`.
- `SimulatedBadge` gains `trial?: boolean`. When true: label `Trial`, `aria-label="Trial mode"`, tooltip exact: "This is a trial stack. Agent output is simulated, nothing is pushed anywhere, and it only listens on this machine. For a real install see docs/guide/install.md." `Topbar` passes `trial={settings?.trial === true}` using the settings query it already reads for `aiEnabled`. The run-level Simulated chips are unchanged.

- [ ] **Step 1: Write the failing tests.**

```ts
// config.test.ts — set and restore process.env around each case
const env = (o: Record<string, string | undefined>) => Object.assign(process.env, { ATLAS_TRIAL: 'true', ATLAS_AI_ENABLED: 'false', ATLAS_EXECUTION: 'local', ATLAS_PUBLIC_URL: 'http://localhost:8080', ...o });
it('a) passes for simulated + local + localhost', () => { env({}); expect(() => assertTrialConfig()).not.toThrow(); });
it('b) refuses real AI', () => { env({ ATLAS_AI_ENABLED: 'true' }); expect(() => assertTrialConfig()).toThrow(TRIAL_CONFIG_ERROR); });
it('c) refuses runner execution', () => { env({ ATLAS_EXECUTION: 'runner' }); expect(() => assertTrialConfig()).toThrow(TRIAL_CONFIG_ERROR); });
it('d) refuses a public hostname, and a missing URL', () => {
    env({ ATLAS_PUBLIC_URL: 'https://atlas.example.com' }); expect(() => assertTrialConfig()).toThrow(TRIAL_CONFIG_ERROR);
    env({ ATLAS_PUBLIC_URL: '' }); expect(() => assertTrialConfig()).toThrow(TRIAL_CONFIG_ERROR);
});
it('e) does nothing when ATLAS_TRIAL is not "true"', () => { env({ ATLAS_TRIAL: 'false', ATLAS_AI_ENABLED: 'true', ATLAS_EXECUTION: 'runner' }); expect(() => assertTrialConfig()).not.toThrow(); });
it('f) 127.0.0.1 is accepted', () => { env({ ATLAS_PUBLIC_URL: 'http://127.0.0.1:9090' }); expect(() => assertTrialConfig()).not.toThrow(); });
// settings.test.ts
it('GET /api/settings reports trial from the environment', async () => {
    process.env['ATLAS_TRIAL'] = 'true';
    expect((await app.inject({ method: 'GET', url: '/api/settings' })).json().trial).toBe(true);
    delete process.env['ATLAS_TRIAL'];
    expect((await app.inject({ method: 'GET', url: '/api/settings' })).json().trial).toBe(false);
});
// SimulatedBadge.test.tsx
it('reads Trial in trial mode and Simulated otherwise', () => {
    const { rerender } = render(<SimulatedBadge trial />);
    expect(screen.getByRole('img', { name: 'Trial mode' })).toHaveTextContent('Trial');
    rerender(<SimulatedBadge />);
    expect(screen.getByRole('img', { name: 'Simulated mode' })).toHaveTextContent('Simulated');
});
```

- [ ] **Step 2:** Run `pnpm -F @atlas/api exec vitest run src/config.test.ts src/routes/settings.test.ts` and `pnpm -F @atlas/web exec vitest run src/components/SimulatedBadge.test.tsx`. Expected: FAIL (`assertTrialConfig` not exported; `trial` undefined; no "Trial mode" role).
- [ ] **Step 3:** Add `trial: boolean` to `IOrgSettings` (the approved shared change), then implement `isTrial`, `assertTrialConfig`, the boot step (`await bootStep('trial mode check', async () => assertTrialConfig())`), the settings field and the badge prop. Fix every `IOrgSettings` literal the type-checker now flags (web test fixtures).
- [ ] **Step 4:** Run the two commands again (PASS), then `pnpm -r typecheck` and `pnpm -F @atlas/web build && pnpm -F @atlas/web bundle:check` (startup still under 230 KB gz).
- [ ] **Step 5:** Update the three docs.
- [ ] **Step 6:** Commit: `feat: trial mode flag, boot guard and Trial pill`.

---

### Task 2: The demo seed

**Files:**
- Create: `packages/api/src/services/trial-seed.ts`, `packages/api/src/trial/sample/README.md`, `packages/api/src/trial/sample/sum.js`, `packages/api/src/trial/sample/sum.test.js`
- Modify: `packages/api/src/routes/auth.ts` (the `POST /api/setup` handler, after `completeSetup` returns, ~line 33)
- Test: `packages/api/src/services/trial-seed.integration.test.ts`
- Docs: `.agents/pages/37-setup.md` (what setup does in trial mode), `.agents/api-surface.md` (services index)

**Interfaces:**
- Consumes: `isTrial()` (Task 1); `workspacePath()` from `config.ts`; `projectsService.createFromClone`; `workflowsService.createFromTemplate('quick', projectId)`, `workflowsService.update`, `workflowsService.setItemWorkflow`; `tasksService.create` (what `POST /api/tasks` calls, `routes/tasks.ts`); `kickWorkflowDispatch` from `workflow-engine.ts`.
- Produces: `seedTrial(adminUserId: string): Promise<void>` in `trial-seed.ts`. The setup handler calls it only when `isTrial()`, after the session is created, inside `try/catch`: on failure it logs `req.log.error({ err }, '[trial] demo seed failed; the install works but starts empty')` and still returns 201.

What `seedTrial` does, in order (it returns at once if a project with prefix `TRY` exists):
1. **Sample repo.** Under `join(workspacePath(), 'trial')`: `git init --bare -b main sample-origin.git`; `git clone` it to `sample`; set `user.name "Atlas Trial"`, `user.email "trial@atlas.local"`, `commit.gpgsign false` in the clone's own config; copy the three files from `src/trial/sample/` (resolve the folder from `import.meta.url`); `git add -A`, `git commit -m "Sample project"`, `git push -u origin main`. Use `execFile('git', […])`, never a shell string. This is the layout the e2e suite already proves (`gitFixture` in `e2e/helpers/projects.ts`).
2. **Project.** `createFromClone({ name: 'Trial project', issue_key_prefix: 'TRY', git_url: '', git_path: <the clone>, credential_id: null, default_branch: 'main', description: 'Demo data for the Atlas trial. Agent output is simulated.' })`.
3. **Workflow.** `createFromTemplate('quick', project.id)`, then one `update`: `push_code: false`, `raises_pr: false`, `status: 'active'`, and the graph with the `check-tests` node's `command` set to `node --test`.
4. **Tasks**, owner `adminUserId`, status Ready, in this order:
   - `Add a subtract function` — "Add `subtract(a, b)` to sum.js with a test. This Task is already queued: open it to watch the run."
   - `Reject non-numeric input` — "sum() should throw a TypeError when either argument is not a number. Queue this one yourself: pick the Quick change workflow on the right."
   - `Document the module in the README` — "Describe sum.js in README.md. Queue this one yourself too."
5. `setItemWorkflow(<first Task id>, workflow.id)`, then `await kickWorkflowDispatch('trial_seed')`.

Sample files (exact): `sum.js` exports `sum(a, b)` returning `a + b` as CommonJS; `sum.test.js` uses `node:test` and `node:assert` with one test, `sum(2, 3) === 5`; `README.md` is `# Atlas trial sample` and one line saying the repo exists so the trial workflow has something to run tests in.

- [ ] **Step 1: Check first, stop and report if any of these fails.** Read, do not guess:
  1. From the point `agent-runner.ts` starts a run to `simulateRun(` (~lines 1880–2004 on `a3c8504`): with `ATLAS_AI_ENABLED` not `'true'`, nothing on that path spawns `claude`, `copilot`, `gh` or any other binary, and nothing calls `fetch`. (Read on `a3c8504`: the setup script and the CLI spawn are both inside `if (aiEnabled)`.)
  2. How a `script` node runs in local mode (`workflow-engine.ts`, the `node.type === 'script'` branch, ~line 497): which shell it uses, that the shell exists in `node:22-bookworm-slim`, and that the working directory is the run's worktree. If it needs anything the image lacks, stop and report.
  3. `createFromClone` and `ensureWorktree` accept `git_url: ''` with a local bare origin (the e2e fixture inserts the repo row directly; the service path is unproven).
  4. Every agent the `quick` template installs has its `(cli, model)` in `cli_models` on a fresh database after boot (`assertModelInRegistry`), with no network.
  5. `grep -n "fetch(" packages/api/src/services/*.ts`: every outbound call is behind configuration a trial does not have (Jira connection, licence portal URL, GitHub App, notification webhook, PR links). If one runs unconditionally at boot or on the minute tick, stop and report.
- [ ] **Step 2: Write the failing tests** (`trial-seed.integration.test.ts`; set `ATLAS_EXECUTION=local`, unset `ATLAS_AI_ENABLED`, point `ATLAS_WORKSPACE_PATH` at a fresh temp folder, restore all three after):

```ts
it('a) seeds one project with a real local repo', async () => {
    await seedTrial(TEST_USER_ID.admin);
    const project = await testDb.selectFrom('projects').selectAll().executeTakeFirstOrThrow();
    expect(project).toMatchObject({ name: 'Trial project', issue_key_prefix: 'TRY' });
    const repo = await testDb.selectFrom('project_repos').selectAll().executeTakeFirstOrThrow();
    expect(repo).toMatchObject({ git_url: '', default_branch: 'main', clone_status: 'ready' });
    expect(execFileSync('git', ['-C', repo.git_path, 'log', '--oneline']).toString().trim().split('\n')).toHaveLength(1);
    expect(existsSync(join(repo.git_path, 'sum.test.js'))).toBe(true);
});
it('b) the workflow is Quick change with a real test command and no push or PR', async () => {
    await seedTrial(TEST_USER_ID.admin);
    const wf = await testDb.selectFrom('workflows').selectAll().where('input_kind', '=', 'item').executeTakeFirstOrThrow();
    expect(wf).toMatchObject({ name: 'Quick change', push_code: false, raises_pr: false, status: 'active' });
    const graph = typeof wf.graph === 'string' ? JSON.parse(wf.graph) : wf.graph;
    expect(graph.nodes.find((n: { id: string }) => n.id === 'check-tests').command).toBe('node --test');
});
it('c) three Tasks owned by the admin, the first one queued', async () => {
    await seedTrial(TEST_USER_ID.admin);
    const tasks = await testDb.selectFrom('items').select(['title', 'owner_user_id', 'workflow_id']).where('type', '=', 'task').orderBy('created_at').orderBy('id').execute();
    expect(tasks.map((t) => t.title)).toEqual(['Add a subtract function', 'Reject non-numeric input', 'Document the module in the README']);
    expect(tasks.every((t) => t.owner_user_id === TEST_USER_ID.admin)).toBe(true);
    expect(tasks.map((t) => t.workflow_id !== null)).toEqual([true, false, false]);
});
it('d) the queued Task runs to In review with simulated agents and a green Tests step', async () => {
    await seedTrial(TEST_USER_ID.admin);
    await vi.waitFor(async () => {
        const run = await testDb.selectFrom('workflow_runs').select('status').executeTakeFirstOrThrow();
        expect(run.status).toBe('completed');
    }, { timeout: 60_000, interval: 500 });
    const first = await testDb.selectFrom('items').select('status').where('title', '=', 'Add a subtract function').executeTakeFirstOrThrow();
    expect(first.status).toBe('in_review');
    const runs = await testDb.selectFrom('agent_runs').select('output_text').execute();
    expect(runs.length).toBeGreaterThanOrEqual(2);
    expect(runs.every((r) => r.output_text?.startsWith('[SIMULATED'))).toBe(true);
    // The Tests step ran `node --test` and took its pass edge: the fixer after its fail edge never ran.
    const agents = (await testDb.selectFrom('agent_runs').select('agent_id').execute()).map((r) => r.agent_id);
    expect(agents).toContain('agent-code-reviewer');
    expect(agents).not.toContain('agent-coverage-fixer');
}, 90_000);
it('e) a second call adds nothing', async () => {
    await seedTrial(TEST_USER_ID.admin);
    await seedTrial(TEST_USER_ID.admin);
    expect(await testDb.selectFrom('projects').selectAll().execute()).toHaveLength(1);
    expect(await testDb.selectFrom('items').selectAll().where('type', '=', 'task').execute()).toHaveLength(3);
});
```

And in `packages/api/src/routes/setup.test.ts`:

```ts
it('trial mode: setup seeds the demo; outside trial mode it does not', ...);
//    ATLAS_TRIAL=true (+ the env of Task 1 test a) → POST /api/setup 201 → one project named 'Trial project'
//    ATLAS_TRIAL unset → POST /api/setup 201 → no projects
it('trial mode: a failing seed still completes setup', ...);
//    ATLAS_WORKSPACE_PATH pointing at a path under a regular file (mkdir fails) → POST /api/setup 201, the user exists, no project
```

- [ ] **Step 3:** Run `pnpm -F @atlas/api exec vitest run src/services/trial-seed.integration.test.ts`. Expected: FAIL, module not found.
- [ ] **Step 4:** Implement `seedTrial`, the sample files and the call in the setup handler.
- [ ] **Step 5:** Run the new file and `pnpm -F @atlas/api exec vitest run src/routes/setup.test.ts`. Expected: PASS. If test d parks instead of completing, read the run's `park_reason`: it names which of the Step 1 checks was wrong. Stop and report it; do not swap the workflow for a simpler one without saying so.
- [ ] **Step 6:** Update the two docs.
- [ ] **Step 7:** Commit: `feat(api): demo seed for trial mode`.

---

### Task 3: A setup link that fills in the token

**Files:**
- Modify: `packages/api/src/services/setup.ts` (`ensureSetupToken`), `packages/web/src/pages/Setup.tsx` (the `token` state, ~line 39)
- Test: `packages/api/src/services/setup.test.ts` (or `routes/setup.test.ts`, wherever `ensureSetupToken` is tested), `packages/web/src/pages/Setup.test.tsx`
- Docs: `.agents/pages/37-setup.md` (`?token=`), `.agents/routes-map.md` (the `/setup` row)

**Interfaces:**
- `ensureSetupToken` keeps its existing log line unchanged and, when `isTrial()`, logs a second line through the same `log.warn`, exact: `[trial] Open ${ATLAS_PUBLIC_URL}/setup?token=${token} to create your account. Agent output in this stack is simulated.` (public URL without a trailing slash).
- `Setup.tsx`: the token field's initial value is `new URLSearchParams(location.search).get('token') ?? ''`. Nothing else changes: the prospect still presses **Next**.

- [ ] **Step 1: Write the failing tests.**

```ts
// API
it('a) trial mode logs a ready setup link after the normal token line', async () => {
    process.env['ATLAS_TRIAL'] = 'true'; process.env['ATLAS_PUBLIC_URL'] = 'http://localhost:9090/';
    const lines: string[] = [];
    const token = await ensureSetupToken({ warn: (m) => lines.push(m) });
    expect(lines[0]).toBe(`[setup] No users yet. Open /setup and enter this one-time setup token: ${token}`);
    expect(lines[1]).toBe(`[trial] Open http://localhost:9090/setup?token=${token} to create your account. Agent output in this stack is simulated.`);
});
it('b) outside trial mode there is exactly one line', async () => {
    delete process.env['ATLAS_TRIAL'];
    const lines: string[] = [];
    await ensureSetupToken({ warn: (m) => lines.push(m) });
    expect(lines).toHaveLength(1);
});
// Web
it('c) ?token= fills the Setup token field and Next is enabled', ...);
//    render at '/setup?token=abc_123-XYZ' → getByLabelText('Setup token') has value 'abc_123-XYZ'; Next is enabled
//    with the API mocked to 409 on submit, the page shows 'Setup is already complete — sign in instead.' (existing behaviour, unchanged)
it('d) no ?token= leaves the field empty', ...);
```

- [ ] **Step 2:** Run `pnpm -F @atlas/api exec vitest run src/routes/setup.test.ts -t "setup link"` (or the file that holds the tests) and `pnpm -F @atlas/web exec vitest run src/pages/Setup.test.tsx`. Expected: the new tests FAIL.
- [ ] **Step 3:** Implement both changes.
- [ ] **Step 4:** Run the same commands. Expected: PASS.
- [ ] **Step 5:** Update the two docs.
- [ ] **Step 6:** Commit: `feat: setup link with the token filled in, logged in trial mode`.

---

### Task 4: The compose file, the drill step and the guide

**Files:**
- Create: `deploy/docker-compose.trial.yml`, `docs/guide/trial.md`
- Modify: `scripts/docker-drill.sh` (a `drill_trial` step, added to the default step list and the header comment), `docs/guide/install.md` (one paragraph at the top of §1 pointing to the trial guide), `README.md` (Quickstart: the one command and a link), `.agents/release-readiness.md` (gate E4 lists the trial step), `.agents/functional-checklist.md` (a new golden-path row)

`deploy/docker-compose.trial.yml` (exact):

```yaml
# Try Atlas on your own machine: one command, no runner, no AI key, no GitHub.
#
#   docker compose -f deploy/docker-compose.trial.yml up --build
#
# Then open the "[trial] Open http://localhost:8080/setup?token=…" link from the log.
# Agent output is SIMULATED. Not for real work: see docs/guide/trial.md.
# Throw it away with: docker compose -f deploy/docker-compose.trial.yml down -v
name: atlas-trial

services:
  postgres:
    image: postgres:16
    environment:
      POSTGRES_DB: atlas
      POSTGRES_USER: atlas
      # Not a secret: this database has no published port and holds demo data only.
      POSTGRES_PASSWORD: ${ATLAS_TRIAL_PG_PASSWORD:-atlas-trial}
      POSTGRES_INITDB_ARGS: "--encoding=UTF-8 --lc-collate=C --lc-ctype=C"
    command: ["postgres", "-c", "shared_preload_libraries=pg_stat_statements"]
    volumes:
      - trial-pg:/var/lib/postgresql/data
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U atlas -d atlas"]
      interval: 2s
      timeout: 3s
      retries: 30

  atlas:
    build:
      context: ..
      dockerfile: Dockerfile
    image: ${ATLAS_IMAGE:-atlas:latest}
    init: true
    depends_on:
      postgres:
        condition: service_healthy
    environment:
      DATABASE_URL: postgres://atlas:${ATLAS_TRIAL_PG_PASSWORD:-atlas-trial}@postgres:5432/atlas
      ATLAS_PUBLIC_URL: http://localhost:${ATLAS_TRIAL_PORT:-8080}
      ATLAS_TRIAL: "true"
      ATLAS_AI_ENABLED: "false"
      ATLAS_EXECUTION: local
      ATLAS_LOG_FILE: "off"
    # The master key is made on first start and kept in this stack's own volume,
    # so it is in no file in the repository and survives `down` + `up`.
    command:
      - sh
      - -c
      - |
        k=/home/node/.atlas/trial-master-key
        [ -s "$$k" ] || (umask 077 && node -e 'process.stdout.write(require("crypto").randomBytes(32).toString("base64"))' > "$$k")
        export ATLAS_MASTER_KEY="$$(cat "$$k")"
        node --import tsx src/db/run-migrations.ts latest && exec node --import tsx src/main.ts
    ports:
      # This machine only.
      - "127.0.0.1:${ATLAS_TRIAL_PORT:-8080}:8080"
    volumes:
      - trial-data:/home/node/.atlas
    healthcheck:
      test: ["CMD", "node", "-e", "fetch('http://127.0.0.1:8080/api/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
      interval: 10s
      timeout: 5s
      retries: 12
      start_period: 30s

volumes:
  trial-pg:
  trial-data:
```

`drill_trial` in `scripts/docker-drill.sh`: its own compose project `atlas-drill-trial`, port `${DRILL_TRIAL_PORT:-18091}`, the already-built `$NEW_IMAGE` (no `--build`), no env file. Add `tc() { ATLAS_IMAGE=$NEW_IMAGE ATLAS_TRIAL_PORT=$TPORT docker compose -p atlas-drill-trial -f "$(native "$REPO/deploy/docker-compose.trial.yml")" "$@"; }`, set `BASE=http://localhost:$TPORT` for the step and restore it after, and add `tc down -v --remove-orphans` to `teardown`. Checks, with the script's `check` / `pass` / `fail` helpers:

| # | Check | Expected |
|---|---|---|
| 1 | `tc up -d`, then `wait_health 180` | healthy |
| 2 | `tc logs atlas` contains `[trial] Open http://localhost:$TPORT/setup?token=` | present; the token is read from it |
| 3 | `docker port $(tc ps -q atlas) 8080` | exactly `127.0.0.1:$TPORT` |
| 4 | `docker port $(tc ps -q postgres)` | empty |
| 5 | `POST /api/setup` with that token (admin `trial@drill.example`, a 12+ character password, org `Trial`, timezone `UTC`) | 201; save the cookie |
| 6 | `GET /api/settings` | body contains `"trial":true` and `"ai_enabled":false` |
| 7 | `GET /api/projects` | body contains `Trial project` |
| 8 | Poll `GET /api/tasks?project_id=<id>` every 3 s for up to 120 s | the Task titled `Add a subtract function` has `"status":"in_review"` |
| 9 | `GET /api/run?status=completed` | at least 2 runs |
| 10 | `tc exec -T atlas sh -c 'command -v claude; command -v copilot; command -v gh; true'` | prints nothing |
| 11 | `tc exec -T atlas stat -c %a /home/node/.atlas/trial-master-key` | `600` |
| 12 | Save `tc exec -T atlas cat …/trial-master-key \| sha256sum`; `tc down` (no `-v`); `tc up -d`; `wait_health 120` | same hash; `login` succeeds; `GET /api/projects` still lists one project |
| 13 | `docker run --rm -e ATLAS_TRIAL=true -e ATLAS_AI_ENABLED=true -e ATLAS_EXECUTION=local -e ATLAS_PUBLIC_URL=http://localhost:1 -e ATLAS_MASTER_KEY="$(openssl rand -base64 32)" -e DATABASE_URL=postgres://x@127.0.0.1:1/x "$NEW_IMAGE" node --import tsx src/main.ts` (the guard runs before the first database call) | non-zero exit; output contains `ATLAS_TRIAL=true is a throwaway demo mode` |

Query-string names in checks 8 and 9 are the ones the web client uses (`api.ts`); confirm them before writing the curl lines.

`docs/guide/trial.md` — headings and what each must say:
1. **Try Atlas in five minutes** — what you get: a real Atlas server on your machine with one demo project, one workflow and three Tasks; agent output is simulated.
2. **What you need** — Docker with Compose v2, about 4 GB of free memory, port 8080 free. No runner, no AI key, no GitHub account, no licence.
3. **Start it** — the one command; the first build takes several minutes, later starts take seconds; open the `[trial] Open …` link from the log; create your account (any email, a 12+ character password; skip License and Single sign-on).
4. **What you will see** — `TRY-1` running through Coder → Code Reviewer → Tests, then **In review**; open its workflow run and an agent run; the Tests step really ran `node --test` in the sample repo, with no AI; queue `TRY-2` yourself from its page (Workflow → Quick change).
5. **What the trial is not** — simulated agents write no code and open no pull request; one user (no licence); this machine only; not for real repositories or secrets.
6. **Moving to a real install** — nothing carries over automatically. Export any workflow you built (Workflow → Export), run `docker compose -f deploy/docker-compose.trial.yml down -v`, follow `install.md`, then import the workflow. `ATLAS_TRIAL` cannot be combined with real agents: the server refuses to start.
7. **Troubleshooting** — port in use: `ATLAS_TRIAL_PORT=9090 docker compose …` (the link in the log follows it); lost the link: `docker compose -f deploy/docker-compose.trial.yml logs atlas | grep "\[trial\]"`; start over: `down -v`.

- [ ] **Step 1: Check first, stop and report if it fails.** In the image, `/home/node/.atlas` on a fresh named volume must be writable by uid 1000 (the production kit mounts the same path and `docker-drill.sh` passes, which suggests it is; confirm with `docker run --rm -v atlas-check:/home/node/.atlas <image> sh -c 'touch /home/node/.atlas/x && id -u'` and remove the volume). If it is root-owned, the fix is a `mkdir` + `chown` in the `Dockerfile`, which changes the production image: report before doing it.
- [ ] **Step 2:** Write `drill_trial` with the 13 checks and run `DRILL_SKIP_BUILD=1 scripts/docker-drill.sh trial` against an image built before this task. Expected: FAIL at check 1 (the compose file does not exist).
- [ ] **Step 3:** Create `deploy/docker-compose.trial.yml` exactly as above. Validate: `docker compose -f deploy/docker-compose.trial.yml config >/dev/null`.
- [ ] **Step 4:** Commit the work so far locally (the drill builds from `git archive HEAD`), then run `scripts/docker-drill.sh trial`. Expected: `DRILL PASSED`, 13 checks. Record the time from `tc up -d` to check 8 passing in the commit body.
- [ ] **Step 5:** Write `docs/guide/trial.md` with the seven sections; add the pointer paragraph to `install.md` §1 ("Only want to look around first? `docs/guide/trial.md` starts a throwaway demo with one command.") and the command plus link to the README Quickstart.
- [ ] **Step 6:** Update `.agents/release-readiness.md` (E4: "… container hygiene, and the trial stack") and add to `.agents/functional-checklist.md`, after G10: `| G11 | Trial: \`docker compose -f deploy/docker-compose.trial.yml up\`, open the logged link, finish /setup | prospect | the top bar reads **Trial**; `TRY-1` reaches In review within two minutes with simulated agent runs and a green Tests step; nothing is published beyond 127.0.0.1 | \`docker-drill.sh trial\`, \`trial-seed.integration.test.ts\` |`.
- [ ] **Step 7:** Commit: `feat(deploy): one-command trial stack, drill step and guide`.

---

## Not settled by reading

- **"Five minutes" depends on a published image.** `deploy/docker-compose.yml` builds from source, and nothing in the repo publishes an image to a registry. A first local build (`pnpm install` plus the web build) will take longer than five minutes on most machines. The trial file accepts `ATLAS_IMAGE`, so the day an image is published the guide's command drops `--build`. Publishing one is outside this plan; Task 4 Step 4 records the real time so the guide's wording can be honest.
- The five checks in Task 2 Step 1 and the volume ownership check in Task 4 Step 1.

## Self-check before the PR

`pnpm -r typecheck && pnpm -r lint && pnpm lint:knip && pnpm -F @atlas/web bundle:check`, then `scripts/docker-drill.sh` in full (the trial step is now part of gate E4). The wave's other release-readiness gates run once, with Wave 5's other items.
