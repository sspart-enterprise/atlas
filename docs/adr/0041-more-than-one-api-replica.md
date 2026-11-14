# 0041. More Than One API Replica

**Date:** 2026-11-11
**Status:** Accepted. Supersedes the single-replica consequence of [ADR 0032](0032-atlas-enterprise-multi-user.md) and the "not horizontally scalable" consequence of [ADR 0005](0005-sse-first-freshness.md).

## Context

ADR 0032 shipped Atlas Enterprise with "a single API replica only; HA needs cross-replica SSE fan-out and a runner gateway". ADR 0005 recorded that the in-memory SSE client registry "is not horizontally scalable. If Atlas ever runs more than one API process, the registry needs to be replaced with a pub/sub bus."

Customers asked for the server to stay up through a host or container failure. The API held cluster-relevant state in process memory: SSE streams, the minute tick, the dispatch chain, per-project git queues, the orphan reaper's idea of "live", runner sockets and their pending jobs, terminal viewers, device codes and the setup token hash.

Active-passive (a standby that takes a lease and becomes ready when the leader dies) would give the same "kill one, lose no Task" with a third of the work. The approved Enterprise-Ready campaign names SSE fan-out and runner forwarding, so this ADR is active-active (Wave 5 preflight ruling R9).

## Decision

Two or more API replicas run behind a load balancer on one Postgres. Postgres is the only shared thing. Each replica registers a row and heartbeats it; a replica whose heartbeat stops is cleaned up by a survivor. Replicas talk through one `LISTEN/NOTIFY` bus (one dedicated connection each): SSE events are broadcast with their audience, and runner frames are sent to the replica that holds the runner's socket. Work that must happen once (minute tick, dispatch pass, server-side git) is guarded by a compare-and-set row or a Postgres advisory lock. No Redis, no broker, no new dependency, no runner protocol change.

### Decisions and the alternatives rejected

