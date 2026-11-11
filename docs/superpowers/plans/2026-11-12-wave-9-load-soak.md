# Wave 9 — Load and Soak Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Turn the last unproven row of `.agents/release-readiness.md` ("Load: many runners and concurrent Tasks against one server", line 81) into recorded numbers for one and two API replicas, plus a 2-hour soak, and fix only the cheap problems the numbers expose.

**Architecture:** A vitest-driven harness in `packages/api/tests/load/`, run only by `pnpm -F @atlas/api test:load` against its own database. It boots one or two real `src/main.ts` child processes (the replica-B spawn from `two-replicas.e2e.ts`, extracted to a shared helper) behind the same TCP front, connects many protocol-level fake runners over real WebSockets through the front, and drives Tasks, SSE streams, terminals, API reads and audit/notification fan-out directly at the replicas (so every latency sample knows whether it crossed the bus). A sampler polls a new admin-only `GET /api/_perf/process` on each replica plus `pg_stat_activity`; results go to the gitignored `packages/api/test-results/load/`, a pass/fail verdict comes from thresholds tied to ADR 0041's own claims.

**Tech Stack:** Node 24 (global `fetch` and `WebSocket` with the undici `headers` init, as `runner-process.e2e.ts:151` already does), vitest 4, `pg`, `node:perf_hooks` (`monitorEventLoopDelay`). No new dependency.

**Spec:** `docs/superpowers/specs/2026-11-11-enterprise-ii-campaign.md` — Wave 9 (lines 207–240), "Rules for every wave" (29–39), "Not doing" (336–344), "Verification" (346–, W9 row at 358). Also read: `docs/adr/0041-more-than-one-api-replica.md` (its Consequences and Known limits, lines 72–95, are the hypotheses this wave measures), `AGENTS.md`, `packages/api/AGENTS.md` (Replicas section 89–97), `.agents/release-readiness.md`.

Branch: `feat/wave-9-load-soak`. Shared changes: **none**. ADR: none unless a Task 7 fix changes architecture (then ADR 0046, or the next free number).

## Global Constraints

