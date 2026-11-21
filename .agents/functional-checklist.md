# Functional checklist

Per-route checks for **data correctness**, not rendering. The repo already has
render coverage: 35 page specs, 30 modal specs, a route-level visual walker, and
`FUNCTIONAL=1 pnpm e2e:functional`, which asserts every button has an accessible
label and every link has a real `href`. None of that asserts that what the UI
shows matches what the server stored.

That gap is where the 2026-09-12 bug report lived. All three reported bugs
rendered fine, had labelled buttons, and typechecked:

| Reported symptom | Actual defect | Check class it belongs to |
|---|---|---|
| Eye icon never re-reveals a saved secret | Eye toggled the input `type` over a field the API never populates; no reveal call | **1 — Round-trip** |
| Comment author shows the literal "Agent" | `comments.agent_id` written null; no identity on the MCP write path | **2 — Attribution** |
| Some marketplace agents never reach /agents | Install skipped `assertModelInRegistry`, died on `agents_cli_model_fk`; the reason was discarded client-side | **3 — List membership** |

Two structural reasons they survived, worth knowing before adding a test:

- **Web unit tests mock the API.** `CredentialsTable.test.tsx` mocks a non-null
  `token_fingerprint`; the real API nulled it on every read. api/web contract
  drift is invisible to vitest. A component test alone never closes a contract
  bug — pair it with a route test or an e2e assertion.
- **e2e specs stop at open/close.** `e2e/pages/credentials.spec.ts` (37 lines)
  never saves a credential and never reads one back.

Triage against [`coming-soon.md`](coming-soon.md) first — no control toasts or
sits disabled on purpose today; anything that does is a bug unless listed there.

---

## The six check classes

Apply to every route. Route sections below list only what is route-specific.

1. **Round-trip** — write a value, hard-reload, read it back. Does what you
   typed come back? Secrets need their reveal endpoint, not an input `type`
   flip.
2. **Attribution & joins** — every name, avatar, author, assignee and count
   rendered from an FK resolves to a real row. A hardcoded literal where a
   field belongs (`'Agent'`, `'PAT'`) is this class of bug. Grep the component
   for string literals that look like data.
3. **List membership** — anything created, installed or imported appears in the
   list that claims to show it, after invalidation AND after a hard reload. When
   a write fails, the UI names which item failed and why — never a bare count.
4. **Transition legality** — only valid next statuses are offered, and invalid
   ones are absent (not greyed). Always from `getValidNextStatuses()`; never a
   status list hardcoded in a component. **Swept 2026-09-12** — see
   *Transition legality* below for what "valid" means once the Owner override
   and the open-children rule are both in play.
5. **Cross-page propagation** — after a mutation, the sidenav badge, dashboard
   KPIs, search, queue and notifications agree without a manual refresh. SSE
   invalidation map: `api-surface.md` → *Web invalidation map*.
6. **Error / empty / loading** — all three non-happy states render, and a failed
   mutation surfaces visibly. A `throw` inside an async click handler is an
   unhandled rejection with no UI at all — check for it.

---

## Golden path (Atlas Enterprise) — walk this before every release

The product promise: an admin gets the org running in about 10 minutes, a member asks for work, it runs on
the member's own runner, and the member only reviews and merges the PR. Walk it on a clean
`scripts/docker-drill.sh install` stack with one real runner. Every step names its pass
condition and the automated test that proves it, or **GAP** where none does.

