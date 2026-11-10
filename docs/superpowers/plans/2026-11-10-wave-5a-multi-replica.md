# Wave 5a — More Than One API Replica Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Two or more Atlas API replicas run behind a load balancer on one Postgres, and killing one loses no Task: its agent steps are retried or parked by the existing engine paths, runners reconnect to a live replica, browsers reconnect SSE.

**Architecture:** Postgres is the only shared thing. Each replica registers a row and heartbeats it; a replica whose heartbeat stops is cleaned up by a survivor. Replicas talk through one `LISTEN/NOTIFY` bus (one dedicated connection each): SSE events are broadcast with their audience, and runner frames are sent to the replica that holds the runner's socket. Work that must happen once (minute tick, dispatch pass, server-side git) is guarded by a compare-and-set row or a Postgres advisory lock.

**Tech Stack:** TypeScript strict, Fastify + Kysely + `pg` + Knex migrations (`@atlas/api`), Postgres 16 (`LISTEN/NOTIFY`, advisory locks), Vitest, Docker Compose + Caddy 2 (deployment example only).

**Spec:** `docs/superpowers/specs/2026-11-10-enterprise-ready-campaign.md` (Wave 5, item 1). Items 2–4 of Wave 5 are planned elsewhere.

## Global Constraints

- Branch: `feat/wave-5a-multi-replica`, cut after Waves 0–4 have merged. One commit per task.
- Every line number below was read on 2026-11-11 **before** Waves 1–4 landed. Find the symbol by name; do not trust the number.
- No new infrastructure: no Redis, no message broker, no new npm dependency. `pg`, `kysely` and `knex` are already installed.
- A single replica must behave as it does today after every task. Tasks 1–10 never refuse a second replica; Task 11 is the one that documents and ships it.
- `packages/shared` is protected. This plan changes nothing in it (see next section). `RUNNER_PROTOCOL_VERSION` stays as it is.
- No `any` or `!` without a WHY comment; named exports only; no comments that say what code does. A deliberate ceiling gets a `ponytail:` comment naming the ceiling and the upgrade path.
- `.agents/` docs change in the same commit as the behaviour they describe. Delete every "in-memory, one API replica (default 6)" comment in a file when the task makes it untrue.
- Tests: only the changed files' tests plus the one e2e named in the task. API tests need their own DB: `DATABASE_URL` and `TEST_DATABASE_URL=…/atlas_wave5a_test`. Add every new table to `TRUNCATE_TABLES` in `packages/api/tests/_pg-db.ts`.
- Helper names inside the test blocks (`insertRun`, `openStream`, `setRunner`, `until`, …) describe the fixture: use the test file's existing helper where one exists, otherwise write it in that file. Event types and field names in SSE assertions must be real `SSEEvent` members; where a block shows `item_updated`, use the type the file's existing tests already broadcast.
- e2e runs one at a time on this machine. Never kill processes by port or name; ports 4100/4101 belong to the user's own dev servers.
- Never stage `e2e-logs/`, `test-results/`, `.atlas/` or screenshots.
- End every commit message with `Co-Authored-By: Claude <noreply@anthropic.com>`.

## Shared changes (approving this plan approves these)

None. No type, schema or constant in `packages/shared` changes, and the runner protocol is untouched: an existing `atlas-runner` works against two replicas as it is (it already reconnects with backoff, keeps results on disk until acked, and treats `job.start` and `job.cancel` as idempotent — `packages/runner/src/client.ts:120-221`).

## Decisions made here (change any)

