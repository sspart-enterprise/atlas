# Release readiness — the 95% bar

What has to be true, with evidence, before we say "this build works". Every row names
the command or test that proves it. A row with no evidence is a no. The last 5% is what
cannot be proven in-house (bottom section); a customer pilot covers it.

Run it in order on a clean checkout of the branch to ship. Only one e2e run at a time
on a machine (global-setup drops `atlas_e2e`). Give the api unit run its own DB:
`TEST_DATABASE_URL=…/atlas_<name>_test` (globalSetup and the workers both read it).

## 1. Static

| # | Check | Command | Pass when |
|---|---|---|---|
| S1 | Types, every package + e2e | `pnpm -r typecheck && pnpm typecheck:e2e` | no errors |
| S2 | Lint | `pnpm -r lint` | 0 errors (warnings allowed only if already on `main`) |
| S3 | No dead exports / files | `pnpm lint:knip` | exit 0 |
| S4 | No secrets staged | secretlint pre-commit hook | every commit passed it (never `--no-verify`) |

## 2. Unit + integration (coverage floors enforced)

| # | Package | Command | Pass when |
|---|---|---|---|
| U1 | shared | `pnpm -F @atlas/shared test:coverage` | all pass, 100% floors |
| U2 | mcp | `pnpm -F @atlas/mcp test:coverage` | all pass, 100% floors |
| U3 | web | `pnpm -F @atlas/web test:coverage` | all pass, floors in `vitest.config.ts` |
| U4 | runner | `pnpm -F @atlas/runner test:coverage` | all pass, floors met **on macOS and Windows** |
| U5 | api (real Postgres, runner integration) | `pnpm -F @atlas/api test:coverage` | all pass, floors met, with a developer `.env` present (AI on) |

A test that passes only on a clean machine is a failing test: U5 must pass with the repo's
`.env` in place, and no unit test may spawn a real AI CLI.

## 3. Build

| # | Check | Command | Pass when |
|---|---|---|---|
| B1 | Production build | `pnpm -r build` | exit 0 (this is all CI runs) |
| B2 | Web bundle budget | `pnpm -F @atlas/web bundle:check` | within budget |

## 4. End to end (real API + web + Postgres, browser)

| # | Check | Command | Pass when |
|---|---|---|---|
| E1 | Full suite, every project (chromium, mobile, iPad) | `pnpm e2e` | 0 failed, 0 flaky; the only skips are environment-gated (`E2E_LIVE`, `PERF`, `FORENSIC`, `GUIDE`, `FUNCTIONAL`, `STATE_TRANSITIONS`, Windows-only) |
| E2 | No data-dependent skips | `grep -rn "test.skip(\|test.fixme(" e2e` | every hit is an environment gate, none says "no seeded …" |
| E3 | Real runner process | `pnpm -F @atlas/api test:runner-e2e` | the real `atlas-runner` CLI runs a Delivery Task, terminal and merge end to end, a Bitbucket Cloud Task in runner mode (runner pushes, server opens the PR), a Gemini Task ending in a PR (plus its terminal and a not-logged-in step), and a GitLab Task through the runner's `glab` (the PR body carries the run receipt; a runner is sent only the secrets its setup script references); and (`two-replicas.e2e.ts`, same command) two API replicas behind one front share SSE, the minute tick and a runner, a Task survives killing the replica that drove it, and an audit event reaches its webhook after the replica delivering it is killed (at least once, in per-sink order) |
| E4 | On-prem lifecycle | `scripts/docker-drill.sh` | clean install, upgrade over the same volumes (applies every new migration), backup → destroy → restore, restart, two replicas behind Caddy (`deploy/docker-compose.ha.yml`: both serve, one setup token, killing one keeps the session and writes working, its row is claimed, a graceful stop returns no non-200), container hygiene, the trial stack, and the shared-runner image (`runner`: builds `deploy/runner`, every pinned CLI (incl. `glab`) and `gh` answer `--version`) |
| E5 | Load baseline and soak | `pnpm -F @atlas/api test:load`; `LOAD_SOAK=1 pnpm -F @atlas/api test:load` | verdict pass; within 20% of `tests/load/baseline.json` on the recorded machine; the 2-hour soak passes every threshold, S1 included (section 8) |

## 5. Product promise — golden path G1–G20

