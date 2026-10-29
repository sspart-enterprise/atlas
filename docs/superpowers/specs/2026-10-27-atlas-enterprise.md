# Atlas Enterprise: multi-user server, licenses, SSO and local runners (spec)

> Status: approved spec, 2026-10-27. Implementation starts with phase P0 (§11). Decision record: `docs/adr/0032-atlas-enterprise-multi-user.md`.

---

## 1. Context

Atlas today is a **single-Owner desktop app**. The API runs on the Owner's laptop. It spawns `claude`/`copilot`, runs git and PTYs on that machine, and keeps every credential in machine-keyed encrypted columns. There are no users, no sessions and no roles. The only identity is `settings.owner_name`, and the only gate is a shared `ATLAS_MCP_TOKEN` that G-023 already says is not a security boundary. Sharing between people is a git-repo hack: the team-config publisher/subscriber sync (ADR 0026).

**Atlas Enterprise** turns this into a product we deploy for customers, either hosted by us in the cloud or on-prem:

- **One install per customer.** Each install is one Org and one Postgres database.
- **Licenses** are named-user seats issued from our central License Portal.
- **Users** are onboarded by OIDC SSO, with just-in-time provisioning.
- **Projects are team-owned and shared by members** with roles. The publisher/subscriber sync goes away.
- **Execution moves to Runners.** A runner is a small program each user runs on their own laptop, like an Azure DevOps self-hosted agent. It connects outbound to the Org server and executes agent steps, git, scripts and terminals with **that user's local credentials** (git, `gh`, Claude/Copilot logins). If a user has two runner processes connected, two runners appear under their name.
- **Personal and team state are split cleanly.** Projects, repos, workflows, Tasks, secrets and guardrails are team-owned. Notifications, reminders, scratch pad, terminal sessions, runners and preferences are personal.

This is a **fresh product line**: the free edition is `atlas-open`. Atlas Enterprise is a fresh install with no data migration from single-user installs, which lets us re-baseline the schema.

### Decisions already made (from Q&A)

| Topic | Decision |
|---|---|
| Tenancy | One install per customer = one Org. **No `org_id` column anywhere**; the database is the tenant boundary. |
| Licensing | Named-user seats + expiry + tier, signed by the central License Portal. Runners per user are not licensed. |
| Identity | OIDC only in v1 (Entra ID, Okta, Google). JIT provisioning, group → org-admin mapping, plus a local break-glass admin. SAML and SCIM come later. |
| Dispatch | A queued Task runs **only on its owner's runners**. If none is online, it waits. |
| Git credentials | Runner-local: the user's own git, GCM and `gh` login. The server may hold an **org GitHub App** used only for server-side reads (PR state, CI). |
| Agents & workflows | Org library (agents, roles, guardrails, scripts, model registry, marketplace). Workflows are project-owned. |
| Terminal | The PTY runs on the user's runner and bytes are relayed runner ↔ server ↔ browser. Only the session owner can attach. |
| Migration | None. Fresh install, new schema baseline. |

### Defaults I chose (change before implementation if wrong)

1. Org roles are `admin | member`. Only org admins edit the org library (agents, prompts, checklists, guardrails, roles, model registry). Members read it.
2. Project roles are `admin | member | viewer`. Any org member can create a project and becomes its admin.
3. The Task owner is a human: `items.owner_user_id`. It defaults to the creator and can be reassigned by project admins. Sub-tasks inherit it. "Waiting for owner" now means waiting for the Task owner.
4. A parked run resumes when any project member with write access replies, not only the Task owner. Notifications go to the Task owner.
5. Scheduled and project-level workflows (scouts, AI Readiness) run as `workflows.run_as_user_id` (the user who enabled the schedule), on that user's runner.
6. There is a single API replica in v1. HA, meaning SSE fan-out across replicas and runner-connection routing, is out of scope.
7. Runners are called **Runners** in the UI, because "Agent" already means the AI worker definitions.
8. The License Portal is a **separate repo and service**. Customers must never receive the signing key or the portal code.

---

## 2. Architecture

