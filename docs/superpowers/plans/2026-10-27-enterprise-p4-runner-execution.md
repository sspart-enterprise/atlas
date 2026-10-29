# Atlas Enterprise P4 — Remaining execution on the runner (plan)

Spec: `docs/superpowers/specs/2026-10-27-atlas-enterprise.md` §11 item 5, and the sections it points at:
§7.3 (protocol: `pty.data`, `pty.input`, `session.status`, `live_sessions`), §7.4 (job types `terminal`,
`prompt.oneshot`, `local.rpc`, `repo.op`), §7.6 (session-scoped terminal token, the user's own git), §9
(standalone terminal lists the runner's folders; "No runner online" states). ADR 0032 approves the
`@atlas/shared` protocol additions. P3 built the gateway, `callRunner`, `runner_jobs`, `ATLAS_EXECUTION`.
Ledger: `.superpowers/sdd/2026-10-27-enterprise-p4-runner-execution/progress.md`. Test DB `atlas_test_p4`.

## Shape

- Same switch as P3: `ATLAS_EXECUTION=runner` (default) sends the work below to **the caller's runner**;
  `local` (vitest, e2e) keeps today's in-process path untouched. A terminal session executes remotely iff
  `cli_sessions.runner_id` is set; an agent test iff `agent_test_runs.runner_id` is set.
- One helper picks the runner: `userRunner(userId, runnerId?)` in `runner-exec.ts` — the named runner
  (must be the caller's, online, not revoked) or the caller's online runner with the fewest live jobs;
  none → 409 `No runner online. Start \`atlas-runner run\` on your machine.` (`details.code = 'no_runner'`).

## Tasks

1. **Shared + schema.** Job types `terminal | prompt.oneshot | local.rpc | repo.op` with payload/result
   types; messages `pty.data` / `session.status` (runner → server) and `pty.input` / `pty.attach` /
   `pty.detach` (server → runner); `IAgentRunPayload.cwd`; `runner_id` on `CliSessionCreateSchema`,
   `CliSessionStandaloneCreateSchema`, `ICliSession`; `IAuthConfig.execution`. Migration
   `004_runner_execution.ts`: `cli_sessions.runner_id`, `agent_test_runs.runner_id`, `runner_jobs.type`
   CHECK widened. `db/types.ts`.
2. **Runner package.**
   - `terminal.ts` — PTY host (node-pty + headless xterm mirror, copied from the server's
     `cli-session-host` / `terminal-screen-state`): start/resume/pause/kill, per-viewer attach snapshot,
     input, auto-prompt, idle detection (`session.status idle`), exit (`session.status exited`), transcript
     read on kill. The PTY gets `ATLAS_API_URL` + the session token and a `--mcp-config` for the local proxy.
   - `oneshot.ts` — `prompt.oneshot` (claude `--print`, text or stream-json); simulated runner answers
     `{simulated: true}`.
   - `local-rpc.ts` — `fs.list | fs.stat | fs.join | fs.home | reveal`.
   - `repo-op.ts` — `testOpen | testCollect | testScript` (agent-test workspace on the runner's clone).
   - `git.ts` — `git.op exec` (any git argv in the checkout; never rejects, returns code/stdout/stderr).
   - `client.ts` — wires the job types and messages; `live_sessions` in hello/heartbeat.
3. **Server: terminal relay.** `services/terminal-relay.ts` (viewer registry, `pty.data` fan-out,
   `pty.input` forward, exit/idle/not-live handling, reconcile on hello, close viewers when the runner
   drops). `services/cli-sessions-remote.ts` holds the runner branch of each `/api/cli/sessions` route
   (create: `checkout.prepare` + staging bundle + setup + `terminal start`; standalone: `terminal start`
   on a runner folder; pause/resume/stop/delete; preflight/diff via `git.op exec` through a seam in
   `worktree-diff.ts`). `services/session-token.ts` mints `ats_` tokens (live while the session is
   active); the principal hook resolves them as a `run` principal for the session's user. Boot sweep skips
   runner-pinned sessions.
4. **Server: other paths.** `POST /api/run` on the caller's runner (`spawnAgentRunOnRunner` without a
   workflow run); agent tests (`repo.op` open/collect/script, the run with `cwd`, judge via
   `prompt.oneshot` on the test's runner); memory regeneration via `prompt.oneshot` (manual: caller's
   runner; after a run: that run's runner; none → skipped); reveal via `local.rpc reveal`;
   `/api/cli/availability` from the caller's runners' hello capabilities; new
   `GET /api/runners/:id/fs` (own runner only) for the folder picker; `IAuthConfig.execution`.
   One authz rule per new route.
5. **Web.** `FolderPicker` takes an `fs` source; `StartStandaloneSessionDialog` and `StartSessionDialog`
   pick a runner in runner mode, list the runner's folders, hide the credential picker, and show
   "No runner online" with the start disabled.
6. **Tests.** Runner package unit tests for `local.rpc`, `repo.op`, `git.op exec`, `prompt.oneshot`
   (simulated). `runner-integration.test.ts` gains: Run-now; terminal project session (create → attach
   over WS → input → pause → resume → stop with transcript) and standalone session on a runner folder;
   folder listing; reveal; cli availability; agent test (open/collect/judge on the runner); memory
   regeneration. Route tests for the new route + auth matrix. Web tests for the dialogs/picker.
7. **Docs.** `.agents/` api-surface, architecture, data-model, coming-soon, page docs for Terminal;
   runner `AGENTS.md`.

## Not in P4 (P5)

Deleting the server `fs` routes, auto-fetch, secrets bundle, server-side duplicate execution modules and
adding the runner download endpoint.