Every step of the golden path in `functional-checklist.md` names a test above; the
golden path passes when all of those tests pass in sections 2 and 4. G1 (Docker install)
is proven by E4.

## 6. Change-specific acceptance

Each feature in the release has its own row, proven both by tests and once by hand.

| Feature | Automated | By hand |
|---|---|---|
| Per-project branch prefix | `BranchPrefixCard.test.tsx`, `projects.test.ts` (save / refuse), `cli-sessions.test.ts` + `workflow-engine.integration.test.ts` (`acme/terminal/…`, `acme/wf/ATL-2`), regex tests in shared / api / mcp, `e2e/flows/branch-prefix.spec.ts` (browser: save on Setup → a real `acme/terminal/<id>` branch in the repo) | set a project's prefix on Setup, start a terminal and a workflow run, see `<prefix>/…` branches |
| OpenAI Codex CLI (ADR 0038) | `packages/shared/src/cli/dialects.test.ts` (Codex argv), `codex-output-parser.test.ts` (hand-written fixtures, unverified against a live run), `runner-exec.test.ts` (missing CLI codex), `packages/runner/src/terminal.test.ts` (Codex PTY + rollout lookup), `tests/runner-e2e/runner-process.e2e.ts` Codex cases (fake `codex`) | on a runner with a real `codex login` (`@openai/codex@0.167.1`): a `quick` Task whose Coder agent is Codex ends in a PR; its run page shows tokens, cost `—` and a readable timeline; record the Codex version in ADR 0038. Check against that run: login still works with `--ignore-user-config`; one `turn.completed` per run and `input_tokens` includes the cached part; `command_execution` / `file_change` / `mcp_tool_call` item nesting and statuses, and whether `changes[].path` is absolute; the pointer prompt makes Codex read the staged command file; `gpt-5.3-codex` and `gpt-5.4` are served; `codex` not logged in errors and parks (does not hang) and its exit code; a Codex terminal's rollout is under `sessions/YYYY/MM/DD/rollout-*.jsonl` with `session_meta.payload.cwd` first and `event_msg` `token_count` lines, and its transcript and tokens appear on the history page; on Windows, `codex.cmd` takes the `-c key=value` arguments; Codex's `shell_environment_policy` default does not strip `GH_TOKEN` / `ATLAS_RUN_TOKEN` from the agent's shell commands (`gh` and `curl $ATLAS_API_URL` with the token work from inside a run); whether a failed turn prints an `error` event before `turn.failed` |
| GitLab merge requests (ADR 0042) | `git-providers/gitlab.test.ts`, `git-providers/git-providers.test.ts`, `runner-process.e2e.ts` (glab case), `gitlab-issues-api.test.ts`, `gitlab-issues-sync.test.ts`, `routes/gitlab-issues.test.ts`, `e2e/flows/gitlab-delivery.spec.ts`, `e2e/flows/gitlab-issues-bridge.spec.ts` | on a real GitLab project with the pinned `glab`: a Task opens an MR (once with a server credential, once through `glab`), a red pipeline is followed (failed job names, CI follow-through), and merging moves the Task to done |
| Bitbucket Cloud and Data Center pull requests (ADR 0042 amendment) | the tests in functional-checklist G9c | by hand: a real `bitbucket.org` repo with an access token and a real Data Center (8.x or later) with an HTTP access token, one PR merged and one failed build followed on each; see the pilot checklist (P3b): DC Bearer over git HTTPS, DC `/rest/build-status/1.0/commits/{sha}`, DC `~user` personal keys lower-case, Cloud short-hash to full SHA resolution, Cloud access-token push over git |
| Generic git, push only (ADR 0042) | `git-providers.test.ts` (generic), `project-repos.test.ts` (branch link template), `workflow-engine.integration.test.ts` (generic delivery), `git-credentials.test.ts` (host-scoped extraheader), `routes/projects.test.ts` case h, `e2e/flows/generic-git-delivery.spec.ts` | on a Gitea or Azure Repos repo: a Task pushes its branch, shows **Branch pushed** with the template's link, and posts the receipt as a comment |
| Guard-rails Discard rolls back | `Guardrails.test.tsx` "Discard rolls edits, adds and deletes back…", `e2e/flows/guardrails-global.spec.ts` | edit, delete, add, Discard: the rules are as before |
| SAML 2.0 SSO (ADR 0043) | `routes/saml.test.ts` (XSW1–8, comment injection, unsigned assertion, two assertions, foreign key and stripped KeyInfo, expiry and skew, audience, issuer, Destination and Recipient, replay across two app instances, SHA-1, InResponseTo, IdP-initiated with a foreign RelayState, rotation), `services/saml-cache.test.ts`, `services/saml-metadata.test.ts`, `AdminSso.test.tsx`, `e2e/flows/saml-login.spec.ts` | with a real Okta and a real Entra ID tenant: configure from their metadata, sign in from Atlas and from the app tile (switch on), confirm the team mapping, rotate the certificate |
| SCIM 2.0 (ADR 0044) | `routes/scim.test.ts` (Okta and Entra request shapes), `services/scim.test.ts`, `e2e/flows/scim-deprovision.spec.ts` | Okta "Test API credentials" and Entra "Test connection" pass; assign, update, unassign a person and push a group from each; unassigning signs them out within one request |
| Audit export (CSV / NDJSON, filters) | `audit.test.ts`, `users.test.ts`, `AdminAudit.test.tsx`, `e2e/pages/admin-audit.spec.ts` | open the CSV in Excel: a cell `=1+1` shows as text |
| Log streaming (ADR 0045) | the G17 tests, plus the load/soak and replica-kill proofs | point a sink at the customer's real SIEM (P9) |
| Transcript export gaps | `tasks.test.ts` g–h, `TerminalHistory.test.tsx`, `e2e/flows/transcript-export.spec.ts` | export a Task that parked once: its zip has the park in `run-…-events.json` |
| Linear bridge (ADR 0046) | `linear-api.test.ts`, `linear-sync.test.ts`, `routes/linear.test.ts`, `ProjectLinearCard.test.tsx`, `e2e/flows/linear-bridge.spec.ts` against the fake Linear API (port 6090); functional-checklist G18 | on a real Linear workspace with a narrowly scoped key: one labelled issue becomes a Task, gets its milestone comments and lands in the team's completed state; the rest is pilot P10 |
| Gemini CLI (ADR 0047) | `dialects.test.ts` (Gemini argv), `gemini-output-parser.test.ts` (incl. list-price cost), `runner-exec.test.ts`, `runner-process.e2e.ts` Gemini cases a–c with a fake `gemini`; functional-checklist G8c | on a runner with a real Gemini login (`@google/gemini-cli@0.68.0`): a `quick` Task whose Coder runs on Gemini ends in a PR, and its run page shows tokens, a list-price cost and a readable timeline; the rest is pilot P11 |
| OpenCode CLI (ADR 0048) | `dialects.test.ts` (OpenCode argv and `mcpEnv`), `opencode-output-parser.test.ts` (the spike's real stream), `agent-run.test.ts` / `terminal.test.ts` (OPENCODE_CONFIG_CONTENT), `runner-process.e2e.ts` OpenCode cases a–c with a fake `opencode`, `e2e/pages/opencode.spec.ts`; functional-checklist G8d | the spike ran `opencode-ai@1.19.5` against a local Ollama model (ADR 0048). On a runner with a hosted provider logged in (`opencode auth login`): a `quick` Task whose Coder runs on OpenCode ends in a PR, and its run page shows tokens, cost `—` and a readable timeline; pilot P13 |
| Runner environment (ADR 0049) | `env-file.test.ts`, `probe.test.ts`, `runners.test.ts`, `runner-exec.test.ts` (missing tool), `runner-process.e2e.ts` (env value never stored; missing tool), `runner-detail.spec.ts` | a real machine's page shows its real CLIs, logins and JDK; an env-file `HTTPS_PROXY` reaches a push |
| Test setup on my runner | `setup-test.test.ts`, `repo-op.test.ts`, `setup-test.spec.ts` | a real script's output streams in, and a secret shows `***` |
| Fix-it hints | `failure-hints.test.ts` (real fixtures), `fix-hints.spec.ts` | log out of `claude` on a runner and confirm the park names the runner and `claude auth login` (on a test account, never your own login; pilot P12) |
| Get started checklist | `onboarding.test.ts`, `GetStartedCard.test.tsx`, `get-started.spec.ts`; functional-checklist G19 | the 15-minute path |
| Accessibility: every route | `every-route.spec.ts`, `admin-queue-keyboard.spec.ts` (the Wave 11 fixes were a static review, F23) | one VoiceOver pass over the checklist and the runner page |

## 7. Hygiene

| # | Check | Pass when |
|---|---|---|
| H1 | `.agents/` docs | every changed page / endpoint / field / migration documented in the same change |
| H2 | No audit artifacts committed | `git status` clean of `test-results/`, `e2e-logs/`, screenshots, `.atlas/` |
| H3 | Clean machine after testing | no leftover worktrees, temp test DBs, temp dirs, or fake-CLI transcripts under `~/.claude/projects` |

## 8. Load baseline

**Command**: `pnpm -F @atlas/api test:load` (defaults: 1 then 2 replicas), `LOAD_SOAK=1 pnpm -F @atlas/api test:load` (the 2-hour soak). Own database `atlas_test_load` (created and migrated by the run; drop it afterwards); one scenario at a time, never beside `pnpm e2e`, `test:runner-e2e` or another api run on the same Postgres; never ports 4100/4101; raw results in `packages/api/test-results/load/` (gitignored); the summary numbers are committed in `packages/api/tests/load/baseline.json`. Harness details: `.agents/testing.md` (Load harness).

| Variable | Default | Soak (`LOAD_SOAK=1`) |
|---|---|---|
| `LOAD_REPLICAS` | `1,2` | `2` |
| `LOAD_TASKS` (runs kept in flight) | 50 | 25 |
| `LOAD_SSE` (browser streams) | 100 | 50 |
| `LOAD_TERMINALS` | 10 | 5 |
| `LOAD_AGENT_MS` / `LOAD_LINES` / `LOAD_JOB_MS` | 2000 / 20 / 50 | same |
| `LOAD_KEYS_PER_SEC` | 5 | 2 |
| `LOAD_API_RPS` | 20 | 10 |
| `LOAD_FANOUT_MS` | 1000 | 2000 |
| `LOAD_BURST` / `LOAD_BURST_EVERY_MIN` | = tasks / 0 | 10 / 15 |
| `LOAD_DURATION_MIN` / `LOAD_WARMUP_MIN` | 5 / 1 | 120 / 10 |
| `LOAD_SAMPLE_MS` | 2000 | 10000 |
| `LOAD_DB_URL` | `postgres://atlas:atlas@localhost:5500/atlas_test_load` | same |

**Machine**: darwin 24.5.0 arm64, 14 CPUs, 24 GB, Node v24.21.0, PostgreSQL 16.14 in Docker (`max_connections` 100). Git `08982e83`, 2026-11-12 (test phase T3).

**Numbers** (default run, 5 min steady after 1 min warm-up; the recorded baseline):

| Metric | 1 replica | 2 replicas |
|---|---|---|
| Runs/min (Task runs completed) | 582.9 | 587.2 (T9 ratio 1.01) |
| Dispatch p50 / p95 / p99 | 71 / 213 / 250 ms | 73 / 213 / 235 ms |
| API p50 / p95 / p99 | 5.1 / 25.2 / 34.3 ms | 4.1 / 24.2 / 32.3 ms |
| SSE same replica p50 / p95 / p99 | 1 / 3.1 / 6.1 ms | 1 / 2 / 4.1 ms |
| SSE cross replica p50 / p95 / p99 | n/a | 2 / 6.1 / 13.2 ms |
| Terminal echo p95, same / cross | 6.1 ms / n/a | 4.1 / 11.1 ms |
| NOTIFYs/s per replica, mean / max | 0 / 0 | 496 / 757 and 486 / 739 |
| Bus send queue max | 0 | 15 and 4 |
| `pg_notification_queue_usage()` max | 0 | 0.000001 |
| Connections per replica max (vs 19) | 13 | 13 and 12 |
| Connections total / `max_connections` | 16 / 100 | 28 / 100 |
| Main pool waiting p95 / max | 0 / 3 | 0 / 0 |
| Lock pool waiting max | 0 | 0 |
| RSS start / end / max | 558 / 684 / 709 MB | 603 / 632 / 632 and 545 / 600 / 602 MB |
| Event-loop p99 max / max | 15.8 / 44.3 ms | 15.0 / 33.7 and 15.3 / 50.8 ms |
| Lost SSE lines, notifications, keystrokes; failed or parked runs; runner reconnects | 0 | 0 |

**Soak** (2 h after a 10-minute warm-up, 2 replicas, N 25, M 50, K 5, a burst of 10 every 15 min; `c09b2434`, 2026-11-13): verdict **pass**, every threshold. 35,646 runs (297/min), 0 failed, 0 parked, 0 unfinished; SSE lost 0, notifications lost 0, keystrokes lost 0, runner reconnects 0; leaks (pending jobs, output registry, bus queue, SSE streams, terminal viewers) all 0 on both replicas; DB end state (open runner jobs, open terminals, stuck runs, open agent runs) all 0. RSS 5-minute medians 363 → 390 MB (×1.074) and 381 → 388 MB (×1.019); heap-used slope 2.0 and 1.2 MB/h. API p95 9 ms at the end of warm-up, 17 ms at minute 110 (whole run p95 14.1, p99 17, max 37 ms); SSE cross p95 3.1 ms throughout; replica event-loop p99 ≤ 12.8 ms. The first soak (`42583b8d`) failed S1 at ×1.57 / ×1.64 with API p95 drifting 10 → 250 ms: `GET /api/tasks` returned every Task done in 7 days (~24 MB a call by the end); it now returns at most the 500 most recently done (fixed, below).

**Thresholds** (default run, both scenarios, and soak: all pass):

| Id | Metric | Limit | 1r | 2r | Soak |
|---|---|---|---|---|---|
| T1 | connections per replica | ≤ 19 | 13 | 13, 12 | 13, 13 |
| T2 | main pool waiting p95 | 0 | 0 | 0, 0 | 0, 0 |
| T3 | API p95 / p99 | ≤ 250 / 1000 ms | 25.2 / 34.3 | 24.2 / 32.3 | 14.1 / 17 |
| T4 | dispatch p95 / p99; stuck runs | ≤ 5 / 15 s; 0 | 0.21 / 0.25 s; 0 | 0.21 / 0.24 s; 0 | 0.18 / 0.21 s; 0 |
| T5 | SSE same p95; cross p95 / p99 | ≤ 200; ≤ 500 / 2000 ms | 3.1; n/a | 2; 6.1 / 13.2 | 1; 3.1 / 4.1 |
| T6 | terminal cross p95 | ≤ 250 ms | n/a | 11.1 | 4.1 |
| T7 | bus queue max; at end | ≤ 1000; 0 | 0; 0 | 15, 4; 0 | 4, 3; 0 |
| T8 | NOTIFY queue usage | ≤ 0.01 | 0 | 0.000001 | 0.000001 |
| T9 | runs/min 2r ÷ 1r | ≥ 0.9 | | 1.01 | |
| T10 | event-loop p99 max; max | ≤ 100; ≤ 1000 ms | 15.8; 44.3 | 15.3; 50.8 | 12.8; 235 |
| T11 | failed, parked, lost | 0 | 0 | 0 | 0 |
| T12 | harness event-loop p99 (valid run) | ≤ 50 ms | 12.1 | 12.1 | 12.3 |
| T13 | connections / `max_connections` | ≤ 0.8 | 0.16 | 0.28 | 0.28 |
| S1 | RSS 5-min medians after warm-up ÷ first | ≤ 1.10 | | | 1.074, 1.019 |
| S2 | registries drained | 0 | 0 | 0 | 0 |
| S3 | DB end state | 0 | 0 | 0 | 0 |
| S4 | SSE lost, runner reconnects | 0, 0 | 0, 0 | 0, 0 | 0, 0 |

Run to run: two reruns of the default at the same SHA came within 20% of `baseline.json` on runs/min, dispatch p95, SSE cross p95 and API p95 (the first recorded 2-replica dispatch p95, 171 ms, was the low outlier; both reruns read 213 ms, and the baseline was re-recorded from the rerun).

**Fenced backfill** (W8 I3, measured on `atlas_test_load` with ~200,000 audit rows and 8 concurrent audit writers): creating a sink with a one-year backfill queued 239,676 rows in 1.76 s; the writers' worst insert during it was 152 ms (median 1 ms), and no committed row was missed. With another session idle in a transaction opened 3 s earlier, the catch-up reached back to that transaction's start: 2.17 s, worst writer insert 194 ms, still no gap.

**Known ceilings** (the ledger):

| Ceiling | Measured | Threshold | What a fix needs |
|---|---|---|---|
| API reads still grow slowly with the live Task count | In the passing soak API p95 rose 9 → 17 ms over 2 h (35,646 Tasks), linear. Suspected (not profiled): `/api/counts`, `/api/projects/task-summary` and the `/api/tasks` filter each scan every live Task row. Harmless at this size | T3 p95 ≤ 250 ms | Per-route timings first (`atlas:perf:query`); then an index on `(type, status)` or counters maintained on transition, if a large deployment's p95 climbs |

**Fixed while measuring**: `d31a7d26` (harness: three-letter project prefixes; workflows at `max_parallel_runs` 10, so dispatch no longer queued behind a serialised workflow, T4 p95 9.8 s → 0.2 s; the DB end state read after in-flight jobs settle); `08982e83` (`closeDb()` also drops the `db` proxy's cached instance, so a second scenario in one process can seed); `c09b2434` (`GET /api/tasks` returns open Tasks plus at most the 500 most recently done in 7 days, shape unchanged: the first soak's ~24 MB responses drove API p95 10 → 250 ms and replica RSS ×1.6, S1; after it the soak passes with RSS ×1.07 / ×1.02); `GET /api/issues/tree` (Project Detail) got the same cap in test phase T4, done Tasks with their sub-tasks (not measured by the harness, which does not read it; it grew the same way, per project).

## The last 5% — not provable in-house

The customer runs these as [`docs/guide/pilot-checklist.md`](../docs/guide/pilot-checklist.md) (P1–P12).

- A real corporate IdP (group claims, conditional access) — mocked by `_mock-oidc.ts`.
- Corporate proxies between runner and server; GitHub Enterprise Server.
- Real GitLab (gitlab.com and self-managed) and a real `glab`; a real generic git host (Gitea, Azure Repos) — mocked by the fake GitLab API (port 6093), `fake-glab.cjs` and a local bare origin.
- Real Bitbucket Cloud and Bitbucket Data Center (fakes on ports 6095 and 6096); the pilot checklist rows are in P3b.
- Real Claude / Copilot / Codex / Gemini / OpenCode CLIs and their billing (every test uses fakes on purpose; Codex's and Gemini's event formats are also unverified against a live run, see section 6 and pilot P11).
- A real Linear workspace — the client was written from Linear's documented schema (pilot P10).
- A real SAML IdP and SCIM client (Okta, Entra ID) — mocked by `_mock-saml.ts` and `_scim-requests.ts`.
- A whole Task on a Windows runner, and `scripts/bootstrap.ps1`. CI runs the runner's own tests on Windows (setup scripts, checks, git, terminal, PowerShell script bodies).
- Load: runner latency over a real WAN and corporate proxies, a managed Postgres's NOTIFY and connection limits, and the customer's real Task mix — in-house numbers are in section 8.
- Real CLI login checks on each OS (Task 3's spike covers one machine, and was deferred to pilot P12): `LOGIN_CHECKS` holds only `claude: ['auth','status']` (verified on Claude Code 2.1, one machine), so the other AI CLIs read "Login not checked".
- A customer's own runner machine with its toolchain and proxy in the env file (pilot P12).

## Last run

2026-11-13, end of the Enterprise II campaign (Waves 6a–11 and test phase T0–T4), branch `feat/enterprise-ii-tests` at `4bc75f27` (macOS 15, arm64, Node 24). Every gate green; E4 ran on `main` at `f2869497` once Docker could pull again (below).

| # | Result |
|---|---|
| S1–S3 | typecheck (5 packages + e2e), lint (0 errors; 46 warnings, all `@atlas/api` unused `eslint-disable` directives already on `main`), knip — all OK |
| U1 shared | 351 / 351 pass, 100% |
| U2 mcp | 171 / 171 pass, 100% |
| U3 web | 5357 / 5357 pass — 98.36 stmts · 96.61 branches · 97.61 funcs · 98.88 lines |
| U4 runner | 187 / 187 pass — 99.02 · 96.34 · 97.00 · 99.75 (macOS only) |
| U5 api | 5733 pass, 16 skipped (environment-gated), 0 failed — 98.31 · 95.71 · 97.53 · 99.01 (floor 95.6 branches), on `atlas_tp0_test` with the repo `.env` present |
| B1–B2 | build OK; bundle budget OK (initial chunk 227.1 / 230 KB gz) |
| E1 | 1057 passed, 0 failed, 0 flaky, 378 skipped (every skip environment-gated; E2 grep clean), one serial run, 29.7 min. `analytics-full.spec.ts:118` (the tooltip flake from T2) passed |
| E3 | `pnpm -F @atlas/api test:runner-e2e` 30 / 30 on `atlas_ha_e2e_test`: `runner-process.e2e.ts` 24 (Delivery, GitHub merge, GitLab `glab`, Bitbucket Cloud, Codex a–c, Gemini a–c, secret scoping, every job type, kill / restart / revoke) and `two-replicas.e2e.ts` 6 (case f: audit webhook survives a replica kill) |
| E4 | `docker-drill.sh` PASSED on `main` at `f2869497`, 130 checks; re-run on `main` at `0e71d0d9` (with OpenCode) PASSED, 131 checks. E1 re-run at `0e71d0d9`: 1059 passed, 1 failed (`analytics-full.spec.ts:48`, an ambiguous text locator that also matched the Spend tab's sessions panel; fixed to match the subtitle, file re-run 39/39), 0 failed — install, upgrade, backup, restart, `replicas`, hygiene, trial, and the `runner` image (claude 2.1.322, codex 0.167.1, gemini 0.68.0, gh 2.104.0, glab 1.130.0). First attempt at `4bc75f27` was blocked by Docker Desktop's registry proxy hanging every pull |
| E5 | load baseline PASS at `08982e83` (1 and 2 replicas); 2 h soak PASS at `c09b2434` (S1 ×1.074 / ×1.019, API p95 9 → 17 ms); section 8 |
| Golden path | G1–G20 each name their tests; every named unit, e2e and runner-e2e test passed above. G1, G7b, G14 and the HA half of G15 are E4 (not re-run); G20 is E5 |

Found and fixed in T4: `GET /api/issues/tree` (Project Detail) now lists open Tasks plus at most the 500 most recently done in 7 days, with their sub-tasks (`4bc75f27`, the `/api/tasks` cap applied here too; ledger row removed). Docs: the section 6 and golden-path rows no longer say "test phase (pending)" (each named test exists and passed); pilot P8 walks G1–G19, mapped to P1/P7/P9–P11.

2026-11-12, end of Wave 6a (git providers), branch `feat/wave-6a-git-providers` at `9866a4fe` plus the Task 9 commit (macOS 15, arm64). E1 ran only the specs this wave added or changed, and E4 was not re-run (the Task 5 `docker-drill.sh runner` step passed with `glab` 1.130.0).

| # | Result |
|---|---|
| S1–S3 | typecheck (5 packages + e2e), lint (0 errors), knip — all OK |
| U1 shared | 325 / 325 pass, 100% |
| U2 mcp | 171 / 171 pass, 100% |
| U3 web | 5185 / 5185 pass — 98.30 stmts · 96.41 branches · 97.56 funcs · 98.88 lines |
| U4 runner | 114 / 114 pass — 99.13 · 95.29 · 97.51 · 99.69 (macOS only) |
| U5 api | 5178 pass, 16 skipped, 0 failed — 98.22 · 95.63 · 97.27 · 98.92. The first run was 95.53 branches, under the 95.6 floor; Task 9 added `gitlab.test.ts` e4/f4 and `git-providers.test.ts` g (wave code's untested branches) |
| B1–B2 | build OK; bundle budget OK |
| E1 (wave specs) | `gitlab-delivery` 1/1, `generic-git-delivery` 1/1, `gitlab-issues-bridge` 1/1, `github-issues-bridge` 1/1, `project-repos-github` 15/15, `credentials-crud` 6/6 — serial, one spec per run |
| E3 | `pnpm -F @atlas/api test:runner-e2e` 25 / 25: `runner-process.e2e.ts` 20 (the real runner CLI, GitLab `glab` case included) and `two-replicas.e2e.ts` 5. Re-run 25 / 25 after the final fix wave (mcp-proxy refuses redirects) |

2026-11-12, end of the Enterprise-Ready campaign (Waves 0–5a), branch `feat/wave-5a-multi-replica` at `291478d0` (macOS 15, arm64, Node 24). Every gate green after `dc31956c` (two e2e specs now stop the runs they park).

| # | Result |
|---|---|
| S1–S3 | typecheck (5 packages + e2e), lint (0 errors), knip — all OK |
| U1 shared | 319 / 319 pass, 100% |
| U2 mcp | 171 / 171 pass, 100% |
| U3 web | 5160 / 5160 pass — 98.31 stmts · 96.47 branches · 97.55 funcs · 98.88 lines |
| U4 runner | 106 / 106 pass — 99.10 · 95.17 · 97.41 · 99.68 |
| U5 api | 5098 pass, 16 skipped (environment-gated), 0 failed — 98.28 · 95.79 · 97.35 · 98.94 |
| B1–B2 | build OK; every route within its bundle budget |
| E1 | 906 passed, 2 failed, 378 skipped at `291478d0`; the 2 (`push-delivery`, `workflow-setup-ai`) left a parked run that held the repo for the next test (ADR 0029 one-Task-per-repo) — fixed in `dc31956c`, both files 6 / 6 and `team-roles` 4 / 4 |
| E3 | runner e2e 24 / 24 (two-replica file, run receipt, secret scoping included) |
| E4 | `docker-drill.sh` PASSED, 129 checks, 0 failed — install, upgrade, backup, restart, `replicas` (port 18092), hygiene, trial, and the new `runner` image step (claude 2.1.322, codex 0.167.1, gh 2.103.3); licence upload skipped (no dev signing key on this machine) |

2026-11-10, branch `feat/branch-prefix-and-test-gaps` at `818d41e` (macOS 15, arm64, Node 24). Every gate green.

| # | Result |
|---|---|
| S1–S3 | typecheck (5 packages + e2e), lint (0 errors), knip — all OK |
| U1 shared | 284 / 284 pass, 100% |
| U2 mcp | 171 / 171 pass, 100% |
| U3 web | 5037 / 5037 pass — 98.56 stmts · 96.78 branches · 97.92 funcs · 99.03 lines |
| U4 runner | 97 / 97 pass — 99.25 · 95.24 · 97.23 · 99.88 |
| U5 api | 4476 pass, 16 skipped (environment-gated), 0 failed — 98.28 · 95.91 · 97.26 · 98.90, with the repo `.env` (AI on) present |
| B1–B2 | build OK; initial chunk 226.3 / 230 KB gz, heaviest routes within budget (ProjectDetail 289.9 / 290) |
| E1 | 882 passed, 0 failed, 0 flaky, 378 skipped — every skip environment-gated (E2: the last data-dependent skip, `settings-models`, became a hard expect in `d1d15ee` and passes) |
| E3 | runner e2e 14 / 14 |
| E4 | `docker-drill.sh` PASSED, 80 checks (licence upload skipped: no dev signing key on this machine) |

2026-11-11, branch `feat/wave-5a-multi-replica`: **only E4 re-ran** (the other gates above are still the 2026-11-10 run). Image built from `5777f25a`; compose files and drill script from the Wave 5a Task 11 working tree (its `replica.ts` local-mode rule is not in that image and does not affect runner mode).

| # | Result |
|---|---|
| E4 | `docker-drill.sh` PASSED, 124 checks, including the new `replicas` step (23 checks, port 18092); licence upload skipped (no dev signing key on this machine) |

Found and fixed while getting here (each was red before):

- `runner`: a missing CLI produced a dead terminal and a token never revoked — node-pty 1.1 doesn't throw on a missing binary on macOS/Linux (`20efe97`).
- Both fake Claude CLIs filed transcripts under a different folder than real Claude, so the runner terminal relay test always read `null` (`d8c004e`).
- api tests read the developer's `.env`; with AI on, memory regenerate spawned the real `claude` (`c40da75`).
- `runner` floors were only reachable on Windows; macOS now covers the Windows-only paths (`36e03ea`).
- `workflow-setup-ai.spec.ts` had been broken since login became required (`0fcd5e6`).
- `docker-drill.sh` sent invalid JSON under macOS bash 3.2 (18 false failures) and raced the healthcheck (`818d41e`).
- Guard-rails Discard did not roll anything back (`e7ebc86`); the ProjectDetail bundle went over budget with the new card (`f262dd6`).
- Runner image: build `deploy/runner`, register as shared, restart keeps the registration; with real values `gh auth status` exits 0 on `GH_TOKEN` alone, `git push` over HTTPS works after `gh auth setup-git`, and `claude -p "say ok"` answers on `ANTHROPIC_API_KEY` alone. The systemd unit on a real Linux host (`systemd-analyze verify`, PATH reaches the npm prefix).