| # | Step | Who | Pass when | Proven by |
|---|---|---|---|---|
| G1 | `docker compose up` with `.env` (`ATLAS_MASTER_KEY`, `ATLAS_PUBLIC_URL`, `POSTGRES_PASSWORD`) | admin | a missing var fails at compose/boot with its name; healthcheck goes green; the setup token is in `docker logs` | `docker-drill.sh` install |
| G2 | `/setup` stepper: token → break-glass admin → licence → SSO → org name + timezone | admin | lands signed in at `/`; a second `POST /api/setup` is 409; a mismatched `ATLAS_PUBLIC_URL` shows "Cross-origin request rejected" (documented in install.md §9) | `e2e/global-setup.ts` (every e2e run walks the stepper in a browser: token → admin → skip licence/SSO → org), `e2e/pages/setup-login.spec.ts`, `Setup.test.tsx` |
| G3 | Licence + SSO | admin | seats `used of total`; "Sign in with SSO" appears only when configured; admin-group members become org admins; a team with an IdP group gains and loses people at sign-in | `admin-license.spec.ts`, `admin-sso.spec.ts`, `routes/oidc.test.ts` (mock IdP, `OIDC group → team`). Real IdP untested — see *Not testable in-house* |
| G4 | Users, teams, project membership | admin | added users can sign in; a team grants its projects at the team role; a team's IdP group shows on its card and clears; "no seat" shows inline | `admin-users.spec.ts`, `flows/team-roles.spec.ts`, `flows/team-viewer.spec.ts`, `flows/teams.spec.ts`, `routes/teams.test.ts` |
| G5 | Service credential → project → repos | admin | repo clone reaches a terminal state; connect errors show `ConnectErrorDetails` | `credentials-crud.spec.ts`, `project-repos-github.spec.ts`, `multi-repo.spec.ts` |
| G6 | Workflow from template → project default workflow | admin | TaskNew preselects the default; Submit queues instead of "Nothing runs until the Task is queued" | `sdlc-full-chain.spec.ts`, `task-workflow-panel.spec.ts` |
| G7 | Member installs the runner (`GET /runner/atlas-runner.tgz`), `configure` (device code at `/runners/connect`), `run` | member | `/runners` shows Online, **not** the "simulated" chip (real AI is the runner default); gh / claude / copilot shown per probe; gh logged out shows the amber note | `runner-process.e2e.ts` (real process), `e2e/pages/runners.spec.ts`, `Runners.test.tsx` (Connect runner) |
| G8 | Member submits a Task (TaskNew, Jira sync, or rail/Queue picker) | member | it is dispatched to the owner's fitting runner, else an allowed shared runner, within a tick (immediately when the runner reconnects); if it can't be, Queue **and** Task rail name why (no runner / busy / missing CLI / gh logged out / no runner labelled X); steps stream; a park notifies the owner; ends with a PR link and "Copy branch" | `runner-process.e2e.ts` (Delivery Task end to end), `runner-exec.test.ts`, `routes/workflow-queue.test.ts` |
| G8b | A Task whose agents run on Codex | member | it runs on the owner's runner (a runner without `codex` is refused with `missing CLI codex`), ends with a PR; the run shows tokens and "—" for cost; a Codex CLI that is not logged in errors the step with its own message and parks | `runner-process.e2e.ts` (Codex cases a–c, fake `codex`), `runner-exec.test.ts` |
| G8c | A Task whose agents run on Gemini | member | it runs on the owner's runner (a runner without `gemini` is refused with `missing CLI gemini`), ends with a PR; the run shows tokens and a list-price cost estimate (`gemini-model-pricing.ts`); a Gemini CLI that is not logged in errors the step with its own message (exit 41) and parks | `runner-process.e2e.ts` Gemini cases a–c with a fake `gemini` (pass), `runner-exec.test.ts`; pilot P11 with the real CLI |
| G8d | A Task whose agents run on OpenCode | member | it runs on the owner's runner (a runner without `opencode` is refused with `missing CLI opencode`), ends with a PR; the run shows tokens and cost `—` (plan Decision 25); Atlas MCP reaches the API through `OPENCODE_CONFIG_CONTENT` with `{env:ATLAS_RUN_TOKEN}`; an OpenCode with no provider logged in errors with `Model not found: <id>` and parks instead of hanging | `runner-process.e2e.ts` OpenCode a–c (fake `opencode`), `opencode-output-parser.test.ts`, `dialects.test.ts`, `e2e/pages/opencode.spec.ts` |
| G9 | Member reviews, merges the PR | member | the PR description carries a `## Run receipt` (agents, models, runs, cost, total, checks); within one scheduler tick the Task moves to `done` — also when the repo has no server credential (PR state read through the owner's runner); red CI routes to the fixer | `external-links.test.ts`, `ci-follow-through.test.ts`, `run-receipt.test.ts`, `runner-process.e2e.ts` merge case (also reads the receipt in the body the runner's `gh` was handed) |
| G9b | A Task on GitLab, and one on a generic git host | member | the GitLab Task ends in an MR whose state and pipeline Atlas follows (red pipeline → CI follow-through; merged → done); the generic Task ends at "Branch pushed" with its link and the receipt as a comment | `gitlab.test.ts`, `git-providers.test.ts`, `workflow-engine.integration.test.ts` (generic), `runner-process.e2e.ts` (glab case), `e2e/flows/gitlab-delivery.spec.ts`, `e2e/flows/generic-git-delivery.spec.ts` |
| G9c | A Task on Bitbucket Cloud, and one on Bitbucket Data Center | member | each ends in a PR the server opened with the repo's credential (the runner only pushes) whose state Atlas follows: a failed build status → CI follow-through; merged → done | `bitbucket.test.ts`, `bitbucket-dc.test.ts`, `external-links.test.ts`, `runner-process.e2e.ts` (Bitbucket Cloud case), `e2e/flows/bitbucket-delivery.spec.ts` |
| G10 | Analytics | admin, manager | the run's cost (including failed/cancelled runs) shows on Analytics, the project and task drill-downs and the Dashboard, with equal totals for the same viewer; the transcript opens from the run page, secrets masked | `routes/analytics.test.ts`, `e2e/pages/analytics-real.spec.ts` |
| G11 | Budget | admin, member | with the org budget below this month's spend, a queued Task stays queued and the Queue shows "Over budget: the organisation's monthly budget is used up" (no amounts); Start now and a new terminal are refused with the same sentence plus when new work starts; a parked run still resumes; raising the budget starts the Task within a tick | `routes/budgets.test.ts`, `services/budgets.test.ts`, `workflow-engine.integration.test.ts` ("budgets"), `admin-budgets.spec.ts` |
| G12 | Owner's runner is offline; an org admin has registered a shared runner (Docker or systemd) and turned shared runners on for the project | admin, member | with the project switch off the Task waits (the Queue's reason for an owner with no fitting runner is "no runner online"); once it is on, the next dispatch pass starts the Task on the shared runner and its commit carries the shared machine's git identity; no terminal can be opened on the shared runner | `runner-process.e2e.ts` (shared runner case), `routes/workflow-queue.test.ts` (wait reason), `runner-exec.test.ts`, `routes/runners.test.ts`, `e2e/pages/runners.spec.ts` |
| G13 | A member's runner receives only referenced secrets | member | the `agent.run`, `command.run` and `terminal` frames contain no secret value that the checkout's setup scripts do not reference; the stored output still masks every org and project secret | `runner-process.e2e.ts` ("sends a runner only the secrets its setup script references": every byte the API sends a real runner holds the referenced secret and never the other), `secret-substitution.test.ts`, `runner-exec.test.ts`, `agent-runner-remote.test.ts`, `cli-sessions-remote.test.ts` |
| G7b | Shared-runner image (`deploy/runner/Dockerfile`) | admin | it builds; every CLI its `AI_CLI_PACKAGES` pins (Claude Code, Codex, Gemini CLI, OpenCode) and `glab` (`GLAB_VERSION`, checksum-verified at build) answer `--version` at the pinned version; `gh` answers | `docker-drill.sh runner` |
| G14 | Trial: `docker compose -f deploy/docker-compose.trial.yml up --build`, open the logged `[trial] Open …/setup#token=…` link, finish /setup | prospect | the top bar reads **Trial**; `TRY-1` reaches Done within two minutes with simulated agent runs and a green Tests step; nothing is published beyond 127.0.0.1 | `docker-drill.sh trial`, `trial-seed.integration.test.ts` |
| G15 | A Task survives one replica being killed: two replicas behind the balancer (`deploy/docker-compose.ha.yml`), a runner connected, a Task running; kill the replica driving it | admin, member | pages reconnect within seconds and the session holds; the runner reconnects to the survivor; the running agent step is retried once and the Task ends with its PR; within ~40 s `api_replicas` holds only live replicas; a graceful `stop` of a replica returns no non-200 to a client polling through the balancer | `two-replicas.e2e.ts`, `docker-drill.sh replicas`, `orphan-runs.test.ts`, `runner-rpc.test.ts` (across replicas). Not e2e-covered: pages' SSE reconnect after the kill (unit: `events.test.ts`; web: `useSSE.test.ts`) and terminals across replicas (`terminal-relay.test.ts`); check by hand |
| G16 | SAML login with team mapping; a SCIM deactivate ends the person's sessions and runners at once | admin | the SSO button signs a person in through the IdP and they join the team mapped to their group; an Entra- or Okta-shaped SCIM deactivate signs them out at once, revokes their runners, refuses their run tokens, and frees their seat | `e2e/flows/saml-login.spec.ts`, `e2e/flows/scim-deprovision.spec.ts`, `routes/saml.test.ts` (attack fixtures), `routes/scim.test.ts`. Real Okta / Entra untested — see Not testable in-house |
| G17 | An audit event reaches a webhook and a TLS syslog receiver, signed, and survives a replica kill | admin | the webhook receives a valid X-Atlas-Signature and the event id equals the audit row id; syslog receives one RFC 5425 frame with atlas@32473; killing the delivering replica still delivers | `two-replicas.e2e.ts` case f (replica kill mid-drain, passes), `e2e/flows/log-streaming.spec.ts`, `log-sink-drain.test.ts`, `log-sink-webhook.test.ts`, `log-sink-syslog.test.ts` |
| G18 | A Linear-sourced Task ends in a PR and moves its issue to done | admin, member | an org admin connects a Linear key on the Trackers card; a project admin adds a source (team, label, repos, workflow); Sync now imports a labelled issue as `[ENG-n] …`, queued on the workflow, with a Related link; each milestone posts one comment on the issue; at Done the issue moves to the team's lowest-position completed state and the next poll changes nothing; an issue completed in Linear while its Task is Ready moves the Task to Draft; a revoked key notifies once per failing streak and Disconnect notifies nobody | `e2e/flows/linear-bridge.spec.ts` against the fake Linear API (port 6090), `linear-sync.test.ts`, `linear-api.test.ts`, `routes/linear.test.ts`; pilot P10 with a real workspace |
| G19 | An Azure DevOps-sourced Task ends in a PR and sets its work item's done state | admin, member | an org admin connects an org URL + PAT on the Trackers card; a project admin adds a source (Azure project, area path, types, done state, repos, workflow); Sync now imports an open work item as `[AB#n] …`, queued, with its HTML description as quoted text and a Related link; each milestone posts one comment; at Done the work item is set to the done state and the next poll changes nothing; a work item closed in Azure DevOps while its Task is Ready moves the Task to Draft; a revoked PAT notifies once per failing streak and Disconnect notifies nobody | `e2e/flows/azdo-bridge.spec.ts` against the fake Azure DevOps API (port 6087), `azdo-sync.test.ts`, `azdo-api.test.ts`, `routes/azdo.test.ts`; the ADR 0054 checklist with a real organization |
| G19 | A new user goes from the checklist to a first PR without the docs | member, admin | each step ticks from data; Quick change is preselected; a PR (or pushed branch) ends it and the card hides | `e2e/flows/get-started.spec.ts`; by hand: the 15-minute path (`docs/guide/install.md`, Evaluate in 15 minutes) |
| G20 | The load baseline reruns within 20% of the recorded numbers | owner | `baseline_drift` all within; verdict pass (`.agents/release-readiness.md` section 8) | `tests/load/scenario.load.ts`, `tests/load/baseline.json` |
| G21 | An Asana-sourced Task ends in a PR and completes its Asana task | admin, member | an org admin connects an Asana token on the Trackers card; a project admin adds a source (Asana project, optional section, tags, repos, workflow); Sync now imports a tagged incomplete task, queued on the workflow, with a Related link; each milestone posts one story; at Done the task is completed and the next poll changes nothing; a task completed in Asana while its Task is Ready moves the Task to Draft; a revoked token notifies once per failing streak and Disconnect notifies nobody | `e2e/flows/asana-bridge.spec.ts` against the fake Asana API (port 6088), `asana-sync.test.ts`, `asana-api.test.ts`, `routes/asana.test.ts`; ADR 0053's checklist with a real workspace |