```
            ┌─────────────── Sspart (us) ───────────────┐
            │  License Portal (separate repo/service)    │
            │  customers · licenses · signing key · usage│
            └──────────────▲─────────────────────────────┘
                           │ daily check-in (HTTPS, optional; offline file upload otherwise)
┌──────────────────────────┴──── Customer install (cloud or on-prem) ─────────────────────┐
│  atlas-server (one container): Fastify API + built web, one origin                      │
│   • OIDC login, sessions, RBAC, audit log, license enforcement                          │
│   • workflow engine, dispatch, Jira bridge, notifications, GitHub REST (org App)        │
│   • Runner gateway: WSS /api/runners/connect  ·  terminal relay                         │
│  Postgres 16                                                                            │
└──────────────▲───────────────────────────────▲──────────────────────────────────────────┘
               │ HTTPS (browser, cookie)        │ WSS outbound from laptop (runner token)
        ┌──────┴──────┐               ┌─────────┴─────────────────────────────────────────┐
        │  Browser    │               │  atlas-runner on user's laptop (N per user)        │
        └─────────────┘               │  workspace folder · clones/worktrees · git · gh    │
                                      │  claude / copilot / ollama · node-pty              │
                                      │  local MCP + API proxy on 127.0.0.1 (run-scoped)   │
                                      └───────────────────────────────────────────────────┘
```

**Seam.** The server keeps everything it can do without the user's machine: the graph, routing, outcome/cost/trace parsing, notifications, Jira, GitHub REST and secrets storage. The runner does everything that needs the user's files, binaries or logins. The exploration found the local-machine chokepoints are few: `spawnAgentRun`/`spawnCli`, the git ops in `services/worktree-orchestrator.ts`, `runNamedCommand`/`runProjectSetup`, and `cli-session-host`.

---

## 3. Identity, sessions and auth

### 3.1 First-run setup (replaces Onboarding)
- On first boot with no users, the server prints a one-time **setup token** to the log. This works like Jenkins's initial admin password.
- `/setup` wizard:
  1. Enter the setup token.
  2. Create the break-glass local admin (email + password, hashed with `crypto.scrypt`, no new dependency).
  3. Upload the license file, or paste a license key for an online install.
  4. Configure OIDC: issuer, client id, secret, allowed email domains, admin group claim value.
  5. Set org name and scheduling timezone.
- Replaces `pages/Onboarding.tsx`, `POST /api/settings/onboard` and the `App.tsx` onboarding gate. The gate becomes "no users → `/setup`, no session → `/login`".

### 3.2 Login
- **OIDC** with authorization code + PKCE, using the `openid-client` dependency (new; justified because hand-rolling OIDC is a security risk).
- **JIT provisioning.** First login creates the `users` row, but only if the email domain is allowed and a seat is free (§4). Otherwise the user sees a "No seat available, contact your Atlas admin" page.
- The **group claim** maps to `org_role = admin`, re-evaluated on every login.
- **Local password login** is only for break-glass admins (`users.password_hash` not null). It can be disabled once OIDC works.
- **Sessions** are a server-side `sessions` table. The cookie is `HttpOnly; Secure; SameSite=Lax`, with a 12 h idle timeout and a 7 d max. Logout deletes the row. Deactivating a user deletes their sessions and revokes their runners.

### 3.3 Request principal (replaces `plugins/mcp-auth.ts` gate)
A global `onRequest` hook resolves exactly one principal, or returns 401. **GETs are no longer open.**

| Principal | Credential | Used by |
|---|---|---|
| `user` | session cookie | browser |
| `runner` | `Authorization: Bearer <runner token>` (hash stored) | runner gateway WSS and runner REST calls |
| `run` | short-lived signed **run token** `{run_id, agent_id, user_id, project_id, exp}` | agent MCP and `.atlas/scripts` calls, through the runner's local proxy. Scope: that project only. |

- CSRF protection on writes is `SameSite=Lax` plus an `Origin` check against the configured public URL.
- `ATLAS_MCP_TOKEN`, `ATLAS_MCP_TOKEN_OPEN`, `ATLAS_LAN_ACCESS`, `utils/lan-origins.ts` and the `Sec-Fetch-Site` logic are deleted.
- `services/request-actor.ts` (`x-atlas-agent-id`, which is self-declared) is replaced by the principal. Agent identity comes from the run token, so it can no longer be spoofed. This fixes the attribution problems documented in the IComment section of `.agents/data-model.md`.
- SSE `/api/events` and the terminal WebSocket require a session, and the WebSocket additionally requires session ownership.

### 3.4 Audit log
`audit_log(id, user_id, runner_id, action, target_type, target_id, detail jsonb, ip, created_at)` records:
- login and logout
- user activation, deactivation and role changes
- project membership changes
- license and SSO changes
- secret creation, update and deletion (key only, never the value)
- service credentials
- runner registration and revocation
- workflow start, stop and override status changes
- project deletion

Admins see it at **Admin → Audit log**. It is append-only.

---

## 4. Licensing

### 4.1 License format
A signed token (Ed25519 via `node:crypto`, no dependency) with this payload:
```
{ license_id, customer_name, org_name, tier, seats, features[], issued_at, expires_at,
  mode: "online" | "offline", install_id? }
```
- The **License Portal public key is compiled into the server build**.
- The token is stored in `org_settings.license`. It is verified at boot and on every change, and the result is cached in memory.