- `packages/shared` is not touched. The new `/api/_perf/process` response type lives in api, like `RouteStatSnapshot` for `/api/_perf/routes` (`services/perf-stats.ts:112`); `_perf` routes are non-product (`.agents/api-surface.md:635`).
- No new dependency. No new server env var (the `LOAD_*` variables are read only by the harness, like `RUNNER_E2E_DATABASE_URL` in `vitest.runner-e2e.config.ts:8`).
- New state follows ADR 0041: the counters added in Task 1 are per-replica observability (decision 10's "perf stats" class, ADR line 29), never read by another replica.
- **Ports:** every port comes from `freePort()` (OS ephemeral). The harness refuses 4100 and 4101 (the owner's dev web and API) and never binds a fixed port.
- **Processes:** the harness stops only the children it spawned, through their `ChildProcess` handle. Never `kill` by port, `pkill`/`killall` by name, or `lsof | xargs kill`.
- **Database:** a dedicated database, default `postgres://atlas:atlas@localhost:5500/atlas_test_load`; the harness refuses a database name without `load` in it. It runs one scenario at a time and never alongside `pnpm e2e`, `test:runner-e2e` or another agent's api run on the same Postgres (shared instance = contaminated numbers).
- Not part of `pnpm test` or CI: the base config includes only `*.test.ts` (`vitest.config.ts:67`); the scenario file is `*.load.ts`.
- Raw results go to `packages/api/test-results/load/` (already ignored by `.gitignore:41` `test-results/`; no `.gitignore` change). Only the summary numbers are committed (readiness doc + `tests/load/baseline.json`).
- Tests per task: the changed files' tests plus the one load smoke run; the full release-readiness gates run once, in Task 8.
- `.agents/` docs updated in the same change as the code they describe.
- Fix only what is cheap (a pool size, a batch, a missing index, a missing cleanup). Anything bigger is a **ledger item**: a row in "Known ceilings" under the new "Load baseline" section, with its number. Not scope creep, not a follow-up branch in this wave.
- Commits end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

1. **A fake runner that does not list its in-flight jobs in `live_jobs`** — the server reconciles heartbeats against `runner_jobs` (`services/runner-rpc.ts:498`) and would lose every job, so a "load" result would really be an error-path result. Expected: every Task completes. Pinned by Task 4's smoke assertion `runs_failed === 0` and `runner_reconnects === 0`.
2. **The harness itself saturating** (100 SSE readers, terminals and 25 sockets in one Node process) and reporting its own event-loop lag as server latency. Expected: the run is declared invalid, not passed. Pinned by threshold `T12` (harness loop p99 ≤ 50 ms) and its `evaluate` test in Task 3.
3. **A replica child dying mid-run** (OOM, crash, fenced) and the harness hanging until the vitest timeout. Expected: the run fails within one sample interval naming the replica and the tail of its output. Pinned by Task 4's `aborts when a replica exits` step (kill one child by handle in the smoke).
4. **Pointing the harness at a shared database or the owner's dev ports.** Expected: refusal before anything connects. Pinned by Task 3's `readLoadParams` tests (`atlas`, `atlas_test`, `atlas_e2e` refused; port 4100/4101 refused).
5. **Latency samples misfiled as same-replica when they crossed the bus** (or the reverse), which would hide ADR 0041's NOTIFY ceiling. Expected: classification from `agent_runs.replica_id` / `runners.connected_replica`, not from where the client happens to be. Pinned by Task 5's 2-replica smoke assertion that both `sse_same_ms.count` and `sse_cross_ms.count` are > 0.

---

## Hypotheses and thresholds (used by Tasks 3, 6, 7)

Each threshold tests a claim ADR 0041 (or the spec's suspect list) makes. They are first numbers, written down before measuring; a failed threshold is a finding for Task 7, never a silent edit. Changing a limit needs a one-line reason in the results' `notes` and in the readiness doc.

| Id | Claim (source) | Metric | Pass |
|---|---|---|---|
| T1 | "Each replica holds up to 19 Postgres connections (main 10, lock 8, bus 1)" (ADR 0041:80) | per replica max of `db.total + locks.total + 1` | ≤ 19 |
| T2 | Main pool `max: 10` is enough (spec suspect, `db/kysely-client.ts:13`) | per replica p95 of `db.waiting` | == 0 |
| T3 | API stays interactive under load (`perf-stats.ts:47` slow threshold 250 ms) | client-side API latency | p95 ≤ 250 ms, p99 ≤ 1000 ms |
| T4 | Dispatch "can queue behind git operations… cannot deadlock" on the shared lock pool of 8 (ADR 0041:25, :90) | dispatch latency `items.created_at → workflow_runs.started_at` | p95 ≤ 5 s, p99 ≤ 15 s; no stuck run |
| T5 | One NOTIFY per `agent_output` line is the live-output ceiling (ADR 0041:77) | SSE delivery latency, server `timestamp` → client | same replica p95 ≤ 200 ms; cross replica p95 ≤ 500 ms, p99 ≤ 2 s |
| T6 | One NOTIFY per PTY frame (ADR 0041:28 decision 9) | terminal keystroke → echo | cross replica p95 ≤ 250 ms |
| T7 | The bus send chain is unbounded (ADR 0041:77, `replica-bus.ts:75`) | per replica `bus.queue` | max ≤ 1000; 0 within 5 s after drivers stop |
| T8 | NOTIFY volume fits Postgres's queue | `pg_notification_queue_usage()` | max ≤ 0.01 |
| T9 | Active-active adds a replica without costing throughput (ADR 0041:20 decision 1) | runs/min, 2 replicas vs 1, same params | ≥ 0.9 × |
| T10 | Replicas stay responsive | per replica event-loop delay | p99 ≤ 100 ms, max ≤ 1000 ms |
| T11 | Nothing is lost | `runs_failed`, `sse_lost`, `notify_lost`, `term_lost` | all 0 |
| T12 | The run is valid | harness event-loop p99 | ≤ 50 ms (else verdict `invalid`) |
| T13 | Headroom | connections on the load DB / `max_connections` | ≤ 0.8 |
| S1 | Soak: "RSS stays within 10% after warm-up" (spec) | per replica 5-minute RSS medians after warm-up | each ≤ 1.10 × the first |
| S2 | Soak: in-memory registries drain (AGENTS.md:114 replica-state rule) | `pending_jobs`, `run_output_entries`, `bus.queue`, then `sse_streams`, `viewers` after clients close | all 0 |
| S3 | Soak: "No `runner_jobs` or `cli_sessions` rows left non-terminal; no run stuck" (spec) | DB end state | all 0 |
| S4 | Soak: "Zero lost SSE events per client sequence" (spec) | `sse_lost`, plus `runner_reconnects` | 0, 0 |

Run-to-run drift (W9 golden row, spec line 358): `runs_per_min`, `dispatch_ms.p95`, `sse_cross_ms.p95`, `api_ms.p95` within 20% of `tests/load/baseline.json`, reported as `baseline_drift` (informational on a different machine).

---

## File structure

| File | Responsibility |
|---|---|
| `packages/api/src/services/process-stats.ts` (create) | `readProcessStats()`: one replica's RSS, heap, event-loop delay, pools, bus, gateway, SSE and viewer counts |
| `packages/api/src/routes/perf.ts` (modify) | `GET /api/_perf/process` |
| `packages/api/src/services/authz-routes.ts:344` (modify) | `'GET /api/_perf/process': 'org_admin'` |
| `packages/api/src/db/kysely-client.ts:11-15` (modify) | `application_name: 'atlas-api'`; export `mainPoolStats()` |
| `packages/api/src/services/cluster-lock.ts:28-42` (modify) | export `lockPoolStats()` |
| `packages/api/src/services/replica-bus.ts:75-89` (modify) | count queued sends and NOTIFY frames; export `busStats()` |
| `packages/api/src/services/runner-rpc.ts:90-91` (modify) | export `gatewayCounts()` |
| `packages/api/src/services/terminal-relay.ts:27` (modify) | export `viewerCount()` |
| `packages/api/tests/runner-e2e/_replicas.ts` (create) | `until`, `sleep`, `freePort` (moved), `startReplicaProcess`, `front` (extracted from `two-replicas.e2e.ts:68-178`) |
| `packages/api/tests/load/params.ts` | `readLoadParams(env)` |
| `packages/api/tests/load/stats.ts` | `Histogram`, `rssVerdict`, `evaluate`, `baselineDrift` |
| `packages/api/tests/load/thresholds.ts` | `THRESHOLDS` (the table above) |
| `packages/api/tests/load/stats.test.ts` | unit tests for params + stats (runs in normal `pnpm test`; pure, fast) |
| `packages/api/tests/load/fake-runner.ts` | `LoadRunner`: protocol-level fake runner over a real WebSocket |
| `packages/api/tests/load/cluster.ts` | boot replicas + front, setup, seed projects/workflows/runners |
| `packages/api/tests/load/drivers.ts` | Task, SSE, terminal, API, fan-out drivers |
| `packages/api/tests/load/sampler.ts` | per-replica + Postgres sampling, results files |
| `packages/api/tests/load/scenario.load.ts` | the entry: one `it` per replica count, then the verdict |
| `packages/api/tests/load/baseline.json` | committed summary numbers (Task 7) |
| `packages/api/vitest.load.config.ts` | config: own DB, include `tests/load/**/*.load.ts`, no coverage, timeouts from params |
| `packages/api/package.json` | `"test:load": "vitest run -c vitest.load.config.ts"` |
| `knip.json` | api entries: `vitest.load.config.ts`, `tests/load/*.load.ts` |

---

### Task 1: Per-replica process stats endpoint

**Files:**
- Create: `packages/api/src/services/process-stats.ts`, `packages/api/src/services/process-stats.test.ts`
- Modify: `packages/api/src/routes/perf.ts`, `packages/api/src/routes/perf.test.ts`, `packages/api/src/services/authz-routes.ts:344`, `packages/api/src/db/kysely-client.ts:11-15`, `packages/api/src/services/cluster-lock.ts:28-42`, `packages/api/src/services/replica-bus.ts:75-89`, `packages/api/src/services/replica-bus.test.ts`, `packages/api/src/services/runner-rpc.ts:90-91`, `packages/api/src/services/terminal-relay.ts:27`
- Docs: `.agents/api-surface.md` (row after line 635; services index row for `process-stats.ts`), `.agents/architecture.md:27,31` (main pool now `application_name: 'atlas-api'`; bus counters)

**Interfaces:**
- Produces:
  - `interface IPoolStats { total: number; idle: number; waiting: number }`
  - `mainPoolStats(): IPoolStats` (`db/kysely-client.ts`; zeros before the pool exists)
  - `lockPoolStats(): IPoolStats` (`services/cluster-lock.ts`)
  - `busStats(): { queue: number; notifies: number; connected: boolean }` (`services/replica-bus.ts`) — `queue` = sends enqueued on `chain` and not yet finished; `notifies` = lifetime `pg_notify` frames sent
  - `gatewayCounts(): { sockets: number; pending: number }` (`services/runner-rpc.ts`, `connections.size` / `pending.size`)
  - `viewerCount(): number` (`services/terminal-relay.ts`, `viewers.size`)
  - `interface IProcessStats { replica_id: string; pid: number; rss_bytes: number; heap_used_bytes: number; event_loop: { p50_ms: number; p99_ms: number; max_ms: number }; db: IPoolStats; locks: IPoolStats; bus: { queue: number; notifies: number; connected: boolean }; runner_sockets: number; pending_jobs: number; sse_streams: number; terminal_viewers: number; run_output_entries: number }` and `readProcessStats(): IProcessStats` (`services/process-stats.ts`). Event-loop values come from one module-level `monitorEventLoopDelay({ resolution: 10 })` enabled at import, read in ms and `reset()` after each call, so each sample covers the interval since the previous one. `sse_streams` = `streams.size` (`services/sse-streams.ts:29`); `run_output_entries` = `runOutputRegistry.size` (`services/agent-runner.ts:104`).
  - `GET /api/_perf/process` → `200 IProcessStats`, org admins only.

- [ ] **Step 1: Write the failing tests**
  - `process-stats.test.ts` › `reports this replica's id, memory and zeroed registries`: `replica_id === replicaId()`, `pid === process.pid`, `rss_bytes > 0`, `runner_sockets === 0`, `pending_jobs === 0`, `bus.queue === 0`, `event_loop.max_ms >= 0`.
  - `process-stats.test.ts` › `counts the main pool after a query`: after `await db.selectFrom('users').select('id').execute()`, `db.total >= 1` and `db.waiting === 0`.
  - `replica-bus.test.ts` › `busStats counts every NOTIFY frame and drains the queue`: with the bus started as the file's existing tests start it and a second live replica id present, `busBroadcast` of a message whose base64 body is > 14 000 chars raises `notifies` by 3 (frames of ≤ 7000, `replica-bus.ts:37`), and `queue` returns to 0 once the chain settles.
  - `perf.test.ts` › `GET /api/_perf/process returns the process stats`: 200, body has keys `replica_id`, `rss_bytes`, `db`, `locks`, `bus`, `event_loop`.
  - The existing authz route-coverage test fails until the route is classified (do not add a test for that; it already exists).
- [ ] **Step 2: Run them to see them fail**
  Run: `DATABASE_URL=postgres://atlas:atlas@localhost:5500/atlas TEST_DATABASE_URL=postgres://atlas:atlas@localhost:5500/atlas_w9_test pnpm -F @atlas/api exec vitest run src/services/process-stats.test.ts src/services/replica-bus.test.ts src/routes/perf.test.ts src/services/authz-routes.test.ts`
  Expected: FAIL (module not found / missing export / 404).
- [ ] **Step 3: Implement** the Interfaces above; add `application_name: 'atlas-api'` to the main `Pool` options (`kysely-client.ts:11`) so `pg_stat_activity` splits `atlas-api` / `atlas-locks` / `atlas-bus`. Counters in `send()` (`replica-bus.ts:77`): `queued++` before `chain = chain.then(…)`, `queued--` in a `finally` inside the chained function, `notifies++` per frame after its query resolves. Register the route in `routes/perf.ts` and classify it `org_admin` next to `'GET /api/_perf/routes'`.
- [ ] **Step 4: Run the tests again** — same command. Expected: PASS. Then `pnpm -F @atlas/api typecheck && pnpm -F @atlas/api lint`.
- [ ] **Step 5: Update docs** (`.agents/api-surface.md`, `.agents/architecture.md` as listed) and commit:
  `git add packages/api/src .agents && git commit -m "feat(api): per-replica process stats at /api/_perf/process"`

### Task 2: Shared replica-process spawn and TCP front

**Files:**
- Create: `packages/api/tests/runner-e2e/_replicas.ts`
- Modify: `packages/api/tests/runner-e2e/two-replicas.e2e.ts:68-178,286-287` (use the helpers), `packages/api/tests/runner-e2e/_harness.ts:30-51` (re-export the moved helpers)

**Interfaces:**
- Produces (from `_replicas.ts`, which must not import `_harness.ts`: `_harness.ts:25` creates a scratch dir at import):
  - `until`, `sleep`, `freePort` — moved verbatim from `_harness.ts:30-51`; `_harness.ts` re-exports them so `runner-process.e2e.ts` is unchanged.
  - `interface IReplicaProcess { port: number; pid: number; url: string; out: () => string; kill: () => void; stop: () => Promise<void>; exited: Promise<void> }` — `kill` is `child.kill('SIGKILL')` (a crash); `stop` is `child.kill('SIGTERM')` and awaits `exited` (graceful drain, ADR 0041:86).
  - `startReplicaProcess(opts: { port: number; publicUrl: string; env?: NodeJS.ProcessEnv }): Promise<IReplicaProcess>` — today's `startB` (`two-replicas.e2e.ts:78-120`) with `opts.env` spread last.
  - `interface IFront { url: string; prefer: (port: number) => void; close: () => Promise<void> }` and `front(targets: number[], opts?: { roundRobin?: boolean }): Promise<IFront>` — today's `front` (`two-replicas.e2e.ts:131-178`); with `roundRobin`, each new connection starts at the next target in turn (still falling through to the next one that accepts).

- [ ] **Step 1: Move and extract** as above; `two-replicas.e2e.ts` keeps `startA` (in-process) and calls `startReplicaProcess({ port: bPort, publicUrl: lb.url })` and `front([aPort, bPort])`. No behavior change.
- [ ] **Step 2: Prove nothing moved but code**
  Run: `pnpm -F @atlas/api test:runner-e2e -- two-replicas` (its own DB, `vitest.runner-e2e.config.ts:8`)
  Expected: 5/5 pass (cases a–e).
- [ ] **Step 3: Typecheck, lint** — `pnpm -F @atlas/api typecheck && pnpm -F @atlas/api lint`.
- [ ] **Step 4: Commit** — `git commit -m "test(api): replica spawn and TCP front shared by runner e2e and the load harness"`

### Task 3: Load parameters, histogram, thresholds, verdict

**Files:**
- Create: `packages/api/tests/load/params.ts`, `packages/api/tests/load/stats.ts`, `packages/api/tests/load/thresholds.ts`, `packages/api/tests/load/stats.test.ts`

**Interfaces:**
- Produces:
  - `interface ILoadParams { replicas: Array<1 | 2>; tasks: number; sse: number; terminals: number; agentMs: number; lines: number; jobMs: number; keysPerSec: number; apiRps: number; fanoutMs: number; burst: number; burstEveryMin: number; durationMin: number; warmupMin: number; sampleMs: number; soak: boolean; dbUrl: string; outDir: string; baseline: string | null }`
  - `readLoadParams(env: NodeJS.ProcessEnv): ILoadParams`. Variables and defaults (normal / `LOAD_SOAK=1`):

    | Var | Field | Normal | Soak |
    |---|---|---|---|
    | `LOAD_REPLICAS` | replicas (`"1,2"`, `"1"`, `"2"`) | `1,2` | `2` |
    | `LOAD_TASKS` | N Tasks kept in flight | 50 | 25 |
    | `LOAD_SSE` | M SSE clients | 100 | 50 |
    | `LOAD_TERMINALS` | K terminals | 10 | 5 |
    | `LOAD_AGENT_MS` | fake agent step duration | 2000 | 2000 |
    | `LOAD_LINES` | output lines per agent step | 20 | 20 |
    | `LOAD_JOB_MS` | delay for every other job type | 50 | 50 |
    | `LOAD_KEYS_PER_SEC` | per terminal | 5 | 2 |
    | `LOAD_API_RPS` | total API read rate | 20 | 10 |
    | `LOAD_FANOUT_MS` | one member login+logout every | 1000 | 2000 |
    | `LOAD_BURST` | extra Tasks per burst | = tasks | 10 |
    | `LOAD_BURST_EVERY_MIN` | burst period (0 = only the opening burst) | 0 | 15 |
    | `LOAD_DURATION_MIN` | steady phase | 5 | 120 |
    | `LOAD_WARMUP_MIN` | excluded from verdicts | 1 | 10 |
    | `LOAD_SAMPLE_MS` | sampler period | 2000 | 10000 |
    | `LOAD_DB_URL` | database | `postgres://atlas:atlas@localhost:5500/atlas_test_load` | same |
    | `LOAD_OUT` | results root | `test-results/load` (relative to `packages/api`) | same |
    | `LOAD_BASELINE` | baseline to diff | `tests/load/baseline.json` if it exists, else null | same |

    Throws (message names the variable) on a non-positive integer, a replica list outside {1,2}, or a database name not containing `load`.
  - `const DEV_PORTS = [4100, 4101] as const` and `assertNotDevPort(port: number): number` (throws on a dev port, else returns it).
  - `class Histogram { record(ms: number): void; get count(): number; percentile(p: number): number; summary(): IHistSummary; merge(other: Histogram): void }`, `interface IHistSummary { count: number; p50: number; p95: number; p99: number; max: number }`. Log buckets so a 2-hour soak stays bounded: bucket `i = Math.floor(Math.log1p(ms) / Math.log(1.02))`, a bucket reports its upper edge `Math.expm1((i + 1) * Math.log(1.02))` (≤ 2% error); `max` is exact.
  - `rssVerdict(samples: Array<{ t: number; rss: number }>, startMs: number, warmupMs: number, windowMs: number, limit: number): { pass: boolean; baseline: number; worst: number; windows: number[] }` — medians of consecutive `windowMs` windows after `startMs + warmupMs`; pass when every window ≤ `(1 + limit) × windows[0]`.
  - `interface IThreshold { id: string; claim: string; metric: string; op: '<=' | '>=' | '=='; limit: number }`; `THRESHOLDS: readonly IThreshold[]` encodes T1–T13 and S1–S4 above (`metric` is a dotted path into `ILoadSummary.metrics`, e.g. `replicas.*.conns_max`; `*` means every replica must pass). T9's metric is `ratio.runs_per_min_2_over_1`.
  - `evaluate(metrics: Record<string, unknown>, thresholds: readonly IThreshold[]): IThresholdResult[]`, `interface IThresholdResult { id: string; value: number | null; limit: number; pass: boolean | null }` — `null` when the metric is absent (e.g. T9 with one replica count, S* outside soak) and then neither passes nor fails.
  - `verdict(results: IThresholdResult[]): 'pass' | 'fail' | 'invalid'` — `invalid` if T12 failed, else `fail` if any `false`.
  - `baselineDrift(current: Record<string, unknown>, baseline: Record<string, unknown>, tolerance = 0.2): Array<{ metric: string; current: number; baseline: number; within: boolean }>` over the four drift metrics.

- [ ] **Step 1: Write the failing tests** (`tests/load/stats.test.ts`):
  - `readLoadParams defaults`: `readLoadParams({})` → `tasks 50, sse 100, terminals 10, replicas [1,2], soak false, dbUrl …/atlas_test_load`.
  - `readLoadParams soak defaults`: `{ LOAD_SOAK: '1' }` → `durationMin 120, warmupMin 10, tasks 25, replicas [2], burstEveryMin 15`.
  - `refuses a shared database`: for each of `atlas`, `atlas_test`, `atlas_e2e` as the db name, `toThrow(/LOAD_DB_URL/)`.
  - `refuses bad numbers`: `{ LOAD_TASKS: '0' }` and `{ LOAD_REPLICAS: '3' }` throw naming the variable.
  - `assertNotDevPort`: throws for 4100 and 4101, returns 51234.
  - `Histogram percentiles within 2%`: record 1..1000 → `p50` within 2% of 500, `p99` within 2% of 990, `max === 1000`, `count === 1000`; `merge` of two halves equals one histogram of all.
  - `rssVerdict`: flat 100 MB → pass; a ramp to 115 MB after warm-up → fail with `worst ≈ 115e6`; samples inside warm-up are ignored.
  - `evaluate and verdict`: `replicas.*.conns_max` 19 and 20 → T1 fails for the second replica only; missing T9 metric → `pass: null`; `harness.el_p99_ms` 80 → `verdict === 'invalid'`.
  - `baselineDrift`: 100 vs 115 within, 100 vs 125 not.
- [ ] **Step 2: Run** `pnpm -F @atlas/api exec vitest run tests/load/stats.test.ts` (with the Task 1 DB env). Expected: FAIL (modules missing).
- [ ] **Step 3: Implement** `params.ts`, `stats.ts`, `thresholds.ts` per the Interfaces; every `THRESHOLDS` entry's `claim` quotes the source line from the table above.
- [ ] **Step 4: Run again.** Expected: PASS.
- [ ] **Step 5: Commit** — `git commit -m "test(api): load parameters, histogram and threshold verdict"`

### Task 4: Fake runners, cluster bring-up, Task driver, sampler and results

**Files:**
- Create: `packages/api/tests/load/fake-runner.ts`, `cluster.ts`, `sampler.ts`, `drivers.ts` (Task driver only here), `scenario.load.ts`, `packages/api/vitest.load.config.ts`
- Modify: `packages/api/package.json` (script), `knip.json` (api entries)

**Interfaces:**
- Consumes: Task 1 `IProcessStats`; Task 2 `startReplicaProcess`, `front`, `freePort`, `until`; Task 3 everything; `helloMsg` (`tests/_fake-runner.ts:90`, simulated capabilities); `hashRunnerToken` (`src/services/runners.ts:44`); `ensureSetupToken` (`src/services/setup.ts:27`); `truncateAll`, `testDb` (`tests/_pg-db.ts`); `insertProject`, `insertAgent` (`tests/_items.ts:14,93`); `workflowsService.createFromTemplate` / `templateAgentIds` (as `_harness.ts:178-193` does for `delivery`); `testLicense` (`tests/_license.ts:51`).
- Produces:
  - `class LoadRunner { constructor(o: { url: string; token: string; name: string; agentMs: number; lines: number; jobMs: number }); connect(): Promise<void>; close(): Promise<void>; reconnects: number; jobsDone: number }`. Over `new WebSocket(ws(url) + '/api/runners/connect', { headers: { Authorization: 'Bearer ' + token } } as unknown as string[])` (the cast used at `runner-process.e2e.ts:683`). Sends `helloMsg({ instance: randomUUID(), hostname: name })`, resolves on `welcome`, sends `heartbeat` every 15 s (`packages/runner/src/client.ts:287`) **listing every in-flight job id in `live_jobs`** and every open session in `live_sessions`. On `job.start`:
    - `agent.run`: emits `lines` `job.event` stdout lines spread over `agentMs`, line `i` = `load <payload.run_id> <i> <Date.now()>`, then `job.result` ok `{ exit: 0, output }` where `output` is the simulated-run text of `packages/runner/src/agent-run.ts:98-106` (ticks `payload.checklist_ids`).
    - everything else after `jobMs`: the canned answers of `src/services/workflow-engine-runner.test.ts:21-33` (`checkout.prepare` → `{ cwd: '/load', paths: {<each repo id>: '/load'}, freshly_created: true }`; `git.op` `commitPending` → `{ message: null }`, `hasChanges` → `{ changed: true }`, `push` → `{ pushed: true }`, `openPr` → `{ url: null }`, `cleanup` → `{}`, `exec` → `{ code: 0, stdout_b64: '', stderr: '' }`), `command.run` → `{ kind: 'pass', output: 'ok', exit_code: 0, log_path: null }`, `terminal` start/resume → `{ cwd: '/load' }`, pause → `{}`, kill → `{ transcript: null }`, any other type → `{}`.
    - `job.cancel` stops that job's emitter with no result; `ack` forgets the job.
    - `pty.attach` records the viewer for the session and sends `pty.data` with `data: ''` to it; `pty.detach` drops it; `pty.input` echoes `pty.data { session_id, viewers: <all attached>, data: base64(utf8 input) }`.
    - On socket close it reconnects after 1 s (doubling to 5 s), counting `reconnects`.
  - `interface ICluster { replicas: IReplicaProcess[]; front: IFront; adminCookie: string; memberCreds: { email: string; password: string }; projects: Array<{ id: string; repoId: string; workflowId: string }>; runners: LoadRunner[]; stop(): Promise<void> }`
  - `startCluster(p: ILoadParams, count: 1 | 2): Promise<ICluster>`:
    1. `truncateAll()`.
    2. Ports `assertNotDevPort(await freePort())`; `front(ports, { roundRobin: true })`; `startReplicaProcess({ port, publicUrl: front.url, env: { ATLAS_EXECUTION: 'runner', ATLAS_LOG_LEVEL: 'warn', ATLAS_AI_ENABLED: 'false', DATABASE_URL: p.dbUrl } })` for each, in sequence (the boot lock serialises them anyway).
    3. `POST /api/setup` on replica 1 with `origin: front.url` and `ensureSetupToken`'s token (payload as `two-replicas.e2e.ts:262-266`, `testLicense({ mode: 'offline' })`); keep the cookie. `POST /api/admin/users` creates the fan-out member.
    4. `P = ceil((tasks + burst) / 10)` projects via `insertProject('load-<i>', 'L<i>', { git_path: '/srv/load-<i>', git_url: 'https://github.com/load/r<i>.git' })`, each repo `max_concurrent_tasks = 10` (the column's ceiling, migration `020:8`); one `quick` workflow per project with `check-tests` command `node --test`, `raises_pr: false`, `push_code: true`, `status: 'active'`, `trigger: 'item_ready'`.
    5. `R = ceil((tasks + burst) / 2)` `runners` rows owned by the admin, `max_parallel_jobs` 2 (the default, migration `003:40`), `token_hash = hashRunnerToken(token)`; connect a `LoadRunner` for each **through the front**; `until` all `runners.status = 'online'`.
    `stop()`: close runners, `stop()` each replica (SIGTERM via handle), close the front.
  - `startTaskDriver(c: ICluster, p: ILoadParams): ITaskDriver`, `interface ITaskDriver { stop(): Promise<void>; created: number }` — opening burst: `tasks` concurrent `POST /api/tasks { project_id, title, repo_ids: [repoId], workflow_id }` alternating replicas directly (the body queues it and kicks dispatch, `services/workflows.ts:773`); then closed loop: every second, top up to `tasks` non-finished runs; every `burstEveryMin`, `burst` more at once. `stop()` stops creating and waits (≤ 5 min) for every created run to finish.
  - `startSampler(c: ICluster, p: ILoadParams, dir: string): ISampler`, `interface ISampler { stop(): Promise<void>; samples: IReplicaSample[] }` — every `sampleMs`, per replica `GET <replica.url>/api/_perf/process` with the admin cookie → one `samples.ndjson` line `{ t, kind: 'replica', replica: <index>, ...IProcessStats }`; once per tick a Postgres line `{ t, kind: 'pg', conns: {<application_name>: n} (pg_stat_activity where datname = current_database()), max_connections, notify_queue_usage: pg_notification_queue_usage(), audit_rows, runs: { queued, running, completed, failed } }`; a harness line `{ t, kind: 'harness', el_p99_ms, el_max_ms }` from the harness's own `monitorEventLoopDelay`. If any replica's `exited` settles, the sampler rejects with `replica <i> exited` and the last 4000 chars of its `out()`.
  - Results directory `<outDir>/<ISO time>-<1r|2r>[-soak]/`: `samples.ndjson`, `minutes.ndjson` (one line per minute: each histogram's `summary()` for that minute, plus counts), `summary.json`:
    ```
    { scenario: '1r' | '2r', params: ILoadParams, machine: { os, arch, cpus, mem_gb, node, pg_version, max_connections }, git_sha, started_at, duration_s,
      metrics: { runs_completed, runs_failed, runs_per_min, dispatch_ms: IHistSummary, api_ms, api_errors, sse_same_ms, sse_cross_ms, sse_lost, sse_streams_dropped,
                 notify_lost, term_same_ms, term_cross_ms, term_lost, audit_rows_per_s, runner_reconnects,
                 replicas: [{ conns_max, db_waiting_p95, db_waiting_max, locks_waiting_max, bus_queue_max, bus_queue_end, notifies_per_s_mean, notifies_per_s_max,
                              rss_start, rss_end, rss_max, heap_end, el_p99_max_ms, el_max_ms, runner_sockets_max, sse_streams_max }],
                 cluster: { pg_conns_max, pg_conns_by_app_max, max_connections, conns_over_max, notify_queue_usage_max },
                 harness: { el_p99_ms }, soak?: {...Task 6} },
      thresholds: IThresholdResult[], verdict, baseline_drift, notes: string[] }
    ```
    Dispatch latency per run = `workflow_runs.started_at − items.created_at` (both on the database clock), read when the run finishes; histograms exclude samples before `warmupMin`.
  - `scenario.load.ts`: `describe('load')` with one `it` per `params.replicas` entry (`startCluster` → drivers → sampler → steady `durationMin` → stop drivers → drain → write results → `cluster.stop()`), then `it('verdict')` adding `ratio.runs_per_min_2_over_1` when both ran, printing a one-screen table, and `expect(verdict).toBe('pass')`. `afterAll` always calls `cluster.stop()`.
  - `vitest.load.config.ts`: as `vitest.runner-e2e.config.ts` (spread base, `process.env.DATABASE_URL = params.dbUrl` before globalSetup, `include: ['tests/load/**/*.load.ts']`, env `ATLAS_EXECUTION: 'runner'`, coverage off) with `testTimeout` = `(warmupMin + durationMin + 15) min` and `fileParallelism: false`.
  - `package.json`: `"test:load": "vitest run -c vitest.load.config.ts"`. `knip.json` api `entry` gains `"vitest.load.config.ts"` and `"tests/load/*.load.ts"`.

- [ ] **Step 1: Write the smoke expectation first** in `scenario.load.ts`: after the drain, `expect(metrics.runs_failed).toBe(0)`, `expect(metrics.runs_completed).toBe(driver.created)`, `expect(metrics.runner_reconnects).toBe(0)`, and `samples.ndjson` has ≥ 1 `replica` line per replica.
- [ ] **Step 2: Run the smoke and watch it fail**
  Run: `LOAD_REPLICAS=1 LOAD_TASKS=4 LOAD_SSE=0 LOAD_TERMINALS=0 LOAD_DURATION_MIN=1 LOAD_WARMUP_MIN=0 pnpm -F @atlas/api test:load`
  Expected: FAIL (files missing).
- [ ] **Step 3: Implement** the Interfaces above (SSE/terminal/API/fan-out drivers are Task 5; `sse` and `terminals` of 0 skip them).
- [ ] **Step 4: Run the smoke** (same command), then with `LOAD_REPLICAS=2`. Expected: PASS; a results folder under `packages/api/test-results/load/`.
- [ ] **Step 5: Prove a dead replica fails fast**: add `it.runIf(env.LOAD_SELFTEST_KILL)` that calls `replicas[0].kill()` 20 s into a 1-replica smoke and expects the sampler rejection message `replica 0 exited` within `2 × sampleMs`. Run it once: `LOAD_SELFTEST_KILL=1 LOAD_REPLICAS=1 LOAD_TASKS=2 LOAD_SSE=0 LOAD_TERMINALS=0 LOAD_DURATION_MIN=1 LOAD_WARMUP_MIN=0 pnpm -F @atlas/api test:load`. Expected: that case passes.
- [ ] **Step 6: Static checks** — `pnpm -F @atlas/api typecheck && pnpm -F @atlas/api lint && pnpm lint:knip`; confirm `git status` shows nothing under `test-results/`.
- [ ] **Step 7: Commit** — `git commit -m "test(api): load harness with protocol-level fake runners over real sockets"`

### Task 5: SSE, terminal, API and fan-out drivers

**Files:**
- Modify: `packages/api/tests/load/drivers.ts`, `packages/api/tests/load/scenario.load.ts`

**Interfaces:**
- Consumes: Task 4 `ICluster`, `Histogram`, `LoadRunner` (terminal echo), the `load <runId> <i> <t>` line format.
- Produces (each `start…` returns `{ stop(): Promise<void> }` plus the fields named):
  - `startSseClients(c, p)`: `p.sse` streams on `GET /api/events` with the admin cookie, client `j` connected **directly** to `replicas[j % count]` (the harness is the balancer, so it knows each client's replica). Parse `data:` lines as `openSse` does (`two-replicas.e2e.ts:187-212`). For `agent_output` events whose `output` matches `^load (\S+) (\d+) (\d+)$`: record `Date.now() − Date.parse(event.timestamp)` (stamped in `broadcastSSE`, `routes/events.ts:15`) into `sse_same_ms` or `sse_cross_ms` by comparing the client's replica id with `agent_runs.replica_id` of `runId` (one cached lookup per run), and mark `(runId, i)` seen. For `notification_created`, count per client. Fields: `lost(): number` — for every `agent_runs` row started after the client connected, `p.lines − distinct seqs seen`, summed over clients; `notifyLost(completedRunsSinceConnect): number` — `Σ max(0, completed − notifications)` over clients (the owner gets one per finished run, `workflow-engine.ts:1508-1513`); `dropped: number` — streams that ended before `stop()`.
  - `startTerminals(c, p)`: `p.terminals` sessions via `POST /api/cli/sessions { project_id, repo_id }` (admin; runs on one of the admin's runners), stream `WebSocket` on `/api/cli/sessions/:id/stream` with `{ headers: { cookie, origin: front.url } }` (`runner-process.e2e.ts:151`) direct to `replicas[k % count]`; type `k <sessionId> <seq> <Date.now()>\r` at `keysPerSec`; on each echoed frame parse the same token and record into `term_same_ms` / `term_cross_ms` by comparing the viewer's replica with `runners.connected_replica` of the session's `cli_sessions.runner_id`. `lost(): number` — typed − echoed after a 5 s grace at stop. `stop()` closes sockets, then `POST /api/cli/sessions/:id/stop { open_pull_request: false }` (`routes/cli-sessions.ts:1048`, schema at 116-123) for each.
  - `startApiDriver(c, p)`: `p.apiRps` requests/s spread over `GET /api/tasks`, `GET /api/counts`, `GET /api/notifications`, `GET /api/projects/task-summary`, `GET /api/tasks/:id/full` (a recent Task), alternating replicas; latency into `api_ms`, non-2xx into `api_errors`.
  - `startFanout(c, p)`: every `fanoutMs`, the member `POST /api/auth/login` then `POST /api/auth/logout` on alternating replicas (two `audit_log` rows each: `services/auth.ts:77`, `routes/auth.ts:63`); the sampler's `audit_rows` delta gives `audit_rows_per_s`. Notification fan-out is the per-run owner notification measured by `startSseClients`.

- [ ] **Step 1: Write the failing expectations** in `scenario.load.ts`: `sse_lost === 0`, `notify_lost === 0`, `term_lost === 0`, `api_errors === 0`, and when `count === 2`: `sse_same_ms.count > 0 && sse_cross_ms.count > 0` and `term_cross_ms.count + term_same_ms.count > 0`.
- [ ] **Step 2: Run** `LOAD_REPLICAS=2 LOAD_TASKS=6 LOAD_SSE=6 LOAD_TERMINALS=2 LOAD_DURATION_MIN=1 LOAD_WARMUP_MIN=0 pnpm -F @atlas/api test:load`. Expected: FAIL (drivers missing).
- [ ] **Step 3: Implement** the drivers and wire them into `scenario.load.ts` and `summary.json` (`metrics` keys of Task 4).
- [ ] **Step 4: Run again.** Expected: PASS. Open `minutes.ndjson` and check `sse_cross_ms` is present and non-empty.
- [ ] **Step 5: Typecheck, lint, knip; commit** — `git commit -m "test(api): SSE, terminal, API and fan-out load drivers"`

### Task 6: Soak mode and leak detection

**Files:**
- Modify: `packages/api/tests/load/scenario.load.ts`, `packages/api/tests/load/sampler.ts`

**Interfaces:**
- Consumes: Task 3 `rssVerdict`, Task 4 sampler, Task 5 drivers.
- Produces: `metrics.soak` in `summary.json`:
  `{ rss: Array<{ replica: number; pass: boolean; baseline: number; worst: number }>, leaks: Array<{ replica: number; pending_jobs: number; run_output_entries: number; bus_queue: number; sse_streams: number; terminal_viewers: number }>, db_end: { runner_jobs_open: number; cli_sessions_open: number; runs_stuck: number; agent_runs_open: number }, heap_slope_mb_per_h: number[] }`
  - `rss`: `rssVerdict(samples, start, warmupMin, 5 min, 0.10)` per replica (S1).
  - `leaks`: one `/api/_perf/process` read per replica after drivers stop and runs drain (`pending_jobs`, `run_output_entries`, `bus.queue`), then after SSE clients and terminals close, polled up to 30 s for `sse_streams` and `terminal_viewers` to reach 0 (S2).
  - `db_end` (S3): `runner_jobs` with status in (`queued`, `sent`, `running`); `cli_sessions` with status in (`active`, `paused`); `workflow_runs` with status `running` after the 5-minute drain; `agent_runs` with status in (`queued`, `in_progress`).
  - `heap_slope_mb_per_h`: least-squares slope of `heap_used_bytes` after warm-up (recorded, no threshold).
  These run in every scenario (cheap) but S1 only when `soak`.

- [ ] **Step 1: Write the failing expectations**: soak metrics present; S1–S4 results non-null when `soak`, S1 null otherwise.
- [ ] **Step 2: Run a 12-minute mini-soak**: `LOAD_SOAK=1 LOAD_DURATION_MIN=12 LOAD_WARMUP_MIN=2 LOAD_SAMPLE_MS=5000 pnpm -F @atlas/api test:load`. Expected: FAIL first (metrics absent).
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run the mini-soak again.** Expected: S2–S4 pass; S1 computed over two windows.
- [ ] **Step 5: Commit** — `git commit -m "test(api): soak mode with RSS, registry and end-state leak checks"`

### Task 7: Baseline runs, cheap fixes, ledger

**Files:**
- Create: `packages/api/tests/load/baseline.json` (`{ machine, recorded_at, git_sha, "1r": <metrics subset>, "2r": <metrics subset> }` — the four drift metrics plus the thresholds' inputs; numbers only)
- Modify: only what a cheap fix needs, and its tests.

- [ ] **Step 1: Quiet machine.** Stop nothing of the owner's; just make sure no other e2e, runner-e2e or api suite is running against Postgres 5500 (`select datname, count(*) from pg_stat_activity group by 1`), and note the owner's dev DB connections in `notes`.
- [ ] **Step 2: Default run**: `pnpm -F @atlas/api test:load` (1 then 2 replicas, N=50, M=100, K=10, 5 min). Keep both `summary.json` files.
- [ ] **Step 3: Triage each failed threshold, suspects first** (spec item 4): main pool `max: 10` (T2/T3/T4), the bus send chain (T7, `replica-bus.ts:75`), one NOTIFY per PTY frame/output line (T5/T6/T8). For each, decide with this rule, and write the decision in `notes`:
  - **Cheap** = one constant, one batched query, one index migration, or one missing cleanup, with an existing test that can pin it, and no change to a protocol, a table's meaning, or replica ownership. Fix it test-first (failing test in the owning file → fix → pass), rerun only the affected scenario, and commit each fix separately: `fix(api): <what> (load T<n>)`. A new migration is the next free number and is listed in `.agents/api-surface.md`.
  - **Anything else** (batching NOTIFYs across messages, capping the send queue with drop accounting, a reserved dispatch lock slot, a pool per role, sticky terminals) is a **ledger item**: a row in "Known ceilings" (Task 8) with the measured number, the threshold it broke, and the fix it would need. It does not get code in this wave.
  - A threshold that was simply wrong (e.g. machine-bound) may be changed only with a one-line reason in `notes` and in the readiness doc.
- [ ] **Step 4: Final default run** after fixes; it must end `verdict: pass`. A threshold still failing must have a ledger row; only then may its limit move to the measured ceiling, with the ledger row cited in the threshold's `claim` and in `notes` (no skips, no deleted thresholds).
- [ ] **Step 5: Soak**: `LOAD_SOAK=1 pnpm -F @atlas/api test:load` (2 replicas, 2 h). Expected: S1–S4 pass. A leak found here follows the Step 3 rule.
- [ ] **Step 6: Write `baseline.json`** from the final default run; rerun the default once more and confirm `baseline_drift` is all `within` (the W9 golden row, spec line 358).
- [ ] **Step 7: Commit** — `git add packages/api/tests/load/baseline.json && git commit -m "test(api): record the load baseline"` (never add anything under `test-results/`).

### Task 8: Load baseline in the readiness doc, docs and the full gates

**Files:**
- Modify: `.agents/release-readiness.md` (new section 8 "Load baseline" before "The last 5%"; line 81 bullet; E-table row; "Last run"), `.agents/functional-checklist.md` (golden-path row), `docs/guide/pilot-checklist.md` (load row if absent), `docs/adr/0041-more-than-one-api-replica.md` (only if a measured number contradicts line 80 or 77: add a dated "Measured (Wave 9)" line under Known limits; no other edit)

- [ ] **Step 1: Write "## 8. Load baseline"** in `.agents/release-readiness.md`:
  - **Command**: `pnpm -F @atlas/api test:load` (defaults), `LOAD_SOAK=1 pnpm -F @atlas/api test:load` (soak); the parameter table from Task 3 (variable, default, soak); "own database `atlas_test_load`; one scenario at a time; never ports 4100/4101; raw results in `packages/api/test-results/load/` (gitignored)".
  - **Machine**: from `summary.json.machine`, plus git SHA and date.
  - **Numbers**: one table, rows = metrics (runs/min; dispatch p50/p95/p99; API p50/p95/p99; SSE same and cross p50/p95/p99; terminal echo same/cross p95; NOTIFYs/s mean/max per replica; bus queue max; `pg_notification_queue_usage` max; connections per replica max vs 19 and total vs `max_connections`; main pool waiting p95/max; lock pool waiting max; RSS start/end/max; event-loop p99 max), columns = 1 replica, 2 replicas.
  - **Soak**: duration, N/M/K, RSS baseline → worst per replica, leaks all 0, DB end state all 0, SSE lost 0.
  - **Thresholds**: the T/S table with each result.
  - **Known ceilings** (the ledger): `| Ceiling | Measured | Threshold | What a fix needs |` — one row per Task 7 ledger item; "none" if none.
  - **Fixed while measuring**: one line per Task 7 fix with its commit.
- [ ] **Step 2: Shrink the "Load" bullet** at line 81 to what only a customer network can show, e.g. "Load: runner latency over a real WAN and corporate proxies, a managed Postgres's NOTIFY and connection limits, and their real Task mix — in-house numbers are in section 8." Add row `E5 | Load baseline | pnpm -F @atlas/api test:load | verdict pass; within 20% of baseline.json on the recorded machine` to section 4.
- [ ] **Step 3: Golden-path row** in `.agents/functional-checklist.md`: the next free G number (read the table; G15 is last today) — "The load baseline reruns within 20% of the recorded numbers | owner | `baseline_drift` all within | `tests/load/scenario.load.ts`". Pilot checklist: a "their load" row (spec line 362) if Waves 6–8 did not add it.
- [ ] **Step 4: Full release-readiness gates** (spec Verification, readiness sections 1–4): S1–S3, U1–U5 (api with its own DB, e.g. `TEST_DATABASE_URL=…/atlas_w9_test`), B1–B2, E1 `pnpm e2e`, E3 `pnpm -F @atlas/api test:runner-e2e`, E4 `scripts/docker-drill.sh`. Run e2e suites one at a time. Update "Last run" with the date, branch, SHA and each result.
- [ ] **Step 5: Hygiene** — H1–H3: `git status` clean of `test-results/`, `e2e-logs/`; no leftover child processes (the harness stops only its own children; check with `ps -o pid,command -p <pids from the last summary>` rather than any name match); no temp DBs other than `atlas_test_load`.
- [ ] **Step 6: Commit** — `git commit -m "docs: load baseline, known ceilings and the W9 golden-path row"`

---

## Not in this wave

- Failover under load (kill a replica at N=50): E3 and E4 already prove the kill path at low load; add `LOAD_KILL_AT` when a customer asks for an HA number.
- Docker-compose target (`deploy/docker-compose.ha.yml`): on macOS it measures Docker Desktop's VM network, not Atlas; child processes give cleaner numbers. Add a `LOAD_TARGET_URL` mode if a customer wants their own stack measured.
- Log-sink delivery at load (Wave 8): its webhook is HTTPS-only and its own e2e covers delivery; the fan-out driver still writes the audit rows that feed it.
- Real CLIs, real git, real GitHub: fakes on purpose (readiness "last 5%").