**Not testable in-house:** a real SAML IdP and SCIM client (Okta, Entra ID), a real corporate IdP (group claims, conditional access), corporate proxies
between runner and server, GitHub Enterprise Server, GitLab self-managed (and a real `glab`), Bitbucket Cloud (real workspace), Bitbucket Data Center, a real Linear workspace (pilot P10), a real Asana workspace (ADR 0053 checklist), a real Azure DevOps organization (ADR 0054 checklist), a real Gemini login (pilot P11), real AI CLI login checks on each OS (pilot P12). Each is mocked (`_mock-oidc.ts`, loopback
runner, stubbed `gh` / `glab`, the fake GitLab API); a customer pilot must confirm them
([`docs/guide/pilot-checklist.md`](../docs/guide/pilot-checklist.md), P1–P12).

**Known limits that are by design, not bugs:** at most `max_concurrent_tasks` running Tasks per repo, default 1 (ADR 0029, ADR 0040), so a
parked run keeps its slot until answered; transcripts are viewed one run at a time (no team-wide search/export);
a budget is checked when work starts, so a month can end above its cap.

---

## Cross-cutting invariants

| # | Invariant | Why |
|---|---|---|
| X1 | No stored secret in a list/get response. Plaintext only via a dedicated, signed-in reveal endpoint that logs `{tag:'secret_reveal'}`; a run or terminal token is refused (403), even an admin's. | `environment-secrets`, `projects/:id/env`, `credentials/:id/token`, `settings/external-notification/reveal-*` |
| X2 | Every writer into `agents` calls `assertModelInRegistry` first. | `agents(cli, model)` has a composite FK to `cli_models` with ON DELETE RESTRICT; skipping it yields an opaque 500 |
| X3 | Agent-authored rows carry `agent_id` / `actor_agent_id`. A null renders as "Agent", or worse, as the Owner. | `commentsService.create` resolves from the item's live run |
| X4 | Badge counts agree with the page they link to, or the difference is labelled. | Was violated by the Agents badge (active-only vs a page listing all) — fixed 2026-09-12; the rule is what caught it |
| X5 | Status logic only from `@atlas/shared/status-machine`. | duplicated transition tables drift silently |
| X6 | Every spend total counts every finished run (completed, errored, cancelled), excludes agent-test runs, and is computed through `spendScope` — so Dashboard, Analytics and the drill-downs agree for the same viewer. | completed-only totals hid money spent on failures; the Dashboard used project visibility while Analytics used the reporting chain |
| X7 | Every path that runs a model writes a cost or a documented `null` (Copilot without an AI Credits line, Ollama = 0, Codex = tokens with a `null` cost; a Codex run cut short before `turn.completed` = `null`; OpenCode = tokens with a `null` cost; Gemini = tokens × the list price in `gemini-model-pricing.ts`, an unknown model at the dearest row; a Gemini run cut short before `result` = `null`): agent steps, Run now, memory regeneration, agent tests, terminal sessions — including runs cut short (no `result` event, runner lost, API restart). | cost was read only from the final `result` event |
| X8 | Dispatch and every "why is this waiting" message use the same runner-fit check (`runner-exec.ts`). | the Queue banner checked "any runner online" while dispatch also needed free slots, the CLIs and a logged-in gh |
| X9 | Every admin or destructive action writes an `audit_log` row: SCIM tokens, and SCIM user and team changes (`via: 'scim'`), users, SSO, org, licence, secrets, credentials, members, teams, runners, agents, workflows, projects, repos, guardrails, run/session delete, status override. | agent/workflow/run deletes were invisible |
| X10 | Stored transcripts (`agent_runs.output_text`, `cli_sessions.transcript_jsonl`) mask project and org secret values, whether the run happened on a runner or in-process: masked on the server with the full secret set; the runner additionally masks what it was sent. The exports `GET /api/run/:id/transcript` and `GET /api/tasks/:id/transcripts` serve only this stored text, never the live in-memory output. | only the runner masked |
| X11 | A role's missing controls are hidden, not greyed, and the API refuses them: verify every page below as admin, member and viewer, and as a member of no project. | `useProjectRole`, `AdminOnly`, `authz-routes.ts` |