### 4.2 Enforcement (server side)
- **Seats** = count of `users.status='active'`.
  - A new login fails with "no seat" when the count is ≥ `seats`.
  - Admins free seats by deactivating users. Deactivated users keep their history, attribution and owned Tasks; admins reassign the Tasks.
- **Expiry.** From 30 days before `expires_at`, admins see a banner. Past expiry there is a **14-day grace period** with a banner for everyone. After grace the install is **read-only**:
  - no new workflow runs, terminal sessions or runner jobs
  - data stays readable and exportable
  - admins can still upload a new license
  - Customer data is never locked away.
- **Tier/features** gate Enterprise-only surfaces through a single `hasFeature(name)` helper. v1 ships one tier, so the gate exists but nothing branches yet beyond seats and expiry.

### 4.3 Check-in (online mode)
- Once a day the server sends `POST {portal}/v1/check-in` with `{license_id, install_id, version, active_users, runners_online_peak}`.
- The response is the latest signed license. This is how seat increases, renewals and revocations from the central dashboard reach the install without anyone touching it.
- If the portal is unreachable, the last valid license keeps working until it expires. Check-in never blocks the product.
- **Offline mode** (air-gapped on-prem): the admin uploads a renewed license file, and **Admin → License** offers a usage-report export for the customer to send us.

### 4.4 License Portal (separate repo, minimal v1)
- Data: `customers`, `licenses` (seats, tier, expiry, mode, revoked), `installs` (`install_id`, last check-in, version, usage).
- Admin UI for Sspart staff: create a customer, issue, extend or revoke a license, download a license file, and view installs and seat usage.
- Endpoints: `POST /v1/check-in`.
- The signing private key lives only here (KMS or vault).
- Hosted by us. Its own spec follows once this one is approved; this spec only fixes the license format and the check-in contract.

---

## 5. Authorization model

### 5.1 Roles

| Capability | Org admin | Org member | Project admin | Project member | Project viewer |
|---|---|---|---|---|---|
| Users, seats, SSO, license, org settings, audit log | ✓ | | | | |
| Org library: agents, prompts, checklists, roles, guardrails, guardrail scripts, model registry, marketplace install/publish | ✓ edit | read | | | |
| Org service credentials (GitHub App), Jira connection, org shared secrets | ✓ | | | | |
| Create project | ✓ | ✓ | | | |
| Project settings, repos, members, project secrets, guardrails, Jira sources, workflows edit, delete project | ✓ (implicit on all projects) | | ✓ | | |
| Create/edit Tasks and sub-tasks, comment, reply (resumes parked runs), queue a Task to a workflow, start a run on a Task they own, terminal sessions on the project | ✓ | | ✓ | ✓ | |
| Stop or override any run on the project, reassign Task owner | ✓ | | ✓ | own Tasks only | |
| Read everything in the project (runs, diffs, logs, analytics) | ✓ | | ✓ | ✓ | ✓ |

*Owner ruling 2026-10-29:* analytics **spend** is narrower than the row above. A user sees their own spend plus every project owned (project admin) by them or anyone below them in the reporting line (`users.manager_id`, set in Admin → Users). Org admins see all.

### 5.2 Enforcement pattern (one helper, applied everywhere)
- `services/authz.ts`:
  - `requireOrgAdmin(req)`
  - `requireProjectRole(req, projectId, min)`
  - `visibleProjectIds(user)`, a Kysely subquery for list filters
- Item, run and comment routes resolve `project_id` from the target row before checking.
- **Every list or aggregate query** filters by `visibleProjectIds`. This covers Tasks, search, queue, dashboard, analytics, counts and notifications.
  - This is the riskiest sweep. A test enumerates every registered GET route and asserts that a non-member gets 403/404 or an empty list (§10).
- **SSE filtering.** Each connection keeps its user, and `broadcastSSE` filters per event:
  - events with `projectId` go only to members
  - events with `userId` go only to that user
  - events with neither go only to admins
- **Sweep required.** All 81 `broadcastSSE` call sites must carry `projectId` or `userId`. `SSEEvent` gains `userId`. Raw output events (`agent_output`, `clone_output`) are member-only.

---

## 6. Data model (new baseline)

A fresh install lets us **squash to a new baseline** (the ADR 0019/0025 pattern) instead of adding deltas. The table below lists changes against today's schema. There is no `org_id` anywhere.