1. **Active-active, as the campaign says.** Rejected: active-passive (a standby that takes a lease and becomes ready when the leader dies). It would be Tasks 1, 4 and 11 only, and gives the same "kill one, lose no Task". I kept active-active because the approved campaign names SSE fan-out and runner forwarding. **If the goal is availability and not throughput, say so and this plan shrinks by two thirds.**
2. **Replicas talk through Postgres `LISTEN/NOTIFY`, not to each other.** Rejected: replica-to-replica HTTP/WebSocket forwarding (each replica needs an address the others can reach, plus an internal auth secret and a relay endpoint) and sticky load-balancer routing (the balancer cannot know which runner a browser request will need).
3. **The bus carries the full message, split into chunks under the 8000-byte NOTIFY limit.** Rejected: a small envelope plus a refetch — `agent_output` lines and job payloads are routinely larger than 8000 bytes and have no row to refetch from.
4. **Replica-to-replica messages (job payloads, PTY keystrokes) are encrypted with `ATLAS_MASTER_KEY`; SSE broadcasts are not.** Rejected: plain text for all — a job payload carries secret values and a run token, and a NOTIFY payload can end up in a Postgres statement log.
5. **Minute tick: one compare-and-set row per tick name on the database clock.** Rejected: `pg_try_advisory_lock` alone — a replica whose clock is a second behind would take the free lock and run the same minute again.
6. **Dispatch pass and server-side git: a session advisory lock held on one reserved pool connection.** Rejected: a leader lease — more state for the same exclusion.
7. **A replica is a random id per process, a heartbeat every 10 s, dead after 30 s. A replica that finds its own row gone exits.** Rejected: a stable id from the hostname — two replicas on one host would collide.
8. **A dead replica's agent steps are errored and take the engine's existing one automatic retry; its runner jobs are cancelled.** Rejected: another replica adopting the still-running job — the step's state (prompt, output so far, parsers) lives in the dead process.
9. **Terminal bytes cross the bus when the browser and the runner are on different replicas.** Rejected: proxying the browser WebSocket to the holding replica (needs decision 2's addressability). Ceiling: every keystroke echo is one NOTIFY; marked `ponytail:`.
10. **Device codes move to a table. The login throttle, the dispatch-failure dedupe, perf stats and the model-name cache stay per replica.** Rejected: tables for those too — worst case is N×10 login attempts per 15 minutes and one duplicate "could not start" notification per replica per hour.
11. **`ATLAS_EXECUTION=local` is single-replica only and refuses to start beside another replica.** Rejected: making the in-process executor, PTY host and child-process registries cluster-aware — local mode is for tests and single-machine dev.
12. **Replicas share the server workspace volume (`ATLAS_WORKSPACE_PATH`).** Rejected: one volume per replica — a clone made by one replica would be missing on the other.
13. **The setup token is derived from `ATLAS_MASTER_KEY` and `install_id`, so every replica prints the same one and a restart no longer changes it.** Rejected: a hash column — two replicas booting together would each mint a token and only the last would work.
14. **A run page opened on a replica that is not running that step shows output up to 10 s old, then live lines by SSE.** Rejected: moving `runOutputRegistry` to Postgres — a write per output line.
15. **The example balancer is Caddy 2, health-checked on a new `GET /api/ready`.** Rejected: nginx — open-source nginx has no active health checks.
16. **One migration in Task 1 holds every table and column of this plan.** Rejected: a migration per task — five renumberings against Waves 1–4 for no gain.

## What is in memory today, and its answer

| State (file) | Answer | Task |
|---|---|---|
| SSE `streams` Set (`services/sse-streams.ts:25`), `broadcastSSE` (`routes/events.ts:11`) | Stay local; every broadcast is also published on the bus with its scope | 3 |
| `refreshStreamScopes` (`sse-streams.ts:52`) | Local refresh plus a bus message | 3 |
| Licence cache (`services/license.ts:86`) | Reloaded on a bus message | 3 |
| Minute tick (`agent-schedule-registry.ts:174-176`) | `claimTick('minute')` | 4 |
| `dispatchChain` / `queuedKick` (`workflow-engine.ts:1880-1907`) | Stay (order inside one replica) plus an advisory lock across replicas | 4 |
| `projectQueues` (`project-git-lock.ts:15`) | Stay plus an advisory lock in runner mode | 4 |
| Orphan reaper and boot reap (`main.ts:104-160, 240`), `runOutputRegistry` as liveness | `agent_runs.replica_id`; each replica reaps only its own; a dead replica's are reaped by whoever claims it | 5 |
| Runner `connections` (`runner-rpc.ts:78`), heartbeat sweeper (`:190`) | Stay on the replica holding the socket; `runners.connected_replica`; other replicas keep a mirror read from the DB | 6 |
| Runner `pending` jobs and their timers (`runner-rpc.ts:79, 160, 405`) | Stay on the replica that called; frames routed over the bus by `runner_jobs.replica_id` | 7 |
| Terminal `viewers` (`terminal-relay.ts:24`) | Stay on the replica holding the browser socket; viewer ids carry the replica id | 8 |
| Device-code maps (`runners.ts:26-27`) | Table `runner_device_codes` | 9 |
| Setup token hash (`services/setup.ts:23`) | Derived, no state | 1 |
| Migrations, seed and catalog syncs at boot (`main.ts:164-205`, `Dockerfile` CMD) | One boot lock; a second replica waits | 1 |
| Step-retry timer (`workflow-engine.ts:910`) | Unchanged: lost with its replica, reconcile parks the run after 10 minutes (its own `ponytail:` comment already says so) | — |
| `lastDispatchFailure` (`workflow-engine.ts:1838`), login `failures` (`auth.ts:22`), `perf-stats.ts:36`, `cli-model-naming.ts:98`, `external-links.ts:185`, `agent-tests-evaluate-run.ts:495` | Per replica (decision 10) | 11 (docs) |
| `agent-runner.ts:96-115` child registries, `cli-session-host.ts:180` PTYs | Local mode only (decision 11) | 11 |
| MCP listener on 4500 (`plugins/mcp-host.ts`) | Loopback inside each container; no conflict. Two replicas on one host set `ATLAS_MCP_PORT` | 10 (test env) |
| Sessions (`services/sessions.ts`), OIDC flow state (signed cookie, `oidc.ts:13`) | Already in Postgres / the cookie. Nothing to do | — |

## Not in this plan

- Parking a run at once when a dead replica was running one of its Script or git steps. Such a run has no live agent step, so `reconcileWorkflowRuns` parks it `lost_step` within 10 minutes, as after a restart today.
- Agent-test runs, memory regeneration and one-shot prompts in flight on a dead replica: the browser request fails, as after a restart today.
- Autoscaling, sharding, multi-region, PgBouncer transaction pooling (documented as unsupported in Task 11: `LISTEN` and session advisory locks need a real session).

## Review Focus

1. A replica frozen for more than 30 s (long GC, Postgres outage) is declared dead while its process lives: on its next heartbeat it must exit, not keep driving runs that were already retried elsewhere (Task 1, test d).
2. One SSE event or job payload larger than 8000 bytes, with multi-byte characters, and a burst of 50 messages: all arrive whole and in order (Task 2, test c).
3. A runner whose socket moved to another replica before the old replica noticed: accepted, not refused "already connected"; a second process under the same name is still refused across replicas (Task 6, tests b and c).
4. The bus connection drops while a runner sends a job result: the result is not lost — the caller resends `job.start` and the runner resends the result from disk (Task 7, test f).
5. Two replicas boot at the same moment on an empty database: migrations and seed run once, both become ready, and the one setup token works on either (Task 1, tests f and g; Task 11 drill).

---

### Task 1: Replica identity, boot lock, readiness, graceful shutdown

**Files:**
- Create: `packages/api/src/db/migrations/<next>_multi_replica.ts` (`<next>` = highest existing number + 1), `packages/api/src/services/replica.ts`, `packages/api/src/db/boot-lock.ts`
- Modify: `packages/api/src/db/types.ts`, `packages/api/src/main.ts`, `packages/api/src/db/run-migrations.ts`, `packages/api/src/server.ts` (beside `/api/health`, ~line 373), `packages/api/src/services/principal.ts` (`PUBLIC_ROUTES`), `packages/api/src/services/authz-routes.ts`, `packages/api/src/services/setup.ts`, `packages/api/tests/_pg-db.ts`
- Test: `packages/api/src/services/replica.test.ts`, `packages/api/src/db/boot-lock.test.ts`, `packages/api/src/services/setup.test.ts` (find the existing setup test file; `routes/setup.test.ts` if there is no service test), `packages/api/src/routes/ready.test.ts`
- Docs: `.agents/data-model.md` (new tables and columns), `.agents/api-surface.md` (`GET /api/ready`), `.agents/architecture.md` (Deployment section: replica registry, boot lock, shutdown), `.agents/pages/37-setup.md` (the token is stable)

**Migration (all of this plan's schema):**

```sql
CREATE TABLE api_replicas (
    id text PRIMARY KEY, hostname text NOT NULL, execution text NOT NULL,
    started_at timestamptz NOT NULL DEFAULT now(), heartbeat_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE cluster_ticks (name text PRIMARY KEY, last_run_at timestamptz NOT NULL);
CREATE TABLE runner_device_codes (
    device_code_hash text PRIMARY KEY, user_code text NOT NULL UNIQUE,
    pending_enc text NOT NULL, expires_at timestamptz NOT NULL);
ALTER TABLE runners ADD COLUMN connected_replica text, ADD COLUMN connected_instance text;
ALTER TABLE runner_jobs ADD COLUMN replica_id text;
ALTER TABLE agent_runs ADD COLUMN replica_id text;
```

No foreign key to `api_replicas`: a dead replica's row is deleted while its id is still needed on the rows it owned. `down` drops all of it.

**Interfaces (produces):**
- `replica.ts`:
  - `replicaTimings = { beatMs: 10_000, deadMs: 30_000 }` (mutable for tests, like `runnerTimings`)
  - `replicaId(): string` — `randomUUID()` without dashes, fixed for the process
  - `startReplica(opts?: { onFenced?: () => void }): Promise<void>` — inserts the row, runs `beatOnce()`, starts the timer (`unref`)
  - `beatOnce(): Promise<void>` — in order: update own `heartbeat_at = now()` (0 rows → `onFenced`, default logs and `process.exit(1)`); `refreshLive()`; for each row with `heartbeat_at < now() - deadMs`: run every `replicaHooks.dead` with its id, then delete the row; run every `replicaHooks.beat`
  - `refreshLive(): Promise<void>`, `liveReplicaIds(): readonly string[]` (self included; ids with a heartbeat inside `deadMs`)
  - `stopReplica(): Promise<void>` — clears the timer and sets own `heartbeat_at = 'epoch'` so a survivor (or this install's next boot) claims it at once
  - `replicaHooks: { dead: Array<(deadId: string) => Promise<void>>; beat: Array<() => Promise<void>> }`
  - `replicaState(): 'starting' | 'ready' | 'draining'`, `setReplicaState(s): void`
- `boot-lock.ts`: `withBootLock<T>(knex: Knex, fn: () => Promise<T>): Promise<T>` — `knex.transaction`, `select pg_advisory_xact_lock(hashtext('atlas:boot'))`, then `fn()`; the lock goes with the transaction or the connection.
- `GET /api/ready` (public): 200 `{ status: 'ready', replica }` when `replicaState() === 'ready'` and `select 1` succeeds; otherwise 503 `{ status: 'starting' | 'draining', replica }`.
- `setup.ts`: the token becomes `createHmac('sha256', deriveSubkey('setup-token')).update(installId).digest('base64url').slice(0, 32)`; `ensureSetupToken` keeps its signature and log line; the module-level `tokenHash` goes.

Every dead-replica hook must be safe to run twice at once: two survivors can see the same stale row. Each hook claims its rows with a conditional `UPDATE … RETURNING` and acts only on what it got back.

- [ ] **Step 1: Write the failing tests.**

```ts
// replica.test.ts — replicaTimings shrunk in beforeEach; api_replicas truncated
it('a) registers itself and lists itself as live', async () => {
    await startReplica({ onFenced });
    expect(liveReplicaIds()).toEqual([replicaId()]);
});
it('b) claims a replica whose heartbeat stopped: hooks run with its id, then its row goes', async () => {
    await insertReplica('dead1', { heartbeatAgoMs: replicaTimings.deadMs + 1_000 });
    const seen: string[] = []; replicaHooks.dead.push(async (id) => { seen.push(id); });
    await beatOnce();
    expect(seen).toEqual(['dead1']);
    expect(await replicaRow('dead1')).toBeUndefined();
});
it('c) leaves a replica that is still beating and lists it', async () => {
    await insertReplica('peer1', { heartbeatAgoMs: 5_000 });
    await beatOnce();
    expect(liveReplicaIds()).toContain('peer1');
});
it('d) a replica whose own row is gone fences itself', async () => {
    await testDb().deleteFrom('api_replicas').where('id', '=', replicaId()).execute();
    await beatOnce();
    expect(onFenced).toHaveBeenCalledTimes(1);
});
it('e) stopReplica leaves a row any survivor claims on its next beat', async () => {
    await stopReplica();
    const row = await replicaRow(replicaId());
    expect(new Date(row.heartbeat_at).getTime()).toBe(0);
});
// boot-lock.test.ts
it('f) two boots run one after the other', async () => {
    const order: string[] = [];
    const slow = withBootLock(knexA, async () => { order.push('a+'); await sleep(200); order.push('a-'); });
    await sleep(50);
    await withBootLock(knexB, async () => { order.push('b'); });
    await slow;
    expect(order).toEqual(['a+', 'a-', 'b']);
});
// setup test
it('g) the setup token is the same on every call and completes setup', async () => {
    const t1 = await ensureSetupToken(log); const t2 = await ensureSetupToken(log);
    expect(t1).toBe(t2);
    await expect(completeSetup({ ...validInput, token: t1 }, meta)).resolves.toBeDefined();
});
// ready.test.ts
it('h) is 503 while starting, 200 when ready, 503 while draining, and needs no session', async () => {
    expect((await app.inject({ method: 'GET', url: '/api/ready' })).statusCode).toBe(503);
    setReplicaState('ready');
    const ok = await app.inject({ method: 'GET', url: '/api/ready' });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toEqual({ status: 'ready', replica: replicaId() });
    setReplicaState('draining');
    expect((await app.inject({ method: 'GET', url: '/api/ready' })).statusCode).toBe(503);
});
```

- [ ] **Step 2:** Run: `pnpm -F @atlas/api exec vitest run src/services/replica.test.ts src/db/boot-lock.test.ts src/routes/ready.test.ts`. Expected: FAIL (modules missing).
- [ ] **Step 3:** Write the migration, the `types.ts` tables/columns, and the three modules to the interfaces above.
- [ ] **Step 4: Wire `main.ts`.**
  - Wrap `migration`, `seed`, `tool catalog sync`, `agent defaults sync` and `license` boot steps in one `withBootLock`. In `run-migrations.ts`, wrap the `latest` action the same way (the Docker CMD runs it before `main.ts`).
  - After the `license` step and before `buildApp()`: `await bootStep('replica', () => startReplica())`. If `liveReplicaIds().length > 1`, log once: `[replica] another API replica is alive. Running more than one replica is not supported yet.` (Task 11 removes this line.)
  - After `server.listen` succeeds: `setReplicaState('ready')`.
  - In `shutdown`, first: `setReplicaState('draining')`; after stopping the poller and reaper: `await stopReplica()`; then the existing `stopMcpHost` and `server.close()`.
- [ ] **Step 5:** Run the Step 2 command plus the setup test file. Expected: PASS. Then `pnpm -F @atlas/api typecheck`.
- [ ] **Step 6:** Update the four docs.
- [ ] **Step 7:** Commit: `feat(api): replica registry, boot lock and readiness endpoint`.

---

### Task 2: The replica bus

**Files:**
- Create: `packages/api/src/services/replica-bus.ts`, `packages/api/tests/_peer.ts`
- Modify: `packages/api/src/main.ts`, `packages/api/src/server.ts` (`/api/ready` also needs the bus)
- Test: `packages/api/src/services/replica-bus.test.ts`
- Docs: `.agents/architecture.md` (new "Replica bus" subsection under Deployment: channels, frame format, encryption rule, what happens on reconnect)

**Interfaces:**
- Consumes: `replicaId`, `liveReplicaIds`, `refreshLive` (Task 1); `encrypt`, `decrypt` (`services/crypto.ts`); `loadConfig().databaseUrl`.
- Produces:
  - `type BusMessage = { t: string } & Record<string, unknown>`
  - `startBus(): Promise<void>`, `stopBus(): Promise<void>`, `busConnected(): boolean`
  - `busBroadcast(msg: BusMessage): void` — to every other replica; a no-op when `liveReplicaIds().length <= 1` or the bus is not started
  - `busSendTo(replica: string, msg: BusMessage): void` — to one replica, encrypted
  - `onBus(t: string, handler: (msg: BusMessage, from: string) => void): void` — one handler per `t`; registering needs no connection
  - `busHooks: { reconnected: Array<() => void> }`
  - `encodeFrames(sender: string, seq: number, body: string): string[]` and `createAssembler(): (frame: string) => { from: string; body: string } | null` (exported for `_peer.ts`)
  - `BUS_ALL = 'atlas_bus'`, `busChannel(replica: string): string` = `` `atlas_bus_${replica}` ``

**Fixed design:**
- One dedicated `pg.Client` per replica (not from the pool), `application_name: 'atlas-bus'`. It `LISTEN`s on `BUS_ALL` and its own channel, and it is also the only connection that sends. Sends go through one promise chain on that one connection: that is what keeps a replica's messages (output lines, PTY bytes) in order. Do not publish through the Kysely pool.
- Body: a broadcast is `base64(utf8(JSON))`; a directed message is `encrypt(JSON)`. Both are ASCII.
- Frame: `` `${sender}:${seq.toString(36)}:${i}:${n}:${chunk}` ``, chunk at most 7000 characters. All frames of one message are sent back to back.
- Receiving: ignore frames whose sender is this replica; the assembler returns the body when frame `n-1` of a message arrives and forgets a half-built message when the same sender starts a new `seq`.
- A handler that throws is logged and does not stop the listener.
- Connection lost: `busConnected()` is false, sends are dropped (local delivery never depended on them), reconnect with 1 s, 2 s, … 30 s backoff; on reconnect re-`LISTEN`, then run `busHooks.reconnected`.
- `main.ts`: `startBus()` right after `startReplica()`, then `busBroadcast({ t: 'replica.joined' })`; register `onBus('replica.joined', () => void refreshLive())`; `stopBus()` in shutdown after `stopReplica()`. `/api/ready` also requires `busConnected()`.

`tests/_peer.ts` — a second replica as a test double:
`createPeer(): Promise<{ id: string; received: BusMessage[]; raw: string[]; broadcast(msg: BusMessage): Promise<void>; sendTo(replica: string, msg: BusMessage): Promise<void>; close(): Promise<void> }>`. It inserts a fresh `api_replicas` row, calls `refreshLive()`, listens on `BUS_ALL` and its own channel with a raw `pg.Client`, decodes with `createAssembler` (decrypting what arrives on its own channel) into `received`, and keeps the undecoded NOTIFY payloads in `raw`.

- [ ] **Step 1: Write the failing tests.**

```ts
it('a) a broadcast reaches another replica', async () => {
    busBroadcast({ t: 'x', n: 1 });
    await until(() => peer.received.length === 1);
    expect(peer.received[0]).toEqual({ t: 'x', n: 1 });
});
it('b) a message from another replica reaches the handler with its sender', async () => {
    const got: Array<[BusMessage, string]> = []; onBus('y', (m, from) => got.push([m, from]));
    await peer.broadcast({ t: 'y', n: 2 });
    await until(() => got.length === 1);
    expect(got[0]).toEqual([{ t: 'y', n: 2 }, peer.id]);
});
it('c) large multi-byte messages arrive whole and a burst keeps its order', async () => {
    const big = '語'.repeat(20_000);
    for (let i = 0; i < 50; i++) busBroadcast({ t: 'x', i, big: i === 25 ? big : '' });
    await until(() => peer.received.length === 50);
    expect(peer.received.map((m) => m['i'])).toEqual([...Array(50).keys()]);
    expect(peer.received[25]?.['big']).toBe(big);
    expect(Math.max(...peer.raw.map((p) => Buffer.byteLength(p)))).toBeLessThan(8000);
});
it('d) a directed message goes to that replica only, and never in clear', async () => {
    const other = await createPeer();
    busSendTo(peer.id, { t: 'x', secret: 'hunter2' });
    await until(() => peer.received.length === 1);
    expect(peer.received[0]).toEqual({ t: 'x', secret: 'hunter2' });
    expect(other.received).toEqual([]);
    expect(peer.raw.join('')).not.toContain('hunter2');
});
it('e) a replica alone publishes nothing', async () => {
    await peer.close(); await removeReplicaRow(peer.id); await refreshLive();
    const listener = await rawListen(BUS_ALL);
    busBroadcast({ t: 'x' });
    await sleep(200);
    expect(listener.payloads).toEqual([]);
});
it('f) reconnects after its connection is killed and runs the reconnected hooks', async () => {
    const hook = vi.fn(); busHooks.reconnected.push(hook);
    await testDb().executeQuery(sql`select pg_terminate_backend(pid) from pg_stat_activity where application_name = 'atlas-bus'`.compile(testDb()));
    await until(() => !busConnected());
    await until(() => busConnected(), 10_000);
    expect(hook).toHaveBeenCalledTimes(1);
    busBroadcast({ t: 'x', after: true });
    await until(() => peer.received.some((m) => m['after'] === true));
});
it('g) a throwing handler does not stop later messages', async () => {
    onBus('bad', () => { throw new Error('boom'); });
    const got: BusMessage[] = []; onBus('good', (m) => got.push(m));
    await peer.broadcast({ t: 'bad' }); await peer.broadcast({ t: 'good' });
    await until(() => got.length === 1);
});
```

- [ ] **Step 2:** Run: `pnpm -F @atlas/api exec vitest run src/services/replica-bus.test.ts`. Expected: FAIL (module missing).
- [ ] **Step 3:** Implement `replica-bus.ts` and `_peer.ts` to the fixed design; wire `main.ts` and `/api/ready`.
- [ ] **Step 4:** Run the same command, then `src/routes/ready.test.ts`: test h now starts the bus in `beforeAll`, and gains `it('is 503 when the bus is not connected')` (`stopBus()`, expect 503). Expected: PASS.
- [ ] **Step 5:** Update `.agents/architecture.md`.
- [ ] **Step 6:** Commit: `feat(api): Postgres LISTEN/NOTIFY bus between replicas`.

---

### Task 3: SSE, stream scopes and the licence cache across replicas

**Files:**
- Modify: `packages/api/src/routes/events.ts:11-18`, `packages/api/src/services/sse-streams.ts:33-63`, `packages/api/src/services/license.ts` (around `loadLicense`, line 105) and each caller of `loadLicense()` that follows a licence change (grep `loadLicense(`; boot's `initLicense` stays local), `packages/api/src/main.ts` (shutdown)
- Test: `packages/api/src/routes/events.test.ts`, `packages/api/src/services/license.test.ts`
- Docs: `.agents/architecture.md` ("SSE flow" section, the "in-memory only" paragraph near line 378; Licensing paragraph near line 138), `.agents/api-surface.md` (the SSE section's delivery note)

**Interfaces:**
- Consumes: `busBroadcast`, `onBus` (Task 2).
- Produces:
  - `broadcastSSE` keeps its signature. Once the scope is known it calls `sendScoped(stamped, s)` and `busBroadcast({ t: 'sse', event: stamped, scope: s })`.
  - `sse-streams.ts` registers `onBus('sse', …)` → `sendScoped(event, scope)` and `onBus('sse.scope', …)` → the local refresh.
  - `refreshStreamScopes(userId)` keeps its signature: local refresh, then `busBroadcast({ t: 'sse.scope', userId })`. `refreshTeamStreams` already goes through it.
  - `closeAllStreams(): void` — calls `close()` on every local stream; `main.ts` shutdown calls it before `server.close()` so browsers reconnect to another replica at once.
  - `license.ts`: `reloadLicenseEverywhere(): Promise<void>` = `loadLicense()` then `busBroadcast({ t: 'license' })`; `onBus('license', () => void loadLicense())`. Callers that reload after a change call the new function.

- [ ] **Step 1: Write the failing tests** (`events.test.ts`, with `createPeer()` and the file's existing stream helper):

```ts
it('a) an event published on another replica reaches a local stream in its scope only', async () => {
    const member = await openStream(memberUser); const outsider = await openStream(otherUser);
    await peer.broadcast({ t: 'sse', event: { type: 'item_updated', issueId: 'T-1', timestamp: now }, scope: { projectId: project.id } });
    await until(() => member.received.length === 1);
    expect(JSON.parse(member.received[0]).type).toBe('item_updated');
    expect(outsider.received).toEqual([]);
});
it('b) a local broadcast is published with its scope for the other replicas', async () => {
    broadcastSSE({ type: 'item_updated', issueId: 'T-1' }, { projectId: project.id });
    await until(() => peer.received.length === 1);
    expect(peer.received[0]).toMatchObject({ t: 'sse', scope: { projectId: project.id }, event: { type: 'item_updated', issueId: 'T-1' } });
});
it('c) a scope still being looked up is published once it resolves', async () => {
    broadcastSSE({ type: 'item_updated', issueId: item.id }, itemScope(item.id));
    await until(() => peer.received.length === 1);
    expect(peer.received[0]?.['scope']).toEqual({ projectId: project.id });
});
it('d) a membership change made on another replica re-scopes local streams', async () => {
    const s = await openStream(otherUser);
    await addProjectMemberRow(project.id, otherUser.id);
    await peer.broadcast({ t: 'sse.scope', userId: otherUser.id });
    await until(async () => { broadcastSSE({ type: 'item_updated', issueId: 'T-1' }, { projectId: project.id }); return s.received.length > 0; });
});
it('e) closeAllStreams ends every local stream', async () => {
    const s = await openStream(memberUser);
    closeAllStreams();
    await until(() => s.ended);
});
// license.test.ts
it('f) a licence installed on another replica is picked up', async () => {
    await writeLicenseRow(validToken);          // as the other replica would
    await peer.broadcast({ t: 'license' });
    await until(async () => (await getLicenseStatus(true)).state === 'valid');
});
```

- [ ] **Step 2:** Run: `pnpm -F @atlas/api exec vitest run src/routes/events.test.ts src/services/license.test.ts`. Expected: a–f FAIL.
- [ ] **Step 3:** Implement to the interfaces above.
- [ ] **Step 4:** Run the same command. Expected: PASS, including every older test in both files.
- [ ] **Step 5:** Update the two docs.
- [ ] **Step 6:** Commit: `feat(api): SSE fan-out and licence reload across replicas`.

---

### Task 4: Work that must run once: tick, dispatch pass, server-side git

**Files:**
- Create: `packages/api/src/services/cluster-lock.ts`
- Modify: `packages/api/src/services/agent-schedule-registry.ts:160-179` (the poller's `runTick`), `packages/api/src/services/workflow-engine.ts:1885-1889` (`enqueueDispatch`), `packages/api/src/services/project-git-lock.ts`
- Test: `packages/api/src/services/cluster-lock.test.ts`, `packages/api/src/services/agent-schedule-registry-tick.test.ts`, `packages/api/src/services/workflow-engine.integration.test.ts`, `packages/api/src/services/project-git-lock.test.ts`
- Docs: `.agents/architecture.md` (the tick paragraph in "Workflow runs", and the one-replica bullet at line 26)

**Interfaces (produces):**
- `claimTick(name: string, minGapMs: number): Promise<boolean>`:

```sql
INSERT INTO cluster_ticks (name, last_run_at) VALUES ($1, now())
ON CONFLICT (name) DO UPDATE SET last_run_at = now()
WHERE cluster_ticks.last_run_at <= now() - make_interval(secs => $2 / 1000.0)
RETURNING name
```

- `withAdvisoryLock<T>(key: string, fn: () => Promise<T>): Promise<T>` — `db.connection().execute(conn => …)`: `select pg_advisory_lock(hashtext(key))` on `conn`, run `fn()` (its queries use the pool as usual), `pg_advisory_unlock` in `finally`. A session lock is only safe on that one reserved connection; never take it through `db` directly.
- `runScheduledTick(): Promise<boolean>` in `agent-schedule-registry.ts` — `claimTick('minute', 50_000)`; false → return false; true → `tickAgentScheduler()` and return true. The poller calls it. `tickAgentScheduler()` itself stays unguarded (tests and the first-boot path call it directly).
- `enqueueDispatch` runs `() => withAdvisoryLock('atlas:dispatch', pass)` on the existing chain. The chain and `queuedKick` stay: at most two passes per replica ever wait on the lock.
- `withProjectGitLock`: inside the in-process queue, when `executionMode() === 'runner'`, wrap `fn` in `withAdvisoryLock(`atlas:git:${projectId}`, fn)`. Local mode keeps the in-process queue alone (single replica by decision 11; many parallel local git operations must not each hold a pool connection). Add `// ponytail: one pool connection per project being locked (pool max 10); move to a dedicated client if server-side git ever runs wide.`

Waves 1 and 4 added jobs to the tick (budget alerts) and rules to the dispatch pass (budget gate, per-repo limit). They run inside `tickAgentScheduler` and `dispatchPass`, so they are covered; **check first**: if any wave added its own `setInterval` or a second caller of `dispatchPass` outside `enqueueDispatch`, stop and report.

- [ ] **Step 1: Write the failing tests.**

```ts
// cluster-lock.test.ts
it('a) the first claim wins and a second inside the gap loses', async () => {
    expect(await claimTick('t', 50_000)).toBe(true);
    expect(await claimTick('t', 50_000)).toBe(false);
});
it('b) of five claims at once exactly one wins', async () => {
    const won = await Promise.all([1, 2, 3, 4, 5].map(() => claimTick('t', 50_000)));
    expect(won.filter(Boolean)).toHaveLength(1);
});
it('c) a claim wins again after the gap', async () => {
    await claimTick('t', 50_000);
    await testDb().updateTable('cluster_ticks').set({ last_run_at: new Date(Date.now() - 51_000).toISOString() }).where('name', '=', 't').execute();
    expect(await claimTick('t', 50_000)).toBe(true);
});
it('d) withAdvisoryLock waits for a holder in another session', async () => {
    const other = await rawClient(); await other.query(`select pg_advisory_lock(hashtext('k'))`);
    let ran = false; const p = withAdvisoryLock('k', async () => { ran = true; });
    await sleep(200); expect(ran).toBe(false);
    await other.query(`select pg_advisory_unlock(hashtext('k'))`); await p;
    expect(ran).toBe(true);
});
it('e) the lock is released when fn throws', async () => {
    await expect(withAdvisoryLock('k', async () => { throw new Error('x'); })).rejects.toThrow('x');
    await expect(withAdvisoryLock('k', async () => 1)).resolves.toBe(1);
});
// agent-schedule-registry-tick.test.ts
it('f) a minute another replica already ticked is skipped', async () => {
    await testDb().insertInto('cluster_ticks').values({ name: 'minute', last_run_at: new Date().toISOString() }).execute();
    const fire = vi.spyOn(remindersService, 'fireDueReminders');
    expect(await runScheduledTick()).toBe(false);
    expect(fire).not.toHaveBeenCalled();
});
it('g) two replicas ticking the same minute run the jobs once', async () => {
    const fire = vi.spyOn(remindersService, 'fireDueReminders').mockResolvedValue(0);
    const ran = await Promise.all([runScheduledTick(), runScheduledTick()]);
    expect(ran.filter(Boolean)).toHaveLength(1);
    expect(fire).toHaveBeenCalledTimes(1);
});
// workflow-engine.integration.test.ts
it('h) a dispatch pass waits for another replica’s pass', async () => {
    const other = await rawClient(); await other.query(`select pg_advisory_lock(hashtext('atlas:dispatch'))`);
    let done = false; const p = tickWorkflowDispatch().then(() => { done = true; });
    await sleep(200); expect(done).toBe(false);
    await other.query(`select pg_advisory_unlock(hashtext('atlas:dispatch'))`); await p;
});
// project-git-lock.test.ts
it('i) in runner mode a git lock waits for another replica; in local mode it does not', async () => {
    const other = await rawClient(); await other.query(`select pg_advisory_lock(hashtext('atlas:git:p1'))`);
    process.env['ATLAS_EXECUTION'] = 'local';
    await expect(withProjectGitLock('p1', async () => 'ran')).resolves.toBe('ran');
    process.env['ATLAS_EXECUTION'] = 'runner';
    let ran = false; const p = withProjectGitLock('p1', async () => { ran = true; });
    await sleep(200); expect(ran).toBe(false);
    await other.query(`select pg_advisory_unlock(hashtext('atlas:git:p1'))`); await p;
});
```

- [ ] **Step 2:** Run: `pnpm -F @atlas/api exec vitest run src/services/cluster-lock.test.ts src/services/agent-schedule-registry-tick.test.ts src/services/project-git-lock.test.ts` and `pnpm -F @atlas/api exec vitest run src/services/workflow-engine.integration.test.ts -t "waits for another replica"`. Expected: FAIL.
- [ ] **Step 3:** Implement `cluster-lock.ts` and the three call-site changes. Replace the header comment of `project-git-lock.ts` ("in-process only … escalate to a DB advisory lock") with what is now true.
- [ ] **Step 4:** Run the Step 2 commands, then the whole of `workflow-engine.integration.test.ts`. Expected: PASS, no older test edited.
- [ ] **Step 5:** Update `.agents/architecture.md`.
- [ ] **Step 6:** Commit: `feat(api): tick, dispatch and server-side git run once across replicas`.

---

### Task 5: Agent runs know their replica; the reaper stops killing a neighbour's runs

Today the boot reap (`main.ts:104-160`, called at `:171`) errors every `queued`/`in_progress` run older than 60 s that is not in **this process's** `runOutputRegistry`, and the periodic reap does the same with a floor of `min(30 min, time since boot)`. A second replica booting would error every run the first is driving.

**Files:**
- Create: `packages/api/src/services/orphan-runs.ts` (the body of `failOrphanedRuns` moves here, on Kysely `db`, out of `main.ts`)
- Modify: `packages/api/src/main.ts` (delete `failOrphanedRuns`; boot step and timer call the new functions), the three `agent_runs` insert sites — `packages/api/src/routes/run.ts:79`, `packages/api/src/services/agent-runner-remote.ts:145`, `packages/api/src/services/agent-runner.ts:1870` — and the two "promote to `in_progress`" updates (`agent-runner-remote.ts:172`, `agent-runner.ts:1919`)
- Test: `packages/api/src/services/orphan-runs.test.ts`
- Docs: `.agents/architecture.md` ("Subprocess lifecycle" / orphan reaper paragraph; "Runners" lease bullet), `.agents/data-model.md` (`agent_runs.replica_id`: who writes it, who reads it)

**Interfaces:**
- Consumes: `replicaId`, `liveReplicaIds`, `replicaHooks` (Task 1); `onStepFinished`; `runOutputRegistry`.
- Produces (`orphan-runs.ts`):
  - `reapRunsOf(replica: string): Promise<number>` — every `queued`/`in_progress` run with that `replica_id`, any age. Pushed onto `replicaHooks.dead` at module load.
  - `reapOwnZombies(cutoffMs: number): Promise<number>` — `replica_id = replicaId()`, started before the cutoff, not in `runOutputRegistry`. The periodic timer calls it with the existing 30-minute constant; the `Math.min(…, sinceBoot)` shortcut goes (a previous process's runs are now a dead replica's runs).
  - `reapUnownedRuns(cutoffMs: number): Promise<number>` — `replica_id IS NULL`, and only when `liveReplicaIds().length === 1`. The boot step calls it with `60_000`: it covers rows written before this migration and keeps a single replica's boot behaviour.
- All three share one private function that takes the candidate ids and does what `failOrphanedRuns` does today, with two fixes: the claim is `UPDATE … WHERE status IN ('queued','in_progress') RETURNING id`, and pricing and `onStepFinished` run only for the returned ids. The appended line stays exactly `\n[ERROR] API restarted before run completed` (the retry classifier and the Owner-facing text depend on it).
- Every insert of a `queued`/`in_progress` `agent_runs` row sets `replica_id: replicaId()`; the two promote updates set it too (a run adopted through `existingRunId` may have been inserted by another replica's request).

- [ ] **Step 1: Check first.** Read `PERMANENT_PATTERNS` in `services/step-error-retry.ts`. If `[ERROR] API restarted before run completed` matches one, a dead replica's step would park instead of retrying: stop and report. Then grep `insertInto('agent_runs')` and `knex('agent_runs')` outside tests, seeds and scripts: if Waves 1–4 added a fourth site that inserts a `queued` or `in_progress` row, add it to this task.
- [ ] **Step 2: Write the failing tests.**

```ts
it('a) reaps a dead replica’s runs and reports each step once, even when two survivors do it together', async () => {
    const r1 = await insertRun({ status: 'in_progress', replica_id: 'dead1', started_at: secondsAgo(5) });
    const step = vi.spyOn(engine, 'onStepFinished').mockResolvedValue();
    const counts = await Promise.all([reapRunsOf('dead1'), reapRunsOf('dead1')]);
    expect(counts[0] + counts[1]).toBe(1);
    expect((await runRow(r1)).status).toBe('error');
    expect((await runRow(r1)).output_text).toContain('[ERROR] API restarted before run completed');
    expect(step).toHaveBeenCalledTimes(1);
});
it('b) never touches a run a live neighbour is driving', async () => {
    const peer = await createPeer();
    const r = await insertRun({ status: 'in_progress', replica_id: peer.id, started_at: minutesAgo(45) });
    await reapOwnZombies(30 * 60_000); await reapUnownedRuns(60_000);
    expect((await runRow(r)).status).toBe('in_progress');
});
it('c) reaps its own zombie but not a run still in its registry', async () => {
    const zombie = await insertRun({ status: 'in_progress', replica_id: replicaId(), started_at: minutesAgo(45) });
    const live = await insertRun({ status: 'in_progress', replica_id: replicaId(), started_at: minutesAgo(45) });
    runOutputRegistry.set(live, '');
    expect(await reapOwnZombies(30 * 60_000)).toBe(1);
    expect((await runRow(zombie)).status).toBe('error');
    expect((await runRow(live)).status).toBe('in_progress');
});
it('d) reaps unowned runs only when alone', async () => {
    const r = await insertRun({ status: 'in_progress', replica_id: null, started_at: minutesAgo(5) });
    const peer = await createPeer();
    expect(await reapUnownedRuns(60_000)).toBe(0);
    await peer.close(); await removeReplicaRow(peer.id); await refreshLive();
    expect(await reapUnownedRuns(60_000)).toBe(1);
    expect((await runRow(r)).status).toBe('error');
});
it('e) a workflow step lost with its replica gets the automatic retry', async () => {
    // fixtures of the "crashed step gets one more try" test in workflow-engine.integration.test.ts
    const { stepRunId } = await startRunWithLiveStep({ replica_id: 'dead1' });
    await reapRunsOf('dead1');
    expect((await runRow(stepRunId)).output_text).toContain('[atlas] Retrying this step automatically at');
    expect((await workflowRunOf(stepRunId)).status).toBe('running');
});
it('f) a run started here carries this replica’s id', async () => {
    const id = await startAdHocRun();          // POST /api/run, local mode
    expect((await runRow(id)).replica_id).toBe(replicaId());
});
```

- [ ] **Step 3:** Run: `pnpm -F @atlas/api exec vitest run src/services/orphan-runs.test.ts`. Expected: FAIL (module missing).
- [ ] **Step 4:** Implement; rewire `main.ts` (boot step `reapUnownedRuns(60_000)`, timer `reapOwnZombies(ORPHAN_REAPER_PERIODIC_CUTOFF_MS)`), keeping the long comment's history but correcting what it says about the registry and the boot pass.
- [ ] **Step 5:** Run the same command plus `src/services/agent-runner-remote.test.ts` and `src/routes/run.test.ts`. Expected: PASS.
- [ ] **Step 6:** Update the two docs.
- [ ] **Step 7:** Commit: `fix(api): the orphan reaper only reaps runs whose replica is gone`.

---

### Task 6: Runner presence across replicas

After this task every replica knows which runners are online anywhere, and a runner is held by exactly one replica. Jobs still reach only a runner on the calling replica; Task 7 routes them.

**Files:**
- Modify: `packages/api/src/services/runner-rpc.ts` (`onHello` ~208-275, `dropConnection`/`markOffline` ~165-176, the three online accessors ~103-125, `takeRunnersOnlinePeak`, `resetRunnerGateway`), `packages/api/src/main.ts` (shutdown)
- Test: `packages/api/src/services/runner-rpc.test.ts`
- Docs: `.agents/architecture.md` ("Runners": lease bullet and the single-replica bullet at line 323), `.agents/api-surface.md:750` (the `runner-rpc.ts` row), `.agents/data-model.md` (`runners.connected_replica`, `connected_instance`)

**Interfaces:**
- Consumes: `replicaId`, `replicaHooks` (Task 1); `busBroadcast`, `onBus`, `busHooks` (Task 2).
- Produces:
  - **Claim on hello.** The `UPDATE runners SET status = 'online', …` in `onHello` becomes the claim: it also sets `connected_replica = replicaId()`, `connected_instance = msg.instance`, and adds

    ```sql
    AND (connected_replica IS NULL OR connected_replica = $me OR status = 'offline'
         OR connected_instance = $instance
         OR connected_replica NOT IN (SELECT id FROM api_replicas WHERE heartbeat_at > now() - make_interval(secs => $deadMs / 1000.0)))
    RETURNING id
    ```

    No row back: remove the connection just registered, send `refused` / `already_connected` with the existing message, close with `RUNNER_CLOSE.refused`. The existing in-process `existing.instance !== msg.instance` check stays in front.
  - After `welcome`: `busBroadcast({ t: 'runners.changed' })`.
  - `markOffline` adds `.where('connected_replica', '=', replicaId())` and also sets `connected_replica = null`; `dropConnection` then broadcasts `runners.changed`.
  - `refreshRemoteRunners(): Promise<void>` — reads `id, os, capabilities, connected_replica` of runners that are `online`, not revoked, held by another replica whose heartbeat is inside `deadMs`, into a private `remote: Map<string, { replica: string; os: string; capabilities: IRunnerCapabilities }>`, and compares with the previous map:
    - an id now in `remote` and also in local `connections` (the same runner process moved): close the local socket with `RUNNER_CLOSE.replaced` and forget it, without marking it offline;
    - an id that left `remote` and is not in `connections`: `onRunnerGone(id)`;
    - an id that is new or whose `replica` changed: `onRunnerMoved(id)`.
    Called from `onBus('runners.changed')`, from `replicaHooks.beat` (self-healing if a notification was missed), and from `busHooks.reconnected`.
  - `onRunnerGone(runnerId): void` — `startGrace(runnerId)` and `terminalHooks.drop?.(runnerId)`. `onRunnerMoved(runnerId): void` — empty in this task; Task 7 fills it.
  - `isRunnerOnline`, `onlineRunnerIds`, `runnerInfo` answer from `connections` first, then `remote`. `takeRunnersOnlinePeak` counts both.
  - `releaseRunnersOf(deadId: string): Promise<void>` on `replicaHooks.dead`: `UPDATE runners SET status = 'offline', connected_replica = NULL WHERE connected_replica = $dead`, then `busBroadcast({ t: 'runners.changed' })` and `refreshRemoteRunners()`.
  - `closeRunnerSockets(): Promise<void>` — for shutdown: mark each local runner offline (the conditional update), close each socket with code 1001, broadcast `runners.changed`. The runner reconnects by itself (`client.ts:246-260` retries on any close that is not a refusal).
  - `workflowHooks.online` and `terminalHooks.hello` still run only on the replica that received the hello: once per hello across the cluster.

- [ ] **Step 1: Write the failing tests** in a new `describe('across replicas: presence')`, using the file's `fakeSocket`/`hello` helpers and `createPeer()`:

```ts
it('a) a hello records which replica and which runner process hold the socket', async () => {
    await hello(sock, runner, { instance: 'i1' });
    expect(await runnerRow(runner.id)).toMatchObject({ status: 'online', connected_replica: replicaId(), connected_instance: 'i1' });
    await until(() => peer.received.some((m) => m.t === 'runners.changed'));
});
it('b) a second process under the same name is refused while a live replica holds the first', async () => {
    await setRunner(runner.id, { status: 'online', connected_replica: peer.id, connected_instance: 'other' });
    await hello(sock, runner, { instance: 'i1' });
    expect(sock.sent.at(-1)).toMatchObject({ type: 'refused', reason: 'already_connected' });
    expect(sock.closedWith).toBe(RUNNER_CLOSE.refused);
    expect(isRunnerOnline(runner.id)).toBe(false);
    expect((await runnerRow(runner.id)).connected_replica).toBe(peer.id);
});
it('c) the same runner process reconnecting here takes over from the other replica', async () => {
    await setRunner(runner.id, { status: 'online', connected_replica: peer.id, connected_instance: 'i1' });
    await hello(sock, runner, { instance: 'i1' });
    expect(sock.sent.some((m) => m.type === 'welcome')).toBe(true);
    expect((await runnerRow(runner.id)).connected_replica).toBe(replicaId());
});
it('d) a runner last held by a replica that is gone is accepted', async () => {
    await setRunner(runner.id, { status: 'online', connected_replica: 'no-such-replica', connected_instance: 'other' });
    await hello(sock, runner, { instance: 'i1' });
    expect(sock.sent.some((m) => m.type === 'welcome')).toBe(true);
});
it('e) a runner held by another replica is online here too, with what it reported', async () => {
    await setRunner(runner.id, { status: 'online', connected_replica: peer.id, os: 'win32', capabilities: caps });
    await peer.broadcast({ t: 'runners.changed' });
    await until(() => isRunnerOnline(runner.id));
    expect(onlineRunnerIds()).toContain(runner.id);
    expect(runnerInfo(runner.id)).toEqual({ os: 'win32', capabilities: caps });
});
it('f) an old socket closing here does not mark offline a runner another replica now holds', async () => {
    await hello(sock, runner, { instance: 'i1' });
    await setRunner(runner.id, { connected_replica: peer.id });
    sock.emitClose();
    await settle();
    expect((await runnerRow(runner.id)).status).toBe('online');
});
it('g) when the other replica announces it took the runner, the local socket is closed as replaced', async () => {
    await hello(sock, runner, { instance: 'i1' });
    await setRunner(runner.id, { connected_replica: peer.id });
    await peer.broadcast({ t: 'runners.changed' });
    await until(() => sock.closedWith === RUNNER_CLOSE.replaced);
    expect(isRunnerOnline(runner.id)).toBe(true);        // through the mirror
});
it('h) a dead replica’s runners go offline', async () => {
    await setRunner(runner.id, { status: 'online', connected_replica: 'dead1' });
    await releaseRunnersOf('dead1');
    expect(await runnerRow(runner.id)).toMatchObject({ status: 'offline', connected_replica: null });
});
it('i) closeRunnerSockets marks them offline and closes with 1001', async () => {
    await hello(sock, runner, { instance: 'i1' });
    await closeRunnerSockets();
    expect(sock.closedWith).toBe(1001);
    expect((await runnerRow(runner.id)).status).toBe('offline');
});
```

- [ ] **Step 2:** Run: `pnpm -F @atlas/api exec vitest run src/services/runner-rpc.test.ts -t "across replicas: presence"`. Expected: FAIL.
- [ ] **Step 3:** Implement. `resetRunnerGateway` also clears `remote`. `main.ts` shutdown calls `closeRunnerSockets()` before `stopReplica()`.
- [ ] **Step 4:** Run the whole of `runner-rpc.test.ts` and `src/services/runner-exec.test.ts`. Expected: PASS, no older test edited.
- [ ] **Step 5:** Update the three docs.
- [ ] **Step 6:** Commit: `feat(api): runners are online on every replica and held by one`.

---

### Task 7: Runner jobs across replicas

A job stays a promise on the replica that called `callRunner`. The replica holding the socket is a pipe: frames go down to the runner and back up to the caller over the bus.

**Files:**
- Modify: `packages/api/src/services/runner-rpc.ts` (`sendToRunner`, `callRunner`, `onResult`, the socket `message` handler, `onHello` reattach loop, `disconnectRunner`, `cancelAgentRunJob`), `packages/api/src/services/agent-runner.ts:367` (await the now-async cancel)
- Test: `packages/api/src/services/runner-rpc.test.ts`
- Docs: `.agents/architecture.md` ("Runners": add "Across replicas" — who holds what, the two bus messages, what happens when the holder or the caller dies), `.agents/api-surface.md:750`, `.agents/data-model.md` (`runner_jobs.replica_id`)

**Interfaces:**
- Consumes: Task 6's mirror and hooks; `busSendTo`, `busBroadcast`, `onBus`, `busHooks`.
- Produces:
  - `sendToRunner(runnerId, msg): boolean` — local socket if held here; else if in `remote`, `busSendTo(replica, { t: 'runner.to', runnerId, msg })` and true; else false. `onBus('runner.to')` sends to the local socket, or drops the frame when the runner is not held here (the sender's next mirror refresh starts its grace).
  - `callRunner` — the offline check is `!isRunnerOnline(runnerId)`; the `runner_jobs` insert sets `replica_id: replicaId()`; `job.start` and the timeout's `job.cancel` go through `sendToRunner`. Signature and errors unchanged.
  - **Holder side.** For a `job.event` or `job.result` whose job is not in local `pending`: look up `replica_id, status` on its `runner_jobs` row (cache the answer per job id; forget it at the result). Owner is another live replica and the row is not finished → `busSendTo(owner, { t: 'runner.from', runnerId, msg })` and **do not ack**. Otherwise (row missing, finished, owner dead, owner is this replica) → today's behaviour: ack a result, drop an event.
  - **Caller side.** `onBus('runner.from')` feeds the frame to the same code the socket handler uses. After a result is settled it acks with `sendToRunner(runnerId, { type: 'ack', job_id })`. The first event of a job sets its row `running` (today the holder does this from `conn.liveJobs`; a caller on another replica has no `conn`).
  - `onRunnerMoved(runnerId)` — clear the grace timer of every pending job on that runner and resend its `job.start` through `sendToRunner` (the runner ignores a start for a job it is running and resends the result of one it finished). `busHooks.reconnected` does the same for every pending job whose runner is in `remote`.
  - `cancelAgentRunJob(agentRunId: string): Promise<boolean>` — finds the `runner_jobs` row for that run with status `sent` or `running`, `sendToRunner(row.runner_id, { type: 'job.cancel', job_id })`, sets it `cancelled`. Works on any replica; the caller's promise settles when the runner's result arrives.
  - `disconnectRunner(runnerId, 'revoked')` — does today's local work, then `busBroadcast({ t: 'runner.revoked', runnerId })`; `onBus('runner.revoked')` does the same local work (close the socket if held here, fail own pending jobs at once).
  - `loseJobsOf(deadId: string): Promise<void>` on `replicaHooks.dead`: `UPDATE runner_jobs SET status = 'lost', finished_at = now() WHERE replica_id = $dead AND status IN ('queued','sent','running') RETURNING id, runner_id`, then `sendToRunner(runner_id, { type: 'job.cancel', job_id })` for each. Without the cancel, the dead replica's agent CLI keeps writing in the worktree while Task 5's retry starts a second one there.
  - In `onHello`, after `welcome`: for each id in `msg.live_jobs` whose `runner_jobs` row is `done`, `failed`, `lost` or `cancelled`, send `job.cancel` (covers a runner that was offline when `loseJobsOf` ran).

- [ ] **Step 1: Write the failing tests** in `describe('across replicas: jobs')`. `remoteRunner()` = runner row online at `peer.id` + `peer.broadcast({ t: 'runners.changed' })` + wait until online. `toRunner(peer)` = `peer.received` filtered to `t === 'runner.to'`, mapped to `msg`.

```ts
it('a) a job for a runner on another replica goes over the bus and its events and result come back', async () => {
    await remoteRunner();
    const lines: string[] = [];
    const p = callRunner<{ ok: number }>(runner.id, 'command.run', { cmd: 'x' }, { onEvent: (_s, l) => lines.push(...l) });
    const start = await until(() => toRunner(peer).find((m) => m.type === 'job.start'));
    expect(await jobRow(start.job_id)).toMatchObject({ replica_id: replicaId(), status: 'sent' });
    await peer.sendTo(replicaId(), { t: 'runner.from', runnerId: runner.id, msg: { type: 'job.event', job_id: start.job_id, stream: 'stdout', lines: ['a', 'b'] } });
    await peer.sendTo(replicaId(), { t: 'runner.from', runnerId: runner.id, msg: { type: 'job.result', job_id: start.job_id, ok: true, result: { ok: 1 } } });
    await expect(p).resolves.toEqual({ ok: 1 });
    expect(lines).toEqual(['a', 'b']);
    expect(await jobRow(start.job_id)).toMatchObject({ status: 'done' });
    await until(() => toRunner(peer).some((m) => m.type === 'ack' && m.job_id === start.job_id));
});
it('b) the holding replica forwards another replica’s result and leaves the ack to it', async () => {
    await hello(sock, runner, { instance: 'i1' });
    const jobId = await insertJob({ runner_id: runner.id, replica_id: peer.id, status: 'running' });
    sock.emit({ type: 'job.result', job_id: jobId, ok: true, result: 7 });
    await until(() => peer.received.some((m) => m.t === 'runner.from' && (m['msg'] as { job_id: string }).job_id === jobId));
    expect(sock.sent.some((m) => m.type === 'ack')).toBe(false);
    await peer.sendTo(replicaId(), { t: 'runner.to', runnerId: runner.id, msg: { type: 'ack', job_id: jobId } });
    await until(() => sock.sent.some((m) => m.type === 'ack' && m.job_id === jobId));
});
it('c) a result nobody is waiting for is acked and dropped', async () => {
    await hello(sock, runner, { instance: 'i1' });
    const lost = await insertJob({ runner_id: runner.id, replica_id: 'dead1', status: 'lost' });
    sock.emit({ type: 'job.result', job_id: lost, ok: true, result: 1 });
    sock.emit({ type: 'job.result', job_id: 'unknown-job', ok: true, result: 1 });
    await until(() => sock.sent.filter((m) => m.type === 'ack').length === 2);
});
it('d) when the runner moves to a third replica the job start is sent again, there', async () => {
    await remoteRunner(); const peer2 = await createPeer();
    const p = callRunner(runner.id, 'command.run', {}); p.catch(() => {});
    const start = await until(() => toRunner(peer).find((m) => m.type === 'job.start'));
    await setRunner(runner.id, { connected_replica: peer2.id }); await peer2.broadcast({ t: 'runners.changed' });
    await until(() => toRunner(peer2).some((m) => m.type === 'job.start' && m.job_id === start.job_id));
});
it('e) when the runner disappears everywhere the job fails after the grace period', async () => {
    runnerTimings.graceMs = 100;
    await remoteRunner();
    const p = callRunner(runner.id, 'command.run', {});
    await setRunner(runner.id, { status: 'offline', connected_replica: null }); await peer.broadcast({ t: 'runners.changed' });
    await expect(p).rejects.toBeInstanceOf(RunnerGoneError);
});
it('f) after the bus reconnects, the start of every remote job is sent again so a missed result is resent', async () => {
    await remoteRunner();
    const p = callRunner(runner.id, 'command.run', {}); p.catch(() => {});
    await until(() => toRunner(peer).filter((m) => m.type === 'job.start').length === 1);
    for (const hook of busHooks.reconnected) hook();
    await until(() => toRunner(peer).filter((m) => m.type === 'job.start').length === 2);
});
it('g) Stop reaches a job this replica did not start', async () => {
    await remoteRunner();
    const jobId = await insertJob({ runner_id: runner.id, replica_id: peer.id, status: 'running', agent_run_id: run.id });
    expect(await cancelAgentRunJob(run.id)).toBe(true);
    await until(() => toRunner(peer).some((m) => m.type === 'job.cancel' && m.job_id === jobId));
    expect((await jobRow(jobId)).status).toBe('cancelled');
});
it('h) a revoke on another replica closes the socket here and fails this replica’s jobs at once', async () => {
    await hello(sock, runner, { instance: 'i1' });
    const p = callRunner(runner.id, 'command.run', {});
    await peer.broadcast({ t: 'runner.revoked', runnerId: runner.id });
    await expect(p).rejects.toBeInstanceOf(RunnerGoneError);
    expect(sock.closedWith).toBe(RUNNER_CLOSE.refused);
});
it('i) a hello that still runs a job the server gave up on is told to cancel it', async () => {
    const lost = await insertJob({ runner_id: runner.id, replica_id: 'dead1', status: 'lost' });
    await hello(sock, runner, { instance: 'i1', live_jobs: [lost] });
    expect(sock.sent.some((m) => m.type === 'job.cancel' && m.job_id === lost)).toBe(true);
});
it('j) a dead replica’s jobs are lost and cancelled on the runner', async () => {
    await hello(sock, runner, { instance: 'i1' });
    const jobId = await insertJob({ runner_id: runner.id, replica_id: 'dead1', status: 'running' });
    await loseJobsOf('dead1');
    expect((await jobRow(jobId)).status).toBe('lost');
    expect(sock.sent.some((m) => m.type === 'job.cancel' && m.job_id === jobId)).toBe(true);
});
```

- [ ] **Step 2:** Run: `pnpm -F @atlas/api exec vitest run src/services/runner-rpc.test.ts -t "across replicas: jobs"`. Expected: FAIL.
- [ ] **Step 3:** Implement. Pull the body of the socket `message` handler into one function both the socket and `onBus('runner.from')` call, so there is one code path for a frame wherever it arrived.
- [ ] **Step 4:** Run the whole of `runner-rpc.test.ts`, `src/services/runner-integration.test.ts` and `src/services/agent-runner-remote.test.ts`. Expected: PASS, no older test edited except callers of `cancelAgentRunJob` gaining an `await`.
- [ ] **Step 5:** Update the three docs.
- [ ] **Step 6:** Commit: `feat(api): runner jobs reach a runner held by another replica`.

---

### Task 8: Terminal relay across replicas

**Files:**
- Modify: `packages/api/src/services/terminal-relay.ts` (viewer id at line 50; shutdown helper), `packages/api/src/services/runner-rpc.ts` (the `pty.data` / `session.status` branch of the frame handler), `packages/api/src/main.ts` (shutdown)
- Test: `packages/api/src/services/terminal-relay.test.ts`
- Docs: `.agents/architecture.md` ("Terminal relay" bullet under Runners P4, and "Terminal PTY streaming"), `.agents/pages/` terminal page doc only if it states where the relay lives (grep `terminal-relay`)

**Interfaces:**
- Consumes: routed `sendToRunner` / `isRunnerOnline` (Tasks 6–7), `onRunnerGone` → `terminalHooks.drop` (Task 6), `busSendTo`, `busBroadcast`.
- Produces:
  - A viewer id is `` `${replicaId()}.${randomUUID()}` ``. `attachViewer` is otherwise unchanged: its `sendToRunner` calls are already routed.
  - Holder, on `pty.data`: split `msg.viewers` by the prefix before the first `.`. Own prefix → `terminalHooks.message` with those viewers. Each other prefix → `busSendTo(prefix, { t: 'runner.from', runnerId, msg: { ...msg, viewers: thatReplicasViewers } })`.
  - Holder, on `session.status`: `not_live` → by the prefix of `msg.viewer`; `idle` → local only (one notification); `exited` → local, and `busBroadcast({ t: 'runner.from', runnerId, msg })` so every replica closes its viewers. `markPaused` is already a conditional update, so only one replica emits the `cli_session_status` event.
  - `onBus('runner.from')` hands `pty.data` and `session.status` to `terminalHooks.message` (the Task 7 single code path already does this if the split above lives in the holder-only branch).
  - `closeAllViewers(notice: string): void` — shutdown closes this replica's browser terminals with `'\r\n[atlas-terminal] this server is restarting; reconnecting\r\n'`.
  - Above the holder split: `// ponytail: terminal bytes cross Postgres NOTIFY when browser and runner are on different replicas (one NOTIFY per frame). If typing lags under load, proxy the browser WebSocket to the holding replica instead.`

- [ ] **Step 1: Write the failing tests.**

```ts
it('a) a browser here drives a PTY whose runner is on another replica, bytes in order', async () => {
    await remoteRunner();
    attachViewer(session.id, runner.id, ws);
    const attach = await until(() => toRunner(peer).find((m) => m.type === 'pty.attach'));
    expect(attach.viewer.startsWith(`${replicaId()}.`)).toBe(true);
    for (let i = 0; i < 20; i++) await peer.sendTo(replicaId(), { t: 'runner.from', runnerId: runner.id, msg: { type: 'pty.data', session_id: session.id, viewers: [attach.viewer], data: b64(`chunk${i};`) } });
    await until(() => ws.sent.length === 20);
    expect(Buffer.concat(ws.sent).toString()).toBe([...Array(20).keys()].map((i) => `chunk${i};`).join(''));
    ws.emit('message', Buffer.from('ls\r'));
    await until(() => toRunner(peer).some((m) => m.type === 'pty.input' && m.data === 'ls\r'));
});
it('b) the holding replica sends each replica only its own viewers', async () => {
    await hello(sock, runner, { instance: 'i1' });
    attachViewer(session.id, runner.id, ws);
    const mine = sock.sent.find((m) => m.type === 'pty.attach').viewer;
    sock.emit({ type: 'pty.data', session_id: session.id, viewers: [`${peer.id}.v1`, mine], data: b64('hi') });
    const fwd = await until(() => peer.received.find((m) => m.t === 'runner.from'));
    expect((fwd['msg'] as { viewers: string[] }).viewers).toEqual([`${peer.id}.v1`]);
    expect(Buffer.concat(ws.sent).toString()).toBe('hi');
});
it('c) a PTY that exits closes viewers on every replica and pauses the session once', async () => {
    await hello(sock, runner, { instance: 'i1' });
    attachViewer(session.id, runner.id, ws);
    sock.emit({ type: 'session.status', session_id: session.id, status: 'exited', exit_code: 0 });
    await until(() => ws.closed);
    await until(() => peer.received.some((m) => m.t === 'runner.from' && (m['msg'] as { status?: string }).status === 'exited'));
    expect((await sessionRow(session.id)).status).toBe('paused');
});
it('d) a viewer of a runner on another replica is told when that runner goes away', async () => {
    await remoteRunner();
    attachViewer(session.id, runner.id, ws);
    await setRunner(runner.id, { status: 'offline', connected_replica: null }); await peer.broadcast({ t: 'runners.changed' });
    await until(() => ws.closed);
    expect(Buffer.concat(ws.sent).toString()).toContain('the runner disconnected');
});
```

- [ ] **Step 2:** Run: `pnpm -F @atlas/api exec vitest run src/services/terminal-relay.test.ts`. Expected: a–d FAIL.
- [ ] **Step 3:** Implement; `main.ts` shutdown calls `closeAllViewers(…)` beside `closeAllStreams()`.
- [ ] **Step 4:** Run the same command and `src/routes/cli-sessions-runner.test.ts`. Expected: PASS.
- [ ] **Step 5:** Update the docs.
- [ ] **Step 6:** Commit: `feat(api): terminals work when browser and runner are on different replicas`.

---

### Task 9: Device codes in Postgres

`atlas-runner configure` polls every 3 s with no cookie, so the balancer sends each poll to any replica; the approval comes from a browser on another.

**Files:**
- Modify: `packages/api/src/services/runners.ts:8-135, 213-216`, `packages/api/src/routes/runners.ts:39-62` (await the three calls)
- Test: `packages/api/src/services/runners.test.ts`, `packages/api/src/routes/runners.test.ts`
- Docs: `.agents/architecture.md` (the "code KQ7M-2XPD (memory, 10 min)" line in the Runners diagram), `.agents/data-model.md` (`runner_device_codes`), `.agents/api-surface.md` (device-code rows if they say "in memory")

**Interfaces:**
- `createDeviceCode(input): Promise<IRunnerDeviceCode>`, `pollDeviceCode(deviceCode: string): Promise<IRunnerDeviceToken>`, `connectRequest(code: string): Promise<IRunnerConnectRequest | null>`; `approveDeviceCode` keeps its signature. `resetDeviceCodes` is deleted (tests truncate the table).
- Row: `device_code_hash = hashRunnerToken(device_code)`, `user_code`, `expires_at`, `pending_enc = encrypt(JSON.stringify(pending))` where `pending` is the whole `IPendingCode` object as it exists after Wave 2 (including its `answer` and any admin-approval fields). Nothing about a pending code is stored in clear except its user code and expiry.
- `createDeviceCode` deletes expired rows first (the old `sweep`), and retries on a `user_code` unique violation.
- `approveDeviceCode` reads its row `FOR UPDATE` inside the transaction that creates the runner, so two approvals cannot both mint a token.
- `pollDeviceCode`: when the stored answer is no longer `pending`, hand it out with `DELETE … WHERE device_code_hash = $1 RETURNING pending_enc` — the token leaves exactly once even with two polls on two replicas.

- [ ] **Step 1: Check first.** Read the Wave 2 version of `runners.ts`. If the admin-approved flow added state beyond `IPendingCode` (a second map, a timer), list it in the commit body and store it in the same encrypted object; if it cannot be serialised to JSON, stop and report.
- [ ] **Step 2: Write the failing tests** (the file's three existing device-code tests gain `await`s and stay):

```ts
it('a) a code survives without any process memory', async () => {
    const code = await createDeviceCode({ name: 'laptop' });
    vi.resetModules();
    const fresh = await import('./runners.js');                 // "the other replica"
    expect(await fresh.connectRequest(code.user_code)).toMatchObject({ name: 'laptop' });
    expect(await fresh.approveDeviceCode(code.user_code, user.id, true, null)).toEqual({ runner_id: expect.any(String) });
    expect(await fresh.pollDeviceCode(code.device_code)).toMatchObject({ status: 'approved', token: expect.stringMatching(/^atrn_/) });
});
it('b) two polls at once hand the token out once', async () => {
    const code = await createDeviceCode({ name: 'laptop' });
    await approveDeviceCode(code.user_code, user.id, true, null);
    const answers = await Promise.all([pollDeviceCode(code.device_code), pollDeviceCode(code.device_code)]);
    expect(answers.filter((a) => a.status === 'approved')).toHaveLength(1);
});
it('c) the row holds neither the device code nor the token in clear', async () => {
    const code = await createDeviceCode({ name: 'laptop' });
    await approveDeviceCode(code.user_code, user.id, true, null);
    const row = JSON.stringify(await testDb().selectFrom('runner_device_codes').selectAll().executeTakeFirstOrThrow());
    expect(row).not.toContain(code.device_code);
    expect(row).not.toContain('atrn_');
});
it('d) an expired code is unknown and is removed by the next create', async () => {
    const code = await createDeviceCode({ name: 'old' });
    await testDb().updateTable('runner_device_codes').set({ expires_at: new Date(Date.now() - 1000).toISOString() }).execute();
    expect(await connectRequest(code.user_code)).toBeNull();
    await createDeviceCode({ name: 'new' });
    expect(await testDb().selectFrom('runner_device_codes').select('user_code').execute()).toHaveLength(1);
});
```

- [ ] **Step 3:** Run: `pnpm -F @atlas/api exec vitest run src/services/runners.test.ts -t "device codes"`. Expected: FAIL.
- [ ] **Step 4:** Implement; update the routes.
- [ ] **Step 5:** Run `src/services/runners.test.ts` and `src/routes/runners.test.ts` in full. Expected: PASS.
- [ ] **Step 6:** Update the three docs.
- [ ] **Step 7:** Commit: `feat(api): runner device codes live in Postgres`.

---

### Task 10: Proof with two real processes

Replica A is this test process; replica B is a real `main.ts` child process; a small TCP front stands in for the balancer. Nothing is mocked in B.

**Files:**
- Create: `packages/api/tests/runner-e2e/two-replicas.e2e.ts`
- Modify: `packages/api/tests/runner-e2e/runner-process.e2e.ts` only to export the helpers the new file reuses (`until`, `freePort`, `machine`, `RunnerProcess`, the fake-CLI setup, the TCP proxy at ~line 227); move them to `packages/api/tests/runner-e2e/_harness.ts` if exporting from a test file trips the lint rules
- Docs: `.agents/release-readiness.md` (E3 now also runs the two-replica file), `.agents/testing.md` (one paragraph: what the file proves and how to run it)

**Harness (new, in the test file):**
- `startA()`: `buildApp({ logger: false })`, listen on a free port, then `startReplica()`, `startBus()`, `setReplicaState('ready')` — the same calls `main.ts` makes. The minute poller is **not** started in A; test (c) calls `runScheduledTick()` by hand.
- `startB(): Promise<{ port: number; pid: number; kill(): void; exited: Promise<void> }>`: `spawn(process.execPath, ['--import', 'tsx', 'src/main.ts'])` with `DATABASE_URL` (the suite's DB), `API_PORT`, `ATLAS_MCP_PORT` (free ports), `ATLAS_EXECUTION=runner`, `ATLAS_PUBLIC_URL` = the front's URL, the suite's `ATLAS_MASTER_KEY`, `ATLAS_LOG_FILE=off`; resolves when `GET /api/ready` on its port answers 200. `kill()` is `SIGKILL`.
- `front(targets: number[]): Promise<{ url: string; prefer(port: number): void }>`: a `net` server that pipes each new connection to the preferred target, or to the next one that accepts.
- The runner process is configured with the front's URL.

- [ ] **Step 1: Check first.** B cannot use the suite's mocked licence key. Confirm from `services/license.ts` (`isLicenseWritable`: only `read_only` blocks) that an install whose stored licence does not verify still starts runs. If it does not, stop and report rather than adding a key override.
- [ ] **Step 2: Write the tests** (they run in order and share one org, project, runner):

```ts
it('a) both replicas are ready and see each other', async () => {
    expect((await fetch(`${aUrl}/api/ready`)).status).toBe(200);
    expect((await fetch(`${bUrl}/api/ready`)).status).toBe(200);
    expect(await testDb().selectFrom('api_replicas').select('id').execute()).toHaveLength(2);
});
it('b) an event caused on B reaches a browser stream on A', async () => {
    const stream = await openSse(aUrl, memberCookie);
    const res = await fetch(`${bUrl}/api/tasks`, post({ project_id: project.id, title: 'made on B' }, memberCookie));
    expect(res.status).toBe(201);
    const ev = await until(() => stream.events.find((e) => e.type === 'item_created' || e.type === 'items_changed'));
    expect(ev).toBeDefined();          // use the event type POST /api/tasks emits today; assert that exact type
});
it('c) a minute B already ticked is skipped by A', async () => {
    // B's poller ticks on the minute boundary; wait for its claim, then try from A inside the same minute.
    await until(async () => { const r = await tickRow(); return r && Date.now() - Date.parse(r.last_run_at) < 40_000; }, 70_000);
    expect(await runScheduledTick()).toBe(false);
});
it('d) a runner connected to B is online on A, and A can run a job on it', async () => {
    lb.prefer(b.port); await startRunner();
    await until(() => isRunnerOnline(runnerId));
    expect((await runnerRow(runnerId)).connected_replica).not.toBe(replicaId());
    const r = await callRunner<ICommandRunResult>(runnerId, 'command.run', commandPayload('node -e "process.exit(0)"'));
    expect(r).toMatchObject({ kind: 'pass' });
});
it('e) killing the replica that drives a Task and holds its runner does not lose the Task', async () => {
    const task = await queueTask({ title: 'survives a replica' });
    await fetch(`${bUrl}/api/workflows/${workflow.id}/runs`, post({ item_id: task.id }, adminCookie));   // B drives the run
    const step = await until(() => liveAgentStep(task.id));                 // agent_runs in_progress
    expect(step.replica_id).not.toBe(replicaId());
    b.kill(); await b.exited; lb.prefer(aPort);
    await until(() => isLocallyConnected(runnerId), 60_000);                // runner reconnected to A
    await until(async () => (await runRow(step.id)).status === 'error', 90_000);   // A claimed dead B (≤ 30 s + one beat)
    expect(await testDb().selectFrom('api_replicas').select('id').execute()).toHaveLength(1);
    const run = await until(async () => { const r = await workflowRunOfItem(task.id); return r.status === 'completed' ? r : null; }, 170_000);
    expect(run.status).toBe('completed');
    expect((await itemRow(task.id)).status).toBe(TASK_STATUS_AFTER_DELIVERY);   // the status case 2 of runner-process.e2e.ts asserts
});
```

Make the agent step long enough to kill mid-flight with the fake CLI's existing delay knob (the same one the "runner process dies mid-step" case at line 559 uses). If the retried step parks `runner_offline` because the runner was still reconnecting, the existing `workflowHooks.online` resumes it on the hello: the assertion on `completed` covers both orders.

- [ ] **Step 3:** Run: `pnpm -F @atlas/api exec vitest run -c vitest.runner-e2e.config.ts tests/runner-e2e/two-replicas.e2e.ts`. Expected: PASS. A failure here is a bug in Tasks 1–9: fix it in the owning file and add the missing unit test there, not a workaround in this file.
- [ ] **Step 4:** Run the original `tests/runner-e2e/runner-process.e2e.ts` once (single replica, unchanged behaviour). Expected: PASS.
- [ ] **Step 5:** Update the two docs.
- [ ] **Step 6:** Commit: `test(api): two-replica e2e — fan-out, one tick, a Task survives a killed replica`.

---

### Task 11: Ship it — local-mode rule, deployment example, ADR, docs, drill

**Files:**
- Modify: `packages/api/src/services/replica.ts` (`startReplica`), `packages/api/src/main.ts` (delete Task 1's "not supported yet" log), `packages/api/src/services/auth.ts:17-19` (the throttle comment), `scripts/docker-drill.sh`, `deploy/.env.example`, `docs/guide/install.md`, `docs/adr/0032-atlas-enterprise-multi-user.md`, `docs/adr/0005-sse-first-freshness.md`, `docs/adr/README.md`, `AGENTS.md`, `packages/api/AGENTS.md`
- Create: `deploy/docker-compose.ha.yml`, `deploy/Caddyfile`, `docs/adr/<next>-more-than-one-api-replica.md` (`<next>` = highest existing ADR number + 1; 0034 if Waves 1–4 added none)
- Test: `packages/api/src/services/replica.test.ts`
- Docs: `.agents/architecture.md` (Deployment section: replace the "Single replica" bullets at lines 26 and 323 with a "Replicas" subsection that links the pieces Tasks 1–9 documented), `.agents/api-surface.md:245` (login throttle is per replica), `.agents/functional-checklist.md` (golden-path row "a Task survives one replica being killed"), `.agents/release-readiness.md` (E4 description; "Last run" table after the drill)

**Local-mode rule.** In `startReplica`, after inserting the row: if this replica or any other live replica has `execution = 'local'` and another live replica exists, poll `refreshLive()` every 2 s for up to 35 s (a crashed predecessor's row goes stale in 30 s); if one is still alive, delete own row and throw `ATLAS_EXECUTION=local runs as a single API replica. Stop the other replica, or run every replica in runner mode.` `bootStep` already turns a throw into a refused start.

```ts
it('i) local mode refuses to start beside a live replica', async () => {
    process.env['ATLAS_EXECUTION'] = 'local';
    await insertReplica('peer1', { heartbeatAgoMs: 0, keepBeating: true });
    await expect(startReplica({ localWaitMs: 300 })).rejects.toThrow('ATLAS_EXECUTION=local runs as a single API replica');
    expect(await replicaRow(replicaId())).toBeUndefined();
});
it('j) local mode starts once a crashed predecessor’s row goes stale', async () => {
    process.env['ATLAS_EXECUTION'] = 'local';
    await insertReplica('old', { heartbeatAgoMs: replicaTimings.deadMs - 200 });
    await expect(startReplica({ localWaitMs: 2_000 })).resolves.toBeUndefined();
});
it('k) a runner-mode replica refuses to start beside a live local-mode one', async () => {
    process.env['ATLAS_EXECUTION'] = 'runner';
    await insertReplica('peer1', { heartbeatAgoMs: 0, keepBeating: true, execution: 'local' });
    await expect(startReplica({ localWaitMs: 300 })).rejects.toThrow('ATLAS_EXECUTION=local runs as a single API replica');
});
```

(`startReplica`'s options gain `localWaitMs?: number`, default `35_000`.)

**`deploy/docker-compose.ha.yml`** — a complete file, not an override: `postgres` as in `docker-compose.yml`; `atlas-1` and `atlas-2` from one YAML anchor with the same image, environment and `atlas-data` volume as today's `atlas` service, no published port, `ATLAS_TRUST_PROXY: ${ATLAS_TRUST_PROXY:-true}`, healthcheck on `/api/ready`, `stop_grace_period: 20s`; `caddy` (`caddy:2`) publishing `${ATLAS_HTTP_PORT:-8080}:8080` with `./Caddyfile` mounted read-only.

**`deploy/Caddyfile`** (exact):

```
:8080 {
	reverse_proxy atlas-1:8080 atlas-2:8080 {
		lb_policy least_conn
		lb_try_duration 10s
		health_uri /api/ready
		health_interval 2s
		health_fails 1
		flush_interval -1
	}
}
```

- [ ] **Step 1: Check first — what the server writes to its own disk in runner mode.** Read every use of `serverWorkspacePath()` (`routes/projects.ts:359`, `services/agent-runner.ts:804`, `agent-memory.ts:332`, `workflow-engine.ts:598`, `delete-runner.ts:60`) and of `project_repos.git_path` on the runner path. Write the list into the ADR. If any of it is written by one request and read by a later one (a clone, a check log served by a route), the shared `atlas-data` volume in the compose file is required and `install.md` must say so for other platforms ("a volume both replicas mount read-write"). If all of it is local-mode only or per-request scratch, keep the shared volume in the example anyway and say it is only needed for local clones.
- [ ] **Step 2:** Write tests i–k; run `pnpm -F @atlas/api exec vitest run src/services/replica.test.ts`. Expected: i–k FAIL. Implement the rule; delete the "not supported yet" log. Run again. Expected: PASS.
- [ ] **Step 3:** Write the two deploy files and add the HA lines to `deploy/.env.example`.
- [ ] **Step 4: `docs/guide/install.md`** — new section "Running two replicas" after Upgrades: when to bother (the server staying up through a host or container failure; one replica is still the default); `docker compose -f deploy/docker-compose.ha.yml …`; what your own balancer must do (health check `GET /api/ready`, WebSocket upgrade, no response buffering for `/api/events`, idle timeout above 60 s, no stickiness needed); requirements (every replica: same image version, same `ATLAS_MASTER_KEY`, same `ATLAS_PUBLIC_URL`, same `DATABASE_URL` pointing at Postgres directly or through a **session**-mode pooler — transaction pooling breaks `LISTEN` and the locks; the shared volume from Step 1; `ATLAS_EXECUTION=local` is refused); first boot (`docker compose … logs | grep "setup token"` shows the same token from both); upgrades (stop all replicas, start the new version: mixed versions are not supported); what a user sees when a replica dies (pages reconnect in seconds, a running agent step is retried once, a Script step in flight parks within 10 minutes with "A step stopped reporting back"). Add `/api/ready` to Troubleshooting.
- [ ] **Step 5: ADR.** Context: the single-replica sentence in ADR 0032 and the pub/sub sentence in ADR 0005. Decision: the architecture paragraph of this plan, the "What is in memory today" table as shipped, and decisions 1–16 with their rejected alternatives. Consequences: what a replica death costs (≤ 40 s to notice, one retried step); per-replica leftovers (decision 10); the NOTIFY ceilings (decision 9, one bus connection per replica); mixed versions unsupported. In ADR 0032 change the consequence line to "A single API replica only; … *(superseded by ADR <next>)*"; in ADR 0005 mark the "not horizontally scalable" consequence the same way. Add the row to `docs/adr/README.md`.
- [ ] **Step 6: Agent rules.** `AGENTS.md`, under "Org, users and runners", one bullet: "The API may run as several replicas (ADR <next>). Module-level state in `packages/api` must be one of: a per-request cache; state owned by one replica and stamped with `replica_id` so a survivor can clean it up; or published on the replica bus (`services/replica-bus.ts`). A new timer that must fire once uses `claimTick`; a new `broadcastSSE` call needs nothing extra." Same rule, with the function names, in `packages/api/AGENTS.md`. Fix the comment in `auth.ts` to say the throttle is per replica by decision.
- [ ] **Step 7: Drill.** In `scripts/docker-drill.sh` add `drill_replicas` after `drill_restart`, with its own `dc_ha()` (same as `dc` with `docker-compose.ha.yml`) on fresh volumes:

  | Check | Expected |
  |---|---|
  | `wait_health` through Caddy (`/api/ready`) within 180 s | 200 |
  | 20 × `GET /api/ready` through Caddy: distinct `replica` values | 2 |
  | `grep "setup token"` in both replicas' logs: distinct tokens | 1 |
  | `setup_admin` then `populate ha` through Caddy | as in the install step |
  | `docker kill` the `atlas-1` container; poll `GET /api/ready` through Caddy | 200 within 15 s |
  | `GET /api/auth/me` with the same cookie | 200 |
  | `POST /api/tasks` | 201 |
  | after 45 s: `psql -tAc "select count(*) from api_replicas"` in the postgres container | 1 |
  | `dc_ha start atlas-1`; distinct `replica` values over 20 requests | 2 |
  | `dc_ha stop atlas-2` while polling `/api/projects/$PROJECT_ID` every 200 ms through Caddy: responses that are not 200 | 0 |
  | time taken by that `stop` | under 20 s |

  Register the step name so `scripts/docker-drill.sh replicas` runs it alone. The mid-Task kill is proven by Task 10; the drill proves the shipped compose file and balancer config.
- [ ] **Step 8:** Run `DRILL_SKIP_BUILD=0 scripts/docker-drill.sh replicas`. Expected: every check PASS. Then the full drill once (single-replica steps must be unchanged).
- [ ] **Step 9:** Update the `.agents/` docs listed above.
- [ ] **Step 10:** Commit: `feat: run Atlas as two or more API replicas (ADR <next>)`.

---

## Wave gate

After Task 11, on the branch: `pnpm -r typecheck && pnpm -r lint && pnpm lint:knip`, then `pnpm -F @atlas/api test:runner-e2e` (both files). The full release-readiness gates (`.agents/release-readiness.md`) run once for Wave 5 before the PR is opened, with the "Last run" table updated in that PR.