---

## Routes

Wave letters match the sweep order (entity graph first, readers after).

### Wave A — projects

| Route | Route-specific checks |
|---|---|
| `/setup` | Fresh install only: setup token from the API log, break-glass admin (password ≥ 12), optional licence (paste or file; Skip = unlicensed, one seat), optional SSO, org name + timezone → signed in at `/`. A second `POST /api/setup` is 409. |
| `/login` | Break-glass email/password; "Sign in with SSO" only when SSO is configured; each `?error=` code shows its copy; a signed-out visit to any route lands here. |
| `/` (Dashboard) | KPI numbers equal the same figures on Projects / Tasks / Queue. "In motion" rows resolve agent names (`InMotionRow` reads `agent_name` denormalized by `counts.ts` — check it is populated, not falling back to "Unassigned"). AI-cost figures come from real `agent_runs` sums. |
| `/projects` | Create → appears without reload (SSE `counts_changed`) and after one. Delete → gone from Projects, Dashboard, sidenav badge, and the NewProjectModal credential picker. Clone/reclone stream SSE and land in a terminal state, not a spinner. |
| `/projects/:id` (7 tabs: Overview, Tasks, Guard-rails, Repos, Trackers, Setup, History) | **Manage Secrets**: write → reload → per-row Reveal returns the stored value (X1); Copy copies the real value; Reveal-all fans out one call per row; Save with an untouched row preserves it (`keep`) instead of blanking it; Save stays disabled until the stored set loads. Guard-rails tab writes reach `/projects/:id/guardrails`; the header pill and rail follow the rules. Setup: each repo's dialog round-trips both bodies; **Branch prefix** saves, refuses a slash or capitals, and the next terminal branch is `<prefix>/terminal/<id>` in the repo (`e2e/flows/branch-prefix.spec.ts`). Jira **Sync now** touches only this project. GitHub Issues **Sync now** touches only this project; a labelled issue imports as a queued Task, gets one comment per milestone and is closed at Done (`e2e/flows/github-issues-bridge.spec.ts`, against a loopback fake GitHub API). Linear **Sync now** touches only this project; a labelled issue imports as a queued Task, gets one comment per milestone and moves to the team's completed state at Done (`e2e/flows/linear-bridge.spec.ts`). Azure DevOps **Sync now** does the same for an open work item under the source's area and sets the done state at Done (`e2e/flows/azdo-bridge.spec.ts`). A 500 on the project shows an error + Retry, not "Project not found". Tab state survives `?tab=` deep links. |
| `/projects/:id/guard-rails` | Redirects to `?tab=guardrails`. Add / edit / toggle / delete persist; toggle is not local-only; delete asks first. |

