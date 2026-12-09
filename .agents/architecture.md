# Architecture

Atlas Enterprise is a multi-user web app for running AI-agent workflows against an organisation's git repos (ADR 0032). One **server** per customer (cloud-hosted or on-prem) holds the database, the workflow engine, the web app and every secret; people sign in (OIDC or a break-glass account) and share projects by role. The agent CLIs and git run in **`atlas-runner`**: on each person's machine, or on a **shared runner** (no owner, registered by an org admin, ADR 0035) that serves the projects an org admin has opened to it (see *Runners* below).

## Deployment (Atlas Enterprise)

```
 browser ──HTTPS──▶ customer ingress / LB (TLS ends here)
                         │ HTTP :8080
                         ▼
          ┌──────── atlas container (root Dockerfile, non-root `node`) ────────┐
          │  Fastify API + static web bundle on ONE origin (plugins/static-web)│
          │  engine · dispatch · SSE · runner gateway (WS /api/runners/connect)│
          │  GET /runner/atlas-runner.tgz (the runner package, its version)    │
          └───────────────┬────────────────────────────────▲──────────────────┘
                          │ DATABASE_URL                   │ outbound WSS, one per runner
                          ▼                                │
                  Postgres 16 (volume)           atlas-runner on each laptop
                                                 (own git / gh / claude / copilot)
```