1. **Active-active.** Rejected: active-passive (above).
2. **Replicas talk through Postgres `LISTEN/NOTIFY`, not to each other** (`services/replica-bus.ts`). Rejected: replica-to-replica HTTP/WebSocket forwarding (every replica needs a reachable address, an internal auth secret and a relay endpoint) and sticky balancer routing (the balancer cannot know which runner a browser request needs).
3. **The bus carries the whole message, split into frames under the 8000-byte NOTIFY limit** (≤ 7000 ASCII chars each, reassembled in order). Rejected: a small envelope plus a refetch: `agent_output` lines and job payloads exceed 8000 bytes and have no row to refetch.
4. **Directed messages (job payloads, PTY keystrokes) are encrypted with `ATLAS_MASTER_KEY`; broadcasts (`BUS_ALL`) are base64 JSON.** Rejected: plain text for all: a job payload carries secret values and a run token, and a NOTIFY payload can land in a Postgres statement log.
5. **Minute tick: one compare-and-set row per tick name on the database clock** (`claimTick` in `services/cluster-lock.ts`, table `cluster_ticks`). Rejected: `pg_try_advisory_lock` alone: a replica whose clock is a second behind would take the free lock and run the same minute again.
6. **Dispatch pass, tracker syncs and server-side git: a session advisory lock** (`withAdvisoryLock` / `tryWithAdvisoryLock`), held on a separate lock pool of 8 connections per replica (ruling D1) so locked code can never starve the main pool. The tracker tick uses the try-lock and skips while a "Sync now" holds the key elsewhere. Rejected: a leader lease (more state for the same exclusion).
7. **A replica is a random id per process, heartbeat every 10 s, dead after 30 s, on the database clock** (`services/replica.ts`, table `api_replicas`). A survivor first claims a stale row (`claimed_by`, a conditional `UPDATE`), then runs the dead hooks and deletes it. A replica refreshes its own row only while nobody has claimed it; the claim and that refresh lock the same row, so "a survivor reaps it" and "it fences itself" always agree. A fenced replica exits. A row that only went stale (the database was unreachable for over 30 s) is refreshed on the next beat, and a replica whose own beat lapsed waits 30 s before claiming anyone, so peers that lapsed in the same outage beat first. Rejected: fencing on a stale row alone: any Postgres outage over 30 s (a restart, a managed failover) would make every replica exit, a lone one included. Rejected: a stable id from the hostname: two replicas on one host would collide.
8. **A dead replica's agent steps are errored and take the engine's existing one automatic retry; its runner jobs are cancelled** (dead hooks, in order: cancel jobs, release runners, reap runs). Rejected: another replica adopting the running job: the step's state (prompt, output so far, parsers) lived in the dead process.
9. **Terminal bytes cross the bus when the browser and the runner are on different replicas.** Rejected: proxying the browser WebSocket to the holding replica (needs decision 2's addressability). Ceiling: one NOTIFY per PTY frame, marked `ponytail:`.
10. **Device codes move to a table** (`runner_device_codes`). **Perf stats and the model-name cache stay per replica.** *Amended by migration 035:* the login throttle is the `login_failures` table (10 tries per email and address per 15 minutes across the cluster, pruned on write), and the dispatch-failure dedupe reads the `workflow.failed` notification rows from the last hour instead of a per-replica map. Rejected: a table for the dedupe (the notification already says everything it would).
11. **`ATLAS_EXECUTION=local` is single-replica only.** `startReplica` refuses to start (after waiting up to 35 s for a crashed predecessor's row to go stale) while another live replica exists and either side runs local mode. A lone live peer on the same hostname is taken to be this install's previous process after a hard kill and is not waited for (ruling R4). Rejected: making the in-process executor, PTY host and child-process registries cluster-aware: local mode is for tests and single-machine development.
12. **Replicas share the server workspace volume (`ATLAS_WORKSPACE_PATH`).** Rejected: one volume per replica: a clone made through one replica would be missing on the other. See "What the server writes to its own disk" below.
13. **The setup token is derived from `ATLAS_MASTER_KEY` and `install_id`**, so every replica prints the same one and a restart no longer changes it. Rejected: a hash column: two replicas booting together would each mint a token and only the last would work.
14. **A run page opened on a replica that is not running that step shows output up to 10 s old (the periodic flush), then live lines by SSE.** Rejected: moving `runOutputRegistry` to Postgres (a write per output line).
15. **The example balancer is Caddy 2** (`deploy/Caddyfile`), health-checked on the new `GET /api/ready`. Rejected: nginx: open-source nginx has no active health checks.
16. **One migration (023) holds every table and column of this work.** Rejected: a migration per task: renumbering against Waves 1–4 for no gain.

### What was in memory, and its answer as shipped

| State | Answer |
|---|---|
| SSE `streams` and `broadcastSSE` (`routes/events.ts`, `services/sse-streams.ts`) | Stay local; every broadcast is also published on the bus with its resolved scope. `refreshStreamScopes` publishes `sse.scope`. Bus reconnect closes every local stream; browsers reconnect (scopes re-read) and refetch what they missed |
| Licence cache (`services/license.ts`) | `reloadLicenseEverywhere` + bus `license`; a booting replica broadcasts once after `startBus`; a generation counter keeps only the latest read |
| Minute tick (`agent-schedule-registry.ts`) | `claimTick('minute', 50_000)`; budgets, reminders, licence check-in and scheduled workflows run inside it |
| `dispatchChain` / `queuedKick` (`workflow-engine.ts`) | Stay (order inside one replica) plus advisory lock `atlas:dispatch` |
| `projectQueues` (`project-git-lock.ts`) | Stay, plus advisory lock `atlas:git:<repo id>` in runner mode |
| Tracker syncs (`jira-sync.ts`, `github-issues-sync.ts`) | Advisory lock `atlas:trackers:<kind>`; the tick uses the try-lock |
| Orphan reaper and boot reap | `agent_runs.replica_id`; each replica reaps only its own zombies; a dead replica's runs are reaped by whoever claims it; rows with no replica id (pre-023) only when a replica boots alone |
| Runner `connections` and heartbeat sweeper (`runner-rpc.ts`) | Stay on the holder; `runners.connected_replica/connected_instance` is the claim; other replicas mirror presence from the row |
| Runner `pending` jobs and their timers | Stay on the calling replica; frames routed over the bus by `runner_jobs.replica_id`; on bus reconnect remote starts are resent and `runner.resync` broadcast |
| Terminal `viewers` (`terminal-relay.ts`) | Stay on the replica holding the browser socket; viewer ids carry the replica id; `pty.data` grouped per replica |
| Device-code maps | Table `runner_device_codes` |
| Setup token hash | Derived, no state |
| Migrations, seed, catalog syncs at boot | One boot lock (`pg_advisory_xact_lock`); a second replica waits |
| Step-retry timer (`workflow-engine.ts`) | Migration 035: `agent_runs.retry_at` on the crashed step; the timer is the fast path, the minute tick's reconcile starts a due retry it never fired; `retryStep` claims by clearing `retry_at` |
| `lastDispatchFailure` (`workflow-engine.ts`) | Migration 035: removed; a `workflow.failed` notification with the same message and link in the last hour is the dedupe (dispatch runs under `atlas:dispatch`) |
| Login `failures` (`auth.ts`) | Migration 035: table `login_failures` |
| `judging` (`agent-tests-evaluate-run.ts`) | Migration 035: claim `agent_test_runs.judging_at` (a conditional `UPDATE`; a claim older than 30 minutes is retaken); the map still shares one judge between callers in a replica |
| `perf-stats.ts`, `cli-model-naming.ts`, `external-links.ts` | Per replica (decision 10) |
| `agent-runner.ts` child registries, `cli-session-host.ts` PTYs | Local mode only (decision 11) |
| MCP listener on 4500 (`plugins/mcp-host.ts`) | Loopback inside each container; two replicas on one host set `ATLAS_MCP_PORT` |
| Sessions, OIDC flow state | Already in Postgres / a signed cookie |

### What the server writes to its own disk in runner mode

| Writer | Kind |
|---|---|
| `POST /api/projects/:id/repos` (clone mode, `routes/projects.ts`) | Clones into `ATLAS_WORKSPACE_PATH` in either execution mode and stores `project_repos.git_path`; read by later requests (reclone, purge in `delete-runner.ts`, connect-mode checks, server-side worktree git). **Persistent across requests** |
| Test sandbox project (`ensureSampleRepo`, `test-project.ts`) | The agent-test sample repo, recorded as `git_path`. Persistent |
| Script-step check logs (`workflow-engine.ts`) | Only when the run has no runner (local mode) |
| `agent-runner.ts` commit verifier fallback, `agent-memory.ts` memory CLI cwd | Local-mode paths / per-request cwd only |
| `trial-seed.ts` | Trial only (single replica) |

So the shared read-write volume is required, not only convenient.

## Consequences

- A replica death costs up to ~40 s before a survivor notices (30 s stale + one 10 s beat, ruling R11) and one automatic retry of each agent step it was driving. A Script or git step in flight parks `lost_step` within 10 minutes. Browsers reconnect SSE within seconds; runners reconnect to a live replica.
- After an API crash a runner may be refused `already_connected` until the dead replica's claim goes stale; the runner retries with backoff, so reconnect can take up to ~40 s.
- Per-replica leftovers (decision 10): perf stats, model-name cache.
- One bus connection per replica. Every NOTIFY is one statement; PTY keystroke echoes and `agent_output` lines that cross replicas are each one NOTIFY. That is the throughput ceiling for terminals and live output (marked `ponytail:`); the send queue is unbounded under a stalled database.
- Mixed versions are not supported: stop every replica, then start the new version.
- Session-mode connections only, also for a single replica: the dispatch lock and runner-mode git locks are session advisory locks, and the boot lock is a transaction open while migrations run. Transaction pooling breaks `LISTEN` and leaks those locks; an idle-in-transaction or idle-session timeout can abort boot or drop a lock.
- Each replica holds up to 19 Postgres connections (main pool 10, lock pool 8, bus 1), plus about 11 more while it boots (the migration pool and the boot lock).
- Runners older than this release stop for good when refused `already_connected` (after an API replica crash). Upgrade runners before starting a second replica.

### Known limits

- **Fencing race.** A paused replica (long GC, network partition) can still act until its next heartbeat finds its row claimed and fences it. Finalizers are status-guarded (`settleRun` only updates `queued/in_progress/cancelled`), and the engine ignores a step report superseded by a later run of the same node, so a late finish cannot overwrite a reaped and retried run. A fenced replica sends SIGTERM to its CLI children and exits; there is no SIGKILL follow-up. A run reaped during its setup can still spawn its CLI until fencing kills it (the completion is swallowed).
- **Handover on stop.** Shutdown order: `draining` (`/api/ready` 503, `/api/events`, `/api/runners/connect` and terminal streams answer 503) → close terminal viewers → close runner sockets (they reconnect elsewhere) → close SSE streams → `server.close` (requests in flight finish while the row and the bus are up) → `stopReplica` (row set to epoch, so a survivor claims it at once) → `stopBus` → MCP host. A 25 s unref'd timer forces exit; the HA compose file's `stop_grace_period` is 30 s so Docker does not kill first.
- **`idle_in_transaction_session_timeout`.** A held advisory lock or the bus connection is a long-lived session. Do not set an idle-session or idle-in-transaction timeout that kills them; if a lock connection drops mid-work, Postgres frees the lock and exclusion is lost for that run (logged).
- **Bus trust.** Bus messages are not bound to a sender or recipient, and `BUS_ALL` broadcasts are base64, not encrypted. Anyone with DB access and NOTIFY rights can forge them (close viewers, trigger refreshes, forge an `exited`). This is equivalent to DB access, which is already total compromise. The bus `from` field is never used for authorization: a frame is matched to a pending job by id and runner, and `runner.to` only reaches a socket held locally.
- **Throttling.** `POST /api/runners/device-code` (unauthenticated writes) has no throttle yet; the login throttle is cluster-wide (migration 035).
- **Shared lock pool of 8.** Dispatch, tracker syncs and server-side git share it, so dispatch can queue behind git operations on many projects; it cannot deadlock. A reserved dispatch slot is deferred.
- **Pre-023 rows.** `agent_runs` with a NULL `replica_id` are reaped only when a replica boots alone.
- **Terminal reconnect race.** A viewer that re-attaches through a runner's new holder before the `reconnected` broadcast reaches it is closed once (within NOTIFY latency). The browser terminal reconnects only once: if that reconnect lands on a draining replica (503), the terminal stays closed until the user reopens it. This also applies to a terminal closed by a replica's shutdown.
- **Presence lag.** After a hard kill, runners held by the dead replica show online for up to ~40 s; a job sent to one in that window waits in the runner grace until the runner reconnects to a live replica.
- **Bus outage.** Messages sent while the bus is down are not replayed; on reconnect each replica closes its SSE streams (browsers reconnect and refetch), reloads the licence and resends remote job starts. The bus retries every 1 s doubling to 5 s; `/api/ready` answers 503 until it is back.
- `takeRunnersOnlinePeak` can slightly over-report on a runner's first check-in through a new replica.