### 6.1 New tables
| Table | Columns (key) |
|---|---|
| `users` | `id, email UNIQUE, display_name, accent_color, oidc_subject UNIQUE NULL, password_hash NULL, org_role (admin\|member), status (active\|deactivated), last_login_at, created_at`, plus personal prefs moved from `settings`: `notify_provider, notify_token_enc, notify_chat_id, notify_webhook_enc, notify_event_toggles jsonb, quiet_hours_from/to/enabled, timezone, terminal_idle_notify_seconds` |
| `sessions` | `id_hash PK, user_id, created_at, last_seen_at, expires_at, ip, user_agent` |
| `project_members` | `project_id, user_id, role (admin\|member\|viewer)`, PK on the pair |
| `runners` | `id, user_id, name, hostname, os, version, capabilities jsonb, workspace_path, token_hash, max_parallel_jobs (default 2), status (online\|offline), last_seen_at, revoked_at, created_at`; UNIQUE `(user_id, name)` |
| `runner_checkouts` | `runner_id, repo_id, path, clone_status, last_fetch_at`, PK on the pair. Replaces `project_repos.git_path`/`clone_status`; each runner clones lazily on its first job. |
| `runner_jobs` | `id, runner_id, type, status (queued\|sent\|running\|done\|failed\|lost\|cancelled), payload_redacted jsonb, result jsonb, workflow_run_id, agent_run_id, cli_session_id, created_at, started_at, finished_at`. Used for audit, resend after reconnect, and the UI's "what is my runner doing". |
| `audit_log` | see §3.4 |
| `org_settings` (singleton) | Replaces `settings`: `org_name, public_url, scheduling_timezone, license, license_status, install_id, oidc_issuer, oidc_client_id, oidc_client_secret_enc, oidc_allowed_domains[], oidc_admin_group, local_login_enabled, vapid_public_key, vapid_private_key_enc, guardrails_published_at` |