- **Image.** One `Dockerfile`: builds the web bundle and runs the API with `tsx` (no compile step); `ATLAS_BIND_HOST=0.0.0.0`, port 8080; migrations (`db:migrate`) run at container start. Config is env only: `DATABASE_URL`, `ATLAS_PUBLIC_URL`, `ATLAS_MASTER_KEY`, optional `ATLAS_LICENSE`, `ATLAS_LICENSE_PORTAL_URL`, `ATLAS_TRUST_PROXY`, `ATLAS_GITHUB_HOST` (`github.com` default, or one GitHub Enterprise Server host for the whole install; read per call by `services/github-host.ts`, checked at boot; GHES needs `ATLAS_EXECUTION=runner` — ADR 0036), `ATLAS_GITLAB_HOST` (`gitlab.com` default, or one self-managed GitLab host; must differ from `ATLAS_GITHUB_HOST`; read per call by `services/git-providers/` (`gitlabHost()`), checked at boot), optional `ATLAS_BITBUCKET_DC_HOST` (one Bitbucket Data Center host, no context path; unset = no Data Center, its URLs are generic; must differ from the GitHub, GitLab and `bitbucket.org` hosts; read per call by `bitbucketDcHost()`, checked at boot).
- **On-prem kit.** `deploy/docker-compose.yml` (Postgres 16 + the image, volumes `atlas-pg` / `atlas-data`, healthchecks; the image creates `/home/node/.atlas` owned by `node` so a fresh `atlas-data` volume is writable) with `deploy/.env.example`; the install guide is `docs/guide/install.md` (install, first-boot setup token, SSO, licence, runners incl. shared always-on ones, upgrades, backups). `deploy/runner/` is the headless runner kit: Dockerfile (git, gh, glab (pinned, checksum-verified) and AI CLIs baked in; entrypoint installs the runner from the server and fails fast if it is unreachable) and `atlas-runner@.service` (PATH includes the `atlas` user's npm prefix). Rollback = restore the `pg_dump` backup (migrations only go forward, ADR 0019).
- **Runner distribution.** `GET /runner/atlas-runner.tgz` (public) serves `packages/runner` with `@atlas/shared` / `@atlas/mcp` bundled, at the server's `ATLAS_VERSION`; users (and the `deploy/runner` image at every start) download it with `curl` and run `npm i -g --allow-scripts=node-pty,esbuild ./atlas-runner.tgz` (npm 12 refuses remote tarballs). A runner speaking another protocol version is refused with an "Update your runner" message carrying that URL.
- **Execution modes.** `ATLAS_EXECUTION=runner` (the server's default when unset; production): every run, terminal, Run-now, agent test and memory regeneration goes to a runner. `ATLAS_EXECUTION=local`: the server executes in-process (the pre-runner executor, kept for vitest, the e2e stack and single-machine development — `.env.example` sets it, so a fresh dev `.env` needs no runner); it is the only reason the server image still carries git and the server keeps `project_repos.git_path` clones.
- **Replicas (ADR 0041).** The API runs as one replica by default and as two or more behind a balancer on one Postgres: the HA example is `deploy/docker-compose.ha.yml` (`atlas-1`, `atlas-2` from one YAML anchor, shared read-write `atlas-data` volume, healthcheck on `/api/ready`, `stop_grace_period: 30s`, above the 25 s force-exit timer) with Caddy 2 (`deploy/Caddyfile`: `least_conn`, active health check on `GET /api/ready` every 2 s, `flush_interval -1` for SSE); install guide §7a "Running two replicas"; drill step `scripts/docker-drill.sh replicas` (port 18092, project `atlas-drill-ha`). The pieces: *Replica registry*, *Boot lock and boot order*, *Graceful shutdown*, *Replica bus* and *Work that runs once across replicas* below; SSE fan-out in "SSE flow"; runner presence, jobs and terminals in "Runners" (*Presence across replicas*, *Jobs across replicas*, *Terminal relay*); orphan reaping in "Workflow runs" (*Failure paths that bypass `completeRun`*). Stays per replica by decision: perf stats, the model-name cache. Cluster-wide since migration 035: the login throttle (`login_failures`), the dispatch-failure dedupe (recent `workflow.failed` notifications), the agent-test judge claim (`agent_test_runs.judging_at`) and a crashed step's retry (`agent_runs.retry_at`). **Local mode is single-replica:** `startReplica` refuses to start (error `ATLAS_EXECUTION=local runs as a single API replica…`, deleting its own row) while another live replica exists and this one or any live one runs `execution = 'local'`; it first polls every 2 s for up to 35 s (`localWaitMs`) so a crashed predecessor's row can go stale, and does not wait when the only live peer has this replica's hostname (this install's previous process after a hard kill). Known limits (fencing race, bus trust, NOTIFY ceilings, lock pool of 8): ADR 0041.
- **Work that runs once across replicas (`services/cluster-lock.ts`).** The minute tick: every replica's poller calls `runScheduledTick`, which runs `tickAgentScheduler` only if `claimTick('minute', 50_000)` wins — one compare-and-set row per tick name in `cluster_ticks`, on the database clock, so a replica whose clock lags cannot run the same minute again. The dispatch pass, server-side git (`withProjectGitLock`, runner mode only — local mode is one replica) and the Jira / GitHub Issues sync passes (`atlas:trackers:jira`, `atlas:trackers:github-issues`, so a "Sync now" on one replica waits for the tick on another) take a session advisory lock with `withAdvisoryLock(key, fn)`: `pg_advisory_lock(hashtext(key))` on a connection from a separate lock pool (`application_name: 'atlas-locks'`, max 8; the main pool is `application_name: 'atlas-api'`; wave-5 preflight D1), unlocked in `finally` (a failed unlock closes the connection, which drops the lock). `fn`'s own queries use the main pool, so held locks can never starve it; a ninth concurrent lock on one replica waits for a lock connection. PgBouncer transaction pooling is unsupported (session locks need a real session). **Log-sink drain (ADR 0045):** every replica runs a 5 s timer (`startLogSinkDrain`, `running` guard, `.unref()`); each tick walks enabled sinks with a due live head, oldest first, one at a time, and drains each under `tryWithAdvisoryLock('atlas:logsink:<id>')` on the lock pool, so a replica that loses the race skips that sink instead of waiting. A sink gets at most 10 s per tick. If the lock connection drops mid-drain, two replicas can drain one sink for a while (duplicates, reordering; accepted as at-least-once, F9). Sink creates and updates serialise on `withAdvisoryLock('atlas:logsink:admin')` so the 10-sink cap and the backfill count hold (F25).
- **Replica registry (Wave 5a, `services/replica.ts`).** Each API process registers a row in `api_replicas` (random `replicaId()`, hostname, execution mode) at boot and heartbeats it every 10 s on the database clock (`replicaTimings`). Each beat: update its own row only while no survivor has claimed it (`claimed_by IS NULL`; 0 rows → it was declared dead while alive, or its row is gone → it exits). A row that only went stale, because the database was unreachable for over 30 s, is refreshed, not fenced; after such a lapse the replica claims nobody for 30 s, so peers that lapsed in the same outage beat first. Then a sweep: refresh `liveReplicaIds()` (heartbeat inside 30 s, self included); claim every other row older than 30 s in one conditional `UPDATE … SET claimed_by = me RETURNING id` (unclaimed, claimed by me, or claimed more than 30 s ago), run every `replicaHooks.dead` hook with each claimed id and delete the row (a failing hook keeps the row claimed, so the victim stays fenced and the next beat retries; a replica never claims its own row), then every `replicaHooks.beat` hook. The claim and the victim's heartbeat update the same row, so they serialize: a survivor never reaps a replica that then resumes. On the timer the sweep runs apart from the heartbeat (its own re-entry guard), so a long cleanup never delays this replica's own heartbeat. Dead hooks are registered explicitly in `main.ts` before `startReplica` (the first beat may already claim this install's previous process), in this order: `loseJobsOf` and `releaseRunnersOf` (`runner-rpc.ts`, via `registerRunnerBus`), then `reapRunsOf` (`services/orphan-runs.ts`) — the dead replica's runner jobs are cancelled while its runners still route, and its runners are offline before the reaped steps retry and pick one. Dead hooks must be idempotent and claim rows with a conditional `UPDATE … RETURNING`: two survivors can claim the same stale row. A second live replica is normal in runner mode; local mode refuses it (see *Replicas*).
- **Boot lock and boot order (`db/boot-lock.ts`).** `withBootLock` takes `pg_advisory_xact_lock(hashtext('atlas:boot'))` in a Knex transaction; it wraps `db:migrate latest` (`run-migrations.ts`, the image CMD) and, in `main.ts`, migration → seed → tool catalog sync → agent defaults sync → licence, so replicas booting together migrate and seed one after the other. Order after the lock: `startReplica` → `startBus` + `replica.joined` broadcast → orphan run cleanup → orphan CLI session sweep → setup tmpfile sweep → DB check → `listen` → `setReplicaState('ready')` (`GET /api/ready` turns 200).
- **Graceful shutdown** (`main.ts`). SIGTERM/SIGINT, in this order: `setReplicaState('draining')` (`/api/ready` 503, so the balancer stops routing) → `stopLogSinkDrain()` (no new batch, even inside the tick in flight; one in flight is not awaited and its rows stay queued until accepted, F10) → stop the minute poller and orphan reaper → `closeAllViewers` (browser terminals) → `closeRunnerSockets` (runners reconnect elsewhere) → `closeAllStreams()` (browsers reconnect to a replica still serving; an open stream would also hold `server.close()`) → `server.close()` (requests in flight finish while the row and the bus are still up, so their broadcasts reach peers and runs they start stay claimable) → `backgroundWorkSettled(10 s)` (runs begun in the background, runner-pinned and For-each children, and stopped-child pushes this process started; a push cut short keeps its lease until a live replica's tick finds it stale) → `stopReplica()` (heartbeat set to `epoch`, so a survivor or this install's next boot claims the row at once) → `stopBus()` → the MCP host. An unref'd 25 s timer (`SHUTDOWN_FORCE_EXIT_MS`) exits with 1 if a step hangs.
- **Replica bus (`services/replica-bus.ts`).** Postgres `LISTEN/NOTIFY`, no other infrastructure. Each replica opens one dedicated `pg.Client` (`application_name: 'atlas-bus'`, TCP keepalive on so a half-open connection is noticed, not from the pool) that `LISTEN`s on `atlas_bus` (broadcast, `BUS_ALL`) and `atlas_bus_<replicaId>` (directed, `busChannel`), and is also the only connection that sends; every send goes through one promise chain on it (`busStats()`: `queue` = sends not yet finished, `notifies` = lifetime frames sent; read by `GET /api/_perf/process`), so one replica's messages arrive in order. API: `busBroadcast(msg)` (to every other replica; a no-op while `liveReplicaIds()` holds only this replica), `busSendTo(replica, msg)`, `onBus(t, handler)` (one handler per message type `t`; the handler gets the sender's id — the sender's own unauthenticated claim in the frame header, never used to authorise anything; a handler may be async; a throwing or rejecting handler is logged with the message type and sender and the listener carries on), `busConnected()`, `busHooks.reconnected`. **Frames:** a message body is cut into chunks of at most 7000 characters and sent as `<sender>:<seq base36>:<i>:<n>:<chunk>`, back to back, so each NOTIFY stays under Postgres's 8000-byte limit; the receiver ignores its own frames and reassembles per channel and sender, dropping a half-built message when that sender starts a new `seq` or a frame is missing. **Encryption rule:** a broadcast body is `base64(JSON)` (SSE events, no secrets); a directed body is `encrypt(JSON)` with `ATLAS_MASTER_KEY` (job payloads, run tokens, PTY bytes), so nothing secret appears in clear in a NOTIFY, which can reach a Postgres statement log. **Connection lost:** `busConnected()` turns false, `GET /api/ready` returns 503 `unavailable`, sends are dropped (local delivery never depends on the bus), and the client reconnects with 1 s, 2 s, … 30 s backoff; on reconnect it re-`LISTEN`s and runs `busHooks.reconnected` (each later task resyncs what it may have missed there). Messages sent while it was down are not replayed. At boot a replica broadcasts `replica.joined`; receivers refresh `liveReplicaIds()` so they start publishing to it before their next heartbeat.

The sections below on dev stacks and the process model describe a **source checkout** used for development (`pnpm dev`), where the server, web and Postgres run on one machine.

---

## Package layout (pnpm monorepo)

```
         â”Œâ”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”
         â”‚                       @atlas/shared                       â”‚
         â”‚   types Â· constants Â· status-machine Â· Zod schemas         â”‚
         â”‚   (depends only on `zod`; imported by api AND web)         â”‚
         â””â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”˜
                      â–²                                â–²
                      â”‚ imports                        â”‚ imports
                      â”‚                                â”‚
   â”Œâ”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”´â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”     â”Œâ”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”´â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”
   â”‚           @atlas/api            â”‚     â”‚         @atlas/web         â”‚
   â”‚  Fastify Â· Kysely + pg Â·         â”‚ â”€â”€â–¶ â”‚  React Â· MUI Â· React Router â”‚
   â”‚  Knex (migrations) Â·             â”‚HTTP â”‚  TanStack Query Â· Vite      â”‚
   â”‚  Croner Â· child_process Â· zod    â”‚ SSE â”‚  (no DB, no fs access)      â”‚
   â”‚  + SSE                           â”‚     â”‚                             â”‚
   â””â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”˜     â””â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”˜
```

**Hard rule:** `@atlas/web` never imports from `@atlas/api`. They communicate only through `packages/web/src/api/api.ts` over HTTP + SSE.

---

## Dev vs prod local stacks (development only)

Atlas runs two isolated local stacks side-by-side. The `ATLAS_ENV` env var
(default `dev`) routes `load-env.ts` (api) and `vite.config.ts` (web) to the
matching env file and downstream config:

| Surface | Dev (default, `pnpm dev`) | Prod (`pnpm prod`) |
|---|---|---|
| Web port | 4000 | 5000 |
| API port | 4001 | 5001 |
| MCP port | 4500 (shared, first-boot-wins) | 4500 |
| Postgres host port | 5500 | 5510 |
| Container | `atlas-postgres` | `atlas-postgres-prod` |
| Data volume | `atlas-pg` | `atlas-pg-prod` |
| DB name | `atlas` | `atlas_prod` |
| Env file | `.env` | `.env.prod` |

Web reads `WEB_PORT`; API reads `API_PORT` (each with a `PORT` fallback for
E2E). Process diagram below shows the dev stack; prod is the same shape with
the ports / container swapped.

## Process model (development, `ATLAS_EXECUTION=local`)

```
â”Œâ”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”
â”‚                      Owner's machine (single process tree)             â”‚
â”‚                                                                        â”‚
â”‚  â”Œâ”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”         â”Œâ”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”   â”‚
â”‚  â”‚   Vite dev server    â”‚         â”‚     Fastify API server         â”‚   â”‚
â”‚  â”‚   (Port 4000 dev /   â”‚         â”‚     (Port 4001 dev /           â”‚   â”‚
â”‚  â”‚    5000 prod)        â”‚         â”‚      5001 prod)                â”‚   â”‚
â”‚  â”‚   serves @atlas/web â”‚ â—€â”€HTTPâ”€â–¶â”‚                                â”‚   â”‚
â”‚  â””â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”˜         â”‚  â”Œâ”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”  â”‚   â”‚
â”‚                                   â”‚  â”‚ Kysely â†’ pg.Pool         â”‚  â”‚   â”‚
â”‚                                   â”‚  â”‚ Postgres 16 (docker;     â”‚  â”‚   â”‚
â”‚                                   â”‚  â”‚  service `atlas-postgresâ”‚  â”‚   â”‚
â”‚                                   â”‚  â”‚  on :5500, or            â”‚  â”‚   â”‚
â”‚                                   â”‚  â”‚  atlas-postgres-prod on â”‚  â”‚   â”‚
â”‚                                   â”‚  â”‚  :5510 in prod)          â”‚  â”‚   â”‚
â”‚                                   â”‚  â””â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”˜  â”‚   â”‚
â”‚                                   â”‚                                â”‚   â”‚
â”‚                                   â”‚  spawn child_process per task: â”‚   â”‚
â”‚                                   â”‚   â€¢ agent-runner   (claude/   â”‚   â”‚
â”‚                                   â”‚     copilot CLI)               â”‚   â”‚
â”‚                                   â”‚   â€¢ clone-runner    (git)      â”‚   â”‚
â”‚                                   â”‚   â€¢ reclone-runner  (git)      â”‚   â”‚
â”‚                                   â”‚   â€¢ delete-runner   (rm -rf)   â”‚   â”‚
â”‚                                   â”‚                                â”‚   â”‚
â”‚                                   â”‚  1-min setInterval poller for  â”‚   â”‚
â”‚                                   â”‚   workflow reconcile + dispatchâ”‚   â”‚
â”‚                                   â”‚                                â”‚   â”‚
â”‚                                   â”‚  external notification delivery (HTTPS to   â”‚   â”‚
â”‚                                   â”‚   api.external notification.org)            â”‚   â”‚
â”‚                                   â””â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”˜   â”‚
â””â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”˜
```

---

### Cross-platform notes

Every spawn point in the process model is a cross-platform binary:

- `docker` / `docker compose` â€” invoked by `src/scripts/db-up.ts` and `db-down.ts` (pure Node, no PowerShell).
- `git` â€” invoked directly by `clone-runner.ts`, `reclone-runner.ts`, `git-status.ts`, `git-verify.ts`. `clone-runner` and `reclone-runner` set `GIT_TERMINAL_PROMPT=0` + the GCM-suppressing env vars so credential helpers never pop UI.
- `rm -rf` is implemented via `fs.rm({ recursive, force })` in `delete-runner.ts`.
- `explorer.exe` / `open` / `xdg-open` â€” branched per `process.platform` in the `POST /api/projects/:id/repos/:repoId/reveal` handler (ADR 0018: a project has no folder; its repos do).
- `claude` / `copilot` / `codex` (the agent CLIs) and `gh` â€” Atlas assumes the user has the right one on `PATH`; the `cli` column on each agent picks which.
- Six `cli` values, five dialects: `claude`, `copilot`, `codex`, `gemini` and `opencode` are each their own binary and dialect (`CLI_DIALECT`; OpenCode gets its Atlas MCP entry from `OPENCODE_CONFIG_CONTENT`, the dialect's `mcpEnv`, ADR 0048); `cli = 'ollama'` is **not** a separate binary. Ollama serves an Anthropic-compatible API, so Atlas spawns the same `claude` binary and repoints it with `ANTHROPIC_BASE_URL` / `ANTHROPIC_AUTH_TOKEN` / `ANTHROPIC_API_KEY` from `services/ollama-env.ts` (base URL configurable via `ATLAS_OLLAMA_BASE_URL`, default `http://localhost:11434`). Consequences worth knowing: Ollama runs share Claude's argv, stream-json parsing, `--session-id`/`--resume`, and `~/.claude/projects` transcripts; they record `total_cost_usd = 0`; and the env overlay must always be spread **after** `gitInvokeEnv` so a host `ANTHROPIC_API_KEY` can't divert a free local run to Anthropic. Branch on `CLI_DIALECT` from `@atlas/shared`, never on the raw `cli` value.
- Agent runs on an item (`issueId != null`; `agent-runner.spawnCli`, claude + ollama dialects) are isolated from the Owner's personal Claude Code config. They add `--setting-sources project,local --strict-mcp-config --mcp-config <Atlas MCP only>` (the Claude entry of `CLI_DIALECTS` in `packages/shared/src/cli/dialects.ts`, which both the in-process executor and the runner build argv from), so no `~/.claude` hooks, plugins, user CLAUDE.md or `~/.claude.json` MCP servers load, while worktree `.claude/commands/atlas-*` still resolve. The prompt stays on stdin because `--mcp-config` is variadic and would swallow a positional prompt. Runs with no item (project-level workflow steps, ad-hoc runs) are exempt because scouts depend on Owner-scoped MCP servers (Playwright plugin, claude.ai Atlassian). Copilot runs are isolated by `--deny-tool` per non-Atlas server (the Copilot entry of `CLI_DIALECTS`; the executor reads the user's server list, `userMcpServers`) and reach Atlas MCP with the run token via `--additional-mcp-config`. Codex runs (`codex exec --json --ephemeral`, the Codex entry of `CLI_DIALECTS`) are isolated by `--ignore-user-config` (skips `~/.codex/config.toml`; no-item runs keep it), run with `--sandbox danger-full-access` and `-c approval_policy=never` (parity with Claude's unrestricted Bash; `exec` has no `-a`), `-c web_search=disabled`, and reach Atlas MCP through `-c mcp_servers.atlas.url=…` plus `-c mcp_servers.atlas.bearer_token_env_var=ATLAS_RUN_TOKEN`, so the token is in the child env, never argv. Codex has no non-interactive slash command: stdin is a short prompt pointing at the staged `.claude/commands/atlas-<slug>.md`. Codex terminal transcripts are found by session folder (of the 200 newest `rollout-*.jsonl` by name, the newest of the last 50 by mtime under `$CODEX_HOME|~/.codex/sessions` whose `session_meta.cwd` matches, skipping rollouts last written before the terminal started when the runner still knows that time), since the session id is not Codex's; `atlas-runner configure` registers nothing in `~/.codex`. Gemini runs (`gemini -p <pointer prompt> --approval-mode yolo --output-format stream-json --skip-trust`, the Gemini entry of `CLI_DIALECTS`, ADR 0047) are isolated by `--allowed-mcp-server-names atlas --extensions none` (no-item runs keep the user's servers) and reach Atlas MCP through the user's own Gemini settings. Before each Gemini run and terminal the executor upserts `mcpServers.atlas = {url: "${ATLAS_MCP_URL}", type: "http", headers: {Authorization: "Bearer ${ATLAS_RUN_TOKEN}"}}` into `$GEMINI_CLI_HOME|~/.gemini/settings.json` (`ensureGeminiAtlasServer`, runner `gemini-home.ts` and its API twin). It keeps other keys and writes temp + rename, 0600 if new. A file with comments is refused, never rewritten. Gemini expands both literals from the child env at settings load; every executor exports `ATLAS_MCP_URL` (runner: its proxy's `/mcp`; local: the API's MCP host) beside `ATLAS_RUN_TOKEN`. `GEMINI_CLI_SYSTEM_SETTINGS_PATH` is never touched: Gemini skips a system file that is not root-owned, and the machine's policy must apply. Gemini's `result` event says `status`, not `subtype`; both run-end detectors (runner `resultLine`, API `detectCliResultLine`) read it. Gemini terminals start with `--session-id` and resume with `--resume <id>` (a session with no message starts fresh with the same id, `geminiSessionResumable`); their transcripts are not read (ADR 0047). Every agent run's child env also carries `ATLAS_API_URL=http://127.0.0.1:<API_PORT>` for `.atlas/scripts` validators. Terminal sessions (`cli-session-host.ts`) and dry runs are unchanged.
- **Dialect adapters.** Two modules own everything that differs per CLI dialect. `CLI_DIALECTS` (`packages/shared/src/cli/dialects.ts`, pure) builds the argv and the stdin for agent runs and terminals; env and the MCP config file stay with each executor, and the in-process executor and the runner both use it. `API_DIALECTS` (`packages/api/src/services/cli-dialects.ts`) holds cost, trace, final text, transcript reading and the transcript search extract. The runner keeps two small disk-lookup tables beside the code that uses them: `TRANSCRIPT_FILES` (`terminal.ts`) and `MCP_CONFIG_FILE` (`configure.ts`); the web has `RUN_EVENT_SOURCE` (`RunEventViewer.tsx`). All are `Record<CliDialect, …>`, so a new dialect fails to compile until each is filled. The capability probe (`probe.ts::probeCapabilities`) is not a table: it names each CLI by hand, so a new dialect adds a line there and a field to `IRunnerCapabilities` (with a `RUNNER_PROTOCOL_VERSION` bump). `cli === 'ollama'` (env overlay, no `--effort`, cost 0) is a CLI-level rule, not a dialect.

### Sign-in flows (Atlas Enterprise P0–3.2)

- **First boot.** No users → `main.ts` prints a one-time setup token. The web `/setup` wizard posts it with the break-glass admin, org name, timezone, optional licence and optional OIDC config to `POST /api/setup`, which runs once (row lock on `org_settings`) and signs the admin in.
- **Break-glass login.** `POST /api/auth/login` (scrypt). Only for users with a `password_hash`; `org_settings.local_login_enabled` can turn it off once SSO works.
- **OIDC.** `GET /api/auth/oidc/start` → IdP (code + PKCE) → `GET /api/auth/oidc/callback` → JIT user + session → `/`. Flow state lives in a signed, 10-minute HttpOnly cookie, so the server stays stateless across the redirect. A NEW user needs a free licence seat (P1, see Licensing below); existing users never do.
- **SAML 2.0** (Wave 7, ADR 0043), when `org_settings.sso_protocol = 'saml'` (one protocol at a time; the OIDC routes then refuse with `sso_failed`). `GET /api/auth/saml/start` → IdP (AuthnRequest, HTTP-Redirect) → the IdP's page POSTs to `POST /api/auth/saml/acs` → JIT user + session → 303 `/`. The ACS POST comes from the IdP's origin, so it skips the Origin check (`ORIGINLESS_ROUTES`); the request ID is bound to the browser by the `atlas_saml` cookie (`SameSite=None`, because the POST is cross-site) and stored in Postgres (`saml_requests`), with the replay cache in `saml_assertion_ids`, so any replica can take the POST.
- **Client address.** TLS ends at the customer's ingress, so `req.ip` is the proxy unless `ATLAS_TRUST_PROXY` (`true`, or a comma list of proxy addresses / CIDRs → Fastify `trustProxy`) says to believe `X-Forwarded-For`. The audit log and the login throttle use `req.ip`.
- **Sessions.** `sessions` rows keyed by sha256(token); cookie `atlas_session`, `HttpOnly; Secure; SameSite=Lax`, 12 h idle / 7 d max. Logout deletes the row. Every step above writes `audit_log`.

### Licensing (Atlas Enterprise P1)

- **Token.** `<b64url(payload JSON)>.<b64url(Ed25519 signature)>`, signed by the License Portal (separate repo). The portal's public key is a constant in `services/license-key.ts`, compiled into the build; no env var, setting or route can swap it (tests `vi.mock` the module). The private key never ships.
- **Storage + cache.** `org_settings.license` holds the token; `services/license.ts` keeps the verified payload in memory, re-verified at boot (`initLicense` in `main.ts`, which also mints `install_id` once and seeds `ATLAS_LICENSE` when newer) and after every change (upload, setup, check-in). The cache is per replica: a runtime change calls `reloadLicenseEverywhere()` (reload here, then a `license` bus message, handled once `registerLicenseBus()` ran at boot; every other replica reloads from `org_settings`, and reloads again when its bus reconnects). Boot's `initLicense` stays local (the bus is not up yet); once its bus is up a booting replica broadcasts `license`, so a rolling deploy with a new `ATLAS_LICENSE` reaches the replicas already running. Overlapping reloads apply only the latest one's read (a generation counter in `loadLicense`). A licence may name an `install_id`; it then verifies only on that install.
- **No licence / invalid licence.** Writable, no expiry, but **one seat**: the setup admin works, the people already here keep signing in, nobody new joins. Admin → License says so; there is no global banner.
- **Seats.** Active users < `seats`, checked on every NEW user (OIDC JIT is the only creation path besides `/setup`'s first admin) under the `org_settings` row lock. Refusal → `/login?error=no_seat`.
- **Expiry.** valid → `expiring` from 30 days before `expires_at` (admin banner) → `grace` for 14 days after it (banner for everyone) → `read_only`. Read-only blocks starting new work through one guard, `assertLicenseWritable()` (workflow starts, resume, ad-hoc runs, terminal sessions; dispatch passes start nothing; P3 runner jobs call it too). Reads, exports, in-flight runs, comments and licence upload keep working.
- **Budgets (Wave 1).** Over a monthly budget (`services/budgets.ts`: org, then project, then user; the first at or over its cap wins) blocks new work the same way: `assertWithinBudget()` → 403 `forbidden`, `Over budget: <who>'s monthly budget is used up. New work starts next month, or when an admin raises the budget.` (no amounts; the Queue shows the first sentence) Gated: top-level `startWorkflowRun` (charged per `budgetSubjectFor`: starter, else Task owner, else run-as user; the Task's project), `POST /api/run`, terminal create (project and standalone) and terminal resume (a terminal has no end). The dispatch pass returns 0 before reading any workflow when the org budget is over; a Task over its project or user budget stays queued, is not reported as a failed dispatch, and the Tasks behind it still start; a due scheduled project run refused over budget has lost its fire, so it is reported as a failed dispatch. Not gated: running work (next steps, sub-task runs, delivery), `resumeWorkflowRun`, and an Owner reply (`comments.ts` → `continueResumedRun`) — a parked run already holds its repo.
- **Check-in.** Daily from the minute tick (`checkInIfDue`) when `ATLAS_LICENSE_PORTAL_URL` is set and the licence is `online`: `POST {portal}/v1/check-in` → `{ license }`, verified and stored. Failures are recorded in `org_settings.license_status` (JSON) and never block. Offline installs export the same body from Admin → License.
- **Web.** `LicenseBanner` sits under the Topbar on every shell page; Admin → License (`/admin/license`, a section of the Admin hub, admins only); the /setup licence step is optional.

### Security — the principal hook (Atlas Enterprise P0)

The API has exactly one auth gate: `registerPrincipalHook` (`services/principal.ts`), a global `onRequest` hook registered in `buildApp` before any route. For every `/api/*` request it resolves exactly one principal into `req.principal`, or answers.

| Principal | Credential | Used by |
|---|---|---|
| `user` | `atlas_session` cookie → `services/sessions.ts::resolveSession` | the browser |
| `run` | `Authorization: Bearer atr_…` → `services/run-token.ts::verifyRunToken` | agent MCP calls and `.atlas/scripts` validators (Task-scoped, expires when the run ends; refused on every non-public route once its user is deactivated: authz loads the subject before any rule) |
| `runner` | `Authorization: Bearer atrn_…` → `services/runners.ts::runnerByToken` (sha256 lookup, not revoked, user active) | the runner gateway WebSocket `/api/runners/connect` only; authz refuses a runner token on every other route |
| `scim` | `Authorization: Bearer atsc_…` → `services/scim-tokens.ts::scimTokenByToken` (sha256 lookup, not revoked; resolved before the run/session branches) | the identity provider's SCIM client, `/api/scim/v2/*` only (Wave 7, ADR 0044); authz refuses it on every other non-public route (`A SCIM token only opens /api/scim/v2`; public routes ignore the principal), including SSE, both WebSockets and the MCP host (which forwards its bearer to the API); `loadSubject` and `actingUserId` throw for it, so it acts for no person; `last_used_at` is bumped only after it passes the `scim` rule |

- **No principal → 401** `{ error: 'Sign in required', kind: 'unauthorized' }`, on GETs too — including SSE `/api/events`, the terminal WebSocket, `/api/docs`, and unknown `/api/*` paths (no route oracle). The only exceptions are `PUBLIC_ROUTES`: `GET /api/health`, `GET /api/setup/status`, `POST /api/setup`, `GET /api/auth/config`, `POST /api/auth/login`, `GET /api/auth/oidc/start`, `GET /api/auth/oidc/callback`, `GET /api/auth/saml/start`, `POST /api/auth/saml/acs`, `GET /api/auth/saml/metadata`, `POST /api/runners/device-code`, `POST /api/runners/device-code/token` (the two device-code routes also skip the Origin check: `atlas-runner configure` has no browser origin; so does the SAML ACS, which the IdP's page posts from the IdP's origin), and `GET /runner/atlas-runner.tgz` (P5). The hooks guard `/api/` and `/runner/` (`isGatedPath`), so any other `/runner/*` path 401s; other non-`/api` paths (the static web bundle) are public. The API test is made on the route the router matched (`req.routeOptions.url`), or the percent-decoded path when nothing matched — never the raw URL, because find-my-way decodes `/%61pi/tasks` to `/api/tasks` (the 2026-10-27 review found that bypass; `auth-matrix.test.ts` pins encoded paths).
- **CSRF**: cookie principals and the public writes need `Origin === new URL(ATLAS_PUBLIC_URL).origin` on `POST/PUT/PATCH/DELETE` and on WebSocket upgrades, else **403** `{ error: 'Cross-origin request rejected', kind: 'forbidden' }`. Bearer principals (run, runner, scim) skip it: a browser never sends one ambiently. Together with `SameSite=Lax` cookies this is the whole CSRF story; `@fastify/cors` allows only that one origin.
- **Terminal WebSocket** additionally requires session ownership (`cli_sessions.user_id`), checked in the route's `preValidation`, so a refusal is a plain 403/404 before the upgrade.
- Helpers: `requireUser(req)`, `requireOrgAdmin(req)` (403 `forbidden`), `principalAgentId(req)` (the run token's agent; replaces the self-declared `x-atlas-agent-id` of the deleted `services/request-actor.ts`), `actingUserId(req)` (user, or the run's user, else the run's Task owner, else the oldest active org admin; 403 for a `scim` principal, F26).
- `listRoutes(app)` exposes the route table the hook saw; `routes/auth-matrix.test.ts` walks it and asserts 401 for every non-public route, so a new route cannot skip the gate.
- Deleted with this: `plugins/mcp-auth.ts`, `utils/lan-origins.ts`, `ATLAS_MCP_TOKEN`, `ATLAS_MCP_TOKEN_OPEN`, `ATLAS_LAN_ACCESS`, the `Sec-Fetch-Site` branch and the G-023 caveat it carried. LAN access is now just "open `ATLAS_PUBLIC_URL`".

### Authorization — project roles (Atlas Enterprise P2)

After the principal, a global `preHandler` (`registerAuthz`, `services/authz.ts`) applies the route's rule from **`services/authz-routes.ts`** — one table keyed `METHOD /route` covering every registered `/api` route. A route with no rule answers **403** (fail closed); `routes/auth-matrix.test.ts` fails on an unclassified route or a stale rule.

| Rule | Meaning |
|---|---|
| `personal` | any principal; the handler reads/writes only the caller's rows (`actingUserId`) |
| `list` | any principal; the handler filters by `visibleProjectIds(req)` |
| `org_read` | any principal (org library, reference data) |
| `user` | a signed-in person, not a run token |
| `org_admin` | org admins only |
| `runner` / `scim` | that token kind only; each kind is refused on every route not carrying its rule (`runner`: the gateway WebSocket; `scim`: `/api/scim/v2/*`) |
| `handler` | the handler calls `requireProjectRole` itself (target id in a multipart body) |
| `{ project, min }` | a resolver finds the target's project (param, item, comment, link, workflow, workflow run, agent run, body field); the caller needs role `min` there. No role → **404**, too low → **403**, no such target → the handler's own 404. Project-less targets (org workflows, ad-hoc runs) are readable by all, writable by org admins. Optional `check` adds own-Task rules |
| `{ custom }` | terminal sessions (owner only, 404 otherwise), agent memory (org admin or the agent's own run), agent run stop/delete (the role on the project the run is read under, `runProject`: its Task's, else its own; an org-level run by its starter or an org admin) |

- **Effective role** = the `project_access` view (migration 008): the higher of the direct `project_members.role` and the person's `team_members.role` on the project's team (`projects.team_id`). `projectRole`, `visibleProjectIds`, `spendScope`, SSE `loadScope`, notification recipients and Task-owner eligibility all read the view, so a team grant works everywhere a direct one does. Team and project-team changes call `refreshStreamScopes` for the people affected.
- **Roles** (`project_members.role`): `viewer` reads everything in the project; `member` also creates/edits Tasks, comments, replies, queues Tasks, opens terminals; `admin` also changes settings, repos, members, secrets, guardrails, Jira and GitHub Issues sources, workflows and deletes the project. Org admins hold `admin` on every project and are not listed as members. Starting/stopping/resuming a run or an `?override=` status change needs project admin or the Task owner.
- **Run tokens** act as their run's user (org role + memberships), confined to the run's project; a run with no user acts as `member` of its own project only; a deactivated user's run gets 403.
- **List filtering**: routes pass `await visibleProjectIds(req)` (`null` = every project, for org admins) into the service; `scopeProjects` / `scopeProjectsOrNull` / `visibleWhere` / `keepVisible` apply it. Services default to unfiltered so background work (dispatch, engine) is unaffected.
- **Work visibility (ADR 0058): a member sees their own work, admins see everyone's.** On top of project visibility, every list and metric of items and runs is narrowed by `workScope(req)` (`services/authz.ts`; `spendScope` is the same function): your own Tasks (`items.owner_user_id`; a sub-task follows its Task) and runs (`runSpendCols`: `triggered_by_user_id`, else the Task owner; a workflow run: its item's owner, else `started_by_user_id`), plus everything in projects you or anyone below you in the reporting line (`users.manager_id`) hold `admin` on. Org admins and runs nobody started: everything (`null`). A run token reads as its run's user. Lists apply it with `workWhere(scope, ...itemWorkCols(a) | runSpendCols(a) | workflowRunWorkCols(a))`: Tasks, sub-tasks, labels, the issue tree, search (items and transcripts), the Queue and dashboard pipelines, the run lists (`GET /api/run`, agent runs, commit verifications, workflow runs), every count (`/api/counts`, queue-by-agent, `/api/tasks/stats`, the dashboard KPIs, project counts, `/api/projects/task-summary`), project health and the project analytics drill-down (spend was already scoped). Detail routes check it in the route table: an `IProjectRule` with `scope` (the item's or run's owner and project) answers **404** below project admin when `assertInWorkScope` fails — item and sub-task detail and every sub-resource (comments, links, activity, workflow runs, reply), workflow-run and agent-run detail, diffs and transcripts, and writes on them (PATCH, status, assign, comment, queue, start/stop). Fleet performance, Delivery and Workflows analytics stay org-admin only; notifications are already per recipient.
- **Attribution**: an AsyncLocalStorage request context (`currentUserId()`) supplies `items.owner_user_id/reporter_user_id`, `comments.author_user_id`, `issue_events.actor_user_id`, `jira_sources.owner_user_id`; it is cleared when the response is sent, so work that outlives the request is attributed to nobody (the system).
- A project's creator becomes its `admin` member (`projectsService.create`).

## Request flow (typical mutation)

```
User clicks button in web
        â”‚
        â–¼
useMutation in hook (e.g. useTransitionTask)
        â”‚
        â–¼
api.tasks.transition(id, status)         â† packages/web/src/api/api.ts
        â”‚
        â–¼  fetch(PATCH /api/tasks/:id/status)
        â”‚
        â–¼
Fastify route handler                       â† packages/api/src/routes/tasks.ts
        â”‚
        â–¼
Zod schema parse (from @atlas/shared)
        â”‚
        â–¼
Service layer                               â† packages/api/src/services/tasks.ts
        â”‚       isValidTransition(...)      â† @atlas/shared/status-machine
        â–¼
Kysely query (pg)
        â”‚
        â–¼
Response (snake_case JSON, matches @atlas/shared types)
        â”‚
        â–¼
React Query invalidates relevant keys (['tasks'], ['issues'], ...)
        â”‚
        â–¼
UI refetches and re-renders
```

If the same mutation should ALSO notify external notification or fire an SSE event, the service layer triggers it after the DB write.

Before the handler, a global `preHandler` (`services/workflow-lock.ts`) returns 409 for `PATCH …/:id/status` and `…/:id/assign` while a `running` workflow run holds the item — the engine is the only writer of that item's status and assignee until the run parks or stops.

---

## Workflow runs (agent kickoff)

Agents never start themselves and never route items (ADR 0014, `docs/adr/0014-workflows-replace-agent-handoffs.md`). A **workflow** (`workflows` row: graph of Start / Agent / Owner / Sub-tasks / Check (`gate`) / End nodes joined by pass and fail connections) starts a **workflow run**, and `services/workflow-engine.ts` drives it. Since ADR 0015 (`docs/adr/0015-one-task-one-pr.md`) the item is a **Task**: its run does everything, including its sub-tasks, in one worktree on one branch, and delivers once.

```
start (manual POST /api/workflows/:id/runs, dispatch kick or tick, generate-ai-scaffold)
   │  startWorkflowRun: deps gate once · insert workflow_runs (graph_snapshot, one live run per item)
   │  Task → in_progress · ensureWorktree({item:null, branch}) once when use_worktree
   ▼
goTo(node after Start)
   ├─ agent node → spawnNode: items.assignee_agent_id = agent · spawnAgentRun({workflowRun})
   │     CLI runs in the shared worktree, commits, ends with an atlas-outcome block
   │     runner: completeRun / errorRun / setup_failed / stop / sweep / reaper → onStepFinished
   │        done (+ required checklist passed) → pass connection → goTo(next)   (no tick wait)
   │        NB the checklist is the agent's own self-report. Since ADR 0020 the
   │        binding check is the workflow's Script steps (ADR 0028), not this block.
   │        rejected / checklist failed        → fail connection, loop_count+1 (past max_loops → park)
   │        asked_question / no outcome / error → park
   │        error that looks transient, first try at this visit → retry the same node once after 30 s
   │          (retry row carries parent_run_id = crashed step; its error parks "…again after an automatic retry")
   │        cancelled                          → cancel run
   ├─ owner node → park
   ├─ subtasks node → runNextSubtask: oldest open sub-task of the Task matching the node's label
   │     (open = not in_review / done; no label = sub-tasks no labelled node claims)
   │     → child run of node.sub_workflow_id: parent_workflow_run_id set, same branch + worktree,
   │       sub-task → in_progress, its steps run exactly like the above
   │     child End → commit leftovers · sub-task → in_review · no push → runNextSubtask again
   │     child park → Task run parks at this node (Task → waiting_for_info, no second comment)
   │     none left → pass connection
   └─ end node → End gate (Task runs with Sub-tasks nodes): open claimed sub-task → back to its
                  Sub-tasks node (loop_count+1) · open unclaimed sub-task → park
                  finishRun: commit leftovers · (no End gate: verification is the workflow's own
                  Script steps, ADR 0028; a workflow with none pushes unverified work)
                  · push run branch (push_code)
                  or default branch (push_to_default) · PR (raises_pr; body lists the sub-tasks
                  and the run receipt)
                  · cleanup
                  Task → in_review (PR or any sub-task not done) | done · kick dispatch

park   → run waiting_for_owner · item waiting_for_info, no assignee · comment + one notification · worktree kept
resume → Owner comment on the item (comments.ts) or POST /api/workflow-runs/:id/resume
          owner node: follow its pass connection · agent node: re-run it with loop_count = 0
          sub-task reply: resume the child run + flip the Task run back to running
          Task reply at a Sub-tasks node: resume the waiting child run
stop   → POST /api/workflow-runs/:id/stop, or stop / delete of a step run (a child's stop stops its Task run):
          cancel the run + live children · push (no PR) · Task and child's sub-task waiting_for_info
```

**The one-minute tick** (`services/agent-schedule-registry.ts`, started from `main.ts`; with several replicas the first to claim the minute runs it, `runScheduledTick`) only *starts* runs and repairs them: stuck-run watchdog → reminders → GitHub App token refresh → `reconcileWorkflowRuns` (parks a `running` run with no live step for 10 min) → `tickWorkflowDispatch`. Dispatch starts, per active workflow, the first `ready` Tasks queued for it (`dispatchOrder`: priority urgent, high, normal, low, a Task with none ranks normal, then oldest `updated_at`, then id) (`items.workflow_id`, `trigger='item_ready'`) until `max_parallel_runs` top-level runs are `running` — each Task in its own worktree — or a scheduled fire (`trigger='schedule'`, croner on `cron_expr`). Parked runs don't hold a slot. Sub-workflows (`input_kind='sub_task'`) are never dispatched; reconcile skips a Task run whose child is `running`.

**Instant start.** `kickWorkflowDispatch(reason)` runs a dispatch pass right away, fire-and-forget (it never throws into the caller): when a Task is queued (`workflowsService.setItemWorkflow` with a workflow), a queued Task turns `ready` or any Task reaches `done` (`tasksService.transition` — a `done` may be the last `depends_on` blocker), a workflow's `status` / `trigger` / `max_parallel_runs` changes (`workflowsService.update`), and at every End / stop. All passes — the minute tick and every kick — run one after another on one promise chain, and each holds the `atlas:dispatch` advisory lock so passes on different replicas also run one at a time; two passes never race for the same Task; a kick that arrives during a pass queues exactly one more pass after it, and kicks that arrive before that queued pass starts share it. The tick stays as the fallback.

**Crashed-step retry.** A step that ends `error` gets one automatic retry before the run parks, unless `isRetryableStepError` (`services/step-error-retry.ts`) calls it permanent: CLI not installed / spawn ENOENT, not signed in / bad key / expired token, no credit, agent missing or inactive. The engine appends `[atlas] Retrying this step automatically at <time>.` to the crashed step's log, stamps `workflow_runs.updated_at` (so reconcile's 10-minute window starts fresh), sets `agent_runs.retry_at` on the crashed step, and after `STEP_RETRY_BACKOFF_MS` (30 s, an unref'd in-process timer; the minute tick's `reconcileWorkflowRuns` starts any due retry whose timer died, and `retryStep` claims by clearing `retry_at`, so it starts once) respawns the node with `parent_run_id` = the crashed step — only if the run is still `running` at that node with no live step (a stop during the backoff wins). Nothing is posted to the Owner. A step that already has a `parent_run_id` is the retry: its error parks with `The agent step errored again after an automatic retry: …`. A later visit to the node (fail loop, Owner reply) spawns a fresh step and gets its own retry. An API restart during the backoff loses only the timer: the next tick starts the retry.

**Failure paths that bypass `completeRun`** all report the step so the run can't hang: `sweepStuckRuns`, the `setup_failed` branch, `POST /api/run/:id/stop`, `DELETE /api/run/:id`, and the orphan reaper (`services/orphan-runs.ts`: flips dead runs to `error` with the line `[ERROR] API restarted before run completed`, then `onStepFinished`, which retries the step once; it no longer pushes or deletes worktrees). Each run carries the replica that drives it (`agent_runs.replica_id`), and a replica reaps only runs nobody can be driving: `reapRunsOf(replica)` — a dead replica's live runs at any age, from its dead hook (this install's previous process counts: after a graceful stop at once, after a hard kill within ~40 s); `reapOwnZombies(30 min)` every 60 s — this replica's own runs older than 30 min whose CLI is no longer in `runOutputRegistry` (set at spawn, deleted on close and on error); `reapUnownedRuns(60 s)` once at boot — rows with no replica id (from before migration 023), only while this replica is alone. All three claim with `UPDATE … WHERE status IN ('queued','in_progress') RETURNING`, so two survivors reaping the same replica price, index (transcript search, ruling D13) and report each run once. `sweepStuckRuns` indexes the runs it errors too. A replica that wakes after its run was reaped cannot undo it: `completeRun`/`errorRun` (via `settleRun`), the setup-failure paths (local and runner) and the periodic output flushes write only while the row is `queued`, `in_progress` or `cancelled`, and a finalize that touched no row reports nothing (no SSE, comment, notification or step report). As a backstop, `onStepFinished` ignores a report from a step that a later run on the same workflow node (its retry, or a later visit) superseded. A fenced replica SIGTERMs its live CLI children (`killLiveChildren`) before it exits. `reconcileWorkflowRuns` is the backstop for anything else, including an API restart between steps.

**PR description and run receipt.** `deliver()` builds the description and hands it to `openPr` (the repo's `GitProvider` `pr.open` locally — `openPullRequest` for GitHub — and `git.op openPr` on a runner); both rewrite the body when the PR already exists, so it is current after every delivery and a hand edit to it is overwritten. A Task run's description ends with a **Run receipt** (`services/run-receipt.ts`): one table row per agent and model over the Task's and its Sub-tasks' finished agent runs (`finishedRun`, so a failed step counts and a step in flight does not), with run count and cost (`n/a` when no run reported a cost, `Deleted agent` when no name was stamped), a total that is the sum of those rows, and the last verdict per command and repo from `run_gate_results` of this run and its child runs. A project run (no Task) gets none. The receipt is best-effort: a failure logs and leaves it out, never failing delivery.

**Git hosts (ADR 0042).** Every host decision goes through a `GitProvider` record (`services/git-providers/`), chosen by the repo URL's host: `ATLAS_GITHUB_HOST` → GitHub, `ATLAS_GITLAB_HOST` → GitLab (MRs over REST v4 with the repo's credential, or the runner's host-pinned `glab` when it has none), any other https host → generic (`pr: null`: delivery stops at the pushed branch, posts the receipt as a Task comment, writes a `branch` link from the repo's `branch_url_template`, and the owner marks the Task done). A repo's credential must be of its provider, checked at add/edit and again by `credentialsService.getToken(id, gitUrl)` at every use; `GH_TOKEN` comes only from a GitHub credential; a non-GitHub token's extraheader is scoped to `https://<repo host>/`. The PR is opened by the runner's CLI, or on the server when `opensOnServer(pr, repo)` (a host whose `pr.cli` is null, or a provider that opens with the repo's credential); the per-host `http.extraheader` comes from `gitAuthHeader(host, user, token)` in `provider-id.ts`.

**Git ops and locks.** `ensureWorktree` / `pushWorktree` / `syncWorktreeWithBase` / `openPullRequest` / `cleanupWorktreeAfterPush` each take `withProjectGitLock`, which is not re-entrant — the engine never wraps them. The worktree path lives only on `workflow_runs`, never on `items.worktree_path`.

**Concurrency.** `agent_runs_one_live_per_item` (migration 003) allows one `queued` / `in_progress` step per item; `workflow_runs_one_live_per_item` (035) allows one `running` / `waiting_for_owner` workflow run per item and covers the gaps between steps. Parallelism comes from Tasks (`max_parallel_runs`), never from sub-tasks: a Task run has at most one live child, so no two steps ever share a worktree at once. **At most `max_concurrent_tasks` Tasks per repo, default 1 (ADR 0029, ADR 0040):** a Task is not started while one of its repos already has that many other top-level runs (on Tasks naming the repo) `running` or `waiting_for_owner`. At the default 1, two PRs never edit the same checkout. A parked run keeps its slot until it is resolved, and a multi-repo Task needs a free slot in every one of its repos. The rule holds for dispatch (`oldestReadyItem`) and for a manual start or Continue (`startWorkflowRun` refuses with a 409: at limit 1 `<title> is running in the same repo. Wait for it to finish, or stop it.`, above it `<repo> already has <n> Tasks running. Wait for one to finish, or stop one.`). A Task with no `repo_ids` counts against the project's first repo, as `projectReposService.forTask` resolves it; a repo id with no `project_repos` row counts as limit 1. Both paths, the Queue's wait reasons (`dispatchBlockers`) and CI follow-through (`repoAtLimitFor`) share one condition, `fullRepos` (built on `effectiveRepos`). Eval Tasks (`items.is_test`) are exempt both ways, in that same condition: they neither hold a slot nor wait for one, so a workflow eval's samples all run. A manual start racing a dispatch pass can exceed a limit by one (known since Wave 0). **Above limit 1, End merges the default branch first (ADR 0040):** `deliver()` runs `git merge origin/<default>` in each repo before "has changes" and the push; a conflict aborts the merge, pushes nothing for that repo and parks the run at End for the owner, who merges by hand in the kept checkout (the park reason says where: the server path, or the runner's name and path) and resumes (resuming at End never re-provisions, so the rebase in `ensureWorktree` cannot undo that merge). A merge left unfinished (unresolved paths, `MERGE_HEAD`, or conflict markers since `origin/<default>`) parks again before anything is committed.

**Ad-hoc runs.** `POST /api/run` (Run-now dialog) spawns one agent with no item in a temp dir: no worktree, no routing, no push. It exists to try a prompt.

Off-switches: set the workflow `inactive` (dispatch skips it), take the Task off the workflow (`PUT /api/items/:id/workflow {workflow_id:null}`), or stop the run.

---

## Runners (Atlas Enterprise P3)

Execution of a workflow run happens on **`atlas-runner`** (`packages/runner`): on the Task owner's machine with their own git, `gh` and AI-CLI logins, or, when none of theirs is free and an org admin has turned shared runners on for the project, on a **shared runner** (`runners.user_id` NULL, ADR 0035) with that machine's own logins. Interactive work (terminals, Run-now, agent tests, reveal, the folder picker) stays on the caller's own runner. The server keeps the graph, prompt staging, secrets, parsers, notifications and the DB.

```
atlas-runner configure ──POST /api/runners/device-code──▶ code KQ7M-2XPD (Postgres, 10 min)
user opens /runners/connect?code=… ──POST /api/runners/approve──▶ runners row (token sha256)
org admin ticks "Shared runner" ──POST /api/runners/approve {shared, labels}──▶ runners row with user_id NULL
atlas-runner run ──WS /api/runners/connect (Bearer atrn_…)──▶ hello → welcome, heartbeat 15 s

dispatch (ATLAS_EXECUTION=runner, default)
   pickRunner(Task owner, workflow, project) → owner's runners, then shared runners if the project allows ·
              online · not revoked · carries the workflow's labels · running Tasks < max_parallel_jobs · CLIs (+gh/glab logged in per the Task's repos)
   none → Task stays queued, next Task tried · manual start → 409 "No runner online for …",
          or "No runner can take this now: <reason>" when a runner is online but cannot take it
   shared runners serve queued Tasks, Start now of a Task and scheduled project runs only;
   a manual project-level run (no item, incl. the AI-readiness scaffold) needs its starter's own runner
   startWorkflowRun(runnerId) → workflow_runs.runner_id (pinned for life; sub-task runs inherit)
   prepare + first step continue in the background (the start request returns at once)

engine step                       runner job (runner-rpc.callRunner → runner_jobs row)
   prepareWorktree                checkout.prepare (lazy clone into <workspace>/repos/<repo>, worktree,
                                  rebase onto origin/<default>) → runner_checkouts upsert
   agent node (spawnAgentRun)     agent.run (bundle of staged .atlas/ files, setup scripts with
                                  secrets substituted, the values they substituted to mask, run
                                  token) → job.event lines → masked again here with every secret
                                  → agent_output SSE; result → completeRun / errorRun (parsed here)
   Script step                    command.run (masks the setup scripts' values once setup_done)
                                  → output masked here with every secret → GateResult
                                  + .atlas/checks log on the runner
   End / stop delivery            git.op commitPending · hasChanges · push · openPr (gh | glab) · cleanup
```

- **What a runner job carries (ADR 0036).** A job's `redact` holds only the values of the `${variable.KEY}` placeholders that the setup scripts of its checkout (for the runner's OS) substitute (`runner-exec.ts::jobSecretValues`, built on `setupScriptFor().referenced`), and only once a script has been shipped for that checkout: a workflow run's agent steps (a `skipSetup` retry carries the same set), its Script steps after `setup_done`, a project terminal. Every other job carries `[]`. The full org + project set (`secretValues`) never leaves the server: it masks what comes back (streamed lines, the final output, setup-failure output, Script-step output, a terminal's setup-failure message) before it is stored or shown.
- **Run token + local proxy.** The runner hosts `127.0.0.1:<proxy_port>` (`configure` picks the first free port from 4510 that no other runner on the machine saved, so it never collides with the server's own MCP on 4500; `--proxy-port` overrides): `/mcp` (the Atlas MCP, `@atlas/mcp` http handler) and `/api/*`, forwarded to the server. It accepts only the run tokens of jobs currently running on it; the server's `verifyRunToken` also dies with the `agent_runs` row.
- **Lease.** `runner-rpc.ts`: socket closed or no heartbeat for 60 s → offline; its jobs wait 5 min. Reconnect within that → reattach (live jobs continue, buffered results are resent from `~/.atlas-runner/<name>/results/` and acked, unseen jobs re-sent; `job.start` is idempotent). After it → job `lost`, the step errors with `[runner-lost]`, the engine parks `runner_offline`. The lease lives on the API replica that started the run: if that replica dies, a survivor's dead hook errors the run (`reapRunsOf`, `[ERROR] API restarted before run completed`) and the engine retries the step once, from the replica that claims it. Resuming a run whose runner is offline is refused (409) / re-parked with "Waiting for runner <name>"; once the runner reconnects, the engine resumes its `runner_offline`-parked runs by itself (`resumeRunnerParkedRuns`, owner ruling 2026-10-29). A runner the server refuses for good — version, revoked (close 4400), or a revoked/deactivated token refused at the upgrade (HTTP 401, which the runner confirms with one plain `GET /api/runners/connect`) — exits `atlas-runner run` with the reason, also after it was online; any other drop (server down, network) — and `already_connected` (close 4400, reason `already connected`: the name may be held by an API replica that crashed, whose claim goes stale within `deadMs`) — retries with backoff 1 s → 30 s.
- **Presence across replicas.** A runner's socket is held by one replica: the hello's `UPDATE runners … RETURNING id` is the claim, setting `connected_replica = replicaId()` and `connected_instance` (the runner process). It succeeds when the row is unheld, held here, `offline`, held by the same process (it moved, or the old socket is not noticed dead yet), or held by a replica whose heartbeat is older than `deadMs`; otherwise the hello is refused `already_connected` (close 4400), so a second process under one name is refused across replicas too. The welcome, a drop and a hand-back broadcast `runners.changed`. `markOffline` (socket closed, lease lapsed) only touches a row this replica still holds; the runner heartbeat writes `online` + `connected_replica = me` when the row is held here or unheld, so a row another replica's late claim left offline heals within one runner heartbeat. A draining replica refuses `/api/runners/connect` with 503 before the upgrade. A refresh never mirrors a runner this replica holds. Every other replica mirrors online runners held by a live replica into `remote` (`refreshRemoteRunners`, run on `runners.changed`, on every replica heartbeat as self-healing, and on bus reconnect), so `isRunnerOnline` / `onlineRunnerIds` / `runnerInfo` / `takeRunnersOnlinePeak` answer for the whole cluster. A refresh that finds a runner it holds locally now held elsewhere closes the local socket `replaced` without marking it offline; a mirrored runner that leaves starts its jobs' grace here and closes its terminal viewers. A dead replica's runners go `offline` through its dead hook (`releaseRunnersOf`); on shutdown `closeRunnerSockets` marks this replica's runners offline and closes them with 1001, and they reconnect through the balancer. `workflowHooks.online` and the terminal hello hook run only on the replica that took the hello. Hooks are registered by `registerRunnerBus()` from `main.ts` (import cycle, as for SSE).
- **Runner-side process rules.** `command.run` (`packages/runner/src/command.ts`) ends the command's whole process tree (`taskkill /T /F` on Windows, the process group elsewhere — the shell is spawned `detached` off Windows) on `job.cancel`, which the server sends when `callRunner` gives up on a job (`timeoutMs`) or a run is cancelled, and on its own `timeout_ms`. Output past 8 MB per stream keeps its tail (the log's "characters cut" count is against everything printed) and the command still runs to its real exit code. Every AI-CLI spawn — `agent.run`, `terminal`, `prompt.oneshot`, the hello probe — resolves the binary through `probe.ts::cliBinary` (`ATLAS_CLAUDE_BINARY` / `ATLAS_COPILOT_BINARY` / `ATLAS_CODEX_BINARY`, else the name on PATH; ollama → claude). Shell spawns on Windows (for npm `.cmd` shims) go through `probe.ts::shellSpawn`: `cmd.exe /d /v:off /s /c "<one quoted line>"` passed verbatim (`windowsVerbatimArguments`), never shell + an args array (Node DEP0190); the terminal's cmd line uses the same switches. `/v:off` keeps delayed expansion off whatever the registry default, so `quoteForCmd` lets `!` through and refuses only `"`, `%` and CR/LF.
- **P4: the rest of execution on the caller's runner** (`userRunner`: the caller's own runners only, never a shared one; ranked by running Tasks, `LIVE_RUNS`, the same count `max_parallel_jobs` limits (running top-level runs plus running For-each children; a sub-task run shares its Task's slot, and a run sitting on a For-each step holds none), so terminals and Run-now no longer spread by open jobs; none online → 409 "No runner online").
  - *Terminal relay.* `cli_sessions.runner_id` pins a session. The PTY (node-pty + headless xterm mirror, `packages/runner/src/terminal.ts`) runs on the runner. Browser WS → `routes/cli-sessions.ts` stream → `services/terminal-relay.ts` registers a viewer id and sends `pty.attach`; the runner answers that viewer with the ptyInfo text frame + snapshot, then live `pty.data {viewers[], base64}`; keystrokes go up as `pty.input`. `session.status`: `exited` → row paused (+SSE), `idle` (threshold in the start payload) → the waiting-for-input notification, `not_live` → that viewer is closed. Runner drop closes its viewers; hello `live_sessions` pauses active sessions it no longer runs; the boot sweep skips runner rows. *Across replicas:* a viewer lives on the replica holding the browser socket and its id is `<replicaId>.<uuid>`; `pty.attach`/`pty.input`/`pty.detach` reach a runner held elsewhere through the routed `sendToRunner` (`runner.to`). The holder splits each `pty.data` by viewer-id prefix (`runner-rpc.ts` `relayTerminal`, in memory, no DB read per frame): its own viewers go to the relay, each other live replica gets `runner.from` with only its viewers (prefixes of dead replicas are dropped). `session.status`: `not_live` → the replica of `msg.viewer`; `idle` → the holder only (one notification); `exited` → the holder and a `runner.from` broadcast, so every replica closes its viewers (the pause is a conditional update: one `cli_session_status` event). A viewer is authorised once, at attach, on its own replica; a relayed frame only reaches a local viewer of that runner and session. The runner forgets its viewers whenever its connection drops, so a successful hello closes that runner's viewers here (before `welcome`) and broadcasts `runners.changed {reconnected: runnerId}`, on which every replica closes its viewers of it; the mirror also drops them when the runner leaves or its holder changes (backup for a lost broadcast). The terminal WS route answers 503 while draining. Shutdown: `closeAllViewers` (before the runner sockets and the bus close) sends `pty.detach` and closes this replica's browser terminals with a reconnect notice. Ceiling (`ponytail:`): one NOTIFY per frame when browser and runner are on different replicas; the upgrade is proxying the browser WebSocket to the holding replica. Route logic: `services/cli-sessions-remote.ts`; the Stop review's git goes through `worktree-diff.ts::withRemoteGit` → `git.op exec`.
  - *Session token.* `ats_…` (`run-token.ts::mintSessionToken`), a `run` principal with `agent_id ''` for the session's user (confined to its project), live while the row is `active`; the runner proxy admits it while the PTY lives; the PTY gets `ATLAS_API_URL`/`ATLAS_RUN_TOKEN` and a 0600 `--mcp-config` (claude dialect; Copilot reads the same file through `--additional-mcp-config`). Codex gets no config file: `-c mcp_servers.atlas.url=…` and `-c mcp_servers.atlas.bearer_token_env_var=ATLAS_RUN_TOKEN` make it read the token from that env var, plus `-c web_search=disabled`; with no sandbox or approval flags, a Codex terminal prompts for approvals.
  - *Run-now* (`spawnAgentRunOnRunner` with no workflow run), *agent tests* (`repo.op` open/collect/script + `prompt.oneshot` judge on `agent_test_runs.runner_id`), *memory regeneration* (`prompt.oneshot`; after a run: that run's runner, none or a shared one → skipped), *reveal* and the *folder picker* (`local.rpc`), *PR state for a repo with no server credential* (`local.rpc gh.prView` from the `pr-state` scheduler tick on the Task owner's runner, else on the runner that ran the Task's latest top-level run when it is a shared one (never another person's personal runner); neither online → skipped until a later tick; per provider: GitHub `gh pr view`, GitLab (`provider: 'gitlab'`, protocol 4) `glab api --hostname=<host>` for the MR and, on a failed pipeline, its failed jobs, refused unless the MR's host is the one the runner's glab is configured for), *cli availability* (hello capabilities of the caller's and shared runners: `services/runner-local.ts`). A simulated runner answers `prompt.oneshot` with `{simulated:true}` and the server falls back as when AI is off.
- **Local mode.** `ATLAS_EXECUTION=local` (vitest, e2e, single-machine dev) dispatches without runners and executes in-process exactly as before P3; a run with no `runner_id` always does.
- **Jobs across replicas.** A job is a promise on the replica that called `callRunner` (the *caller*, `runner_jobs.replica_id`); the replica holding the runner's socket (the *holder*) is a pipe. Two directed (encrypted) bus messages: `runner.to {runnerId, msg}` — `sendToRunner` uses it for a runner in `remote` (job start, cancel, ack, PTY frames); the holder writes it to the socket if it still holds the runner, else drops it (the sender's next mirror refresh starts the job's grace) — and `runner.from {runnerId, msg}`: a `job.event` / `job.result` for a job not pending on the holder is looked up in `runner_jobs` (only a live route is cached, re-checked against the live replicas at each event, re-read for the result, forgotten at the result or when the runner leaves; a row for another runner counts as unknown); for a `job.event` whose row is `lost`/`failed`/`cancelled` the holder sends `job.cancel` itself; if its caller is another live replica and the row is `queued`/`sent`/`running`/`cancelled`, the frame goes there and the holder does **not** ack; otherwise (unknown, finished, caller dead) a result is acked and an event dropped. The caller feeds `runner.from` through the same `onFrame` as a socket frame: the first event sets the row `running`, a settled result is acked with `sendToRunner(ack)`, a duplicate result finds no pending job and is only acked again. The bus `from` field is never trusted: a frame only ever reaches the socket held here or a job matched by id. Moves: when the mirror sees a runner held by a new replica (including one this replica just lost as `replaced`), `onRunnerMoved` clears its jobs' grace and resends their `job.start` there (idempotent on the runner, which resends the result of a job it finished). After a bus reconnect a replica resends the start of every job whose runner is remote and broadcasts `runner.resync` so the others do too — a result forwarded while a bus link was down comes back from the runner's disk. `cancelAgentRunJob` reads the job row (`sent`/`running`), sends `job.cancel` through `sendToRunner` and sets it `cancelled`, so Stop works on any replica; the caller settles on the runner's answer. `disconnectRunner` (revoke, or a re-registration that re-keys the name) does its local work and broadcasts `runner.revoked`; a receiver re-reads the row and acts only if it is revoked (close the socket if held, fail its own pending jobs at once) or, on the holder, its `token_hash` differs from the one the claim saw (close the socket; jobs elsewhere take the grace path and follow the new process). **Holder dies:** its runners go offline (`releaseRunnersOf`), callers' jobs enter their grace and follow the runner to the replica it reconnects to. **Caller dies:** a survivor's `loseJobsOf` marks its `queued`/`sent`/`running` jobs `lost` (partial index `runner_jobs_live_replica_idx`) and sends `job.cancel` for each (after a mirror refresh; a cancel that still cannot be routed, e.g. on a booting replica's first beat before the bus starts, is sent by the holder at the job's next event), so the dead replica's agent CLI stops before the retried step starts a second one in the worktree; a runner that was unreachable then is told to cancel at its next hello (any `live_jobs` id whose row is `done`/`failed`/`lost`/`cancelled`). A server restart still drops in-flight promises; `reconcileWorkflowRuns` parks their runs.

## Workflow graph layout (Tidy up)

`packages/web/src/pages/workflows/layout.ts`. Pure, ~O(V+E), **no dependency** — dagre is ~25KB gz and elkjs 100KB+ against a total bundle budget with ~20KB of headroom, and neither is needed.

`validateWorkflowGraph` guarantees exactly one outgoing pass edge per node and no pass cycle, which is stronger than a DAG, so the usual Sugiyama pipeline collapses to three passes:

1. **Back edges** — depth-first from Start, **pass edges before fail**, marking any edge to a node on the current stack. A repair loop (gate → fail → fixer → pass → reviewer → pass → gate) is a real cycle, so something has to be named the edge that goes backwards; walking pass first names the *return*, which is how the loop reads.
2. **Rows** — longest forward path from Start, so a node always sits below everything that leads to it. Plus the **detour rule**: for a loop return `u → v`, the node the trunk goes to after `v` must clear `u`. Without it, four gates one row apart each owe their branch two rows, and the four repair loops land on top of each other. The rule applies **only when `col(u) > col(v)`** — a return out of a branch. A retry between two trunk nodes (`release-review --fail--> build` re-runs a third of Delivery) is the main line looping back on itself; reserving rows for it would push the trunk below its own tail and close a cycle the row walk cannot resolve.
3. **Columns** — fewest fail-hops from Start by 0-1 BFS (pass costs 0, fail costs 1). Trunk is column 0; a gate's fixer is column 1; the fixer's reviewer inherits column 1 through its own pass edge, so the pair stacks vertically instead of sitting on one row with a U-turn between them.

Then `x = col * 320`, `y = row * 140` (a card is 216 x 64, leaving a 104px gutter for edge lanes and ~76px of vertical air). Same-cell collisions sort by id and push right. Nodes Start cannot reach each get their own column past the rest rather than stacking at the origin — an invalid graph still has to be visible to be fixed.

On `delivery.json` this turns 23 nodes spread over 3 columns with 6px of clearance into 23 rows x 2 columns: a straight trunk, and each gate's repair loop a clean rectangle in the column beside it.

`tidyGraph` returns a new graph and mutates nothing, which is what lets the builder keep the previous positions for **Undo tidy**. It is never run on load or on save.

---

## SSE flow (real-time updates)

```
Web client                              API server (single process)
    â”‚                                       â”‚
    â”‚ GET /api/events  (long-lived)         â”‚
    â”‚â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â–¶â”‚
    â”‚                                       â”‚   client added to in-memory
    â”‚                                       â”‚   Set<(SSEEvent) => void>
    â”‚                                       â”‚   (routes/events.ts)
    â”‚                                       â”‚
    â”‚                                       â”‚   30s heartbeat â”€â”€â”€â”€â”
    â”‚ data: { "type":"heartbeat" }          â”‚                     â”‚
    â”‚â—€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”‚ â—€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”˜
    â”‚                                       â”‚
    â”‚                                       â”‚   spawn agent-runner
    â”‚                                       â”‚     â”œâ”€â”€ stdout/stderr â†’ SSE
    â”‚                                       â”‚     â”‚   "agent_output"
    â”‚                                       â”‚     â””â”€â”€ on exit â†’ SSE
    â”‚                                       â”‚         "run_completed"
    â”‚ data: { "type":"agent_output", ... } â”‚
    â”‚â—€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”‚
```

**Events emitted today** (full catalogue lives in `api-surface.md`):

- Agent run lifecycle: `agent_status`, `agent_output`, `agent_error`, `run_queued`, `run_completed`, `run_error`
- Workflows (ADR 0014): `workflow_run_updated` (`workflowId`, `workflowRunId`, `workflowRunStatus`, `nodeId`, `issueId?`, `parentWorkflowRunId?` on a sub-task's run) on start, every node move, park, End and stop; the web invalidates `['workflows']`, `['workflow-queue']`, `['dashboard']`, `['workflow-run', id]` (and `['workflow-run', parentWorkflowRunId]`), `['workflow-runs', workflowId]`, `['item-workflow-runs', issueId]`. `run_completed` / `run_error` / `agent_status` also invalidate `['workflow-run']` so a run view's step list refreshes
- Data mutations (push instead of poll): `counts_changed`, `notification_created`, `notification_updated`
- Clone: `clone_status`, `clone_output`, `clone_completed`, `clone_error`
- Reclone: `reclone_status`, `reclone_output`, `reclone_completed`, `reclone_error`
- Delete: `delete_status`, `delete_output`, `delete_error`
- **Theme 08 â€” Memory regeneration**: `memory_regenerated`
- Commit discipline: `commit_verification`
- **Wave 11 — Test setup on my runner** (`services/setup-test.ts`): `dry_run_started` → `dry_run_output` per line → `dry_run_done`, scope `{ userId }` (the caller only), `dryRunId` = the test id, plus `projectId`/`repoId`. The runner streams each line as a `repo.op setupTest` job event (env-file values already masked there); the replica that called `callRunner` re-masks it with the script's substituted values and broadcasts it, so the stream reaches the caller on any replica. `dry_run_done` (`exitCode`, `status` `completed`/`error`, `output` = the last 64 KB of the masked lines) is built from those lines: the runner's result carries no output, and nothing but the `runner_jobs` row is stored.

Open streams are **in memory, per replica**. Restarting (or draining) a replica ends its streams; web clients auto-reconnect, through the balancer, to any replica. **Across replicas:** `broadcastSSE` delivers to local streams and, once the scope is known (a promised scope after it resolves), publishes `{ t: 'sse', event, scope }` on the replica bus; every other replica's `onBus('sse')` (registered at boot by `registerSseBus()`, not at module load: `sse-streams.ts` and `license.ts` sit on an import cycle with `replica-bus.ts`) hands it to `sendScoped`, which filters against its own streams' scopes. `refreshStreamScopes(userId)` reloads locally and publishes `{ t: 'sse.scope', userId }`, so a membership change made on one replica re-scopes the user's streams on all (`refreshTeamStreams` goes through it). Events published while a replica's bus was down are lost, so on bus reconnect it closes every local stream (`closeAllStreams`): browsers reconnect, scopes are re-read, and the web's refetch-on-reconnect recovers what was missed. The bus retries 1 s doubling to 5 s (`/api/ready` reports the bus, so a long backoff would keep every replica out of the balancer after a database blip). A draining replica answers a new `GET /api/events` with 503 (checked after the scope lookup, so a request still loading when `closeAllStreams` ran cannot add a stream that would hold `server.close()`). A 503 closes an `EventSource` for good, so the web's `hooks/sse-hub.ts` reopens a stream the browser closed (`readyState === CLOSED` in `onerror`) itself, after 1 s doubling to 30 s, while anyone still subscribes; the pill stays "reconnecting" meanwhile. **Ceiling:** the bus send chain is an unbounded in-memory queue, one entry per broadcast; a stalled database grows it (`ponytail:` in `replica-bus.ts`).

**Scope (P2).** Every stream remembers its user, org role and project memberships. `broadcastSSE(event, scope)` takes a required scope: `{ projectId }` → members and org admins; `{ userId }` → that user only (notifications, terminal sessions); `'org'` → every signed-in user (org library: agents, marketplace, memory, workflows sidenav); `'admins'` → org admins (agent-test verdicts, events whose item is gone). `{ work: { ownerUserId, projectId } }` → that item's or run's owner, the streams whose `workProjects` (`workProjectIds`, loaded with the scope) hold the project, and org admins (ADR 0058). A scope may be a promise (`itemScope(id)` — a `work` scope: the item's owner, a sub-task's Task owner; `runScope(id)` — a `work` scope: who triggered the run, else its Task's owner, in the project `runProject` reads it under; `cliSessionScope(id)`), sent once it resolves. `workflow_run_updated` for a run with an item goes to `itemScope(item)`. Every live event of an agent run (`run_queued`, `agent_status`, `agent_output`, the setup result) goes to `runStartScope(triggeredBy, itemId, projectId)` — the same `work` audience as `runScope`, usable before the run row exists; `agent-runner.ts` / `agent-runner-remote.ts` compute the promise once per run so its events keep their order; Run-now's `run_queued` (`routes/run.ts`) uses `runScope(runId)` after its INSERT. Only `counts_changed` on create still reaches the whole project. `refreshStreamScopes(userId)` reloads a user's streams after a membership or role change; a deactivated user's streams close.

## Autonomous and project-level runs (Theme 09 / 09b)

Scouts (`kind_slug` ∈ `ai-news | market-research | regulations | jira-to-epic`) and project agents (`agent-ai-readiness`, `agent-knowledge-base`) have no schedule of their own. They run as a step of an `input_kind='none'` workflow:

- **Scheduled** — `trigger='schedule'`; `schedule_preset` + time / weekday materialise to `workflows.cron_expr` (`materializeCron`) and `next_run_at` (croner, `org_settings.scheduling_timezone`). The dispatch tick starts one project-level run when due.
- **Manual** — `POST /api/workflows/:id/runs` with no body.
- **Prompt** — `prompt-builder` renders the constitution, the role with `{{ key }}` substitution against `settings_json` and the outcome contract, then either `# Project Context` (name, description, guardrails, every Task + spec, commit discipline) when the workflow has a project, or a `# Project-level Run` paragraph when it doesn't, then output instructions and self-memory. A **gate step** (ADR 0021, 0024) spawns its **checker agent** like any other step the first time it is entered: the checker reads the repo and emits `applies` + `command` in its `atlas-outcome` block, and Atlas then runs that command per repo, writes the verdict and the command to `run_gate_results`, and takes the pass edge on exit 0 or the fail edge (to a fixer agent, with the command's output posted on the item as its contract) otherwise. A later entry — a fixer looping back — re-runs the memoised command with no second dispatch. `applies: false` records `skipped` and passes; a checker that names no command parks the run, because absence of evidence is never a pass (ADR 0020). Atlas ships no thresholds, no probes and no file-extension heuristics: a project that declares no perf or visual tooling is recorded as `skipped`, not measured against a number Atlas picked. Agent steps read `.atlas/outcome.md`, `.atlas/self-memory.md` and `.atlas/changed-files.md` from the working directory — the last is the branch diff against the merge-base, staged so an agent does not rediscover it by crawling the repo.
- **Created items** — Tasks a scout creates (Jira import, market research) land as `draft` and stay put; nothing routes them (End-node child routing was removed by ADR 0015). The Owner queues them for a Task workflow.
- **Tracker bridges** — the Jira bridge (ADR 0016) and the GitHub Issues bridge (ADR 0039) import Tasks without an agent, from the scheduler's one-minute `trackers` job; the GitHub bridge polls each source's labelled issues every 5 minutes with the repo's own credential, comments milestones back and closes the issue when the Task is done. The GitLab Issues bridge (ADR 0042) is the same bridge on GitLab: both run on `services/issue-bridge.ts`, and a GitLab author is trusted at Reporter or above. The Linear bridge (ADR 0046, `services/linear-sync.ts`) follows the same rules without the engine: one org-wide key (sealed in `org_settings`), sources of a team + labels + repos, rows keyed by Linear's issue UUID, and a move to the team's first `completed` state at Done instead of a close. The Asana bridge (ADR 0053, `services/asana-sync.ts`) is a copy of the Linear bridge: an org token + workspace, sources of an Asana project (+ optional section and tags) + repos, rows keyed by task gid, and `completed: true` at Done. The Azure DevOps Boards bridge (ADR 0054, `services/azdo-sync.ts`) is another copy: one org PAT plus the org URL, sources of an Azure project + area path + work item types + repos (WIQL, then the fields in batches of 200), rows keyed by the work item id, and the source's done state set at Done. All five lock through `trackerLock(key)` in `tracker-common.ts` (`atlas:trackers:{github-issues,gitlab-issues,linear,asana,azdo}`); Jira keeps its own lock.

**Settings flow**: PATCH `/api/agents/:id` carries `settings_json`. The route looks up `kind_slug` (incoming OR current), grabs the schema via `getAgentSettingsSchema(kind_slug)`, and runs `.safeParse()`; failures return 400 with structured `detail`.

### "Generate AI scaffold" (AI Readiness workflow)

```
Owner clicks "Generate AI scaffold" on Project Detail
            │
            ▼
POST /api/projects/:id/generate-ai-scaffold
  - precondition: clone_status='ready' + credential_id set (else 409)
  - find the project's "AI Readiness" workflow, or createFromTemplate('ai-readiness')
    (installs agent-ai-readiness if missing; input none, worktree + push + PR)
  - startWorkflowRun(workflow.id, null) → 202 { run_id, workflow_id }
            │
            ▼
workflow-engine: branch atlas/wf/<runId8>, ensureWorktree once, spawn the single agent node
            │
            ▼
agent run (project-level: item_id null, project_id set, cwd = run worktree)
  - reads project + Tasks via Atlas MCP, detects the stack
  - writes the missing scaffold files, bootstraps spec-kit, commits
  - ends with an atlas-outcome block (no push, no gh)
            │
            ▼
End: push branch · open PR · cleanup worktree · one notification
     (event_key 'agent.run_finished_no_item', per-event toggle + quiet hours)
```

The agent does NOT run typecheck/test/build — the PR review IS the validation. It never overwrites files on `origin/main` and creates no Atlas items. Push and PR use the project's stored credential through the engine's per-call git config.

### Freshness model: push primary, focus-refetch fallback, short cache

There is **no periodic polling** in the web today. Liveness comes from three channels:

1. **SSE invalidation** while the tab is foreground â€” service-layer mutations call `broadcastSSE()` after every DB write, the web's `useSSE` handler maps each event to a TanStack Query `invalidateQueries(...)` call, the affected hook refetches.
2. **`refetchOnWindowFocus`** + **`refetchOnReconnect`** â€” TanStack Query defaults catch any drift after a tab has been backgrounded long enough that SSE may have raced an auto-reconnect.
3. **Bounded staleness via `staleTime: 30 s` + `gcTime: 5 min`** (`packages/web/src/App.tsx` QueryClient defaults). A navigation within 30 s paints from cache and skips the network entirely; SSE still drops cached entries the moment data actually changes server-side, so the 30 s window only ever holds data that was correct the last time the server said so. This replaced the previous "every read is treated as stale" model, which was re-firing the same query on every page mount and pushing cold reload past 1.5 s.

A few hooks override the global defaults with `staleTime: Infinity` + `refetchOnMount: false` because their data only changes through local mutations (which write through `setQueryData` / `invalidateQueries` immediately) or SSE: `useSettings`, `useSidenavCounts`, `useAgents`, `useProjects`. `useAiEnabled` is a passthrough that calls `useSettings` so it never double-fetches the same `['settings']` key.

If you add a new mutation in the API, you MUST `broadcastSSE()` after the DB write (typically `counts_changed`, or a more specific event if one fits). Otherwise the UI will not update until the user switches tabs. See `AGENTS.md` self-update rules.

### Page-chunk prefetch on hover

`packages/web/src/utils/prefetchRoute.ts` exposes `prefetchRoute(key)` which dynamically imports the page's lazy chunk. `Sidenav`, `BottomNav`, and `MoreSheet` call it from `onPointerEnter` on each nav item, so by the time the user actually clicks, the chunk is already resolved. Each chunk is primed at most once per session. Combined with Vite's `optimizeDeps.include` (which pre-bundles MUI, react-router, react-query and the React runtime), this turns subsequent navigations into pure render exercises rather than module-fetch waterfalls.

---

## Atlas Assistant (ADR 0050)

The one AI call that does not go through a CLI. `services/assistant/`:
- `settings.ts`: the org key (sealed in `org_settings`) and the LangChain model (`ChatAnthropic` / `ChatOpenAI`).
- `agent.ts`: `startTurn` / `runTurn`. It claims the `busy_until` lease, replays the last 40 `chat_messages` into `createReactAgent`, and streams `chat_delta` SSE to `{ userId }`. It stores each assistant and tool message as it lands (`chat_message`) and sends the reply to Telegram for a Telegram thread.
- `tools.ts`: the MCP ITEMS/PROJECTS/REMINDERS/NOTIFICATIONS registrations plus the workflow and `run_script` tools. Each calls the REST API over loopback (`127.0.0.1:apiPort()`) with an `atc_` chat token, so it acts as the person with their roles.
- `conversations.ts`: CRUD, and `decide` for approvals.
- `telegram-inbound.ts`: started from `main.ts`. A loop where one replica per 22 s window (`claimTick`) long-polls `getUpdates` for every user whose notification channel is Telegram. It acts only on their configured chat ID.
- ADR 0052:
  - `deliver.ts`: `assistantDeliver` runs a scheduled request (an `assistant` reminder, the digest in `digest.ts`) and delivers the reply to Telegram, Slack or a new web chat plus a notification.
  - `memory.ts`: the person's notes (`remember` / `forget` tools in `tools.ts`, shown in the system prompt).
  - `attachments.ts`: chat files on disk, turned into LangChain content blocks.
  - `usage.ts`: tokens and cost per person per day.
  - `teams.ts` / `teams-send.ts` / `teams-auth.ts` (ADR 0055): Teams via an Azure Bot. `POST /api/teams/messages` verifies the Bot Framework JWT with node:crypto, then handles personal-chat messages and Adaptive Card approvals; replies go through the Bot Connector.
  - `slack.ts` / `slack-send.ts`: Socket Mode on the org Slack app, started from `main.ts`. Every replica connects, since Slack gives each envelope to one connection. Members are matched by email.

## Subprocess lifecycle

All long-running work runs in spawned subprocesses, never inline in the request handler. Inline execution would block the Fastify worker and lose the granular stdout/stderr the SSE stream relies on for progress feedback.

| Runner | Spawns | Inputs | Outputs |
|---|---|---|---|
| `agent-runner.ts` | `claude`, `copilot` or `codex` CLI (`cli = ollama` spawns `claude` with the Ollama env overlay) | prompt built from agent `prompt_md` + issue context; `.atlas/*` staged in the workflow worktree or a temp dir | stdout â†’ `agent_output` SSE; on exit, cost + outcome persisted and the step reported to `workflow-engine.onStepFinished` |
| `clone-runner.ts` | `git clone` | repo URL, credential (decrypted in-memory), target path | output â†’ `clone_output` SSE; on success, project `clone_status` â†’ cloned |
| `reclone-runner.ts` | `git stash` + `fetch --prune` + `pull --ff-only` | repo_id | sequence of SSE events |
| `delete-runner.ts` | `rm -rf` (workspace folder) | project_id | SSE events |

### Terminal PTY streaming (WebSocket, not SSE)

Terminal sessions are the one subprocess surface that does NOT stream over SSE. `services/cli-session-host.ts` keeps each `claude`/`copilot` CLI alive in a ConPTY and pipes bytes over WS `/api/cli/sessions/:id/stream` (binary frames both ways). Every PTY byte is also parsed into a per-session `@xterm/headless` mirror (`services/terminal-screen-state.ts`); live broadcast happens in the mirror's write callback, and a browser attach replays `serialize()` of the mirror as its first frame. That ordering (feed callbacks FIFO with the attach flush marker) guarantees an attaching browser sees every byte exactly once — inside the snapshot or live, never both — and the snapshot is always a well-formed VT stream with no embedded DSR queries, laid out at the pinned `TERMINAL_COLS × TERMINAL_ROWS` grid (120×30, `@atlas/shared`) that PTY, mirror, and every browser pane share for the whole session lifetime (no resize path exists; panes scale their font to fit). The browser side (`TerminalXterm.tsx`) is a dumb pipe: raw frame bytes go straight into xterm.js's stateful parser, with no client-side decoding or buffering. SSE still carries the session's metadata events (`cli_session_status`, cost rollups) — bytes and metadata ride separate channels. A runner-pinned session's PTY is on the runner and its bytes come through `services/terminal-relay.ts`; with several API replicas they cross the replica bus when the browser and the runner are on different replicas (see "Runners" → *Terminal relay*).

---

## Auth gate (Atlas Enterprise P0)

`packages/web/src/components/AuthGate.tsx` wraps the app shell: `GET /api/setup/status` says `needs_setup` → `/setup`; `GET /api/auth/me` answers 401 → `/login`; otherwise the shell renders. `/setup` and `/login` render outside the shell. Any other API call that answers 401 sends the browser to `/login` (`api/api.ts`). This replaces the single-Owner onboarding gate (`settings.onboarding_complete` is gone).

---

## Navigation loading curtain

Inside the AppShell, the scrollable content `Box` (`packages/web/src/App.tsx`) renders two siblings working together:

1. `<Suspense key={location.pathname} fallback={<BrandedFallback />}><Outlet /></Suspense>` â€” the React Router outlet, with the Suspense boundary **keyed by `pathname`**. Keying forces a fresh Suspense boundary on every path change, so React shows the fallback for the full duration of the lazy-chunk load instead of keeping the previous page visible (React 18's default "stay on the old state on update suspension" behavior).
2. `<NavigationCurtain />` (`packages/web/src/components/shell/NavigationCurtain.tsx`) â€” a URL-driven overlay that paints `<BrandedFallback />` for 350 ms on every **`pathname`** change. Query-param changes (`?tab=`, `?status=`, etc.) deliberately do not trigger it.

Both are keyed by `pathname` only, with deliberate division of labour:

- **Path change** (sidenav â†’ Agents, row click â†’ detail page, programmatic `navigate()`): keyed Suspense remounts the boundary and paints `BrandedFallback` for the full chunk-load duration; the curtain overlays a 350 ms flash on top for snappy click feedback. Both fire.
- **Same-path tab / filter change** (`?tab=`, `?status=`, search filters): neither mechanism fires. The page stays mounted, scroll position and form state are preserved, and tab content swaps via local `useState` (see in-page tab strategy below) rather than going through React Router on the click path.

Together they guarantee a visible loader the moment the user navigates to a new page, while keeping tab switches and filter changes feeling instant and stateful.

The curtain is an overlay (`position: absolute`, not a route remount). The keyed Suspense, by contrast, *does* unmount the previous page on path change â€” that's correct, because the previous page is no longer relevant.

Modal-gated `<Suspense fallback={null}>` boundaries inside pages (e.g. `ProjectDetail` delete / env-secrets modals, `Issues` new-issue modal, `Credentials` edit modal) are intentionally untouched â€” they open via component-local `useState`, not navigation, and a full-screen logo behind a dialog backdrop would be wrong.

---

## In-page tab strategy: lifted data + Container + Content split

Pages with tab strips (`ProjectDetail`, `AgentDetail`, `Notifications`) split every tab into a lightweight **Container** and a heavy **Content** component, gated by `useDeferredMount`. **The parent page owns all data fetching for every tab** â€” Containers and Content components never call `useQuery` themselves; they receive data as props.

### How a tab click flows

1. Tab state is driven by `useTabParam` (`packages/web/src/hooks/useTabParam.ts`), a thin `useState` wrapper. The initial value is read once from `window.location.search` (deep links to `?tab=â€¦` still work). Clicking a tab is a single `useState` update â€” no `useSearchParams`, no `useLocation`, no router subscription anywhere on the click path. (`AppShell`, `Sidenav`, `Topbar` all consume router state; routing the click through the URL was re-rendering the whole shell.)
2. The parent unmounts the previous tab's Container and mounts the next tab's Container. **No new `fetch` request fires** â€” the data is already in the parent's TanStack Query observers.
3. The Container synchronously returns a per-tab `<TabNameSkeleton />`. React commits, the browser paints the skeleton.
4. After `useDeferredMount` fires (`setTimeout(0)` from a `useEffect`), the Container re-renders. For tabs the parent had to fetch (`OverviewTab`, `TasksTab`, `MemoryTab`, both Notifications tabs), the Container also waits for `data !== undefined` from props. The first time the page is mounted the wait is for the parent's initial fetches; subsequent tab swaps see data immediately.
5. The Container renders `<TabNameContent data={â€¦} {...rest} />` â€” pure render, no fetch, no chunk download.

### Data fetched in each parent

- `AgentDetail`: `useAgent(id)`, `useAgents()`, `useAgentRuns(id)`, `useAgentMemory(id)`. The last one is lifted from the old `MemoryTab`.
- `ProjectDetail`: `useProject(id)`, `useAgents()`, `useSettings()`, `useProjectCounts(id)`, `useIssues({ projectId: id })`. The Tasks tab's rows (`tasks` + a client-side `sub_task_count`) and the rail's active agents are derived from the one issue-tree fetch.
- `Notifications`: `useSettings()`, `useNotifications({ external_status: 'sent', limit: 1 })` (top stamp), `useNotifications({ limit: 200 })` (single dataset both tabs filter client-side), `useAgents()`. The `{ limit: 200 }` set and `useAgents` are lifted from the two tabs.

### Page-level Refresh button

`packages/web/src/components/RefreshButton.tsx` is a small icon-button component that takes `{ onRefresh, isFetching, tooltipLabel }`. Each tabbed page renders one in its header and wires `onRefresh` to `queryClient.invalidateQueries` for the relevant prefixes, plus `useIsFetching` (predicate or queryKey) for the spinner state. Because the parent owns the queries, this single button refetches everything every tab consumes.

### Why this layout

- React 18 does not yield between a synchronous state update and the commit. Without `useDeferredMount`, the heavy Content render happens on the click frame and blocks paint. With it, the skeleton paints first; the heavy mount happens on a later macrotask, off the clickâ†’paint loop.
- Lifting fetches removes per-tab fetch latency and per-tab chunk-download latency (the prior `lazyNamed` split has been dropped on `GuardrailsTabContent`, `MemoryTabContent`, `PromptTabContent`; they are now eager-imported). After the first paint, tab swap is purely a render exercise.
- The parent chrome (`ProjectHeader`, `ProjectRightRail`, `AgentHero`, `AgentSidebar`) is wrapped in `React.memo` and receives `useCallback`-stabilised handler props from the parent. A tab click no longer re-walks 800+ LOC of header/sidebar JSX.
- Conditional rendering of the active tab body (`{currentTab === 'tasks' && <TasksTab … />}`) is intentional: a previous "mount-all + CSS hide" attempt made hidden tabs re-render on every parent update, which turned heavy panels into perceptible lag.
- `AgentDetail.setTab` is **not** wrapped in `useTransition` â€” wrapping would tell React to keep the old tab body visible until the new one is ready, which produces a different "click does nothing for a second" feel.

### Trade-offs accepted

- A page reload returns to the tab's default value (the URL no longer reflects the current tab while the user is on the page).
- Browser back does not restore tab state.
- Initial page load is heavier: every lifted query fires in parallel on parent mount instead of one-per-tab on click.
- Initial bundle for `AgentDetail` and `ProjectDetail` is larger now that the four previously-lazy Content components ship eagerly.
- In-page links that previously navigated to `?tab=â€¦` (e.g. the "Guard-rails active" badge in `ProjectHeader`) now call the same `setTab` callback the tab strip uses; they are buttons, not `RouterLink`s.

### File layout

For every tab `TabName.tsx`, there is a sibling `TabNameContent.tsx`. The Container holds the per-tab skeleton, the `useDeferredMount` gate, and the prop-passthrough to Content. The Content holds all the heavy JSX. Local component state (e.g. `GuardrailsTabContent`'s `draft`, `MemoryTabContent`'s editor state) lives inside Content; the Container only re-evaluates the skeleton gate on tab activation.

---

## Bundle size baseline

Captured 2026-05-27 at commit `dd90e93` (B02 verification pass) against the
`packages/web/vite.config.ts` settings (`manualChunks` for mui / query / router,
`sourcemap: false`, `optimizeDeps` pre-bundle list). Pages are code-split via
`lazyNamed`; modals are individually chunked.

| Chunk | Raw (KiB) | Gzip (KiB) |
|---|---:|---:|
| `mui` (vendor) | 401.50 | 122.89 |
| `index` (app shell + theme + components used app-wide) | 359.13 | 104.25 |
| `router` (vendor) | 41.81 | 14.92 |
| `query` (vendor) | 39.23 | 11.60 |
| `AgentDetail` (largest page) | 79.12 | 21.18 |
| `ProjectDetail` | 34.56 | 9.52 |
| `Search` | 31.42 | 8.70 |
| `Settings` | 29.15 | 8.96 |
| `NewProjectModal` (largest modal) | 27.74 | 8.07 |
| `IssueDetailShell` | 23.10 | 7.06 |
| `Queue` | 21.25 | 6.09 |
| `Notifications` | 20.99 | 5.91 |
| `Dashboard` | 17.90 | 5.47 |
| `Agents` | 17.62 | 6.10 |
| `Projects` | 17.37 | 6.05 |

Initial cached core (mui + index + router + query) â‰ˆ **254 KiB gzip** (was 243
KiB at 2026-05-23 `8dfcd40` â€” `+4.5%` from MUI minor uptake + app-shell growth
across A04 / A05 / Theme 09b shipments). All chunks remain well under any
single-chunk budget (largest is `mui` at 122.89 KiB gzip). Refresh this table
when `manualChunks` strategy changes. Treat a >10% growth on any cached-core
chunk as a regression worth tracing â€” those bytes hit every cold load. Lazy
pages may move more freely; the only notable lazy-page mover this pass was
`AgentDetail` (17.19 â†’ 21.18 KiB gzip, `+23%`) which absorbed the A04
reset-rounds banner and A05 Freedom-run pill on the Runs tab.

---

## Storage layout

- **Database**: Postgres 16 (`DATABASE_URL`). One install = one org = one database (no `org_id`). Schema: the single `001_baseline` migration (see `api-surface.md`).
- **Repos**: a runner-pinned run's clones and worktrees live in that runner's workspace folder (`runner_checkouts`); server-side clones (project repo setup, terminals, agent tests — P4 scope — and `ATLAS_EXECUTION=local` runs) go under `ATLAS_WORKSPACE_PATH` (default `~/.atlas/workspace`).
- **Secrets at rest** (OIDC client secret, VAPID private key, users' notification tokens, git credentials, env secrets): AES-256-GCM under **`ATLAS_MASTER_KEY`**, a deployment secret (env var / k8s secret, base64 of 32 bytes) — `services/crypto.ts`. The API refuses to boot without a valid key (`assertMasterKey` in `main.ts`). The next boot step, `assertTrialConfig` (`config.ts`), refuses `ATLAS_TRIAL=true` unless agents are simulated, `ATLAS_EXECUTION=local` and `ATLAS_PUBLIC_URL` is on localhost or 127.0.0.1, so trial mode cannot be switched on for a real install. `deriveSubkey(label)` (HKDF-SHA256) gives purpose-bound keys from it: `run-token` (agent run tokens), `oidc-flow` (the signed PKCE/state cookie), `saml-flow` (the SAML request-ID cookie). The old machine-id-derived `workspace.key` is gone, so a server image moves between hosts without orphaning its data.
- **`.env`**: read at boot only; nothing in the UI writes it (the Environment tab and `services/env-file.ts` were removed, deployment env lives in the container). An operator flips the live log level with `POST /api/settings/log-level`.

---

## Key non-obvious invariants

- The status machine is the **only** authority on valid transitions. UI hides invalid actions; API rejects invalid PATCHes. Both call `isValidTransition()` / `getValidNextStatuses()` from `@atlas/shared`.
- Workflows escalate **only** to the Owner (park â†’ `waiting_for_info`); agents never route items. The engine is the only writer of an item's status + assignee while its workflow run is `running` (`workflow-lock.ts` 409s the PATCH routes, UI and MCP alike).
- `ATLAS_AI_ENABLED=false` (`.env.example` ships `true`) puts `agent-runner.ts` into a simulated mode that emits canned output ending in an `atlas-outcome: done` block, so workflows still advance â€” used for development without burning CLI credits.
- Clones run with credentials injected via `http.extraheader` (Basic auth), NOT via URL-embedded credentials, because Windows Git Credential Manager will leak URL-embedded tokens.
