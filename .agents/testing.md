# Testing

This repo ships a test suite with **tiered coverage targets per package**. Targets are enforced inside each package's `vitest.config.ts`, so `test:coverage` fails on a threshold miss without bespoke YAML. `api` coverage runs **nightly** in CI; the other three are local-only — see [CI](#ci).

## Tiered coverage targets

| Package | Target | Active floor (2026-09-20) | Measured | Why |
| --- | --- | --- | --- | --- |
| `@atlas/shared` | **100%** | 100% / 100% / 100% / 100% | 100 / 100 / 100 / 100 | Contract surface. Pure functions, no DB, no UI. Other packages depend on its types/constants/schemas/status-machine. No excuse for gaps. |
| `@atlas/mcp` | **100%** | 100 / 100 / 100 / 100 | 100 / 100 / 100 / 100 — **raised 2026-09-20**, it measured 100 while gating at 95 | Each MCP tool registers two functions (metadata + async handler); the tests exercise registration + every handler. `api-client.ts` is excluded with rationale (wrapper layer exercised indirectly via the tools tests). |
| `@atlas/api` | **95%** | **lines 94.3 · stmts 93.2 · functions 94 · branches 86.1** | 94.81 / 93.77 / 94.55 / 86.63 — passes (ratcheted to measured-0.5pp 2026-09-20) | Hits a real PostgreSQL via `atlas_test_v2`. Branches sits lowest because of defensive null-coalesce + platform-branch code (`crypto.ts`, `env-file.ts`, `issue-full.ts`), covered with `/* v8 ignore */` where genuinely unreachable. **2026-09-12: 2890/2890 pass on macOS.** The three that had been written off as "Windows-only branches that cannot pass on a POSIX runner" were fixable and are fixed: `crypto.test.ts` ×2 now `vi.doMock('node:os')` to fake `platform() === 'win32'` before the dynamic import (with `doUnmock` + `resetModules` in a `finally`), and `git-verify.test.ts` ×1 stopped depending on POSIX `basename` — `deriveProjectName` is separator-agnostic (`split(/[\\/]/)`), which is a real fix, not a test accommodation. The older "19 tests across 5 files" note was stale before that. One further failure was fixed rather than recorded: the suite was **order-dependent** because `routes/cli-models.test.ts` and `services/cli-models.test.ts` each `TRUNCATE cli_models` and never restore it, so every file that ran afterwards inherited a registry hole — and `agents` carries a composite FK on `(cli, model)`, so any later test installing a catalog agent whose model had been wiped blew up. `truncateAll()` now re-seeds `cli_models` (reference data, not test data); the two files that want it empty truncate after calling it, so they are unaffected. **2026-09-14:** the vitest `globalSetup` holds a Postgres session advisory lock per test DB for the whole run, so a second concurrent `api` run waits (logs `another api test run holds …`) instead of TRUNCATE-ing the first run's rows; `truncateAll()` sets a 10s `lock_timeout`, retries 3×, and then throws naming the blocking backend's query instead of hanging into the 60s hook timeout (`tests/pg-db-truncate.test.ts`). The PowerShell bodies of the rewritten gates (`coder-tests-green`, `po-writer-output`, `qa-writer-csv`, `check-automation-tests`) have no automated run here (no `pwsh` on the dev Macs; `seed.test.ts` only checks ASCII + ≤80 lines). On 2026-09-14 they were exercised once in `mcr.microsoft.com/powershell:lts-alpine-3.20` (PowerShell 7.4.7) against the same 16 pass/fail scenarios as the bash behavioural tests — all passed. Windows PowerShell 5.1 itself was not run. Nothing runs any of this in CI (see [CI](#ci)), which is how both the staleness and the ordering bug went unnoticed. |
| `@atlas/web` | **95%** | **lines 94.9 · stmts 93.6 · branches 90 · functions 91** | 95.40 / 94.14 / 90.53 / 91.58 — passes (ratcheted 2026-09-20) | Honest measured floor. Branches set at 94 to absorb v8 instrumentation jitter — the same test set produces ±0.2pp variance on a ~10000-branch denominator, so the headroom here is real but thin.  **2026-09-12: 4693/4693 pass, but the suite was order-dependent** — `ScratchPadEditor.test.tsx` passed alone and failed after `GuardrailScriptsTab.test.tsx`, because its `formatSavedAgo` test advanced 2 hours of fake time through a component with a 1s `setInterval` (7,200 re-renders in one `act()`, ~14s against a 15s timeout) and its fake-timer tests restored real timers only on their last line, so one timeout hung the rest of the file. Both fixed. A green run is evidence about *that ordering* — if a test passes alone and fails in the suite, look for leaked global state before blaming machine load. |

Thresholds live in each package's `vitest.config.ts` under `test.coverage.thresholds`, and are enforced whenever you run `test:coverage` **locally**. Only `api` is also enforced automatically (nightly) — see [CI](#ci).

## Coverage gate (Theme 12)

`pnpm -w run gate` runs the full pre-merge chain (2026-09-25: `pnpm -r lint` joined it — CI's Gate job has always run eslint and the local script did not, so four unused-import errors reached `main` with nothing local going red):

1. `pnpm -r typecheck` â€” type-strict everywhere
2. `pnpm -r lint` â€” eslint, which CI's Gate job also runs
3. `pnpm -w run lint:knip` â€” no unused exports / files
4. `pnpm -r test:coverage` â€” every package's threshold enforced
5. `pnpm -r build` â€” clean prod artifacts

Two helper scripts:

- `pnpm -w run coverage:diff` â€” per-package markdown table of current numbers (paste into PR descriptions).
- `pnpm -w run coverage:assertion-density` â€” flags test files with fewer than 0.8 `expect()` calls per `it()` block. Informational by default; set `STRICT=1` for fail-on-miss posture.

A `.husky/pre-push.optional` template lives in the repo for owners who want the gate to fire on every push (symlink it to `.husky/pre-push`). It's intentionally not the default â€” the gate takes ~5â€“10 minutes and the project's direct-to-main commit cadence prefers lighter pre-commit checks. The secretlint pre-commit hook stays mandatory regardless.

## Floor exceptions (api)

The api package lands at lines/statements/functions â‰ˆ 96% and branches â‰ˆ 86.85% across the non-excluded surface. The gap below pre-migration 98/93 is concentrated in:

- `crypto.ts` — since 2026-10-27 keyed from `ATLAS_MASTER_KEY` (vitest pins a fake 32-byte key in `vitest.config.ts`); only `dataDir()`'s non-win32 branch is unreachable on Windows CI.
- `issue-full.ts` (75.6% branches) and `issue-tree.ts` (84.84% branches) â€” defensive `if (!task || !project)` guards and `task ? ... : null` ternaries for FK-protected lookups (the parent-Task lookup since ADR 0015; percentages predate it). The orphan path was SQLite-only; PG's `items_check_parent` trigger makes the false side unreachable. The most direct ones in `issue-tree.ts` carry `/* v8 ignore next */` annotations.
- `prompt-builder.ts` (78.57% branches) â€” null-coalesce on optional issue fields (`description`, `spec_md`, etc.) where seed fixtures don't cover every null/non-null combination.
- `counts.ts` (60.86% branches) â€” per-kind branches (five issue types when measured; two — `task` / `sub_task` — since ADR 0015); seed fixtures use a subset of priority/severity values.
- `external notification.ts`, `events-log.ts`, etc. â€” small `catch` branches around network/parse errors that are caught but not deeply asserted.

### Active-development exclusions (post-2026-05-16 audit)

The agent-scheduler rewrite landed after the audit (`bd903c7`, `af0e6d6`, `8426f11`, `e07f344`, `4bd76e9`, etc.) and the supporting services were not unit-tested in lock-step. They are **excluded from coverage** today and slated for backfill once the scheduler design stabilizes:

- `agent-defaults-sync.ts`, `agent-defaults.ts` â€” startup catalog sync + static defaults.
- `agent-memory.ts`, `agent-schedule-registry.ts` â€” scheduler hot-path (has thin tests; not at floor).
- `agents.ts` â€” agents CRUD (no dedicated test file; covered loosely by E2E).
- `compile-prompt.ts`, `dependency-guard.ts` â€” new agent-runtime features.
- `mcp-config-writer.ts`, `tool-catalog-sync.ts` â€” generated-config + tool catalog sync.
- `items.ts`, `item-links.ts` â€” unified-items library helpers; covered indirectly by every entity-service test.
- `src/db/knex-config.ts`, `src/db/types.ts`, `src/db/run-migrations.ts` â€” DB infra (startup-only or CLI entry).
- `src/plugins/mcp-auth.ts` â€” covered indirectly by route-level write-gate tests.

A future session can close these to lift branches back to â‰¥93 and lines back to â‰¥98.

## Floor exceptions (web)

The web package lands at lines/statements 78.06%, branches 69.48%, functions 63.81%. The gap below 80% is concentrated in:

- **Branches at 69** â€” pickers and modals carry lots of `open === true | false` guards plus conditional menu-item rendering. Smoke tests exercise the happy paths but skip many of the `disabled`, `loading`, `danger`, and `pre-confirm` variants.
- **Functions at 63** â€” large page components (e.g. `TaskDetail`, `SubTaskDetail`) declare many small inline render helpers and per-row callbacks. Page-level smoke tests cover the canonical render but don't trigger every interactive callback.
- **Excluded surfaces**: heavy multi-state modals (`NewProjectModal`, `ProjectEnvSecretsModal`, `CredentialModal`, etc. â€” heavy files at 700-1800 LOC each) are excluded from `coverage.include` and slated for Playwright integration coverage instead. `App.tsx`, `Onboarding.tsx`, and the active-development surfaces (`Agents.tsx`, `AgentDetail.tsx`, `Queue.tsx`, `pages/agents/**`, `pages/queue/**`) are also excluded.

A future session can close these to lift branches and functions toward 80%; the floor is set at the achieved % today to give CI an honest, holding gate.

## Running tests locally

```bash
pnpm test                       # all packages, no coverage
pnpm test:coverage              # all packages, with coverage reports

pnpm -F @atlas/shared test:coverage   # one package
pnpm -F @atlas/api test:watch         # watch mode while editing
```

Coverage reports land at `packages/<pkg>/coverage/`. Open `coverage/index.html` for the per-file drill-down; CI consumes the `coverage/coverage-summary.json` if you want machine-readable output.

### Runner end-to-end suite (`pnpm -F @atlas/api test:runner-e2e`)

`packages/api/tests/runner-e2e/runner-process.e2e.ts` (config `packages/api/vitest.runner-e2e.config.ts`) runs the **real `atlas-runner` CLI** (`packages/runner/bin/atlas-runner.mjs` through tsx, as the tgz installs it) as child processes against the API listening on loopback in `ATLAS_EXECUTION=runner`, on its own DB `atlas_test_runnere2e` (override with `RUNNER_E2E_DATABASE_URL`), so it never waits on or truncates under a normal api run. Each "machine" gets its own HOME/USERPROFILE, `ATLAS_RUNNER_HOME`, workspace and proxy port; AI is ON in the runner and `claude` on its PATH (and `ATLAS_CLAUDE_BINARY`) is `tests/runner-e2e/fake-claude.mjs` (agent step: writes a file, calls the API through the runner's local proxy with its run token and with a bogus one, streams stream-json, ends `done`; one-shot: echoes; interactive: the terminal; `~/fake-claude.json` adds bulk lines or a pause), and `codex` (and `ATLAS_CODEX_BINARY`) is `tests/runner-e2e/fake-codex.mjs` (`exec --json … -`: the same file and proxy calls plus `token_in_argv=` and `argv=`, then a Codex JSONL stream shaped like the Task 1 fixtures for codex-cli 0.167.1, unverified against a live run: `--version` prints `codex-cli 9.9.9 (fake-codex e2e)`; an `item.started` and a `todo_list` `item.updated`, then one completed `command_execution`, one `file_change`, an `agent_message` with the outcome block, `turn.completed` usage 10/4 cached/20 plus `cache_write_input_tokens: 0`; interactive: the terminal plus a rollout (lines carry `ordinal`; a `token_usage_record` line the reader ignores) at `$CODEX_HOME|~/.codex/sessions/2026/11/10/rollout-fake.jsonl`; `~/fake-codex.json` `{ "mode": "auth" }` fails `exec` as a CLI that is not logged in), and `gemini` (and `ATLAS_GEMINI_BINARY`, with `GEMINI_CLI_HOME` = the machine's home) is `tests/runner-e2e/fake-gemini.mjs` (`--version` prints `0.68.0 (fake-gemini e2e)`; `-p`: reads the `atlas` entry the runner upserted into `$GEMINI_CLI_HOME/.gemini/settings.json`, expands its `${ATLAS_MCP_URL}` / `Bearer ${ATLAS_RUN_TOKEN}` from its env as Gemini does at settings load, calls the API through the runner's proxy with it (and once with a bogus token), writes `e2e-agent.txt` (`settings_path_set=` true when the stored header is the literal `${ATLAS_RUN_TOKEN}`), prints the stream-json shape of `src/services/__fixtures__/gemini-stream.jsonl` ending `result` status success with stats 10 input / 4 cached / 20 output, then lingers 10 s so the runner's grace kill must report success; interactive: echoes, no transcript; `~/fake-gemini.json` `{ "mode": "auth" }` exits 41 with Gemini's "Please set an Auth method" text). The 24 cases share one org (real `/setup`, offline test licence, a second user via `/api/admin/users` + login) and run **in order**: CLI device-code registration + probe + MCP registration; a Delivery Task end to end (checkout, real-CLI agent steps, Script steps, push; proxy 200/401); a Task whose PR (opened by `gh` on the runner, repo with no server credential; the description `gh` was handed carries the `## Run receipt`) merges → the `pr-state` sync asks the runner's `gh` and closes it; the same on a GitLab repo (the test project's `git_url` set to `https://gitlab.com/atlas-e2e-fake/repo.git` for the case, the machine's `~/.gitconfig` `insteadOf` pointing it at the local repo): the runner's `glab` opens the MR (`~/fake-glab-mr-body.md` carries the receipt) and `glab api` reads it (`tests/runner-e2e/fake-glab.cjs`, installed like `fake-gh.cjs`; `config get host` answers `gitlab.com`; `mr create` / `mr update` fail without the exact `--repo <the repo's git_url>`, and `mr create` without `--source-branch <branch>`; `~/fake-glab.json` `{ "state": "merged" }` sets the MR state); a Bitbucket Cloud Task in runner mode (an in-process fake Bitbucket API on a free port through `ATLAS_BITBUCKET_API_BASE`, the repo's `git_url` `https://bitbucket.org/atlas-e2e-fake/repo.git` mapped to the local repo by `insteadOf`, a `bitbucket` credential: the runner only pushes, no `local.rpc`; the server opens the PR with the credential, the receipt in its description, and its merge closes the Task); a Codex Task ending in a PR (tokens, null cost, `codex` trace), a Codex terminal with its rollout transcript, and a Codex step that is not logged in erroring and parking instead of hanging; the same three for Gemini (a Gemini Task ending in a PR with tokens 6/4/20 and a list-price cost, `gemini` trace, the run token never in argv, `e2e-agent.txt` or the settings file; a Gemini terminal relayed and stopped, no transcript; a not-logged-in Gemini step parking with the CLI's text) (`gh` on the PATH is `tests/runner-e2e/fake-gh.cjs`: a shell script elsewhere, on Windows a hard link of node.exe named `gh.exe` with the file preloaded through `NODE_OPTIONS`, because the runner spawns `gh` without a shell; `~/fake-gh.json` sets the PR state; `pr create` / `pr edit` save their `--body` to `~/fake-gh-pr-body.md`); every job type over the gateway (command pass/fail/timeout/redaction/3 MB output, git exec, local.rpc, prompt.oneshot, 7 concurrent jobs, server-side job timeout whose job.cancel kills the command's process tree); the terminal relay; per-user dispatch isolation; secret scoping (two project secrets, a setup script set with the harness's `setupScript(repoId, body)` that references one: every byte the API sent the runner through the TCP hop holds that one and never the other, and the stored output masks both); a half-open network blip mid-job through a TCP hop (4409 replace, result still arrives); runner killed mid-step → `runner_offline` park → resume refused → stop; runner restarted within grace → step re-sent and completed; API restart → reconnect with backoff; same name twice; protocol mismatch; revoke (4400, process exits; a revoked token exits instead of retrying). Timers are shrunk through the exported `runnerTimings` (in-process API). ~2.5 min on the Windows dev box (up to ~7 min under load); not part of `pnpm test`/the gate (it spawns ~10 node processes) — run it when touching `packages/runner`, `runner-rpc.ts`, `terminal-relay.ts` or the runner routes. No coverage: the code under test runs in other processes. The in-process twin with simulated runners is `src/services/runner-integration.test.ts` (normal suite).

`packages/api/tests/runner-e2e/two-replicas.e2e.ts` (same command and config; run it alone with `pnpm -F @atlas/api exec vitest run -c vitest.runner-e2e.config.ts tests/runner-e2e/two-replicas.e2e.ts`) proves more than one API replica (Wave 5a). Replica A is the test process (in-process app plus the replica, bus and dead-hook registrations `main.ts` makes, no minute poller); replica B is a real `src/main.ts` child (`node --import tsx`, free `API_PORT` and `ATLAS_MCP_PORT`, `ATLAS_LOG_FILE=off`, mocked nowhere, so it sees the test licence as invalid, which does not block work); a small TCP front stands in for the balancer and the real `atlas-runner` connects through it. In order: both replicas are ready with two `api_replicas` rows; a Task created on B reaches an SSE stream open on A (`counts_changed`); a minute B's poller claimed is refused to A's `runScheduledTick()`; a runner held by B is online on A and runs A's `checkout.prepare` and `command.run` over the bus; then B, driving a Task and holding its runner, is SIGKILLed mid agent step: the runner reconnects to A, A claims dead B (≤ 30 s + one beat), B's job goes `lost`, its step is errored and retried on A, and the run completes with the Task `done`. Last (W8 Task 10), a fresh B delivering a webhook log sink is SIGKILLed while its request to the receiver hangs: A (whose drain starts only after B is dead) takes the sink's lock and redelivers, so every event queued when B died and every `team.create` reaches the receiver after the kill, signed, in ascending audit-id order, and the outbox ends empty. Shared helpers (fake CLIs, machines, the runner process, registration, Delivery fixtures) live in `tests/runner-e2e/_harness.ts`; the replica spawn (`startReplicaProcess`) and the TCP front (`front`, optional `roundRobin`) live in `tests/runner-e2e/_replicas.ts`, shared with the load harness (`tests/load/`). That spawn scrubs the owner's debug, licence, test-mode (`ATLAS_E2E`), `ATLAS_TRUST_PROXY`, `ATLAS_PERF` and git-host (`ATLAS_GITHUB_HOST`, `ATLAS_GITLAB_HOST`, `ATLAS_BITBUCKET_DC_HOST`) exports (set to `''` so the root `.env` cannot refill them); always sets the ports, `ATLAS_BIND_HOST=127.0.0.1`, `DATABASE_URL` and `ATLAS_MASTER_KEY` itself after the caller's `env` (and throws when either of the last two is unset, so a child can never fall back to the dev `atlas` DB or the real key); gives each child its own `mkdtemp` data and workspace dir after the port checks (two-replicas passes A's instead); refuses the dev and suite ports (4100, 4101, 4500, 5500, 6000–6099, 18090–18092), starts the child with the harness-only `--import tests/load/_parent-watch.mjs` (an orphaned child SIGTERMs itself when its parent goes and removes its own `atlas-replica-*` temp dir as it exits; a child SIGKILLed together with the harness still leaves that dir in the OS tmpdir), and stops it only through its spawn handle: `stop()` is SIGTERM then SIGKILL after 30 s, `kill()` is SIGKILL. ~2 min, most of it waiting for a minute boundary and the dead-replica timeout.

### Atlas Assistant eval (opt-in, real model)

`packages/api/src/services/assistant/assistant.live.test.ts` is about 20 plain requests, each with the tools a good answer calls, plus one prompt-injection case. It runs only with `ATLAS_ASSISTANT_LIVE_MODEL` set (and `ATLAS_ASSISTANT_LIVE_PROVIDER` / `ATLAS_ASSISTANT_LIVE_KEY`), so CI skips it. Run it after a change to the system prompt, a tool description or the model. The unit suites use a scripted model (`assistant.test.ts`, `assistant-v2.test.ts`, `telegram.test.ts`, `slack.test.ts` against a fake Slack Web API + Socket Mode server, `teams.test.ts` against a fake Microsoft (OpenID keys, token endpoint, Bot Connector) with RS256 tokens signed by a test key, `routes/assistant.test.ts`, `run-script.test.ts`). `e2e/pages/chat.spec.ts` runs the whole Chat flow against a fake OpenAI-compatible model on port 6089, which global-setup points the assistant at as Ollama.

### Load harness (`pnpm -F @atlas/api test:load`)

`packages/api/tests/load/scenario.load.ts` (config `packages/api/vitest.load.config.ts`, `fileParallelism: false`, timeout `warmup + duration + 15` min) measures one and two API replicas under load (Wave 9). Not part of `pnpm test`, the gate or CI. It boots 1 or 2 real `src/main.ts` children (`startReplicaProcess`, see above) behind a round-robin `front`, seeds an admin and a fan-out member straight into the DB (no `/api/setup`: a child cannot verify a test licence; unlicensed is still writable), `ceil((tasks + burst) / 10)` projects with a `quick` workflow each (`check-tests` = `node --test`, no PR, repo `max_concurrent_tasks` 10 and workflow `max_parallel_runs` 10, prefixes `LAA`, `LAB`, …), and `ceil((tasks + burst) / 2)` runners (`atrn_` tokens) driven by `LoadRunner` (`tests/load/fake-runner.ts`): a protocol-4 fake over a real WebSocket through the front, `helloMsg` from `tests/_fake-runner.ts`, idempotent `job.start`, `live_jobs` and `live_sessions` in hello and every heartbeat, results resent on welcome until acked; agent steps stream `load <run> <i> <ms>` lines over `LOAD_AGENT_MS`, other jobs answer canned results after `LOAD_JOB_MS`, terminals echo input to every attached viewer. The Task driver (`drivers.ts`) keeps `LOAD_TASKS` runs in flight with `POST /api/tasks` straight at alternating replicas (every POST sends `origin` = the front's URL); `LOAD_SSE` admin streams on `GET /api/events`, each straight at one replica, time every `load` line from the runner's send to the client and file it by bus hops, (holder ≠ caller) + (caller ≠ client) with holder = the runner's `connected_replica` and caller = `agent_runs.replica_id` (0 → `sse_same_ms`, ≥ 1 → `sse_cross_ms`), and count lines missing from completed agent runs (booked 2 s after they finish, per-run counters then dropped) and owner `notification_created` events missing per finished run; `LOAD_TERMINALS` runner terminals (`POST /api/cli/sessions`, viewer socket straight at one replica) type at `LOAD_KEYS_PER_SEC` and time each echo, same or cross by the viewer's replica vs the runner's; an open-loop API reader spreads `LOAD_API_RPS` over `/api/tasks`, `/api/counts`, `/api/notifications`, `/api/projects/task-summary` and a recent Task's `/full`; and the fan-out driver logs the member in and out every `LOAD_FANOUT_MS` (two audit rows each). The sampler (`sampler.ts`) reads each replica's `GET /api/_perf/process`, `pg_stat_activity` by `application_name`, `pg_notification_queue_usage()`, `audit_log` rows, run statuses (failed = error + cancelled, parked = waiting_for_owner, queued = ready Tasks with no live run) and `pg_database_size`, plus the harness's own event-loop delay, and fails the run the moment a replica exits. Knobs are `LOAD_*` variables (`tests/load/params.ts`; `LOAD_SOAK=1` switches to the 2-hour soak defaults); the thresholds T1-T13 and S1-S4 live in `tests/load/thresholds.ts`, and the verdict is `invalid` when the harness itself lagged (T12). Results go to `packages/api/test-results/load/<ISO time>-<1r|2r>[-soak]/` (gitignored: `samples.ndjson`, `minutes.ndjson`, `summary.json`, `pids.json`). Every scenario also records `metrics.soak`: after the drain, each replica's `pending_jobs`, `run_output_entries` and bus queue (S2; the queue must reach 0 within 5 s, T7), then after the clients close its `sse_streams` and `terminal_viewers` (polled up to 30 s), the DB end state, polled up to 30 s for in-flight jobs (a stopped terminal's kill and cleanup) to settle (`runner_jobs` queued/sent/running, `cli_sessions` active/paused, `workflow_runs` running, `agent_runs` queued/in_progress: S3) and the heap slope in MB/h after warm-up (no threshold); in a soak only, S1 compares each replica's 5-minute RSS medians after warm-up with the first. `LOAD_SELFTEST_KILL=1` runs only the case that SIGKILLs replica 0 twenty seconds in and expects the run to fail within two sample periods.

Safety: the database is `atlas_test_load` (`LOAD_DB_URL`; the name must contain `_test` and `load`, must be a `postgres://` URL with no `db`, `dbname` or `host` query, and must not name the same database as `TEST_DATABASE_URL` or `RUNNER_E2E_DATABASE_URL`, compared by parsed name; else the config refuses to start). Run one scenario at a time (each scenario first stops any cluster a timed-out one left running) and never alongside `pnpm e2e`, `test:runner-e2e` or another api run on the same Postgres. Ctrl-C stops the children through their handles; an orphan stops itself (parent watch); check leftovers with `ps -o pid,command -p <pids from pids.json>` only, never by name or port. The harness truncates the load DB at start and leaves it for inspection: after a soak, `dropdb atlas_test_load`.

## File layout

- **Co-locate tests next to source**: `src/services/foo.ts` â†” `src/services/foo.test.ts`. Vitest picks them up via a glob — `include: ['src/**/*.test.{ts,tsx}']` in `web`, `['src/**/*.test.ts', 'tests/**/*.test.ts']` in `api`, equivalents in `mcp` and `shared`.
  **This line used to be true of three packages out of four.** Until 2026-09-21 `api` gated on an explicit 155-entry allowlist instead — a leftover from the migration to the Postgres fixture — and a new test file that was not added to it simply never ran: no error, no warning, and this document said otherwise. `history-prune.test.ts` sat committed and unexecuted long enough for one of its assertions to rot (G-009). If you ever find yourself adding a filename to a config to make a test run, that is the bug.
- **`tests/` top-level folder is for shared test helpers + E2E.** In api: `tests/_pg-db.ts` (template-DB PG fixture), `tests/_items.ts` (unified-items hand-rolled factories), `tests/e2e-lifecycle.test.ts`, `tests/_global-setup.ts` (Knex migration runner that runs once before any test, then clones the migrated DB once per worker as `<db>_w<N>`), `tests/_worker-db.ts` (setupFiles: points each worker at its clone). Test files run in parallel, `min(6, cores / 2)` workers by default; `ATLAS_TEST_WORKERS=1` runs serially on the base DB. `truncateAll()` resets with DELETEs (FK and triggers off, sequences restarted) over the listed tables and their FK cascade, computed from the catalog: TRUNCATE cost ~170 ms a test in file syncs, DELETE ~2 ms. The full api suite takes about 2 minutes (was about 17). The `_*.ts` files are excluded from coverage; they're test infrastructure, not source.
- **One concern per test file.** Don't bundle service unit tests and route integration tests in the same file.

## When code is genuinely unreachable

For defensive branches the type system already guarantees can't fire (e.g. a `?? defaultValue` after an enum-typed lookup), use a `/* v8 ignore next */` comment immediately above with a one-line justification:

```ts
// TS guarantees the lookup hits; the `?? status` only fires on out-of-enum strings.
/* v8 ignore next */
return labels[status as IssueStatus] ?? status;
```

Two rules:
- **Always include a justification**. A bare `/* v8 ignore */` is a code smell.
- **Don't ignore the test path**. If you can write a test that reaches the branch, write it.

## Excluded from coverage (api)

Some api files are intentionally excluded from `coverage.include`:

- **Subprocess wrappers**: `agent-runner`. The others (`clone-runner`, `delete-runner`, `reclone-runner`, `git-status`, `git-verify`) are back in the gate with mock-based tests; see [What's deferred](#whats-deferred). It `spawn()`s an OS-specific external process (PowerShell, git, CLI tools). Correctness is verified by manual smoke; unit-testing the orchestration via `vi.mock('node:child_process')` proves only that the args were assembled correctly, not that the subprocess does the right thing.
- **Routes** (`src/routes/**`): Fastify glue layers (schema parse â†’ service call â†’ response shape). The E2E lifecycle test exercises them end-to-end via `app.inject`; per-route integration tests would duplicate that surface. A dedicated route-test session could lift them into the gate.
- `server.ts`, `main.ts`, `scripts/**`, `db/migrations/**`, `db/seed.ts` â€” entrypoints and data, not business logic.

## CI

**Build only, since 2026-09-28.** The Owner removed `gate.yml` (typecheck, lint,
unit, api coverage, PowerShell, e2e), `lighthouse.yml` and the bundle-budget step; every test suite is
now local-only.

| Workflow | Trigger | What it runs |
|---|---|---|
| `.github/workflows/build.yml` | push (main) · PR | `pnpm -r build` |

The Build check is not a *required* status check — `main`'s protection has none configured.

**`pnpm gate` serialises coverage** (`--workspace-concurrency=1`, 2026-09-21).
Run concurrently, web's 4152 jsdom tests starve api's Postgres-backed suite until
a 60s hook timeout fires: api took 1273s and failed, versus 293s and 286s across
two serialised runs. Do not "optimise" the local gate by re-parallelising it. The practical consequence: coverage and test regressions are invisible until someone runs them by hand, which is exactly how the api package drifted below its own floor (see the table above). Run `pnpm -w run gate` before pushing anything non-trivial — it is the only thing standing in for CI.

**`scripts/bootstrap.sh`** (the macOS/Linux one-command installer) is exercised by `packages/api/tests/bootstrap-sh.test.ts`, so it runs with the api tests. It executes the real script against a throwaway repo with a PATH holding only stubs plus a few real coreutils (appending the real PATH would make "tool missing" branches unreachable on a runner that has git/docker/gh in `/usr/bin`), and asserts the `--dry-run` plan for macOS, Debian, Fedora and Arch, that a configured machine prints `keep:` for every step, a real (non-dry) token write that a re-run leaves byte-identical, and the failed-step resume message. Its last case runs `shellcheck`, which ships on GitHub's ubuntu runners; dev machines without it skip that case. `scripts/bootstrap.ps1` still has no automated run.

The web bundle budget (`pnpm -F @atlas/web bundle:check`) is local-only too; `pnpm gate` still runs it.

**`scripts/docker-drill.sh`** is the on-prem lifecycle drill (Atlas Enterprise, `docs/guide/install.md`), local-only, run by hand before a release: it builds the server image at `HEAD` and at an older commit (`DRILL_OLD_REF`, default the P3 commit, so the upgrade applies later migrations), then on compose project `atlas-drill` (port `DRILL_PORT`, 18090) runs a clean install (setup token, `/setup`, login, project + Task + shared secret, dev licence upload when `~/.atlas-license-dev/license-dev-private.pem` exists, runner tgz, 401 without a session, 403 for a foreign or missing Origin), an old→new upgrade over the same volumes, the guide's backup → `down -v` → restore with the same `ATLAS_MASTER_KEY` (the secret must still decrypt), `docker compose restart` and a Postgres restart (sessions survive, the atlas container must not crash), and hygiene (uid 1000, no secrets in history/env/files, healthcheck, graceful `docker stop`). Images build from `git archive`, so uncommitted work never goes in. Prints PASS/FAIL per check, exits non-zero on any failure, removes everything it created (`DRILL_KEEP=1` keeps the stack). `scripts/docker-drill.sh install` runs one step; `DRILL_SKIP_BUILD=1` reuses the images. The `runner` step builds the shared-runner image from `git archive HEAD:deploy/runner` (`atlas-drill-runner:new`, no compose stack) and checks that every CLI its `AI_CLI_PACKAGES` pins and `glab` (its `GLAB_VERSION`) answer `--version` at that version, and that `gh` answers: `DRILL_SKIP_BUILD=1 scripts/docker-drill.sh runner` (~3 min cold, needs the network for apt and npm).

## What's deferred

Remaining test-surface work for future sessions:

- **Branches + functions gap on web**: closed well before 2026-11-10. The "69 / 63" this bullet quoted was about 28 points out of date. Measured 2026-11-10 (stmts / branches / funcs / lines): **before** 98.54 / 96.78 / 97.94 / 99.02 (378 files, 5027 tests), **after** 98.57 / 96.77 / 97.94 / 99.03 (378 files, 5034 tests). That session added behavioural tests for `LabelsRailRow` (trim, de-dupe, 20-label cap, same-length change, read-only mode) and the Guard-rails Discard rollback. Branches stayed flat because the Discard fix adds branches of its own. The thresholds (98 / 96.3 / 97.5 / 98.5) already sit about 0.5 under measured, so they were not raised. Most of what is left per file is defensive code. For example, the name and body checks in `ScriptModal`'s `handleSubmit` cannot be reached because the Save button is disabled on the same conditions. The remaining `AcceptUpgradeModal` misses are non-`Error` rejections and double-submit guards.
- **Excluded modals on web**: the heavy multi-state modals (`NewProjectModal`, `CredentialModal`, etc.; `NewIssueModal` was deleted with ADR 0015) are slated for Playwright integration coverage rather than unit tests.
- **Branches gap on api**: closed. The "93.97%" figure and the `envFileService.write` target no longer apply, because `services/env-file.ts` was deleted along with Settings → Environment (`d44f872`). Measured 2026-11-10 (stmts / branches / funcs / lines): **before** 98.22 / 95.90 / 97.22 / 98.83, **after** 98.23 / 95.93 / 97.22 / 98.83 (221 files, 4470 passing). The thresholds (97.8 / 95.6 / 96.9 / 98.4) are unchanged because they are already at or above measured minus 0.5. The largest remaining branch gaps are `workflow-engine.ts` (36 uncovered) and `external-notifications.ts`, `cli-session-host.ts` and `jira-sync.ts` (12 each). The misses in `routes/auth.ts` are `req.ip ?? null` guards that Fastify never trips. One api test fails on this machine both before and after these changes and is unrelated to coverage: `runner-integration.test.ts` → "relays a project terminal from the runner's PTY" (`transcript_jsonl` is `null` at line 406).
- **Subprocess wrapper coverage**: five of the six wrappers (`clone-runner`, `delete-runner`, `reclone-runner`, `git-status`, `git-verify`) were brought back into the gate earlier with mock-based tests. `agent-runner.ts` is the only one still excluded. Since 2026-11-10, `src/services/agent-runner-child-process.test.ts` mocks `node:child_process` and checks the following:
  - the argv for `claude` and `copilot`, including that Claude gets its slash command on stdin and never in argv
  - the env token
  - stdout split across chunks, and stderr, both emitted as `agent_output` SSE
  - `run_completed` on exit 0 and `run_error` on a non-zero exit
  - a spawn `error` event and a synchronous spawn throw

  The file stays excluded because the `agent-runner*` tests alone cover only about 54% of the branches in its ~2000 lines, which would pull the package under its floor. Bringing it into the gate needs tests for the worktree, setup and git-auth staging in `spawnAgentRun`.

## Live sweeps against a throwaway stack

A manual sweep with real CLIs runs best on its own DB and ports (e.g. `DATABASE_URL=…/atlas_sweep`, `API_PORT=7001`, `WEB_PORT=7010`, `ATLAS_MCP_PORT=7011`, `API_PROXY_TARGET`), leaving dev (4100/4101) and e2e (6001/6010) alone. Two gotchas:
- **Throwaway git origin.** The repo dialog only takes https URLs. Give the API (and runner) process `GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=url.<bare-repo-path>.insteadOf GIT_CONFIG_VALUE_0=https://github.com/<org>/<repo>.git`, point a local clone's `origin` at that https URL, and add it with Advanced → Use existing folder. Pushes land in the bare repo; the PR step parks (no GitHub), which is expected.
- **`atlas-runner configure` writes `~/.claude.json`** (the `atlas` MCP entry) even with `ATLAS_RUNNER_HOME` set. Set `CLAUDE_CONFIG_DIR` to a scratch dir and pass `--proxy-port` so a sweep runner neither rewrites your entry nor takes your own runner's port.

## E2E (Theme 13 â€” Playwright)

**Two things that cost real time on 2026-09-12, both worth knowing before
debugging a red spec:**

- **Never edit `packages/api/src` or `packages/web/src` while `pnpm e2e` is
  running.** `global-setup.ts` spawns the API as `pnpm --filter @atlas/api dev`,
  i.e. `tsx watch`. A save restarts it mid-run, and a save that does not parse
  kills it with an uncaught `TransformError` — every spec from that point on
  fails with proxy `502` / `ECONNREFUSED 127.0.0.1:6001` and looks like 12
  unrelated regressions. `e2e-logs/api.log` is where the real cause is; check it
  before believing a wave of failures. Note the logs are opened with `flags:
  'w'`, so the next run overwrites them — read them before re-running.
- **The CLI stand-ins must stay executable.** `e2e/fixtures/fake-claude.js` and
  `fake-copilot.js` are handed to `node-pty.spawn()` as the binary and rely on
  their `#!/usr/bin/env node` shebang. They were committed `100644`; on POSIX
  the exec fails, the PTY dies on spawn, and the session flips to `paused`,
  which reads as a product bug in the lifecycle spec and is not one. Both are
  `100755` in the index as of 2026-09-12 — `git ls-files -s e2e/fixtures` if a
  terminal spec starts failing on session status.
- **The base seed carries history rows, so no spec skips for lack of data.**
  `e2e/fixtures/run-seed.ts` records a finished PO Writer run (Claude
  stream-json transcript + a cost), a closed Terminal session with its
  transcript, and a paused one on a real worktree (one commit + one
  uncommitted file, so Stop's review modal has both scopes); ids in
  `e2e/fixtures/seed-ids.ts`. The run and the closed session are dated two years
  back, outside every Analytics window, so `analytics-base-seed.spec.ts` still
  reads empty (its guard ignores those two ids). Sessions are personal:
  global-setup hands them to the admin once `/setup` has made one. The
  run-detail, Stop-modal and `no-dup-fetches` run / session / history specs
  open these rows and fail if they are missing — they used to skip.
- **GitHub REST from a spec.** The e2e API runs with `ATLAS_E2E=1` and
  `ATLAS_GITHUB_API_BASE=http://127.0.0.1:6092` (`FAKE_GITHUB_API_PORT`), so its
  GitHub REST calls (issues, PR state, App tokens) go to a fake that a spec
  listens on (`github-issues-bridge.spec.ts`); with no spec listening they fail
  fast, which every best-effort read treats like a 404. `services/github-host.ts`
  honours the override only with `ATLAS_E2E=1` or `NODE_ENV=test`, never under
  `NODE_ENV=production`, and only for a loopback URL; set anywhere else it stops
  every GitHub call (unit: `github-host.test.ts` e).
- **Linear GraphQL from a spec.** The same guard covers
  `ATLAS_LINEAR_API_URL=http://127.0.0.1:6090/graphql` (`linearApiUrl()` in
  `services/linear-api.ts`; `FAKE_LINEAR_API_PORT`). `linear-bridge.spec.ts` (prefix `LIN`)
  runs a `node:http` fake answering by `operationName` and checking the key in
  `Authorization`: an org admin connects on the Trackers tab, adds a source, **Sync now**
  imports `[ENG-1] …` with its member comment and a Related link; after the run ends Done
  (and a PR link is added by hand) the next sync posts one comment with `done.` and
  `Pull request: …`, then `AtlasCompletedStates` and one `AtlasIssueUpdate` to the
  lowest-position completed state.
- **Asana REST from a spec.** The same guard covers
  `ATLAS_ASANA_API_URL=http://127.0.0.1:6088/api/1.0` (`asanaApiBase()` in
  `services/asana-api.ts`; `FAKE_ASANA_API_PORT`). `asana-bridge.spec.ts` (prefix `ASN`)
  runs a `node:http` fake routing on method + path and checking `Bearer <token>`: an org
  admin connects on the Trackers tab, adds a source (project, section, tag), **Sync now**
  imports the task with a Related link; after the run ends Done the next sync posts one
  story with `done.` and `Pull request: …`, then one `PUT /tasks/:gid {data:{completed:true}}`.
- **Azure DevOps REST from a spec.** The same guard covers
  `ATLAS_AZDO_API_URL=http://127.0.0.1:6087` (it replaces the org URL; `services/azdo-api.ts`;
  `FAKE_AZDO_API_PORT`). `azdo-bridge.spec.ts` (prefix `AZD`) runs a `node:http` fake that checks
  the Basic PAT: an org admin connects with an org URL and token, adds a source (area
  `Fabrikam\Web`), **Sync now** imports `[AB#101] …` with its HTML description as text and a
  Related link; after the run ends Done the next sync posts one `done.` comment with the PR and
  one json-patch setting `System.State` to `Closed`, and a further sync posts nothing.
- **GitLab REST from a spec.** The same guard covers `ATLAS_GITLAB_API_BASE=http://127.0.0.1:6093`
  (`FAKE_GITLAB_API_PORT`; `git-providers/host-env.ts`, unit: `gitlab.test.ts` a2).
  `gitlab-delivery.spec.ts` (prefix `GLD`) listens there: a Task on a `raises_pr`
  workflow opens an MR with the repo's GitLab credential (`PRIVATE-TOKEN`), a
  failed pipeline shows **CI failed** naming the job, and once CI follow-through's
  fix run settles back to `in_review` the merged MR closes the Task. The e2e
  GitLab host is the default `gitlab.com`, so repo rows use `https://gitlab.com/…`.
  `gitlab-issues-bridge.spec.ts` (prefix `GLI`) also listens there (and answers
  `members/all/:id` with `access_level: 30`): a source added on the Trackers tab's
  second card, **Sync now** imports `[<repo>#1] …` with the Developer's note (not
  the system note) and a `gitlab_issue` link, and after the Task is Done the next
  sync posts one note containing `done.` and one `PUT …/issues/1` `{state_event: 'close'}`.
- **Bitbucket from a spec.** `ATLAS_BITBUCKET_API_BASE=http://127.0.0.1:6095` (Cloud,
  `FAKE_BITBUCKET_API_PORT`), `ATLAS_BITBUCKET_DC_HOST=bitbucket.e2e.test` and
  `ATLAS_BITBUCKET_DC_API_BASE=http://127.0.0.1:6096` (Data Center, `FAKE_BITBUCKET_DC_API_PORT`),
  same guard. `bitbucket-delivery.spec.ts` (prefixes `BBC`, `BBD`): the Cloud credential is
  added on the Credentials page, the DC one over the API; a `raises_pr` Task opens one PR
  with `Authorization: Bearer <token>` and the run receipt, a `FAILED` build status shows
  **CI failed** naming the build, and `MERGED` closes the Task. Clones come from local
  fixtures, so `bitbucket.e2e.test` never resolves.
- **SAML and SCIM from a spec.** `e2e/helpers/fake-saml-idp.ts` listens on 6097
  (`FAKE_SAML_IDP_PORT`) and signs a response for each AuthnRequest with
  `packages/api/tests/_mock-saml.ts`; `user` on the handle is who the next sign-in asserts.
  `saml-login.spec.ts` configures SAML on Admin → SSO from its metadata and signs a
  signed-out browser in through **Sign in with SSO** into the mapped team.
  `e2e/helpers/scim-client.ts` sends the `packages/api/tests/_scim-requests.ts` bodies
  (Okta, Entra) with a SCIM token from a cookie-less request context;
  `scim-deprovision.spec.ts` deactivates a signed-in person (Entra `"False"`, Okta no-path
  replace): signed out at once, runner revoked, audited `via: scim`. The e2e install is
  unlicensed (one seat, the admin's), so both specs create their people beforehand with no
  password (`ssoPerson` in `e2e/helpers/sso.ts`, as an earlier SSO sign-in leaves them):
  SAML links them by email and SCIM adopts or finds them; a brand-new person cannot take a
  seat here. `resetSso()` puts OIDC and SAML back (admin-sso.spec.ts runs it after each test).
  The SAML session cookie is `Secure`: read `/api/auth/me` from the page (`fetch`), not
  `ctx.request`, which does not send it over http.
- **Log streaming from a spec.** `log-streaming.spec.ts` uses
  `packages/api/tests/_log-receivers.ts`: a signed HTTPS webhook on 6098
  (`FAKE_LOG_WEBHOOK_PORT`) and an RFC 5425 syslog receiver on 6099 (`FAKE_LOG_SYSLOG_PORT`),
  both trusting a throwaway CA pasted into the sink (ATLAS_E2E=1 lets the outbound guard
  reach loopback). It covers Send test event, a signed real event, Failing while the
  receiver is down and catching up, Turn on with a date backfilling the off period, and a
  dead letter (five 400s, the backoff skipped with SQL) retried from the dialog. The drain
  runs every 5 s; the fake records refused requests too.
- **A runner from a spec.** `e2e/helpers/fake-runner.ts` registers by device code
  (`registerRunner`, approved over the API as the request's user) and connects over
  `/api/runners/connect` with `RUNNER_PROTOCOL_VERSION` and the capabilities given
  (`caps({...})`); it answers `probe` with `runner.capabilities` and a `repo.op setupTest`
  job with `runner.setupTest` (progress lines, then the verdict), and refuses anything
  else. Used by runner-detail, setup-test, get-started, the a11y sweep and the keyboard
  spec; delete or revoke the runner in `afterAll` (an online runner ticks Get started).
- **Generic git from a spec.** No fake server: `generic-git-delivery.spec.ts`
  (prefix `GGD`) inserts a `gitFixture` clone with `git_url https://git.e2e.test/acme/ggd.git`
  (a host no provider owns) and a generic credential (the push needs one; over the
  fixture's file origin the host-scoped extraheader is never sent). It checks the
  `Generic git: push only` chip, sets the Branch link in Edit, runs a `raises_pr`
  Task (AI off) to `in_review` with no PR, the branch in the bare origin
  (`git for-each-ref`), the **Branch pushed** rail link and the receipt comment.
- **MCP from a spec.** The e2e API's MCP listener is on `:6011`
  (`E2E_MCP_URL`, off the 4500 default a dev stack holds). MCP calls need a
  `run` principal token, which only works while its run is `queued` /
  `in_progress`: `reminders-full.spec.ts` inserts a live run, mints its token
  with the API's own `mintRunToken` under `E2E_MASTER_KEY`, calls
  `crud_reminder` over JSON-RPC, and deletes the run afterwards.

- **Accessibility specs.** `e2e/a11y/every-route.spec.ts` opens every `<Route path>` in
  `App.tsx` (a test fails when one is missing from `ROUTES`; redirects are listed in
  `REDIRECTS`) in light and dark mode and fails on any serious or critical axe violation
  (`wcag2a`, `wcag2aa`, `wcag21a`, `wcag21aa`) or a page without exactly one `h1`.
  `/login` and `/setup` open signed out. A third-party node may be excluded only by
  selector, with the library and its upstream issue in a comment; colour contrast is never
  excluded. `admin-queue-keyboard.spec.ts`, `settings-keyboard.spec.ts` and the others in
  `e2e/a11y/` drive pages by keyboard and check a visible focus ring. Run them alone:
  `pnpm exec playwright test e2e/a11y --project=chromium` (~4 min for the sweep).
- **Fake service ports** (one per spec, never shared): 6087 Azure DevOps, 6088 Asana, 6089 assistant LLM, 6090 Linear, 6091 Telegram, 6092
  GitHub, 6093 GitLab, 6094 web push, 6095 Bitbucket Cloud, 6096 Bitbucket DC, 6097 SAML
  IdP, 6098 log webhook, 6099 syslog. The constants live in `e2e/helpers/api.ts`.

`pnpm e2e` runs the greenfield Playwright suite at the repo root. The setup owns a dedicated `atlas_e2e` Postgres DB + isolated api on :6001 + web on :6000, so it never collides with `pnpm dev` (4000/4001) or `pnpm prod` (5000/5001). Layout, spec catalogue, and the backfill list live in `docs/regression-2026-05.md`.

The forensic audits (`pnpm e2e:forensic`, `e2e:functional`, `e2e:state-transitions`, config `playwright.forensic.config.ts`) run against a **live** dev stack, not the e2e one: start `pnpm dev` first. They target `http://localhost:4000`; set `FORENSIC_BASE_URL` (e.g. `http://127.0.0.1:4300`) for a stack on other ports, and `OUT_DIR` to keep their ndjson and screenshots out of the repo.

- `pnpm e2e` â€” full headless suite (~7 minutes wall-clock)
- `pnpm e2e:headed` â€” opens a browser window per spec; slower, useful for debugging
- `pnpm e2e:live` â€” `e2e/live/` (tagged `@live`, skipped by `pnpm e2e` unless `E2E_LIVE=1`): quiet hours against the real clock and the real minute tick. Opens a window ending a minute or two out, holds a reminder / a failing workflow / MCP sends, and asserts a local HTTP receiver gets exactly one Teams Adaptive Card POST (then one Telegram Bot API `sendMessage`) per message once it ends, plus a **Skipped** row for a toggle turned off while held. ~6 minutes; same e2e stack and teardown
- `pnpm e2e:update-snapshots` â€” re-baseline visual snapshots (currently off; turn on when spec set grows)
- `pnpm e2e:report` â€” opens the HTML report after a run
- `pnpm gate:full` â€” `pnpm gate` + `pnpm e2e` together (long, for pre-release)

**First release ships 8 page specs + 1 sidenav-walk flow** (9 total). The remaining ~19 specs from the original Theme 13 design are catalogued in `docs/regression-2026-05.md` as backfill, each implementable against the established pattern in â‰¤30 lines.