### Wave B — items

| Route | Route-specific checks |
|---|---|
| `/tasks`, `/tasks/new` | Create → visible on Tasks, Project Detail's Tasks tab, Dashboard, sidenav badge. Stats subtitle equals the listed rows. Draft vs Submit land `draft` vs `ready`. The Sub-tasks column equals the Task page's sub-task list. |
| `/tasks/:id` | Title / description / acceptance criteria / priority / labels round-trip. Status menu offers exactly `getValidNextStatuses()`. **Add sub-task** → appears in the Sub-tasks table and on `/sub-tasks/:id`. Closing with an open sub-task returns 422 naming it. Rail **Workflow** select round-trips (`PUT /api/items/:id/workflow`) and **Start now** starts a run; Spec / Pull request cards appear once the run writes `spec_md` / `pr_url`. Activity feed authors resolve (2). |
| `/sub-tasks/:id` | Direct fetch (`GET /api/sub-tasks/:id/full`) — deep-link with a cold cache resolves. Breadcrumb / rail link back to the parent Task. Labels round-trip (they pick the Sub-tasks step). **Add test link** is restricted to the same Task. Clone lands under the same Task with a `relates_to` link. Comment compose posts as the Owner and renders the Owner name, never "Agent". Depends-on blockers refuse `in_progress` (`dependency-guard`). No Workflow rows in the rail. |

### Wave C — agents