### 6.2 Changed columns
| Table | Change |
|---|---|
| `items` | **+`owner_user_id`** (Tasks; FK users), **+`reporter_user_id`** (null = agent-reported, then `reporter_agent_id`) |
| `comments` | `author` CHECK becomes `user\|agent`, **+`author_user_id`**. Code that tested `author==='owner'` now tests `author==='user'`: `comments.ts:178`, `history-prune.ts`, `agent-memory.ts:381`, `prompt-builder.ts:182`, `jira-sync.ts:1253` (which renders the user's display name). |
| `issue_events` | **+`actor_user_id`** (null + null agent = system) |
| `workflows` | **+`run_as_user_id`** (needed for `trigger='schedule'` and `input_kind='none'`) |
| `workflow_runs` | **+`started_by_user_id`, +`runner_id`** (the run is pinned to one runner for life, because its worktree is there) |
| `agent_runs` | **+`runner_id`, +`triggered_by_user_id`** (gives per-user cost analytics for free) |
| `agent_prompt_versions` | `edited_by` text becomes **`edited_by_user_id`**. `marketplace.hasOwnerEdit` (`marketplace.ts:700`) becomes `edited_by_user_id IS NOT NULL`. |
| `notifications` | **+`user_id` NOT NULL** (recipient). Fan-out inserts one row per recipient; `read_at` and delivery state become per-user for free. |
| `push_subscriptions`, `reminders`, `scratch_pad` | **+`user_id` NOT NULL**; queries are scoped to the user |
| `cli_sessions` | **+`user_id`, +`runner_id`**. `credential_id` is dropped. |
| `jira_sources` | **+`owner_user_id`** (the owner of the Tasks it imports) |
| `published_workflows` | **+`published_by_user_id`** |
| `credentials` | Becomes **org service credentials**: kind `github_app` (and `pat` for a service account), used **only server-side** for GitHub REST (PR state, CI, App token mint). `human_name/email/gh_login` are dropped, because identity now comes from the user's local git and `gh`. `project_repos.credential_id` stays and means "token the server uses to read this repo's PRs/CI". |
| `project_repos` | `git_path` and `clone_status` are dropped (moved to `runner_checkouts`) |
| `workflow_run_events.park_kind` | **+`runner_offline`** |

### 6.3 Removed
- `team_config` table, `team_managed` columns, `services/team-config.ts`, `routes/team-config.ts`, the Team config tab, and ADR 0026, which becomes superseded. Shared projects replace all of it.
- `settings.workspace_path` and `owner_name` move to the runner and `users` respectively. `constitution_md` has no reader, so it is deleted.
- `project_schedules` + auto-fetch runner + schedule registry. Every runner job already fetches before working; auto-fetch made sense for one Owner's checkout and makes none for N runners.
- `secrets-bundle.ts` export/import. It existed only to move secrets between machines; the server now holds them.
- `routes/fs.ts` folder picker on the server. It becomes a runner RPC (§7.5).

### 6.4 Shared package (`@atlas/shared`, protected)
This spec **asks owner approval to change `@atlas/shared`**:
- new types: `IUser`, `IProjectMember`, `IRunner`, `IRunnerJob`, `IOrgSettings`, `ILicenseStatus`, `IAuditEntry`
- changed: `ISettings` splits into `IOrgSettings` + `IUserPreferences`; `IComment.author`; `ITask.owner_user_id`; `SSEEvent.userId`; `WORKFLOW_PARK_KINDS += runner_offline`; delete `ITeamConfig`
- the runner protocol message types (§7.3) live in `packages/shared/src/runner-protocol/`, because both api and runner import them
- the status machine is unchanged

---

## 7. Runners

### 7.1 Package and distribution
- **New package `packages/runner`** (approval needed per AGENTS.md "do not create new packages without asking").
  - It is a Node CLI, `atlas-runner`.
  - The execution code **moves** there from `packages/api/src/services`: spawn and CLI args, isolation, ollama env, worktree orchestrator, git auth/env, verification-gate command runner, project-setup runner, worktree staging writers, cli-session-host, terminal-screen-state, transcript reading, commit verifier, changed-files, and agent-test workspace.
  - The server keeps the parsers (cost, outcome, trace) and the engine.
- **Distribution:** the server serves `GET /runner/atlas-runner.tgz`, matching its own version, and users run `npm i -g https://atlas.acme.com/runner/atlas-runner.tgz`.
  - This needs Node on the laptop, which developers running Claude Code already have. `node-pty` ships prebuilt binaries.
  - A standalone executable and an OS service installer come later.
- **Version skew:** the runner sends its version on connect. The server refuses incompatible major versions with an "update your runner" message plus the download URL.

### 7.2 Registration (device-code flow, no copy-pasted secrets)
```
$ atlas-runner configure --url https://atlas.acme.com --name laptop --workspace D:\atlas-work
  → Open https://atlas.acme.com/runners/connect and enter code  KQ7M-2XPD
  (user approves in browser — already SSO'd — "Connect runner 'laptop' to <your name>?")
  → runner receives a long-lived runner token, saved to ~/.atlas-runner/<name>/config.json (0600)
$ atlas-runner run --name laptop      # connects, shows "online" under the user in the UI
```
- Each configured name is one runner. Two terminals running two names give two runners under the user, which matches the requested behaviour. Starting the **same** name twice is refused ("already connected") because its workspace and locks are single-owner.
- The **workspace folder** is runner configuration: where its clones and worktrees live. It replaces `settings.workspace_path`.
- Users see their runners on **My runners**: status, OS, CLIs found, current jobs, and Revoke. Admins see all runners on **Admin → Runners**.
- Pending device codes live in memory with a 10-minute TTL. A restart only means trying again.

### 7.3 Protocol (one outbound WSS per runner)
- The runner opens `wss://…/api/runners/connect` with `Authorization: Bearer <runner token>`. Messages are JSON; PTY bytes travel as binary frames prefixed with the session id.
- Runner → server:
  - `hello {version, os, capabilities:{claude, copilot, ollama, gh, git, versions, logged_in}, live_jobs[], live_sessions[]}`
  - `heartbeat {live_jobs[], live_sessions[]}` every 15 s
  - `job.event {job_id, stream, lines[]}`
  - `job.result {job_id, ok, result | error}`
  - `pty.data`
  - `session.status`
- Server → runner:
  - `job.start {job_id, type, payload}`
  - `job.cancel {job_id}`
  - `pty.input`
  - `session.control {start|resume|pause|kill}`
  - `ack`
- **Durability:** a runner buffers unacknowledged `job.result` messages on disk and resends them on reconnect. The server treats `job_id` as idempotent.
- **Lease:** a runner with no heartbeat for 60 s goes `offline`. Its live jobs get a 5-minute grace period to reattach, which covers laptop sleep and Wi-Fi blips. After grace, a job becomes `lost`, the step is reported to the engine through the existing `onStepFinished` error path, and the run parks with `park_kind='runner_offline'`.
- This **replaces** the in-memory liveness used today:
  - `failOrphanedRuns` (`main.ts`), which used `runOutputRegistry` membership
  - `failOrphanedCliSessions`
  - the `sweepStuckRuns` heuristic

### 7.4 Job types
| Job | Payload (server → runner) | Result / stream | Replaces |
|---|---|---|---|
| `checkout.prepare` | repos (url, default branch, name), branch, layout single/multi, pushUpstream | progress lines; `{paths, freshlyCreated}` | `prepareWorktree` + `ensureWorktree` + lazy clone (`clone-runner`) |
| `agent.run` | run id, cli/model/effort, isolation flag, **staging bundle** `{relPath: content}` + home-dir files + attachments, setup script **with secrets substituted** + redaction list, skipSetup, run token for MCP | setup result; output lines (→ `agent_output` SSE + `output_text` flush); `{exit, transcript_tail}` | `spawnAgentRun` after its INSERT, `stageCliWorktree`, `runProjectSetup`, `spawnCli`, `finalizeAfterCli` |
| `command.run` | cwd (repo/checkout), command, timeout, redaction list | `GateResult` + full log | `runNamedCommand` (Script steps), agent-test check script |
| `git.op` | `commitPending \| hasChanges \| push \| openPr \| cleanup \| removeTaskCheckouts \| verifyCommits \| diff \| diffFile \| status \| head \| porcelain` | structured result | the git parts of `deliver`, `cleanupWorktreeAfterPush`, commit verifier, diff routes, preflight-stop |
| `repo.op` | `refresh` (was reclone), `purge`, `testWorkspace.open/collect`, `verifyLocalClone` | progress + result | reclone/delete runners, `agent-test-workspace`, connect-existing-clone |
| `terminal` | start/resume/pause/kill, cwd, cli, model, session id, staging bundle | PTY bytes; the runner keeps the headless mirror and serves the attach snapshot; on close, uploads the transcript JSONL | `cli-session-host`, `terminal-screen-state`, `ingestTranscript`'s home-dir reads |
| `prompt.oneshot` | prompt, cli, model | text | agent memory regeneration (`spawnClaudeForMemory`), test judge (`spawnJudge`) |
| `local.rpc` | `probe`, `fsList`, `reveal(path)` | result | `/api/cli-availability`, `/api/fs/*`, the reveal route |

**PR creation.** `openPr` runs on the runner with the user's `gh` login, so PRs are authored by the human. If the project's repo has an org GitHub App credential, the server can open the PR over REST instead; that is a per-repo choice, with runner `gh` as the default. `fetchGithubPrTitle` (the host `gh` CLI) is replaced by the existing REST `fetchGithubPr`.

### 7.5 Engine changes (keep the shape, swap the transport)
- New `services/runner-rpc.ts`: `callRunner(runnerId, type, payload, {onEvent, timeoutMs}) → Promise<result>`.
  - The workflow engine keeps its current `await ensureWorktree(...)` style. Those functions become thin wrappers that call the run's pinned runner, so the engine control flow and its tests change minimally.
  - A server restart drops in-flight promises. `reconcileWorkflowRuns` (which parks a running run with no live step after 10 minutes) is the existing backstop; on reconnect, the runner's resent `job.result` is applied if the run is still waiting at that node.
- **Dispatch** (`tickWorkflowDispatch` / `kickWorkflowDispatch`):
  - The candidate Task's `owner_user_id` must have an **online, non-revoked runner** with the capabilities the workflow's agents need (CLI dialects, plus `gh` when `raises_pr`) and a free slot under `max_parallel_jobs`.
  - Among those, pick the runner with the fewest live jobs and pin it to `workflow_runs.runner_id`.
  - If there is none, the Task stays queued, and the Queue page shows "Waiting for <owner>'s runner".
  - ADR 0029's one-Task-per-repo rule stays **global**, so two users' Tasks never race the same repo into conflicting PRs.
- **Resume** of a parked run needs its pinned runner online. Otherwise the resume is held and the run shows "Waiting for runner <name>". Moving a run to another runner is out of v1: the branch is not pushed until End.
- **Long git ops leave the request path.** Workflow start, stop, resume, terminal create and terminal stop return `202` and report progress over SSE, because a remote job cannot be awaited inside an HTTP request. The web already reacts to `workflow_run_updated` and `cli_session_status`.
- `withProjectGitLock` moves into the runner, keyed by repo id per runner, since the clone is local now. The server keeps the DB unique indexes, which are unchanged.

### 7.6 Credentials and secrets on the runner
- **Git.** The runner uses the user's own git credential helper and `gh` login. `gitInvokeEnv`'s GCM lockout and the temp `http.extraheader` config are removed **on the runner path**, and commit identity is the user's own `user.name`/`email`. `GIT_TERMINAL_PROMPT=0` stays, so a missing login fails fast and does not hang. The runner's `probe` reports `git`/`gh` auth status, so the UI can say "Your runner isn't logged into GitHub".
- **AI CLIs.** The user's own `claude` / `copilot` login, or local Ollama (`ATLAS_OLLAMA_BASE_URL` becomes a runner config value). Cost rolls up per user through `agent_runs.triggered_by_user_id`.
- **Project and org secrets** (`project_env_vars`, `environment_secrets`):
  - They are encrypted on the server with `ATLAS_MASTER_KEY`, a deployment secret (env var or k8s secret). This replaces the machine-id-derived key in `services/crypto.ts`.
  - They are sent **in the job payload only**: for setup scripts, and as the output-redaction list.
  - They are never written to `runner_jobs.payload_redacted` and never persisted on the runner beyond the job's temp files, which are deleted on finish as today.
  - This is a stated trade-off: **any project member's runner can obtain the project's secrets**. Only project admins can view or edit them in the UI.
- **Run token.** The runner hosts the local MCP + API proxy on `127.0.0.1:4500` (`/mcp`) and on a local `ATLAS_API_URL` port. The proxy forwards to the server with the job's **run token**, which pins agent identity and scopes access to the run's project. It keeps `.atlas/scripts` validators and the `atlas` entry in users' `~/.claude.json` working unchanged. The run token expires when the job ends. Terminal sessions get a session-scoped token tied to the user.

---

## 8. Personal vs team state (the "single source of truth" split)

| Scope | What |
|---|---|
| **Org** (admins) | `org_settings` (SSO, license, timezone, VAPID), users, audit log, agents + checklists + prompt versions + memory, roles, `guardrail_rules`, `guardrail_scripts`, `cli_models`, marketplace + published workflows, org shared secrets, service credentials, Jira connection (`jira_config`, a service account; write-backs prefix the acting user's name) |
| **Project** (members) | project, `project_members`, repos, project env secrets, project guardrails + scripts, Jira sources, workflows, Tasks/sub-tasks, comments, events, links, external links, workflow runs, agent runs, gate results, agent tests |
| **Personal** (one user) | profile + preferences (name, accent, timezone, notification channel + toggles, quiet hours, terminal idle), notifications (recipient rows), web-push subscriptions, reminders, scratch pad, runners + their checkouts, terminal sessions, local git/AI credentials (on the laptop, never on the server) |

**Personal views** that change meaning:
- "My tasks" / "assigned to me" means `owner_user_id = me`. Today it means `assignee_agent_id IS NULL`.
- Dashboard "Needs you" means parked runs on Tasks I own, plus notifications addressed to me.
- Search `owner = me` uses the real user.
- The "My queue" chip filters to my Tasks.

**Agent memory** stays org-level per agent, as today. Its known cross-project leakage (memory is learned in one project and read in all) is accepted for v1; keying it per project is a later decision.

---

## 9. Web UI changes

- **New pages:**
  - `/setup` (first-run wizard)
  - `/login`
  - `/runners` (My runners + "Add runner" instructions)
  - `/runners/connect` (device-code approval)
  - `/admin/*`: Users & seats, SSO, License, Org settings, Runners (all), Service credentials, Audit log
  - Project Detail **Members** tab
  - user menu in the sidenav footer (profile, preferences, logout), replacing the owner chip
- **Removed or moved:**
  - Onboarding
  - Settings → Team config
  - Settings → Profile workspace folder and Reset workspace
  - Settings → Environment (deployment env lives in the container now)
  - Credentials page (becomes Admin → Service credentials)
  - Standalone terminal's server folder picker (it lists the runner's folders through `local.rpc`)
- **Settings becomes "Preferences"** (personal: profile, notifications, quiet hours). Org-level tabs (Model registry, Shared secrets, Jira connection) move under Admin and are hidden from members.
- **Role-aware UI:** controls the user lacks permission for are hidden, not greyed out, matching the status-picker rule.
- **People pickers** for Task owner and project members.
- **Copy:**
  - Every `settings?.owner_name ?? 'Owner'` (about 12 call sites) becomes real user names.
  - Activity shows who did what.
  - The "Owner" node and status labels read "Task owner".
  - Personal surfaces stay first person ("My tasks"); project surfaces use team language.
  - `AGENTS.md` "Single-owner, no multi-user" rule and `.agents/glossary.md` "Owner" are rewritten.
- **New empty and error states:** "No runner online. Start `atlas-runner run` on your machine", "Your runner isn't logged into GitHub/Claude", "No seat available", "License expired: read-only".

---

## 10. Deployment

- **Server image:** one `Dockerfile` (new). It builds web and serves the static bundle from Fastify (`@fastify/static`) on **one origin**, which removes CORS and the Caddy local-CA path. It also builds the API.
  - The API binds `0.0.0.0` inside the container.
  - Config comes from env: `DATABASE_URL`, `ATLAS_PUBLIC_URL`, `ATLAS_MASTER_KEY`, `ATLAS_LICENSE_PORTAL_URL`, and an optional `ATLAS_LICENSE`.
  - TLS terminates at the customer's ingress or load balancer. This is documented, not built.
- **On-prem kit:** `deploy/docker-compose.yml` (atlas + postgres + volume) plus an install doc. A Helm chart comes later.
- **Cloud-hosted:** the same image, one deployment and database per customer.
- **Migrations:** the new baseline runs at container start (`db:migrate`). ADR 0019's no-op rollback is accepted again: the backup/restore runbook is the rollback.
- **Removed:** `ATLAS_ENV` dev/prod dual-stack scripts are kept for development only. `bootstrap.sh`/`.ps1` MCP-registration steps move into `atlas-runner configure`, which registers the `atlas` MCP entry pointing at the runner's local proxy.

---

## 11. Implementation phases (each one is a mergeable PR series)

1. **P0 Foundations:**
   - new baseline schema (§6)
   - `users`/`sessions`, setup wizard, break-glass login, OIDC
   - principal hook, which deletes `mcp-auth`, LAN origins and the token
   - audit log
   - `ATLAS_MASTER_KEY` crypto
   - server Dockerfile
2. **P1 Licensing:** license verify, seats at login, expiry and read-only mode, check-in client, Admin → License. The Portal follows in its own repo and spec.
3. **P2 Team model:**
   - `project_members` + `services/authz.ts` applied to every route
   - list filtering
   - SSE filtering (sweep of the 81 call sites)
   - personal tables (`user_id` on notifications, push, reminders, scratch pad)
   - `owner_user_id`, comment/event authorship
   - delete team-config
   - UI: login, user menu, Members tab, Admin pages, copy sweep
4. **P3 Runner core:**
   - `packages/runner` and the protocol types in shared
   - device-code registration, gateway, heartbeat/lease, `runner_jobs`
   - move execution code
   - `runner-rpc.ts` wrappers in engine and git paths
   - owner-runner dispatch, run tokens + local MCP proxy, `runner_checkouts`
   - My runners page
5. **P4 Remaining execution on the runner:** terminal relay (and the standalone terminal through runner fs RPC), ad-hoc Run-now, agent tests + judge, memory regeneration, reveal, cli-availability.
6. **P5 Cleanup and docs:**
   - delete auto-fetch, the server `fs` routes and the secrets bundle
   - update `.agents/*` (architecture, data-model, api-surface, routes-map, every touched page doc) and AGENTS.md domain rules
   - supersede ADR 0026
   - runner download endpoint, on-prem compose + install guide

Each phase updates `.agents/` in the same change, per AGENTS.md.

---

## 12. Verification

- **API integration (vitest, real Postgres):**
  - auth matrix: no session → 401; viewer write → 403; non-member read → 404/empty. A **route-enumeration test** walks every registered route so new routes can't skip authz.
  - seat limit at login; expiry → read-only; license signature tamper → rejected (test keypair)
  - SSE: a member receives project events and a non-member receives none
- **Runner integration:**
  - tests start a **real `atlas-runner` in-process**, connected to the test server over loopback WSS, with `ATLAS_AI_ENABLED=false` (simulated runs). A full Delivery-workflow Task runs end to end against the local sample repo (`test-project.ts`) and reaches End.
  - lease: kill the runner mid-step → the run parks `runner_offline`; reconnect within grace → it reattaches
  - dispatch only picks the Task owner's runner
- **E2E (Playwright):**
  - log in through the break-glass local account (the OIDC flow is covered by an integration test against a mock issuer)
  - two users, one shared project: user A creates a Task, user B is a viewer and cannot queue it
  - A's runner executes the run, and B sees live progress
  - terminal relay attach
- **Manual:**
  - `docker compose -f deploy/docker-compose.yml up` on a clean machine → `/setup` → license upload → OIDC against a real Entra/Okta dev tenant
  - two laptops with runners; check that two runners show under one user
- `pnpm gate` stays green throughout.

---

## 13. Risks and open items (to settle during implementation, not blockers)

- **Secrets reach member laptops** through setup scripts (§7.6). Mitigation: scripts get only the keys they reference, documented clearly. A later option is a "server-hosted runner pool" for sensitive projects.
- **A pinned run's runner can vanish for days** (laptop off). The run parks; the admin's only action in v1 is stop. "Move run to another of the owner's runners" (push branch, re-checkout) comes later.
- **Single replica.** In-memory SSE set, dispatch chain and runner sockets: HA needs pg LISTEN/NOTIFY fan-out and a sticky runner gateway.
- **Non-GitHub git hosts** (Azure Repos, GitLab) remain unsupported for PRs, as today.
- **Org library edits by members only** if a "library maintainer" role turns out to be needed.
- **The License Portal spec** is a separate document.
