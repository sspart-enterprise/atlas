# Atlas Enterprise P3 — Runner core (plan)

Spec: `docs/superpowers/specs/2026-10-27-atlas-enterprise.md` §7 (runners), §6.1/§6.2 (runner tables and
columns), §3.3 (`runner` principal), §11 item 4, §12 runner integration. ADR 0032 approves the
`@atlas/shared` protocol types and the new `packages/runner`.
Ledger: `.superpowers/sdd/2026-10-27-enterprise-p3-runner-core/progress.md`. Test DB `atlas_test_p3`.

## Shape

- **Execution mode.** `ATLAS_EXECUTION=runner` (default) pins every new top-level workflow run to a
  runner of the Task owner; `ATLAS_EXECUTION=local` keeps today's in-process execution (vitest, e2e,
  single-machine dev). A run with `workflow_runs.runner_id` set executes every step through
  `runner-rpc`; a run without one executes in-process, unchanged. Mode only decides dispatch.
- **Seam.** The engine keeps its control flow. `prepareWorktree`, `commitPending`, `deliver`'s git
  steps, Script steps and `spawnAgentRun` each branch once on `run.runner_id` into
  `services/runner-exec.ts` (thin wrappers over `callRunner`). The server keeps the graph, prompt
  building/staging (sent as a file bundle), secrets substitution, parsers (cost/outcome/trace),
  notifications and the DB.

## Tasks

1. **Shared + schema.** `packages/shared/src/runner-protocol/` (messages, job payloads/results,
   `IRunner`, `IRunnerJob`, device-code types), `runner_offline` park kind, `runner.*` audit actions,
   runner Zod schemas. Migration `003_runners.ts`: `runners`, `runner_checkouts`, `runner_jobs`,
   `workflow_runs.runner_id`, `agent_runs.runner_id`, park-kind CHECK, drop
   `org_settings.workspace_path`. `db/types.ts`, `tests/_pg-db.ts`.
2. **Registration + principal.** `services/runners.ts`: in-memory device codes (10 min TTL),
   approve/deny by the signed-in user, runner token (`atrn_…`, sha256 hash stored), list (own / all for
   admins), revoke (closes the socket, audits). Routes `routes/runners.ts`:
   `POST /api/runners/device-code` + `POST /api/runners/device-code/token` (public),
   `GET /api/runners/connect-requests/:code`, `POST /api/runners/approve`, `GET /api/runners`,
   `GET /api/admin/runners`, `DELETE /api/runners/:id`, `GET /api/runners/connect` (WS).
   Principal `runner`; authz rule `'runner'`; a runner token is refused everywhere else.
3. **Gateway + lease + RPC.** `services/runner-gateway.ts`: socket registry, hello (version check,
   duplicate name refused), heartbeat, `job.event`/`job.result` (idempotent by job id, acked), lease
   sweep (60 s no heartbeat → offline; live jobs get a 5 min grace, then `lost`). `services/runner-rpc.ts`:
   `callRunner(runnerId, type, payload, {onEvent, timeoutMs, workflowRunId, agentRunId})`; payload stored
   redacted in `runner_jobs`. Timings injectable for tests.
4. **Runner package** `packages/runner` (`atlas-runner`): `configure` (device code, config at
   `~/.atlas-runner/<name>/config.json` mode 0600), `run` (WS client: hello/heartbeat/reconnect with
   backoff, unacked results persisted on disk and resent, same name twice refused by the server), job
   handlers `checkout.prepare`, `git.op`, `command.run`, `agent.run` (staging bundle, setup scripts,
   claude/copilot/ollama spawn or simulation when `ATLAS_AI_ENABLED` is not `true`), local MCP + API
   proxy on 127.0.0.1 (accepts only live jobs' run tokens, forwards to the server).
5. **Engine on runners.** Dispatch picks an online, non-revoked runner of the Task owner with a free
   slot and the needed capabilities (fewest live runs), pins `workflow_runs.runner_id`; no runner →
   the Task stays queued and the next Task is tried. Manual start with no runner → 409. Runner-pinned
   start continues in the background (202-style). Agent steps via `agent.run`; a lost job errors the
   step with a runner-lost marker and the run parks `runner_offline`; resume with the pinned runner
   offline is refused (409). `runner_checkouts` upserted from `checkout.prepare`. Check-in reports
   `runners_online_peak`.
6. **Web.** `/runners` (My runners: status, OS, CLIs, current jobs, Revoke, "Add runner"
   instructions), `/runners/connect` (approve a device code), Admin → Runners. Settings → Profile loses
   the workspace folder. Queue shows "Waiting for <owner>'s runner".
7. **Docs.** `.agents/` api-surface (routes, services, migration 003), data-model, architecture
   (runner flow), routes-map, page docs, coming-soon; `packages/runner/AGENTS.md`.

## Tests (test-first)

- `services/runners.test.ts`: device code → approve → token; deny; expiry; revoke; token hash only.
- `routes/runners.test.ts` + auth-matrix: public device-code routes, approve needs a session, runner
  token refused on other routes, list is personal, admin list.
- `packages/runner` vitest: config 0600, layout, git ops against a temp repo, command verdicts,
  simulated agent run, result buffer, MCP proxy token check.
- `services/runner-integration.test.ts` (§12): a real in-process `atlas-runner` over loopback WS against
  `buildApp().listen(0)`, `ATLAS_AI_ENABLED=false`: full Delivery Task on the sample repo reaches End;
  lease kill → parks `runner_offline`; drop + reconnect within grace → reattaches and finishes;
  dispatch picks only the owner's runner.
- Web: `MyRunners`, `RunnerConnect` component tests; e2e `runners.spec.ts`.