| Route | Route-specific checks |
|---|---|
| `/agents` | Card count equals `GET /api/agents` length AND the marketplace's `is_installed` count. Sidenav badge vs page count (X4). Pause/resume, disable/enable, duplicate, delete all persist through a reload. Role filter: picking a specific role excludes `role_id IS NULL` autonomous agents **by design** — confirm that is what the user sees, not silent loss. |
| `/agents/:id` (6 tabs) | Prompt save bumps `prompt_version` and appends an `agent_prompt_versions` row. Quality checklist rows round-trip. Memory PUT flips `source` to `manual-edit` and bumps `version`. Run-now starts a no-item run only (`POST /api/run` rejects `issue_id`). Delete is refused with 409 while a workflow uses the agent. Model dropdown only offers registered models (X2). |
| `/agents/:id/runs/:runId` | Output matches `GET /api/run/:id`. Simulated runs carry the Simulated chip when `ATLAS_AI_ENABLED=false`. Re-run creates a new row, does not mutate this one. |
| `/agents/marketplace` | Catalog count == `marketplace_agents` rows. Select-all covers every not-installed entry. Bulk install: successes install, failures are **named with their reason** and stay selected; a clean sweep navigates to `/agents` (3). Install with a pruned model returns 400 `MODEL_NOT_IN_REGISTRY`, not a 500 (X2). |
| `/agents/marketplace/:id` | Install / upgrade / detach / export-zip each do what they claim. A non-409 install error toasts instead of throwing inside the click handler (6). |
| `/agents/mcp-tools` | Listed tools match `GET /api/tool-catalog`, which is re-synced per boot. |
| `/queue` | Cards equal `GET /api/workflow-queue`: running + waiting runs and queued Tasks per workflow, `running / max_parallel_runs` right, Start now only with a free slot, the sidenav Queue badge = queued + running. |

### Wave D — admin

| Route | Route-specific checks |
|---|---|
| `/admin` (hub) | Admins only (members: Not found on `/admin` and every section, no sidenav/More-sheet **Admin**). `/admin` lands on `/admin/org`; the section list shows all eleven sections, the current one selected; clicking one opens it with the list still there; sidenav Admin stays lit on every `/admin/*`. Below md the list is a scrollable tab row above the page. Page header still reaches the right edge (`page-width.spec.ts`). |
| `/admin/org` | Admins only (members: Not found, no sidenav/More-sheet Admin entry; `PATCH /api/settings` 403 and nothing changes). Org name + scheduling timezone round-trip and survive a reload; Save is disabled until something changed; only changed fields are sent and audited as `org.update` with from/to; an unknown zone is 400; a new zone re-times scheduled workflows' `next_run_at`. No licence or SSO fields. |
| `/admin/license` | Admins only (members: Not found, no UserMenu entry). Seats `used of total`, expiry, install id; a bad key shows `License is not valid: …`; a good one shows "License installed." and updates the banner; Export usage report downloads `atlas-usage-<date>.json`. |
| `/about` | Everyone. Version equals the root `package.json`; Database schema equals the newest `_knex_migrations` row (e.g. `010_personal_jira`); Commit / Built show `—` unless the image was built with `ATLAS_BUILD_SHA` / `ATLAS_BUILD_DATE`; Release notes links `releases/tag/v{version}`. Sidenav → Help & About is the last row (below Admin for admins); Preferences has no Help tab. |
| `/settings` (Preferences) | Only Profile, Notifications, Jira (`?tab=help` lands on `/about`). Profile round-trips. No Environment tab and no Reset Workspace (`/api/settings/env`, `/api/settings/reset`, `/api/server/restart` 404). `?tab=secrets\|models` lands on the Admin page; `/admin/jira` lands on `?tab=jira`. External notification: token/webhook reveal + test send. Email: Send Test delivers to the sign-in address. **Jira** is the caller's own connection (`/api/me/jira`): another user sees their own, empty one; Test / Sync now / reveal use only the caller's token; each source syncs as its owner and one owner's bad token never stops another's sync. |
| `/admin/secrets`, `/admin/models` | Admins only (members: Not found, no sidenav Admin entry). **Shared secrets**: reveal returns the stored value (X1); save with untouched rows preserves them. **Model registry**: removing a model still referenced by an agent or a catalog entry is refused with 409 and the reason is shown (X2). |
| `/admin/budgets` | Admins only (members: Not found, no sidenav Admin entry). Set, change and remove an org, project or user monthly budget; a row shows spent of cap this month with an Over budget chip at the cap; every change is audited as `budget.update` and re-arms the 80% / 100% alerts. A project admin sets their own project's budget on the project's Setup tab (not here). | `routes/budgets.test.ts`, `admin-budgets.spec.ts` |
| `/admin/credentials` | Admins only (members: Not found); `/settings/credentials` redirects here. Fingerprint column is populated (not nulled server-side). Kind chip reflects `credential.kind`, not a literal. Edit-mode eye fetches the stored PAT; `github_app` reveal is refused. Blank token on save keeps the existing one. Delete is blocked or cascades sanely for projects/sessions referencing it. |
| `/guardrails` | Create / update / delete / save persist. Discard rolls this session's edits, adds and deletes back to the rule set as of the last Save and clears the dirty counter (`Guardrails.test.tsx` → "Discard rolls edits, adds and deletes back to the last-saved rules"). |
| `/notifications` | Unread count equals the sidenav badge. Mark-all-read clears both. Resend / cancel move `external_status`. Agent attribution on in-app rows resolves (2). |
| `/reminders` | Create with a channel persists; fire delivers; cancel removes it from the list and the scheduler. A reminder made through the MCP `crud_reminder` tool (a `run` principal) shows after Refresh (`reminders-full.spec.ts`). |

### Wave E — read surfaces

| Route | Route-specific checks |
|---|---|
| `/search` | Results equal what the entity pages show for the same query. Task and sub-task results land on `/tasks/:id` / `/sub-tasks/:id`; an Agent run hit lands on `/agents/:id/runs/:runId` and a Terminal session hit on `/terminal/:id/history` (free text only; Status or Labels filters turn transcript hits off). |
| `/scratch-pad` | 5s autosave survives a reload; delete is not soft-only. |
| `/analytics`, `/analytics/project/:projectId`, `/analytics/task/:taskId` | Totals equal the dashboard's and the entity pages'. Pagination does not drop or duplicate rows. Agent names come from the denormalized `agent_name`. |
| `/terminal`, `/terminal/standalone`, `/terminal/layout`, `/terminal/:id`, `/terminal/:id/history` | Session create → appears in the list and survives a reload. Pause/resume/stop reach terminal states. WS stream reconnects without losing the transcript. Standalone sessions carry their credential and commit under its identity. Diff panel matches `GET /api/cli-sessions/:id/diff`. |

### Wave F — enterprise surfaces (added 2026-10-30)

| Route | Route-specific checks | Covered by |
|---|---|---|
| `/runners` | Online/offline follows the heartbeat (60 s → offline, 5 min grace before a step is lost). The connect command shown is the one that works (real AI by default). The "simulated" chip appears only for a runner started with `ATLAS_AI_ENABLED=false`. gh logged out → amber note, and PR workflows are not dispatched to it. Revoke → the runner process exits; its pinned runs park. CLI installs and logins are probed at startup — restarting the runner refreshes them. | `e2e/pages/runners.spec.ts`, `runner-process.e2e.ts` |
| `/admin/runners` | Admins only. Lists every user's runners; revoke works on any of them. | `e2e/pages/runners.spec.ts` |
| `/runners/connect` | A valid code shows the device name and approves; an expired or used code shows its alert; approving binds the runner to the signed-in user, not the code's creator. | `runner-process.e2e.ts` (API), `Runners.test.tsx` "Connect runner" (approve, deny, failed approval, unknown code) |
| `/admin/users` | Create user (needs a free seat), role change, deactivate (sessions end and their runners are revoked — `services/users.ts:139-182`), manager assignment feeds spend scope. A deactivated user's queued Tasks stay queued and are visible to admins. | `admin-users.spec.ts`, `authz.test.ts` |
| `/admin/teams` | Admins only. Create / rename / delete a team; add and remove members with a role; assign projects. A team member sees exactly the team's projects at the higher of their team role and direct project role; removing them revokes access on reload and over SSE. | `flows/teams.spec.ts`, `authz.test.ts` |
| `/admin/sso` | Saving keeps the stored client secret when left blank; turning local login off is refused until SSO is configured (`services/auth.ts:88`); there is no UI for that switch yet (`44-admin-sso.md`). | `admin-sso.spec.ts`, `routes/auth.test.ts` |
| `/api/auth/saml/*` (start, acs, metadata) | Public. `/start` sets the flow cookie and redirects to the IdP; the ACS refuses every failure to `/login?error=sso_failed` and on success answers 303 `/`; metadata serves the SP XML. Not exercised at runtime yet. | `routes/saml.test.ts`, `e2e/flows/saml-login.spec.ts` |
| `/api/scim/v2/*` (Users, Groups, discovery) | Only an `atsc_` token opens it; every other principal gets 403, and the token opens nothing else. Deactivate ends access at once (G16). | `routes/scim.test.ts`, `services/scim.test.ts`, `e2e/flows/scim-deprovision.spec.ts` |
| `/admin/audit` | Every action in X9 appears with actor, target and from/to; filter by action; `before` pagination neither drops nor repeats rows. | `routes/audit.test.ts`, `routes/audit-actions.test.ts`, `routes/users.test.ts` (rows sharing a timestamp), `e2e/pages/admin-users.spec.ts` (list, action filter, Load more across a shared timestamp) |
| `/workflows`, `/workflows/:id` | Create from template installs the referenced agents and sub-workflows; the builder saves and reloads the same graph; Export → Import round-trips; Delete is refused (409) while the workflow has live runs or is a sub-workflow of another; Tasks queued on it fall back to **Needs a workflow** on `/queue` (`items.workflow_id` ON DELETE SET NULL) — check the confirm dialog says so. | `workflow-export-import.spec.ts`, `workflow-setup-ai.spec.ts`, `workflow-builder-save.spec.ts` (edit → Save → reload) |
| `/workflows/:id/runs/:runId` | Steps, gate results and diff match the run. Stop / Resume do what they say; Resume while the runner is away re-parks with "runner offline". A run whose runner was deleted parks with a clear reason instead of running on the server. A run on a simulated runner is labelled as such. | `runner-process.e2e.ts`, `workflow-engine-runner.test.ts` |
| `/agents/performance` | Admin only. 30/90 day toggle; row totals equal the agent's Performance tab. Golden set section: admin sees it when a scorecard exists (honesty line, dated table, row opens Fixtures + Agents measured); a member gets the page's existing error and no second one. | `services/agent-scorecard.test.ts`, `pages/fleet/GoldenSetSection.test.tsx`, `routes/evals.test.ts`, `e2e/pages/fleet-performance.spec.ts` |
| `/agents/marketplace/workflows/*` | Starter preview matches the template JSON; "Use" creates the workflow in the chosen project; Unpublish removes it from the list. | `marketplace-workflows.spec.ts` |

Every route has a page doc. The analytics / marketplace ones were written 2026-09-12 as
part of this sweep: [`27-marketplace.md`](pages/27-marketplace.md),
[`28-marketplace-detail.md`](pages/28-marketplace-detail.md),
[`29-mcp-tools.md`](pages/29-mcp-tools.md),
[`30-analytics.md`](pages/30-analytics.md),
[`31-analytics-project.md`](pages/31-analytics-project.md),
[`32-analytics-task.md`](pages/32-analytics-task.md).

---

## Transition legality (swept 2026-09-12)

The machine (`packages/shared/src/status-machine/index.ts`):

| from | valid next |
|---|---|
| `draft` | `ready`, `waiting_for_info` |
| `ready` | `in_progress`, `waiting_for_info` |
| `in_progress` | `in_review`, `ready`, `waiting_for_info` |
| `waiting_for_info` | `ready`, `in_progress` |
| `in_review` | `done`, `in_progress`, `waiting_for_info` |
| `done` | (terminal) |

Two legitimate things sit on top of it, and neither is a violation:

- **Owner override.** `?override=1` bypasses the machine by design. The UI must
  keep it behind an explicitly labelled control — `StatusPickerPopover` renders
  a `MOVE TO` section (the machine's answer) and a separate `OVERRIDE` section
  (everything else). Overrides are stamped on the activity row with an
  `override` badge.
- **Open-children rule (P16).** Closing a parent with open children returns
  `422` naming every blocker, even though the machine allows
  `in_review → done`. Distinct status code, actionable message.

Verified (2026-09-12, before ADR 0015 cut the item kinds to `task` / `sub_task`,
which share the same machine): **150** (from, to) pairs — all 30 for each of the five item types then
in use — probed against the live API agree with
the machine once those two rules are accounted for; `done → ready` is refused
(`400`), a leaf `in_review → done` is allowed (`200`), and the override path
permits `draft → done` (`200`). In the UI,
`StatusPickerPopover` and `WorkItemKanban` both derive from
`getValidNextStatuses()` — no hardcoded status lists in any component. The
picker was checked live on a story at a mid-state (`in_review` → MOVE TO holds
exactly done / in_progress / waiting_for_info) and at the terminal state (`done`
→ MOVE TO empty, all five others under OVERRIDE), and on a sub-task at `ready`
(→ in_progress / waiting_for_info; draft / in_review / done under OVERRIDE).

Two defects found and fixed in this pass, both on the Kanban drop path:

1. Dropping a card on an illegal column sent the transition through as
   `override: true` — a mis-drag silently bypassed the machine with no signal.
   Now refused, with a message naming the legal targets and pointing at the
   status picker.
2. `Epics.tsx` caught Kanban failures into an empty block commented "invalid
   moves are filtered upstream" (they weren't). The `422` open-children refusal
   — which names every blocking child — never reached the Owner; the card just
   snapped back in silence. Now surfaced in a toast.

## Carried forward — needs an Owner decision

**C1 — `comments.author_name` denormalization.** `comments_agent_id_fkey … ON
DELETE SET NULL` means deleting an agent retroactively erases its name from
every comment it ever wrote, and `ActivityCard.tsx` falls back to the literal
`'Agent'`. The write-time attribution fix in this branch stops *new* comments
losing their `agent_id`, but cannot survive the agent row being deleted. The
change is scoped and ready — DB column + backfill migration, a stamp in
`commentsService.create`, `author_name` on `IComment`, and
`agent?.name ?? comment.author_name ?? 'Agent'` in the card — but it needs
`author_name` added to `IComment` in `packages/shared/src/types/index.ts`, and
`packages/shared/` is protected by `AGENTS.md`. **Not started: waiting on an
explicit "yes, edit shared".** The in-repo precedent for denormalizing a name
is `counts.ts:270,286` and `routes/analytics.ts:185`.

**C2 — five unseeded `SdlcRole` slugs.** `spec-writer`, `tester`, `devops`,
`security` and `designer` are in the `SdlcRole` union in `@atlas/shared` but not
in the `roles` table, so assigning one used to 500 on `agents_role_id_fkey`.
That is fixed (`RoleNotInCatalogError` → 400 naming the valid slugs), but
seeding them properly needs curated `default_prompt_md` for each, which is
product content, not something to invent. Either seed the five with real prompts
or narrow the union to the five that exist.
