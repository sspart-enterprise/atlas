# Data Model

> **2026-05 â€” Postgres migration in progress.** The DB engine is now Postgres 16 (docker compose service `atlas-postgres`, host port 5500 â†’ container port 5432). Schema is a single Knex migration: `packages/api/src/db/migrations/001_baseline.ts` (re-squashed 2026-10-27 for Atlas Enterprise). Items live in a **single `items` table with a `type` discriminator** and a `parent_id`/`parent_type` pair. Since migration 037 (ADR 0015, `docs/adr/0015-one-task-one-pr.md`) there are exactly two kinds: `task` (top level) and `sub_task` (a Task's child); epics became Tasks and stories / bugs / sub-bugs became sub-tasks. The legacy polymorphic side tables (`comments`, `issue_events`, `agent_runs`, `notifications`) now use a single `item_id` FK to `items` with `ON DELETE CASCADE`. The link table is renamed `item_links` and carries a `relation_type` column (`relates_to` or `depends_on`). The entity descriptions below document the per-kind API contract (`/api/tasks`, `/api/sub-tasks`); the storage shape is unified.

**`priority` lives on both item kinds** (`low | normal | high | urgent`, default `'normal'`); the detail-page right rail's `<DetailsRailCard>` renders a priority chip wired to the kind's update mutation.

**2026-05-19 â€” `depends_on` UI is live.** `item_links.relation_type` partitions into "Blocked by" (depends_on) and "Relates to" (relates_to) sections on every item detail page (`<RelatedItemsCard>`). The server enforces blocker semantics in `services/dependency-guard.ts` â€” transitions into `in_progress` / `in_review` fail with "blocked by" errors until upstream items complete.

Authoritative types live in `packages/shared/src/types/index.ts` (`ITask`, `ITaskListItem`, `ISubTask`, `ITaskFullResponse`, `ISubTaskFullResponse`, `IIssueTreeNode` / `IIssueTreeResponse`) plus the new `packages/shared/src/items/types.ts` (`IItem`, `IItemLink`, `ItemRelation`). Constants and label maps in `packages/shared/src/constants/index.ts`. Status transitions in `packages/shared/src/status-machine/index.ts`; depends-on enforcement helper in `packages/shared/src/status-machine/blockers.ts` (`assertCanStart`). Zod validators in `packages/shared/src/schemas/index.ts`. Migrations in `packages/api/src/db/migrations/001_baseline.ts`.

**Naming rule:** API responses use snake_case (matching DB columns). TypeScript interfaces use snake_case field names too â€” there's no transformation layer. `IProject`, `IAgent` (`I` prefix), TypeScript types use PascalCase.

## Depends-on relation (new)

Items can be linked via `item_links(from_id, to_id, relation_type)`:
- **`relates_to`** â€” semantically undirected. The service normalizes pairs so `(A,B)` and `(B,A)` collapse onto one row. Surfaces a "Relates to" section on the detail page.
- **`depends_on`** â€” strictly directed. `from depends_on to` means "from is blocked by to". Cycle detection (recursive CTE) rejects edges that would close a `depends_on` cycle. While any blocker isn't `done`, the dependency-guard refuses transitions out of `ready`/`draft` to `in_progress`/`in_review` (escalations to `waiting_for_info` are still allowed). When the last blocker resolves, `notifyDependentsUnblocked(itemId)` emits an `unblocked` issue_event on every dependent.
- **B04 — depends_on is also hard-gated at workflow start.** `workflow-engine.startWorkflowRun` calls `assertDepsAllDoneForDispatch(itemId, firstAgentId)` once, before inserting a top-level `workflow_runs` row (a sub-task's child run skips it; its Task run's Sub-tasks step picks the order). If any `depends_on` target is non-`done` (including `in_review` — `done` is the only terminal status; there is no `closed`), it throws `DependenciesNotReadyError` and records a `dispatch_blocked` issue_event on the item. `POST /api/workflows/:id/runs` surfaces it as `409 {details:{blockers}}`; the dispatch tick logs and skips. Steps inside a running workflow are not re-gated, and engine status writes (`in_progress`, `in_review`, `done`) bypass `assertNoOpenBlockers`. Companion change in `services/prompt-builder.ts`: the `## Related items → ### Depends on` section bakes each dep's description + acceptance_criteria into the prompt up-front so the agent doesn't need to MCP-fetch the dep mid-run.

**B05 â€” who creates links, and how.** Link creation has two paths and **no runner-side auto-link**:

1. **UI path (Owner-driven).** The detail-page `<RelatedItemsCard>` posts to `POST /api/issues/:type/:id/links`, which calls `services/item-links.ts::itemLinks.create(fromId, toId, relation)`. That service runs cycle detection on `depends_on`, normalises pair order on `relates_to`, is idempotent (re-creating returns the existing row), and writes an `item_link_created` activity event on **both** endpoints.
2. **Agent path (discretionary).** Agents call the `createItemLink` MCP tool (`packages/mcp/src/tools/items.ts`), which hits the same REST route as the UI. Link creation is **at the agent's discretion based on the tool description** â€” performer and reviewer prompts do not carry a Working Protocol bullet instructing the agent to link (contrast: `updateAgentMemory` does carry such a bullet â€” see `.agents/api-surface.md`). An agent that notices a missing dependency may choose to call `createItemLink`; nothing in the prompt or runner mandates it. Per-agent tool gating was removed post-`253c43d` / B14; the constitution's `FORBIDDEN_TOOLS_SECTION` is the only runtime check.

The read-side is also worth noting: `services/prompt-builder.ts::buildLinkedItemsSection(itemId)` injects every existing link (`### Depends on`, `### Blocks`, `### Relates to`) into the calling prompt up-front, so the agent doesn't need to call `listItemLinks` mid-run to see what's already attached. There is no post-run heuristic that parses agent output to *infer* new links â€” the only writers are the UI route and the `createItemLink` MCP tool.

---

## Entities

### IUser / sessions / IProjectMember / IAuditEntry (Atlas Enterprise P0, ADR 0032)
- `users` (`must_change_password` boolean, migration 047: an admin set the password; the API refuses all but changing it): `id, email UNIQUE (lowercased, CHECK), display_name, accent_color, oidc_subject UNIQUE NULL, saml_subject UNIQUE NULL (migration 027; an account can hold both links), scim_user_name NULL (unique on `lower()`, `users_scim_user_name_key`) and scim_external_id NULL (migration 028: what the IdP calls the person over SCIM; set by SCIM create/PUT/PATCH; a JIT-created person has neither until the IdP links them through `userName eq <email>`), password_hash NULL (scrypt; set = break-glass local account), org_role ∈ admin|member, manager_id NULL (FK users, the reporting line; migration 006), status ∈ active|deactivated, last_login_at, created_at`, plus the personal preferences that used to live on `settings`: `notify_provider ∈ telegram|teams|slack (migration 012)|email (CHECK widened by migration 018; the shared type gains email with the transport), notify_token_enc, notify_chat_id, notify_webhook_enc, notify_event_toggles jsonb, notify_last_test_ok, notify_endpoint_label, quiet_hours_from/to/enabled, timezone, terminal_idle_notify_seconds (default 300)`. Deactivation (`adminUpdateUser`, from Admin → Users or SCIM) side effects, in order: `sessions` rows deleted; `cli_sessions` that are `active` become `paused` (PTY killed and terminal sockets closed on every replica, bus `terminal.end`; a runner-pinned PTY gets a `terminal` pause job; a runner offline then stops it at its next hello, which pauses every live PTY whose row is not `active`); the person's `runners` revoked (bus `runner.revoked`; `runner.revoke` audited as the request's principal, so `via: 'scim'` from SCIM); SSE scopes refreshed on every replica, which closes the person's streams; an `agent_run` on a shared runner or on the server keeps running to its end, but its run token and the terminal tokens are refused on every non-public route (authz loads the run's user before any rule). Each side effect and the audit run even when another throws (the first error is rethrown), and a repeat deactivation re-runs them. A JIT-created person (no `scim_user_name`, no `password_hash`) is adopted by a SCIM create with the same email. `IUser` never carries credentials (`has_password` / `has_sso` flags instead; `has_sso` = either SSO link is set); `IUserPreferences` exposes tokens only as `notify_token_set` / `notify_webhook_set`.
- `sessions`: `id_hash PK` (sha256 of the cookie token; the raw token is never stored), `user_id -> users ON DELETE CASCADE, created_at, last_seen_at, expires_at, ip, user_agent`.
- `project_members (project_id, user_id) PK, role ∈ admin|member|viewer` (P2): `viewer` reads, `member` also works Tasks, `admin` also manages the project. Org admins are implicit admins of every project and are not listed. A project's creator becomes its `admin`. Every project-scoped route and list checks it (`services/authz.ts`). `IProjectMember` = the row + the user's name/email/accent/status + `team_id` (null = a direct grant; set = inherited from the project's team — `GET /projects/:id/members` lists both, a person can appear twice).
- `teams (id, name UNIQUE, idp_group text UNIQUE NULL (migration 016: the IdP group the team mirrors at SSO sign-in, exact match; null = managed by hand), created_at)` + `team_members (team_id, user_id) PK, role ∈ admin|member|viewer` (both FKs `ON DELETE CASCADE`) and `projects.team_id` (nullable FK, `ON DELETE SET NULL`) — migration 008. Everyone on a team holds their team role on every project of that team. `ITeam {id, name, idp_group, created_at}`; `ITeamDetail` adds `members: ITeamMember[]` and `projects: {id, name}[]`. `IProject` carries `team_id` + `team_name`.
- `project_access (project_id, user_id, role)` — a **view** (008): the effective project role, the higher of the direct `project_members` role and the team role. Every reader of a person's project role goes through it: `authz.ts` (`projectRole`, `visibleProjectIds`, `spendScope` — a team admin owns its projects for spend), `sse-streams.ts` (`loadScope`), `notifications.ts` (project admins as recipients), `tasks.ts` (Task-owner eligibility). Writes go to `project_members` / `team_members`, never the view.
- `audit_log`: `id bigserial, user_id -> users ON DELETE RESTRICT, runner_id, action, target_type, target_id, detail jsonb, ip, created_at`. Append-only (trigger). `runner_id` is never written: a runner takes no audited action (runner register/revoke carry the runner as the target). Users with audit history are deactivated, never deleted — the RESTRICT FK refuses the delete plainly. `AuditAction`: `user.create|update`, `member.add|update|remove`, `runner.register|revoke|update` (target = the runner; `runner.register` detail `name`), `auth.login`, `auth.login_failed` (email only), `auth.logout`, `setup.complete`, `sso.update`, `org.update` (per changed field `{ from, to }`: `org_name`, `scheduling_timezone`; `linear_api_key` and `azdo_token` as `'set'|'unset'` only, never the key), `secret.update` (keys `added`/`changed`/`removed`, scope org|project|repo; repo adds `repo_id`, target = the project), `secret.reveal` (key; scope, `repo_id` for a repo secret), `credential.create|update|delete|reveal` (update lists field names only), `project.create` (name), `project.delete`, `repo.add` (target = project; `name`, `mode` connect\|clone, `repo_id` or `clone_id`), `repo.remove` (`repo_id`), `agent.create` (name), `agent.delete`, `agent.prompt_update` (a PATCH carrying `prompt_md`; never the prompt), `workflow.create` (name, `template_id` when from a template), `workflow.update` (changed field names), `workflow.delete`, `workflow.start`, `workflow.stop`, `workflow.foreach_retry` (target `workflow_run`, the parent; `{ started }`: Retry failed on a For-each step), `workflow.foreach_cancel_waiting` (target `workflow_run`; `{ cancelled }`), `run.delete` (target `agent_run`), `cli_session.delete`, `guardrail.create|update|delete` (`scope` global\|project, `project_id`; a toggle is an update with `enabled`), `status.override` (`to`), `license.update` (P1: target = licence id; detail `source` upload\|setup\|check_in\|env, `tier`, `seats`, `expires_at`, `mode` — never the token; written only when the stored token changes)., `team.create|update|delete` (target team; `name` (+ `idp_group` when set on create), rename `from`/`to`, `idp_group: {from, to}` when it changed), `team.member.add|update|remove` (target team; `user_id`, `role` or `from`/`to`; the SSO group sync writes add/remove with `user_id` null (System) and `via: 'sso'`, `group`), `project.team` (target project; `from`/`to` team id), `project.shared_runners` (target project; `from`/`to`), `project.required_tools` (target project; `from`/`to` lists; Wave 11), `budget.update` (target `budget`, id = project/user id or `org`; `scope`, `from`/`to` monthly USD, null = no budget; only a real change is written), `scim_token.create|revoke` (target `scim_token`; `label`), `email.update` (target `org_settings`; `host, port, security, username, from_address, password_changed`), `transcript.export` (a download of stored transcripts: target `agent_run` with `{ bytes }`, or `item` (the Task) with `{ runs, bytes }`; never transcript text), `config_repo.update` (target `org_settings`; `repo_url, branch, interval_minutes`), `config_repo.backup` / `config_repo.restore` (target `org_settings`; `message`; ADR 0056), `oauth_app.update` (target `org_settings`; `fields`, the keys sent), `connection.add` / `connection.remove` (target `user_connection`, id `<user id>:<provider>`; `provider`, plus `revoked` on remove; ADR 0057). Never a secret value. Written through `writeAudit` / `auditFrom(req, …)` (`services/audit.ts`); for a `scim` principal `auditFrom` writes `user_id` null (System) and adds `via: 'scim', scim_token_id` to `detail`.
- There is no `org_id` anywhere: one install = one org = one database.
- Who did what: user FK columns exist on `items.owner_user_id/reporter_user_id`, `comments.author_user_id`, `issue_events.actor_user_id`, `notifications.user_id` (NOT NULL, migration 002), `push_subscriptions/reminders/scratch_pad.user_id` (NOT NULL), `cli_sessions.user_id`, `workflows.run_as_user_id`, `workflow_runs.started_by_user_id`, `agent_runs.triggered_by_user_id`, `agent_prompt_versions.edited_by_user_id` (replaces the `edited_by` text), `jira_sources.owner_user_id`, `published_workflows.published_by_user_id`. **P2 writes them:** `items.owner_user_id` = the Task owner (`ITask/ISubTask.owner_user_id`): the creator by default, the Jira source's owner for imports, inherited by sub-tasks, reassigned by project admins (`PATCH /api/tasks/:id { owner_user_id }`, sub-tasks follow); `reporter_user_id` = the person when no agent reported it; `comments.author_user_id` (`IComment.author_user_id`) for a person's comment (`author` stays `owner|agent`, `owner` = a person); `issue_events.actor_user_id` (`IIssueEvent.actor_user_id`) when a person acted (null with a null agent = the system); `jira_sources.owner_user_id` = who created the source; `workflow_runs.started_by_user_id` = the starter, else the Task owner, else `workflows.run_as_user_id`. Workflows escalate to the Task owner.

### IRunner / runner_checkouts / IRunnerJob (Atlas Enterprise P3, migration 003)
- `runners`: `id, user_id -> users ON DELETE CASCADE (NULL = a shared runner, owned by the org; migration 014), labels text[] (default {}), name, hostname, os, version, capabilities jsonb (IRunnerCapabilities: claude/copilot/ollama/codex/gemini/opencode/gh/glab/git, versions, logged_in.{gh,glab,claude,codex,copilot,gemini} (`null` = not checked), simulated; protocol 6 / ADR 0049 adds `arch`, `tools` (toolchain → first version line, `RUNNER_PROBED_TOOLS` plus the runner's `ATLAS_RUNNER_TOOLS`), `env_keys` (the runner env file's key names, sorted; never values), `env_file` (its path) and `probed_at`; a row stored by an older runner is read through `normalizeCapabilities`, which fills those as empty and the missing logins as `null`), workspace_path, token_hash UNIQUE (sha256 of the atrn_ token), max_parallel_jobs (default 2, 1–32), status ∈ online|offline, last_seen_at, revoked_at, created_at`; `UNIQUE(user_id, name)` — one configured name is one runner (NULLs are distinct, so shared runners are guarded by the partial unique index `runners_shared_name_unique (name) WHERE user_id IS NULL`). Personal: listed to its user (`GET /api/runners`) and to org admins. Revoked / deactivated-user runners cannot connect.
- `runner_checkouts (runner_id, repo_id) PK, path, clone_status ∈ cloning|ready|failed, last_fetch_at`: where each runner keeps its clone of a repo, upserted after every `checkout.prepare`. `project_repos.git_path` / `clone_status` are **kept** (P5 ruling, deviating from): they are the server's own clone, used by the `local` executor (vitest, e2e, `ATLAS_EXECUTION=local`) and by runners for a repo with no `git_url`.
- `runner_jobs`: `id, runner_id, type ∈ checkout.prepare|agent.run|command.run|git.op|terminal|prompt.oneshot|local.rpc|repo.op, status ∈ queued|sent|running|done|failed|lost|cancelled, payload_redacted jsonb (never run tokens, setup scripts, redaction lists or staged files), result jsonb (an agent.run keeps only {exit}; a command.run only {kind, exit_code, log_path}, never its output), workflow_run_id, agent_run_id, cli_session_id, created_at, started_at, finished_at`. `IRunner.live_jobs` = its sent/running rows ("what is my runner doing").
- `agent_runs.runner_id` — the runner that executed the step (P4: also Run-now and agent-test runs).
- Migration `004_runner_execution` (P4): `cli_sessions.runner_id` (the runner hosting the PTY; `worktree_path` is a path there; null = in-process), `agent_test_runs.runner_id` (the runner the test checkout, script and judge ran on), `runner_jobs.type` += `terminal | prompt.oneshot | local.rpc | repo.op`.
- Migration `005_drop_auto_fetch` (P5): `DROP TABLE project_schedules` — auto-fetch is gone (every runner job fetches first). Its `down` recreates the table empty.

### IAgent
**Why this entity exists**: An agent is a reusable AI worker definition (CLI + model + effort + prompt + memory + checklists). Since ADR 0014 it carries no schedule, routing or git-delivery state — workflows own those — so the same agent can be a node in many workflows. The engine sets `items.assignee_agent_id` to the agent of the step currently running, which keeps assignee chips meaningful.

AI agent profiles. **Not seeded** — a fresh DB has zero agents; each row is created by installing a marketplace catalog entry (`/agents/marketplace`, `POST /api/marketplace/agents/:id/install`), which also copies the entry's checklists. Creating a workflow from a template installs any catalog agents its graph references.

Fields (`IAgent`): `id, name, category, cli, model, effort, framework, prompt_md, prompt_version, status, accent_color, sort_order, description, designation, role_id, glyph, memory_cadence, kind_slug, settings_json, marketplace_source_id, marketplace_pulled_version, created_at, updated_at`

- `category` ∈ `software-dev | marketing | content | design`
- `cli` ∈ `claude | copilot | ollama | codex | gemini | opencode` (migration 029 widened the CHECK for `ollama`, `017_codex_cli` for `codex`, `032_gemini_cli` for `gemini`, `034_opencode_cli` for `opencode`; the same six-value CHECK is on `cli_models.cli`, `cli_sessions.cli` and `marketplace_agents.cli`). `017_codex_cli` seeds two `cli_models` rows for `codex`: `gpt-5.3-codex` (the default) and `gpt-5.4`; its `down` deletes them and fails while a Codex agent or session exists. `032_gemini_cli` seeds two `gemini` rows the same way: `gemini-2.5-pro` (the default) and `gemini-3.5-flash` (the pinned CLI 0.68.0's `DEFAULT_GEMINI_MODEL` and `DEFAULT_GEMINI_FLASH_MODEL`), with the same `down` rule
- `status` ∈ `active | inactive` (pause/resume toggle). A workflow step whose agent is missing or inactive parks the workflow run.
- `prompt_version` increments on each prompt edit; history lives in `agent_prompt_versions`.
- `accent_color` is a hex string used for chips/avatars
- `description` is the free-text blurb shown on cards and the Overview tab; editable from the Overview tab.
- `glyph` is a Material Symbols icon name used on the card avatar + agent chips; editable via the Identity panel's "Replace glyph" picker. Empty falls back to a per-category default.
- **Delete guard (ADR 0014):** `DELETE /api/agents/:id` → 409 while any `workflows.graph` references the agent.
- **Identity + lifecycle columns**:
  - `designation` — human-readable role label (e.g. "Product Owner", "Code Review Lead"). Shown next to the agent name in the Sidebar identity panel. With A08 it acts as an optional **per-agent display override** on top of `role_id`; empty falls back to the role's canonical label (then category).
  - `role_id` — A08. FK into the SDLC role catalog (`roles.id`, `ON DELETE SET NULL`, indexed `idx_agents_role_id`). NULL on autonomous agents (ai-news, market-research, regulations, jira-to-epic, ai-readiness, knowledge-base). SDLC catalog entries carry their `role_id` (`po`, `architect`, `engineer`, `qa`, `automation`); there is no Spec Writer agent (its job merged into Architect).
  - **Reviewers are separate agents**: each performer has a paired reviewer agent (e.g. `agent-coder` → `agent-code-reviewer`). The pairing lives in a workflow graph (reviewer pass → next step, reviewer fail → back to the writer), not on the agent.
  - **Removed columns:** `kind` / `reviewer_agent_id` (migration 019); `handoff_prompt_md`, `max_rounds`, `requires_item`, `requires_worktree`, `push_code`, `raises_pr`, `schedule_*`, `cron_expr`, `concurrent_runs`, `last_run_at`, `next_run_at` (migration 036, ADR 0014).

**Related tables:** `agent_checklists` (the agent's quality gate: required rows must come back `passed` in the `atlas-outcome` checklist, or a `done` routes as a fail), `agent_memory` (one row per agent — procedural-memory markdown), `agent_prompt_versions` (append-only prompt history). Migration 036 dropped `agent_handoff_rules`, `marketplace_agent_handoffs` and `agent_round_counts`.
> ⚠️ **An empty required checklist is an automatic pass.** `agent-runner-outcome-routing.ts:72` returns `apply_on_pass` when `requiredChecklist.length === 0`, so an agent with no rows can never fail its gate. All five reviewer agents shipped `checklists.json: []` until 2026-09-20 and therefore passed unconditionally — the Delivery workflow opened PRs with red test suites while every reviewer reported green (campaign F-012). Rows are also **self-reported**: the router trusts `item.passed` from the agent's `atlas-outcome` block and never re-runs the guardrail script whose exit code the row describes. A catalog checklist change only reaches installed agents when `manifest.json`'s `version` is bumped — `services/marketplace.ts:224-225` gates `upgrade_available` on `installed_version < catalogVersion` — and the Owner then accepts the `checklists` field.


### IRole (A08 â€” SDLC role catalog)
**Why this entity exists**: A canonical lookup table for the 10 SDLC roles an agent can play (PO, Spec Writer, Engineer, QA, Architect, Tester, Automation, DevOps, Security, Designer). Created in migration 025. Read by the Agents page Role filter chip and the AgentCard subtitle fallback; edited by the Owner via `PATCH /api/roles/:id` to update curated default prompts without touching any existing agent. The catalog *shape* is governed by the `SdlcRole` enum in `@atlas/shared` â€” runtime rows mirror that enum, they don't extend it.

Fields: `id, label, description, default_prompt_md, default_reviewer_prompt_md, default_status, sort_order, created_at, updated_at`

- `id` is the slug (e.g. `'engineer'`), PRIMARY KEY, FK target for `agents.role_id`.
- `default_status` âˆˆ `'active' | 'inactive'` (DB CHECK). Active for `po`, `spec-writer`, `engineer`, `qa`; inactive for the other six. **Seed-time policy only** â€” the catalog never re-disables a runtime-enabled agent.
- `default_prompt_md` / `default_reviewer_prompt_md` are the curated starter prompts copied into a new agent's `agents.prompt_md` / `reviewer_prompt_md` at seed time. The runner reads from the agent row, never from the catalog, so edits to the role default don't propagate to existing agents.

Full doc: `role-catalog.md`.

### IAgentPromptVersion
**Why this entity exists**: Every `prompt_md` edit on an agent gets a row here, so the Prompt tab's "Version history" can survive across machines and the Owner can revert a regression. The currently-active version is whatever `agents.prompt_version` points at; older rows are kept indefinitely. Revert never mutates a historical row â€” it appends a NEW row at the next version whose `reverted_from` links back to the source.

Fields: `id, agent_id, version, body_md, edited_by, reverted_from, created_at`

- `agent_id` FK â†’ `agents(id)` ON DELETE CASCADE
- `(agent_id, kind, version)` is UNIQUE (kind partitions the performer vs reviewer histories under the two-persona model)
- `kind` âˆˆ `'performer' | 'reviewer'` (DB CHECK), DEFAULT `'performer'`. Added by migration 020 alongside the `agents.reviewer_prompt_version` column.
- `reverted_from` is null on first-time saves, set to the source version on revert

### IAgentMemory
**Why this entity exists**: Procedural memory captures *self-corrections* â€” what the agent learned from past runs ("don't bounce empty AC", "prefer concrete actors over 'user'"). It lives next to the agent rather than in the prompt body so the Owner can edit it without churning the prompt version. One row per agent (`agent_id` is the PK), so reads never have to branch on "first-ever access" â€” `GET /agents/:id/memory` auto-creates an empty row.

Fields: `agent_id, body_md, version, source, last_run_id, runs_since_regen, updated_at`

- `agent_id` FK â†’ `agents(id)` ON DELETE CASCADE
- `source` âˆˆ `ai-generated | manual-edit` â€” flips back to `ai-generated` on every regenerate, flips to `manual-edit` on every PUT.
- `version` increments on each PUT and each regenerate
- `last_run_id` FK â†’ `agent_runs(id)` ON DELETE SET NULL; the run that triggered the most recent regeneration (null until first regenerate, or after that run is deleted)
- **Theme 08 â€” `runs_since_regen`**: counter incremented per completed/errored run (errors count double â€” they carry more signal). When this reaches `agents.memory_cadence`, `maybeRegenerateAfterRun()` fires a cadence regen and resets to 0.

### Theme 08 â€” Memory boundary rule, lifecycle, and audit

**Memory boundary** (`MEMORY_BOUNDARY_RULE` const in `services/agent-memory.ts`, embedded into the regenerate prompt and the `updateAgentMemory` MCP tool description verbatim):

> Memory is for *behavioral generalizations* of how the agent should approach future similar work â€” process, style, anti-patterns, escalation triggers. It is NOT for product or project facts. Test: "would this fact be just as true if a different item or different project hit this code path?" If yes â†’ memory. If tied to project X / item Y / specific user â†’ does NOT belong; project-specific facts go in item comments or spec_md.

**Memory lifecycle (Theme 08)** â€” four triggers fire memory writes:

1. **Manual** â€” Owner clicks "Regenerate from runs" in the Memory tab, or the POST `/api/agents/:id/memory/regenerate` route is called directly.
2. **Cadence** â€” `agent-runner.completeRun/errorRun` calls `agentMemoryService.maybeRegenerateAfterRun(...)`. It increments `runs_since_regen` (by 2 on error, by 1 on success), and fires regen when the count reaches `agents.memory_cadence`. Counter resets on regen.
3. **High-signal** â€” `maybeRegenerateAfterRun` also scans the most recent Owner comment on the run's item for `[lesson:]` or `[memory:]` markers. If present, regen fires immediately regardless of cadence.
4. **A06 â€” Agent self-draft (`mcp_update`)** â€” Working Protocol bullet #5 (performer) and the symmetric "End-of-run memory draft" section (reviewer) direct agents to call `updateAgentMemory(mode='append')` when they noticed a *generic behavioral lesson*. Agents only fire it when warranted; the cadence regenerator is the safety net for runs that don't. Memory tools (`getAgentMemory` + `updateAgentMemory`) are granted to every active seeded agent (`agent-po-writer`, `agent-spec-writer`, `agent-coder`, `agent-qa-writer`, `agent-ai-readiness`) via `ALLOWED_TOOL_SEEDS`; `agent-defaults-sync` reconciles to existing DBs on boot.

`regenerate()` acquires a session-scoped `pg_advisory_lock` keyed on the agent id so two regens for the same agent can't race. The second concurrent call no-ops and returns the current memory row.

**Memory writes from MCP** â€” the `updateAgentMemory` MCP tool supports two modes:
- `mode='replace'` (default) â€” overwrites the whole body via PUT; equivalent to the legacy behaviour.
- `mode='append'` â€” surgical append of a single bullet under `## Course corrections`. Calls `agentMemoryService.appendLesson(...)` which bumps `version`, audits with `trigger='mcp_update'`, and does NOT reset the cadence counter.

**A06 â€” soft boundary-rule filter** â€” every audit row carries `boundary_flags: string[]` populated by `detectBoundaryViolations()` against the new body. Flags: `item_id` (matches `epic_â€¦|story_â€¦|sub-task_â€¦|sub-bug_â€¦|bug_â€¦|task_â€¦`), `agent_id` (`agent-*`), `project_id` (`proj_â€¦|project_â€¦`), `run_id` (UUID). Soft â€” memory still persists (Owner's choice); the Memory tab renders an amber "BOUNDARY" chip on non-empty rows so drift is visible. Heuristic only â€” no DB-side reject.

### IMemoryRegeneration (Theme 08 audit log)

**Why this entity exists**: The Memory tab shows a sparkline of when memory shifted and by how much. The audit row captures every regen â€” trigger source, version delta, byte-diff metrics â€” so the Owner can tell at a glance whether the agent is learning healthily (regular cadence rows + occasional high-signal) or stuck (no rows in weeks despite many runs).

Fields: `id, agent_id, run_id, trigger, prev_version, new_version, prev_body_hash, new_body_hash, chars_added, chars_removed, boundary_flags, cost_usd, created_at`

- **`cost_usd` (migration 007, DB-only)** — what the rewrite cost. Regeneration asks for `--output-format stream-json` (runner `prompt.oneshot` or in-process), takes the text from the `result` event and the price from `parseClaudeCostFromOutput`; Ollama = 0, simulated / unparseable = null. `agent_id` has no FK, so the row outlives its agent. Not in any spend total: a rewrite has no user or project for `spendScope` to place it, so it is org-level spend, recorded here only (surfacing it needs a field in the shared analytics type).

- `trigger` âˆˆ `manual | cadence | high_signal | mcp_update` (CHECK constraint)
- `run_id` is nullable â€” manual regens have no run; `mcp_update` rows may carry the run id of the agent's session
- `prev_body_hash` / `new_body_hash` are sha256 hex; `chars_added` / `chars_removed` approximate the diff via longest-common-prefix (metric-only for the sparkline, not a structural diff)
- **A06 â€” `boundary_flags` JSONB** array of `'item_id' | 'agent_id' | 'project_id' | 'run_id'` slugs detected in the new body. Empty when clean. Migration `023_memory_boundary_flags.ts`.

### ICommitVerification (Theme 11)

**Why this entity exists**: One commit per chore is a discipline rule the agent must self-enforce, but a rule with no audit is a suggestion. After every issue-attached agent run, the verifier in `services/commit-verifier.ts` shells out to `git log --since <run.started_at>` in the project's cwd, parses every commit subject against the Conventional-Commit pattern, and persists the classification (`compliant` | `partial` | `silent` | `clean`). The Agent Detail Overview tab renders the last 10 as colored dots â€” the Owner sees at a glance whether the agent is following discipline.

Fields: `id, run_id, item_id, agent_id, result, commit_count, problems, checked_at`

- `result` âˆˆ `compliant | partial | silent | clean` (CHECK constraint). Verifier classification:
    - **`clean`** â€” no commits made AND no dirty modifications (legitimate read-only run, or non-git cwd).
    - **`silent`** â€” files modified during the run but never committed (the worst result; flagged with a system comment on the item).
    - **`partial`** â€” at least one commit but some commit had problems (missing `Refs:` line, non-Conventional subject, unknown type, summary > 60 chars).
    - **`compliant`** â€” every commit in the window parsed cleanly with a valid `Refs:` line.
- `commit_count` â€” total commits found in the window.
- `problems` JSONB â€” array of `{ commit_sha?: string; reason: string }`. Reasons: `subject-not-conventional`, `unknown-type:<x>`, `summary-too-long`, `refs-missing`.
- `run_id` / `item_id` carry the audit forward without an FK so historical rows survive run/item purging.

Verifier emits SSE `commit_verification { agentId, runId, commitVerificationResult }` after every audit. Non-clean results also append a system comment to the item so the activity feed surfaces the audit.

Migration 013. Index: `idx_commit_verifications_agent_checked` on `(agent_id, checked_at DESC)` so the Overview tile fetches the agent's last 10 quickly.

### Theme 09 â€” autonomous-agent fleet columns

Two columns on `agents` for the autonomous fleet (and any future custom agents):

- **`kind_slug` TEXT NOT NULL DEFAULT 'custom'** â€” archetype tag. Fixed slugs for the 4 seeded agents (`ai-news` | `market-research` | `regulations` | `jira-to-epic`); `custom` for everything else. No CHECK constraint â€” Owner-created kinds can carry their own slugs.
- **`settings_json` JSONB NOT NULL DEFAULT '{}'** â€” per-archetype config. Schema depends on `kind_slug`; validated at the route boundary via the Zod schemas in `@atlas/shared/agents/settings-schemas.ts`. `custom` agents pass through (`.passthrough()`).

Migration 011. Index: `idx_agents_kind_slug` on `agents(kind_slug)`.

The autonomous catalog entries (`agent-ai-news`, `agent-market-research`, `agent-regulations`, `agent-jira-to-epic`, `agent-ai-readiness`, `agent-knowledge-base`) ship `status: 'inactive'`. They have no cadence of their own: a `trigger='schedule'` workflow with `input_kind='none'` runs them. The prompt builder renders `{{ key }}` placeholders against `settings_json` so prompts can reference their config (`{{ topic }}`, `{{ competitors }}`, etc.); missing keys render as `(unset)`.

**Installable agents** come from `packages/api/src/marketplace/catalog/*/{manifest.json,prompt.md,checklists.json}` (synced into `marketplace_agents` by `runSeed`): 10 SDLC agents (PO Writer, PO Reviewer, Architect, Architect Reviewer, Coder, Code Reviewer, QA Writer, QA Reviewer, Automation Engineer, Automation Reviewer) + 6 autonomous agents. The starter workflows that wire them live in `packages/api/src/marketplace/workflows/*.json` — see `swarm-architecture.md`.

### IProject
**Why this entity exists**: Projects are the top-level work container â€” every issue tunnels through `project_id`. **ADR 0018:** a project is a *container*, not a repo — it holds 0..N repos, all equal, and the git fields it used to carry moved onto them (migration 045).

Fields: `id, name, issue_key_prefix, description, status, guardrails_md, default_workflow_id, branch_prefix, shared_runners, required_tools, created_at, updated_at, last_activity_at`

- `is_test_sandbox` (migration 002, DB only; unique partial index — at most one): the **Tests** project agent tests run in by default (`services/test-project.ts`). Created on first use with prefix `TST` (next free `TSX`/`TSY`/`TSZ`/`TXT` if the Owner already uses it) and one local sample repo `atlas-test-sample` under the workspace root — no remote, no credential, `verify_command` `npm test` — so nothing a test agent does can be pushed.

- `jira_status_map` (jsonb, migration 009) — `IJiraStatusMap` `{ draft?, ready, in_progress?, waiting_for_info?, in_review?, done? }`, each a list of Jira status names, matched case-insensitively.
  - `ready` is required. No name may appear in two groups (`JiraStatusMapSchema`).
  - NULL = Jira status ignored (pre-v2 behaviour).
- `shared_runners` (boolean, NOT NULL, default false; migration 014) — an org admin lets this project's Tasks use shared runners.
- `required_tools` (text[], NOT NULL, default `{}`; migration 033, ADR 0049) — toolchain names (`RequiredToolsSchema`: lowercase, ≤ 20) a runner must report in `capabilities.tools` before dispatch sends this project's Tasks to it.
- `branch_prefix` (text, NOT NULL, default `atlas`; migration 009 `009_branch_prefix.ts`) — first segment of the branches Atlas creates for the project: the workflow engine's `<prefix>/wf/<item id | run id[:8]>` and a terminal session's default `<prefix>/terminal/<short id>`. Sub-task runs reuse the Task's branch. Changing it never renames existing branches. `WORKTREE_BRANCH_RE` (api) / `WORKTREE_BRANCH_RE_SOURCE` (shared) accept any `<prefix>/<role>/<id>`.
- `default_workflow_id` (FK → `workflows`, SET NULL; migration 022) — the Task workflow `/tasks/new` preselects for this project. Must be `input_kind='item'` and global or this project's. **Read only by the create form** — the server never applies it, so a Jira import or any create without `workflow_id` stays an unqueued draft (ADR 0016).

- `guardrails_md` is free-form markdown (project guardrails are a separate table â€” see below)
- Env secrets, guardrails and the constitution stay project-level and are staged into every repo. A repo may add its own secrets (`repo_env_vars`), which win over the project's in that repo's setup script only.
- A project with **no** repos is a normal state (its last repo was removed, or it was created before one was added): it can hold Tasks but cannot queue them.

### IProjectRepo (ADR 0017, migrations 043 + 045)
A git repo of a project. Fields: `id, project_id, name, git_url, git_path, credential_id, default_branch, clone_status, setup_sh_body, setup_ps1_body, max_concurrent_tasks, branch_url_template, test_command, provider`. **B2:** a **linked** repo (`POST …/repos {mode:'link'}`) has `git_path = ''` and `clone_status = 'ready'`: no server clone, runners clone from `git_url` (no migration; the column stays NOT NULL). (`verify_command` was dropped by migration 006, ADR 0028.)
- Every repo is an ordinary `project_repos` row; **there is no primary**. A repo that predates ADR 0018 carries its project's id, which is what kept its worktrees, git-lock key and Jira sources valid through migration 045.
- `name` is a slug unique within the project and is the repo's folder name in a multi-repo workspace. Each repo has its own credential, default branch, clone status and setup scripts.
- **Order matters**: `position, created_at`. The *first* repo of a Task holds Task-wide files, hosts the multi-repo workspace folder, and lends its credential to the agents as `GH_TOKEN`.
- `branch_url_template` (migration 024, `text NULL`): generic git only, the branch page URL (https, ≤500 chars, must contain `{branch}`; `UpdateProjectRepoSchema`; the service allows only `{owner}`, `{repo}`, `{branch}`, none in the host). `project-repos.ts` `branchUrl(repo, branch)` fills `{owner}` = every path segment of `git_url` but the last, `{repo}` = the last without `.git`, `{branch}` = each branch segment `encodeURIComponent`'d (so `#`, `?`, spaces stay in the path); null without a template, for an empty/`.`/`..` branch segment, or when the result is not https on the template's own host.
- `provider` (`GitProviderId` = `github | gitlab | generic`) is **derived** from `git_url` on every read and never stored (until Wave 6a Task 2 wires `providerFor`, every repo reads `github`). `repo_url` on create takes https with two or more path segments; the provider's exact path shape is checked by the server (`assertGithubUrl`: exactly `owner/repo`).
- `max_concurrent_tasks` (migration 020, `integer NOT NULL DEFAULT 1`, CHECK 1–10): how many Tasks may hold the repo at once (ADR 0040). Dispatch, manual start, the Queue's wait reason and CI follow-through read it (`fullRepos` in `workflow-engine.ts`). A **running** For-each child on the repo holds a slot against Tasks too (named by its workflow); a parked one does not. For-each children themselves wait on Tasks and on other live (running or parked) children of the repo (`repoFullForChild`).
- `clone_status` âˆˆ `pending | cloning | ready | error`
- Verification is no longer a per-repo field. It is the workflow's **Script** steps (`graph` nodes of type `script` with a typed `command`, ADR 0028). Migration 006 dropped `project_repos.verify_command` and rewrote every saved `gate` node (in `workflows.graph` and `workflow_runs.graph_snapshot`) to an empty `script` step.
- `test_command` (migration 050, `text NULL`, ADR 0028 amendment): the repo's declared test suite, set on the Setup tab. Only a Script step with **no command** runs it (each repo its own; repos without one are skipped; none at all parks `wiring_gap`). End never runs it. Agents see it in `.atlas/current-task.md` (`## Test command` for one repo, the Test command column of `## Repositories` for several).
- `setup_by_org_admin` (migration 057, `boolean NOT NULL DEFAULT false`, server-only, not in `IProjectRepo`): set on every save of `setup_sh_body` / `setup_ps1_body` to whether the saver is an org admin in person. Only then does the setup script substitute org shared secrets; otherwise project and repo secrets only. Rows with a non-empty script at migration time were backfilled `true` (grandfathered).
- **Repo secrets** (`repo_env_vars`, migration 049, ADR 0036 amendment): `id text PK, repo_id -> project_repos ON DELETE CASCADE, key, value_encrypted (AES-256-GCM via services/crypto.ts), updated_at timestamptz DEFAULT now()`, `UNIQUE (repo_id, key)`. The third secrets tier: a repo's setup script substitutes `${variable.KEY}` from repo > project (`project_env_vars`) > org (`environment_secrets`). Never returned by a list; the full masking set (`secretValues`, the verification gate) holds every repo value of the project, two repos with one key included.

### ITask (ADR 0015)
**Why this entity exists**: The Task is the unit the Owner schedules and verifies. One Task = one workflow run = one branch = one PR (or one push to the default branch): its workflow does everything the Task needs, including creating and working its sub-tasks, and the Owner verifies the one result. It replaced the epic (migration 037).

Top-level item, scoped to a project. `items.type = 'task'`, no parent.

Fields (`ITask`): `id, project_id, title, description, status, assignee_agent_id, workflow_id, reporter_agent_id, priority, acceptance_criteria, spec_md, pr_url, labels, repo_ids, worktree_branch, worktree_path, created_at, updated_at`. `ITaskListItem` adds `sub_task_count`.

- `repo_ids` (ADR 0017/0018, migrations 043 + 045): the project repos the Task works on, in order.
  - The first repo holds Task-wide files such as specs and QA CSVs.
  - A Task always names at least one repo: create fills in the only repo of a single-repo project and 400s when there are several to choose from. Queueing a Task whose repos were all removed 409s.
  - The list is validated against the project, and changing it returns 409 while a workflow run (running or parked) holds the Task.
  - With several repos, the run works them side by side in one workspace and opens one PR per changed repo, all listed as `item_external_links`. `pr_url` is the first PR, and the Task closes when the **last** PR merges.

- `workflow_id` (FK → `workflows`, SET NULL; migration 035) — the Task workflow it is queued for (`PUT /api/items/:id/workflow`, Tasks only, or `workflow_id` on `POST /api/tasks`).
- `spec_md` — the Architect step's spec for the whole Task; `pr_url` — the one PR its run opened (also an `item_external_links` row).
- `worktree_branch` — the run branch (`atlas/wf/<taskId>` unless the Owner points it at a valid existing branch); `worktree_path` stays null for workflow runs (the path lives on `workflow_runs`).
- `id` is `<project issue_key_prefix>-<seq>` (e.g. `SDB-12`), shared counter with sub-tasks.
- Closing (`→ done`) is refused with 422 while any sub-task isn't `done`, unless overridden (`assertChildrenDone`, `routes/tasks.ts`).
- `is_test` (migration 016; **on the wire** as optional `is_test` on `ITask`/`ISubTask` since migration 002): the item an agent test run materialised. **Visible everywhere** since migration 002; the web tags it "Test". See `items_live` below.

> **All items carry a nullable `reporter_agent_id`** referencing `agents.id`. Agent-created items stamp the creating agent (the caller's run token, `principalAgentId`;); UI-created items stamp `null`, rendered as Owner. Agent narrative flows through the comments thread (the `proposed_plan_md` trio was dropped by migration 021).

### ISubTask (ADR 0015)
**Why this entity exists**: A piece of its Task's work — typically one end-to-end capability (PO Writer's `dev` sub-tasks) or the tests for one (`[QA]` twins labelled `qa`), or an Owner-written item such as one bug fix in a batch. Sub-tasks are never queued for a workflow of their own: the Task's run works them one at a time through its Sub-tasks steps, on the Task's branch.

`items.type = 'sub_task'`, `parent_id` = a Task (trigger `items_check_parent`).

Fields (`ISubTask`): `id, task_id, title, description, status, assignee_agent_id, reporter_agent_id, priority, acceptance_criteria, started_at, labels, created_at, updated_at`. No `workflow_id`, spec, PR or worktree fields on the wire (migration 037 cleared `workflow_id` on sub-tasks).

- `labels` choose the Sub-tasks step that runs the sub-task: a step with a `label` takes sub-tasks carrying it; an unlabelled step takes those no labelled step claims.
- Open = status neither `in_review` nor `done`. A sub-task's run ends it at `in_review`; the Owner closes it after verifying the branch, and re-running the Task redoes only open sub-tasks.
- `started_at` is stamped on the first `in_progress` transition through the API.

> **Removed by migration 037:** item kinds `epic`, `story`, `bug`, `sub_bug` (converted, see `api-surface.md` migrations), the bug-only columns (`steps_to_reproduce`, `expected`, `actual` — folded into the description as `### …` sections first — and `frequency`, `failure_scope`, `detected_at`, `occurrence_count`, `occurrence_total`), `items.created_by_workflow_run_id`, and the `item_type` enum (`type` / `parent_type` are text + CHECK). The `points` column still exists in the DB but is on neither interface.

### IComment
**Why this entity exists**: Discussion threads on issues are polymorphic by design â€” the same conversation table works for every issue type so the unified `IssueDetailShell` can render a comment thread without per-type branches. Distinct from IIssueEvent because comments are free-form human/agent prose, whereas events are structured state transitions. Both feed the merged activity stream so the Owner reads one timeline.

Threaded comments on any issue.

Fields: `id, issue_type, issue_id, author, body, created_at` — `issue_type` ∈ `task | sub_task` and `author` ∈ `'owner' | 'agent'` (`agent` rows include `agent_id`).

**Agent attribution is resolved at write time, not read time.** There is no denormalized author name: the UI looks `agent_id` up in the agents list (`ActivityCard.tsx`) and falls back to the literal string `"Agent"` when it is null. Three writers reach `commentsService.create` - `POST /api/comments`, `POST /api/issues/:type/:id/reply`, and the MCP `update_item({action:'add_comment'})` - and only the middle one enforces `agent_id` (`ReplyToItemSchema` refines it; `CreateCommentSchema` defaults it to null). The MCP path has no bound identity at all: `resolveAgentId` reads `ATLAS_AGENT_ID`, which nothing sets and nothing usefully can, because `plugins/mcp-host.ts` serves one in-process MCP on a shared loopback port for every agent (`boundAgentId: ''`) - so identity came down to an optional tool argument the model often omitted.

Since 2026-09-12 `create()` resolves a missing `agent_id` from the item's live run (`agent_runs` where `status IN ('queued','in_progress')`), which migration `003_active_run_invariant.ts` constrains to at most one row per item via a partial UNIQUE index. `create()` mirrors the resolved id into the `comment_added` event's `actor_agent_id`, so the same fix stops the activity feed attributing agent actions to the Owner. Rows written before the fix are repaired by migration `031_backfill_agent_comment_attribution.ts`; a comment with no run covering its timestamp stays null and still renders as `"Agent"` - deliberately, since guessing would put a wrong name in an audit trail.

`comments_agent_id_fkey` is `ON DELETE SET NULL`, so deleting an agent still erases its name from every comment it ever wrote. A denormalized `author_name` column is the only durable answer (`counts.ts` / `routes/analytics.ts` already denormalize `a.name as agent_name` for the dashboard); not shipped - it needs a migration + backfill of its own.

**Owner reply resumes a parked workflow run (ADR 0014).** When the Owner comments on an item whose workflow run is `waiting_for_owner`, `create()` claims the run inside the comment's transaction (run → `running`, item → `in_progress`, `status_changed` event with `detail='resumed_by_owner_reply'`), broadcasts `counts_changed` after commit, and calls `workflow-engine.continueResumedRun` in the background: a run parked on an Owner node follows its pass connection; a run parked on an agent node re-runs that step with `loop_count` reset. With Sub-tasks steps (ADR 0015) a parked sub-task parks both runs: a reply on the sub-task resumes its child run and flips the Task run back to `running`; a reply on the Task resumes the Task run, which resumes the waiting child. Agent comments never trigger it; an item without a parked run is left alone.

### IItemExternalLink
Off-platform URL attached to an item: `link_kind='pull_request'`, `'jira_issue'` (migration 042; written only by the Jira bridge, with `external_ref` = the Jira key and `title` = its summary), `'github_issue'` (`019_github_issues`; written only by the GitHub Issues bridge, ADR 0039, with `external_ref` = `<repo name>#<n>` and `title` = the issue title), `'gitlab_issue'` (`025_gitlab_issues`; written only by the GitLab Issues bridge, ADR 0042, with `external_ref` = `<repo name>#<iid>` and `title` = the issue title), `'linear_issue'` (`031_linear`; written only by the Linear bridge, ADR 0046, with `external_ref` = the issue identifier such as `ENG-12`, refreshed when the issue moves team, and `title` = the issue title), `'asana_task'` (`039_asana`; written only by the Asana bridge, ADR 0053, with `external_ref` = the task gid and `title` = the task name), `'azdo_work_item'` (`040_azure_boards`; written only by the Azure DevOps bridge, ADR 0054, with `external_ref` = `AB#<id>`, `url` = `<org>/<project>/_workitems/edit/<id>` refreshed when it moves project, and `title` = the work item title), or `'branch'` (`024_git_providers`; the branch a generic-git delivery pushed, written only by delivery when the repo has a `branch_url_template`: `url` = `branchUrl(...)`, `external_ref` = the branch, `title` = `<repo>: <branch>`). A `branch` link is never a PR: the PR sync, merge detection, CI follow-through and the Related card's Pull Requests rows read only `pull_request`; the Task rail shows it as **Branch pushed**. Table `item_external_links` (migration 020), UNIQUE `(item_id, url)`, cascades on item delete. `EXTERNAL_LINK_KINDS` (what the UI and MCP may add by hand) stays `['pull_request']`.

Fields: `id, item_id, link_kind, url, title, external_ref, created_at, created_by_run_id, pr_state, ci_state, ci_failing_checks`.

- `pr_state` ∈ `'open' | 'merged' | 'closed' | null` (migration 033, CHECK constraint) — last GitHub state observed for a PR link; null until the first successful lookup. A repo with no credential is read through the Task owner's runner and `gh` (runner mode; `external-links.ts::fetchGithubPrViaRunner`), so merge-close and CI follow-through work there too; in `ATLAS_EXECUTION=local` it stays null.
- `pr_state_checked_at` (DB only, not on the wire) — stamped on every lookup attempt, success or failure. Reading the links (`GET …/external-links`, every `/full` envelope) refreshes PR links older than 5 min in the background; `POST /api/issues/:type/:id/external-links/refresh` refreshes synchronously.
- `ci_state` ∈ `'pending' | 'success' | 'failure' | null` (migration 023, CHECK) — CI on an **open** PR's head commit (check runs + legacy statuses, see `ci-routing.ts`). Null = no CI observed (a repo without checks, or never read), not success. `ci_failing_checks` = `ci_summary` jsonb `[{name, detail}]`, `[]` unless failing.
- DB only: `ci_head_sha`, `ci_checked_at`, `ci_handled_sha` (head commit Atlas already acted on), `ci_fix_attempts` (automatic fix runs started). A Task in review whose PR goes red on a new commit gets a comment + `needs_you` notification and, at most twice per Task and never over a live run, a fix run (a "Fix failing CI" sub-task continued from the Sub-tasks step, else a restart on the same branch) — `ci-follow-through.ts`.

### IJiraConfig / jira_sources / jira_issues (ADR 0016, migrations 042 + 044 + 010 + `010_personal_jira`)
**Jira is personal** (`010_personal_jira`, 2026-11): each user connects their own account, on `users` columns — `jira_site_url`, `jira_email`, `jira_api_token_enc` (AES-GCM via `user-preferences` `seal`/`open`), `jira_enabled` (default false; **true** since `048_jira_import_default_on`, and `setMyQuery` sets it), `jira_poll_interval_minutes` (default 15, CHECK ≥ 5), `jira_extra_fields` jsonb, `jira_last_sync_at`, `jira_last_sync_ok`, `jira_last_sync_message`. The org singleton `jira_config` was **dropped**; its token was not copied to anyone (a shared token must not become one person's identity), so users reconnect. `IJiraConfig` (`GET /api/me/jira`) maps those columns without the prefix and never carries the token, only `api_token_set: boolean`:
- `enabled`, `site_url`, `email`
- `poll_interval_minutes`
- `extra_fields` (string[])
- `last_sync_at`, `last_sync_ok`, `last_sync_message`

`jira_sources` — one row per **query + workflow + repos** combo:
- `id serial PRIMARY KEY`. The id IS the routing order, **globally, across every project**.
- `project_id` → `projects`, `ON DELETE CASCADE`.
- `jql`, `workflow_id` → `workflows` `ON DELETE SET NULL` (null leaves imported Tasks as drafts with a `needs_you` notification).
- `repo_ids jsonb`, ordered, the same shape as `items.repo_ids`; `projectRepos.remove()` strips a deleted repo from both.
- `owner_user_id` → `users`: who created it. **The source syncs with its owner's Jira connection**; a source whose owner isn't connected (or switched sync off) is skipped. `IJiraSource` carries `owner_user_id` and `owner_name` (the owner's display name, joined) — the project tab shows "Syncs as <owner>".
- `personal boolean NOT NULL DEFAULT false` (migration 044): the JQL is a **scope** that imports nothing by itself; each member's own query runs ANDed with it (`personalJql`: `(<scope>) AND (<query>)`, a trailing `ORDER BY` lifted off either side and appended once, the member's winning; split at the last `ORDER BY` outside quotes), on their connection, and imports Tasks they own. `IJiraSource.personal?`.

`jira_user_queries` (migration 044) — a member's own query on a personal source: `id serial`, `source_id` → `jira_sources` cascade, `user_id` → `users` cascade, `jql`, `workflow_id` (migration 046, → `workflows` SET NULL; null = the source's workflow), `created_at`, `UNIQUE (source_id, user_id)`. `IJiraUserQuery { source_id, jql, workflow_id, created_at }`.

A user counts as connected to Jira with either the API token columns above or an Atlassian row in `user_connections` (ADR 0057), which wins.

**Routing.** Every owner's sync runs the JQL of each source that owner owns. An issue matching several sources still
becomes **one** Task — `jira_issues.jira_key` is the PK — in the project of the
**lowest-id** (first-created) source, with `repo_ids` = the repos of that project's
matching sources in source order. The queueing workflow is that matched source's **own**
`workflow_id`; it used to be "the first source in the winning project that has one", which
let a workflow-less query be queued by a different query's workflow. Because new rows
always sort last, adding a source to a second project can never hijack routing an existing
source already owns.

`jira_issues` is DB-only, one row per imported Jira issue:
- `owner_user_id` → `users` `ON DELETE SET NULL` (`010_personal_jira`; backfilled from `items.owner_user_id`): whose connection imported the issue and posts its progress. Push only sends an issue with its owner's token.
- `jira_key` is the PK.
- `item_id` → the Task. It is SET NULL when the Task is deleted, and such a key is never re-imported.
- `raw`: the last full issue JSON.
- `seen_comment_ids`: Jira comments already reflected in Atlas.
- `posted_comment_ids`: comments the bridge posted to Jira.
- `imported_comment_ids`: Atlas comments that came from Jira.
- `pushed_comment_id`: the digest watermark over `comments.id`.
- `pushed_status`: the last status announced to Jira.
- `done_synced_at`: set once the final comment is posted. A linked Task that leaves `done` while this is set is a **reopen**: the push posts "reopened, …", clears it and transitions Jira again.
- `synced_title` / `synced_description` (migration 008): what the bridge last wrote, so an Atlas edit is kept. Only the part above the managed sections counts.

`jira_attachments` (migration 009), one row per Jira attachment Atlas has seen:
- `id` (Jira attachment id) PK, `jira_key`, `item_id`, `filename`, `mime_type`, `size`.
- `path`: the local copy under `<dataDir>/jira-attachments/`. It is NULL when not copied, and `skipped_reason` says why (`over 25 MB`).
- A failed download writes no row, so the next sync retries it. A file removed in Jira drops its row. Settings → Reset deletes the rows and the folder.

### IGithubIssueSource / github_issue_sources / github_issues (ADR 0039, `019_github_issues`)
The GitHub Issues bridge syncs with the repo's own credential (`project_repos.credential_id`); there is no per-user connection.

`github_issue_sources` — one row per **repo + labels** combo in a project:
- `id serial PRIMARY KEY`; `project_id` → `projects` and `repo_id` → `project_repos`, both `ON DELETE CASCADE`.
- `labels jsonb` — 1–10 non-empty names (≤ 50 chars, `CreateGithubIssueSourceSchema`); an open issue carrying **every** label is imported. `UpdateGithubIssueSourceSchema` cannot change `repo_id`.
- `workflow_id` → `workflows` `ON DELETE SET NULL` (null leaves imported Tasks as drafts with a `needs_you` notification).
- `owner_user_id` → `users` `ON DELETE SET NULL`: the creator, who owns the imported Tasks. `IGithubIssueSource` adds `owner_name` (joined).
- `last_sync_at`, `last_sync_ok`, `last_sync_message`: the source's last pass.

`github_issues` is DB-only, one row per imported issue:
- `id serial`; `github_repo` (`owner/name`, lowercased) + `number` is UNIQUE **globally**: a repo linked to two projects imports an issue into the first source that sees it only.
- `item_id` UNIQUE → the Task, SET NULL when the Task is deleted; such an issue is never imported again.
- `repo_id` → `project_repos` `ON DELETE SET NULL`: whose credential posts back.
- `url`, `state` ∈ `open | closed`, `author_trusted` (author association `OWNER`/`MEMBER`/`COLLABORATOR`; an untrusted author's issue is never refreshed after import).
- `synced_title` / `synced_description`: what the bridge last wrote, so an Atlas edit is kept.
- `posted_comment_ids jsonb` (default `[]`): comments the bridge posted; `pushed_status`: the last status announced; `done_synced_at`: set once the issue is closed for a `done` Task.

### IGitlabIssueSource / gitlab_issue_sources / gitlab_issues (ADR 0042, `025_gitlab_issues`)
The GitLab Issues bridge: the GitHub tables above column for column (`IGitlabIssueSource` = `IGithubIssueSource`, same schemas), on the same engine (`services/issue-bridge.ts`).
- `gitlab_issue_sources` — as `github_issue_sources`. Labels `None` / `Any` (any case) or with a comma are refused: GitLab reads them as wildcards or splits on the comma.
- `gitlab_issues` — as `github_issues` with `gitlab_project` (the project path, lowercased, nested groups kept) in place of `github_repo` and `iid` in place of `number`; `UNIQUE (gitlab_project, iid)` globally. `state` stores GitLab's `opened` as `open`. `author_trusted` = the author's project `access_level ≥ 20` (Reporter, the lowest role that can label an issue). `posted_comment_ids` holds note ids.

### ILinearSource / linear_sources / linear_issues (ADR 0046, `031_linear`)
The Linear bridge (`services/linear-sync.ts`, standalone: not on the issue-bridge engine). One org-wide key in `org_settings` (below); `ILinearConnection { configured, workspace_name, key_owner_name }` is all that is ever returned about it.
- `linear_sources` — `id serial, project_id` (FK CASCADE), `team_id, team_key, team_name` (read from Linear when the source is saved; the team is fixed), `labels jsonb` (1–10, an issue must carry every one, matched ignoring case), `workflow_id` (FK SET NULL), `repo_ids jsonb` (1–20 project repos, as Jira sources: a Linear issue names no repo), `owner_user_id` (FK SET NULL; the creator, who owns the Tasks it imports), `last_sync_at, last_sync_ok, last_sync_message`, `watermark` (the start of the last pass that read everything since the one before; failed, skipped and capped passes leave it; null = list open issues only), `created_at`. At most 20 per project. `projectRepos.remove()` strips a deleted repo from `repo_ids`, as for Jira sources. `ILinearSource` adds `owner_name`.
- `linear_issues` — one row per imported issue: `linear_id` (Linear's issue UUID, UNIQUE: the key, because the identifier changes when the issue moves team), `identifier` (`ENG-123`, refreshed), `item_id` UNIQUE (FK SET NULL; null = Task deleted, never imported again), `source_id` (FK SET NULL; the first source that saw it keeps it, and a null `source_id` is claimed by the next source in the Task's project that sees it), `url`, `state_type` (Linear's state type: `triage|backlog|unstarted|started|completed|canceled`), `author_trusted`, `synced_title`, `synced_description`, `posted_comment_ids jsonb`, `pushed_status`, `done_synced_at`, `push_failures int` (passes in a row Linear refused this row's comment; at 5 the status is marked pushed), `created_at`, `owner_user_id` (migration 053; FK SET NULL; the member whose personal filter imported it, whose token pushes; null = a team source's import).
- `linear_sources.personal` (migration 053, `ILinearSource.personal`): the team + labels are a scope that imports nothing by itself; each member's filter is ANDed onto it, run on their own Linear OAuth token, and they own what it imports.
- `linear_user_queries` (migration 053) — `ILinearUserQuery`: `id serial`, `source_id` → `linear_sources` cascade, `user_id` → `users` cascade, `filter` (a Linear `IssueFilter` as JSON text, sent as `{ and: [scope, filter] }`), `workflow_id` (FK SET NULL; null = the source's), `watermark`, `last_sync_at`, `last_sync_ok`, `last_sync_message`, `created_at`, UNIQUE (source_id, user_id).

### IAsanaSource / asana_sources / asana_tasks (ADR 0053, `039_asana`)
The Asana bridge (`services/asana-sync.ts`, a copy of the Linear bridge). One org-wide personal access token + workspace in `org_settings` (below); `IAsanaConnection { configured, workspace_name, key_owner_name }` is all that is returned about it.
- `asana_sources` — `id serial, project_id` (FK CASCADE), `asana_project_gid, asana_project_name` (read from Asana when saved; fixed), `section_gid, section_name` (nullable, optional filter; fixed), `tags jsonb` (0–10; a task must carry every one, ignoring case), `workflow_id` (FK SET NULL), `repo_ids jsonb` (1–20), `owner_user_id` (FK SET NULL), `last_sync_at, last_sync_ok, last_sync_message`, `watermark` (as Linear's; null = incomplete tasks only), `created_at`, `personal boolean` (migration 054; a scope members add their own filter to, imports nothing by itself). At most 20 per project; `projectRepos.remove()` strips a deleted repo. `IAsanaSource` adds `owner_name`.
- `asana_tasks` — one row per imported task: `task_gid` UNIQUE, `item_id` UNIQUE (FK SET NULL; null = Task deleted, never imported again), `source_id` (FK SET NULL; claimable in the Task's project), `url` (`permalink_url`), `completed`, `synced_title`, `synced_description`, `pushed_status`, `done_synced_at`, `push_failures int`, `created_at`, `owner_user_id` (migration 054; FK SET NULL; the member whose personal filter imported it, so pushes write with their token; null = a team source's import).
- `asana_user_queries` (migration 054) — `IAsanaUserQuery`: `id serial`, `source_id` → `asana_sources` cascade, `user_id` → `users` cascade, `filter` (`IAsanaUserFilter` JSON text `{assignee: 'me'|null, tags[], section: name-or-gid|null}`, at least one set; matched client-side on the source's tasks, "me" = the member's Asana gid from their OAuth connection), `workflow_id` (FK SET NULL; null = the source's), `watermark`, `last_sync_at`, `last_sync_ok`, `last_sync_message`, `created_at`; UNIQUE `(source_id, user_id)`.
### IAzdoSource / azdo_sources / azdo_issues (ADR 0054, `040_azure_boards`)
The Azure DevOps Boards bridge (`services/azdo-sync.ts`, a copy of the Linear bridge). One org-wide PAT + org URL in `org_settings` (below); `IAzdoConnection { configured, org_url, key_owner_name }` is all that is ever returned about it.
- `azdo_sources` — `id serial, project_id` (FK CASCADE), `azdo_project_id, azdo_project_name` (read from Azure DevOps when the source is saved; fixed), `area_path` (work items `UNDER` it; checked against the project's areas on save), `work_item_types jsonb` (1–10, default Task, Bug, User Story), `done_state` (default Closed; every type must have it, checked on save), `workflow_id` (FK SET NULL), `repo_ids jsonb` (1–20), `owner_user_id` (FK SET NULL), `last_sync_at, last_sync_ok, last_sync_message`, `watermark` (as Linear's), `created_at`. At most 20 per project; `projectRepos.remove()` strips a deleted repo. `IAzdoSource` adds `owner_name`. `personal boolean` (migration 052): the area + types are only a scope; members add their own clause (`azdo_user_queries`).
- `azdo_issues` — one row per imported work item: `work_item_id int` UNIQUE (unique in the organization, kept when the item moves project), `team_project` (`System.TeamProject`, refreshed; comments are posted under it), `item_id` UNIQUE (FK SET NULL; null = Task deleted, never imported again), `source_id` (FK SET NULL; claimable as Linear's), `url`, `state` (the work item's state name), `synced_title`, `synced_description`, `pushed_status`, `done_synced_at`, `push_failures int`, `created_at`. No trust column and no posted-comment list: comments are not imported. `owner_user_id` (migration 052, FK SET NULL): the member whose personal query imported it; pushes use their OAuth token.
- `azdo_user_queries` (migration 052) — `IAzdoUserQuery`: `id serial`, `source_id` → `azdo_sources` cascade, `user_id` → `users` cascade, `wiql` (a WHERE fragment ANDed onto the scope; `@Me` is the member), `workflow_id` (FK SET NULL; null = the source's), `watermark`, `last_sync_at`, `last_sync_ok`, `last_sync_message`, `created_at`, UNIQUE (source_id, user_id).

### IIssueEvent (audit log)
**Why this entity exists**: Status and assignment changes need an audit trail the UI can render alongside comments â€” otherwise the Owner sees "this is in_dev" but can't tell who moved it there or when. Structured fields (event_type, field, from_value, to_value) make events queryable and machine-renderable in a way that free-text comments can't be. Kept distinct from IComment so the activity feed can render status pills differently from quoted text.

Persistent audit record for any non-comment activity on an issue. Backed by the `issue_events` table (defined in the consolidated baseline `001_initial.sql`). Comments stay in `comments`; the activity feed merges both streams ordered by `created_at`.

Fields: `id, issue_type, issue_id, event_type, actor_agent_id, field, from_value, to_value, detail, created_at`

- `event_type` âˆˆ `'created' | 'status_changed' | 'assigned' | 'field_updated' | 'comment_added' | 'link_created' | 'link_deleted' | 'deleted' | 'unblocked'`
- `field` ∈ `'status' | 'assignee' | 'title' | 'description' | 'reporter' | 'spec_md' | 'pr_url' | 'acceptance_criteria' | 'priority' | 'link' | 'external_link' | 'git_push' | 'repo_exec'` or `NULL` for `created` / `deleted`. `IssueEventField` still lists the retired `points` and bug-field names (`steps_to_reproduce`, `expected`, `actual`, `frequency`, `failure_scope`) for old rows; nothing writes them since ADR 0015 (`events-log.ts` `DATA_KEY_TO_FIELD`)
- `actor_agent_id` is `NULL` when the Owner (or the API) was the actor
- `link_created` / `link_deleted` events are emitted on BOTH endpoints of the link (so each item's activity tab shows the change). `to_value` holds the other item's id; `detail` encodes direction + relation_type like `depends_on â†’ ATL-3` (outgoing) or `depends_on â† ATL-2` (incoming).
- `deleted` is emitted by each entity service's `delete()` immediately before the underlying item row is removed. The event row survives the cascade because `issue_events.item_id` has no FK; the deleted item's history stays queryable.

Status events are also the source of the Analytics **Delivery** tab (`services/analytics-delivery.ts`, response type `IAnalyticsDelivery`): first Done / first In progress per item, and per-status intervals paired with `LEAD(created_at) OVER (PARTITION BY item_id ORDER BY created_at, id)`. An item's first interval opens at `items.created_at` in its first event's `from_value`.

Read via `GET /api/issues/:type/:id/activity`, which returns a merged `IActivityItem[]` (each item is either `{ kind: 'comment', data: IComment }` or `{ kind: 'event', data: IIssueEvent }`).

### IChatConversation / IChatMessage / IChatApproval (ADR 0050, `036_assistant`)
A person's Atlas Assistant conversations (`chat_conversations`, `source` web|telegram, at most one telegram row per user). `chat_messages` holds every row of a turn in order: `user`, `assistant` (`tool_calls` jsonb `{id,name,args}`; the API returns only `{id,name}`), and `tool` (`tool_call_id` set when it answers a call; null for a result fed back after an approval, replayed to the model as an `[Atlas]` note). `chat_approvals` holds a gated call (`delete_item`, `run_script`) until the owner decides: pending → approved → done|failed, or pending → rejected. `busy_until` is the one-turn-at-a-time lease. Migration 037: an assistant row's `input_tokens` / `output_tokens` (provider usage), summed per person over 24 hours against `org_settings.assistant_daily_token_limit`. `users.telegram_update_offset` is the next Telegram `getUpdates` offset for that user's bot. The provider, model and sealed key are `org_settings.assistant_*`, surfaced only as `IAssistantSettings`. Migration 038 (ADR 0052): `chat_conversations.source` adds `slack` (one per user); `chat_messages.model`; `chat_attachments` (file on disk, `message_id` set once sent, cascades with the conversation); `user_memory` (`body_md` ≤ 4000, the person's notes); `reminders.action` notify|assistant and `system_kind` digest (one live digest per user); `org_settings.slack_bot_token_enc` / `slack_app_token_enc` / `slack_team_name`; `users.slack_user_id` (unique, matched by email on the first DM). Migration 056: `org_settings.slack_team_id` (the bot token's workspace; events from any other are dropped). Migration 041 (ADR 0055): `chat_conversations.source` adds `teams` (one per user); `org_settings.teams_app_id` / `teams_app_password_enc` / `teams_tenant_id`; `users.teams_user_id` (unique AAD object id), `teams_conversation_id`, `teams_service_url` (the personal chat the bot answers in later).

### IGuardrailRule (global)
**Why this entity exists**: Agents need a binding constitution that travels with every prompt â€” "do not delete the main branch", "ask before touching secrets". Modeling rules as structured rows (category + severity) lets the prompt-builder render them deterministically and lets the UI group them by risk surface. Distinct from IProjectGuardrail because workspace rules apply to every agent on every project; project rules layer narrower constraints on top.

A workspace-wide safety rule.

Fields: `id, category, body, detail, severity, enabled, sort_order, created_at, updated_at`

- `category` âˆˆ `file_system | secrets_credentials | git_branches | side_effects_network | escalation_scope`
- `severity` âˆˆ `block | ask_owner | warn`

### IProjectGuardrail (per-project)
**Why this entity exists**: Some constraints only apply to one repo (e.g., "don't run migrations against the staging DB in this project"); modeling them at the project level keeps the global guardrail set from bloating with repo-specific quirks. Lighter shape than IGuardrailRule (no severity enum, no category) because per-project rules are usually plain "do/don't" statements without the full risk taxonomy.

Lighter-weight per-project rules surfaced in the Project Guard-rails tab.

Fields: `id, project_id, title, body_md, icon, enabled, sort_order, created_at, updated_at`

### INotification
**Why this entity exists**: Out-of-band signal delivery (external notification pings, in-app alerts) needs its own queue so the Owner can retry transient failures and so quiet-hours batching has somewhere to defer rows to. Modeling it as a persisted queue (vs. fire-and-forget) preserves the audit trail and lets the Notifications page show what was attempted, when, and why it failed.

Delivery queue for external notification + in-app notifications.

Fields: `id, kind, issue_type, issue_id, project_id, message, event_type, agent_id, external_status, failure_reason, push_status, push_failure_reason, read_at, link_url, external_deferred_at, reminder_id, in_app, created_at`

- One row per recipient (`notifications.user_id` NOT NULL, P2): read state, delivery and quiet-hours holds are per person. Recipients: the addressed user, else the Task owner, else the project's admins, else the org admins (`recipientsFor`). Each person sees only their own rows.

- `kind` âˆˆ `needs_you | update | system`
- `external_status` âˆˆ `none | pending | sent | failed`. `pending` + non-null `external_deferred_at` = held by quiet hours until the window ends (migration 010).
- `link_url` — where a click opens; stamped at create time (`notificationLinkUrl` in @atlas/shared).
- `in_app` (migration 013, default true) — false for a log-only row: an external-only reminder fire or an MCP `send-external` (`event_type='mcp_external'`). It shows in the Notification Log and the reminder fire log, never in the In-App Feed, the unread count or Mark All Read, and gets no web push.
- `external_status='none'` with a `failure_reason` = **skipped**: held through quiet hours, but its event toggle was off when the window ended ("Skipped: event turned off while held").
- DB-only columns (not on `INotification`, migration 013): `external_event_key` (the key a hold was raised under, re-checked at the flush), `external_claimed_at` / `external_reclaimed` (in-flight claim; a claim older than 10 minutes is retried once, then the row is failed).
- `reminder_id` — the reminder whose fire produced the row (FK `ON DELETE SET NULL`, migration 011); null for every other producer and for fires before the log. It is the reminder fire log and lets the feed snooze from the card.
- `event_type` âˆˆ external notification event keys (see below)

### IAgentRun
**Why this entity exists**: Every agent invocation produces an auditable run row — without it, the Owner can't tell why an item transitioned (which agent, what version of the prompt, when it succeeded/failed). The Queue page, dashboard "in motion" panel, and per-agent Runs tab all consume the same row shape. Cancellation as an explicit terminal state (vs. delete) preserves history for runs that were intentionally aborted.

A spawned subprocess invocation.

Fields: `id, agent_id, issue_type, issue_id, project_id, status, started_at, ended_at, error, output_summary, created_at`

**Three lifecycle shapes** (ADR 0014):
- **Workflow step on an item** (dominant) — `item_id` + `workflow_run_id` + `node_id` set, `project_id` null. Spawned by the engine in the workflow run's shared worktree. A step of a sub-task's child run has the sub-task as `item_id` and the child run as `workflow_run_id`.
- **Workflow step at project level** — `item_id` null, `project_id` + `workflow_run_id` set. Runs an `input_kind='none'` workflow (AI Readiness scaffold, knowledge base, scheduled scouts); the prompt-builder renders `# Project Context` (or `# Project-level Run` for a project-less workflow). Items the agent creates are left as created — nothing routes them.
- **Ad-hoc** — `workflow_run_id` and `item_id` null, `project_id` optional. `POST /api/run` from the Run-now dialog; runs in a temp dir and never routes. Rows with `item_id` set and no `workflow_run_id` are pre-ADR-0014 history.

`project_id` has no FK so historical rows survive `DELETE FROM projects`. **`agent_id` is nullable, ON DELETE SET NULL (migration 007, owner ruling 2026-10-30):** deleting an agent keeps its runs and their spend. `agent_name` (DB-only, stamped from `agents.name` by the BEFORE INSERT trigger `agent_runs_stamp_agent_name`, backfilled by 007) names a run whose agent is gone; readers show `COALESCE(agents.name, agent_runs.agent_name)` (Analytics by-agent / top runs, workflow run steps) and project a null id as `''` (`asAgentRun`, `IWorkflowRunStep.agent_id`). The scorecard keeps such steps in delivery cost and scores no agent for them.

**Spend counts every finished run** (`finishedRun` in `services/analytics-window.ts`): `completed`, `error`, `cancelled`, `setup_failed`, anchored on `completed_at`. A failed or stopped step was still billed. `errorRun` keeps what the run streamed ahead of the `[ERROR]` line and prices it; a run with no `result` event is priced from its assistant events' usage × `claude-model-pricing.ts` (`parseClaudeCostFromOutput` falls back to `parseClaudePtyUsage`); the orphan reaper prices what the last flush captured; a row it cannot parse keeps a null cost and still reports its step (`parseCostFromOutput` never throws). **Codex** (`codex-output-parser.ts`) reports tokens and no dollars: `total_cost_usd`, `credits` and `cache_creation_tokens` are null, `cache_read_tokens` = Σ `cached_input_tokens` and `input_tokens` = Σ `input_tokens` − that (Codex's `input_tokens` includes the cached part), summed over every `turn.completed`; a Codex run cut short before any `turn.completed` stores all cost columns null. A null cost counts $0 toward budgets and spend totals (`SUM` skips it). An in-process run's output is masked (org + project secret values ≥ 4 chars → `***`, `redactSecretValues`) before it is streamed or stored; `errorRun` masks its error message the same way (secrets of `coalesce(run.project_id, item.project_id)`), so every caller is covered; a runner's output is masked the same way on the server when it arrives (the runner itself masks only the values its setup scripts substituted, ADR 0036). A partial index (`idx_agent_runs_project_id WHERE project_id IS NOT NULL`) keeps lookups cheap when most rows are item-attached. **Gemini** (`gemini-output-parser.ts`, ADR 0047) reports tokens and no dollars, so Atlas prices them: from the last `result.stats`, per model when `stats.models` breaks usage down (else at `init.model`), `cache_read_tokens` = `cached`, `input_tokens` = `input_tokens` − `cached` (Gemini's prompt count includes the cached part), `output_tokens` = `output_tokens` + thinking (`total_tokens` − prompt − output), and `total_cost_usd` = input × in + cached × cache_read + output × out at the list price in `services/gemini-model-pricing.ts` (an unknown model at the dearest row, so budgets err high); `cache_creation_tokens` and `credits` are null. A Gemini run with no `result` line keeps a null cost. Budgets count Gemini; Codex still counts $0.

- `status` ∈ `queued | in_progress | completed | error | cancelled | setup_failed` — matches `RunStatus` in `@atlas/shared` and the `agent_runs_status_check` CHECK. (The doc previously named `running` and `failed`, which have never existed, and omitted `in_progress`, `error` and `setup_failed`, which do.)
- **The live set is `queued` + `in_progress`**, which is what the partial unique index `agent_runs_one_live_per_item` (migration `003`) constrains to one row per `item_id`. `setup_failed` sits deliberately outside it so a retry isn't blocked (see migration `005`'s header).
- **Promotion is guarded, not unconditional.** `spawnAgentRun` flips `queued → in_progress` from a 200ms `setTimeout`, and by the time that timer fires the row may have left the live set (Owner cancelled, `failOrphanedRuns` swept it, the item was deleted) with a replacement run already holding the slot. So the UPDATE carries `WHERE status = 'queued'` and checks `numUpdatedRows`: zero rows means the run is no longer ours to start, and the runner returns instead of spawning. Without the predicate the stale row re-entered the live set behind the replacement's back and raised 23505 as an unhandled rejection — the run silently never started and the reason lived only in the API log. Its regression test (`agent-dispatcher.integration.test.ts`) was deleted with the dispatcher; nothing asserts this against the real index today.

**Two-persona columns:** `persona`, `review_outcome` and `review_reason` were removed with the in-agent reviewer persona; only `parent_run_id` (self-FK, ON DELETE CASCADE) remains. The workflow engine writes it on a crashed step's one automatic retry (the retry's `parent_run_id` = the errored step), which is how `onStepFinished` knows the retry was spent.

**Workflow + config snapshot columns (migration 035):** `workflow_run_id` (FK → `workflow_runs`, ON DELETE SET NULL) and `node_id` tie a run to a workflow step. `cli`, `model`, `effort`, `prompt_version` record the agent config the run spawned with. `spawnAgentRun` writes them on both write paths. `IAgentRun` exposes `workflow_run_id` + `node_id` (`GET /api/run/:id`, `GET /api/run`, `GET /api/agents/:id/runs`); `cli` / `model` / `effort` reach the web through `IWorkflowRunStep`; `prompt_version` is DB-only.

**Outcome columns** (`outcome_kind`, `outcome_summary`, `outcome_reason`, `outcome_checklist`) are persisted by `completeRun` for every run shape; the engine routes on them.

**`trace_summary` (migration 017)** — what the run actually *did*, as opposed to what it reported about itself. `output_text` has held the full stream-json of every dispatch since the runner shipped and nothing server-side ever read it, so the only thing anyone could assert about a run was its own `atlas-outcome` block. `run-trace-parser.ts` reads that transcript **once, in `completeRun`**, into this jsonb column: `{ source, turns, tool_calls, tools{}, tool_sequence[], thinking_blocks, subagent_turns, files_touched[], errors, ttft_ms, truncated }`.

- Parsed at completion rather than on read: `output_text` runs to megabytes and the Tests tab polls every five seconds. Not its own table either — nothing queries an individual tool call, and every consumer wants the whole summary for one run.
- **Every field a CLI cannot report is `null`, never `0`.** Copilot emits `tool.execution_start` so names, counts, order and turns all survive, but it has no thinking event and does not surface tool arguments — so `thinking_blocks` and `files_touched` are null on a Copilot run. "We did not look" and "it did not happen" are different answers, and an expectation asserting on a field this CLI cannot answer must come back `errored` rather than silently passing (ADR 0020's rule for a gate that could not run).
- `files_touched` is relative to the run's own `cwd`, taken from the transcript's `system/init` event. Raw, the paths are absolute against a temp sandbox that changes every run — unmatchable by any expectation, and a leak of the machine's temp layout into product data. **Codex is the exception:** its `file_change` items carry paths as Codex wrote them (absolute, unverified against a live run) and `codex exec --json` reports no cwd to strip, so a Codex run's `files_touched` keeps the runner's workspace path. Agent-test expectations match by substring, so `files_touched` terms still work; a `files_untouched` term that also appears in the workspace path would hit (ADR 0038).
- `ttft_ms` is measured from `agent_runs.started_at`, because `system/init` carries no timestamp of its own.
- **`NULL` on every run that finished before the migration** — there is deliberately no backfill, since reparsing every historical transcript is minutes of blocking multi-megabyte I/O to answer questions nobody is asking. Consumers render that as "—", never as zero.
- On the wire as `IRunTraceSummary` from `GET /api/run/:id` and `GET /api/agents/:id/runs`. **Deliberately `NULL::jsonb` in list mode** (`GET /api/run`): a trace carries up to 200 tool names and 100 paths, which over 500 rows is megabytes no list renders. Selected as an explicit NULL rather than omitted, because a column that `asAgentRun` maps but the query never SELECTs is a bug this route has already shipped twice.

### ICliSession (Terminal v1+v2)
**Why this entity exists**: The Terminal page hosts long-lived, interactive CLI sessions (Claude Code, GitHub Copilot CLI, OpenAI Codex, or Claude Code-on-Ollama) inside Atlas so the Owner can drive a scoped worktree from the same UI as the rest of the app. Sessions are first-class rows — not ephemeral process handles — because we need cross-restart resume (`claude --resume <sid>` / `copilot --resume <sid>`), idle-notification deep links, per-(project, branch) uniqueness, and an audit trail of which branch went where. The PTY itself lives in-memory in `services/cli-session-host.ts`; the row carries everything else.

Fields: `id, project_id, title, status, cli, worktree_path, worktree_branch, credential_id, claude_session_id, model, initial_prompt, created_at, updated_at, last_active_at, closed_at, finalize_pr_url, item_id, transcript_jsonl, transcript_ingested_at`

**Two kinds share this table** (migration 030). `project_id IS NULL` marks a **standalone** session — a PTY the Owner opened directly on a folder of their choosing, with no project, no worktree and no `.atlas/` staging. It is the sole discriminator; `routes/cli-sessions.ts` gates every branch on `isStandalone()`. See [`26-terminal-standalone`](pages/26-terminal-standalone.md).

- `worktree_path` means **the session's cwd**, not "a worktree". For a project session that is the Atlas-provisioned worktree; for a standalone session it is the Owner's folder. Storing the folder here is deliberate: `cli-transcript-ingest` resolves `~/.claude/projects/<encodeClaudeProjectDir(worktree_path)>/<claude_session_id>.jsonl` from it, so spend tracking, the transcript column and the history page all work for standalone sessions with no extra code.
- `worktree_branch IS NOT NULL` is what means **Atlas created and owns that directory**. The finalize path must key its teardown off this, never off `worktree_path` — `cleanupWorktreeAfterPush` deletes the directory it is handed, and for a standalone session that is a real repository.
- `credential_id` (migration 030, FK → `credentials`, ON DELETE SET NULL) is the Owner's explicit per-session pick. Project sessions leave it null and resolve `projects.credential_id`; resume and finalize both read `session.credential_id ?? project.credential_id` so an explicit pick is never silently replaced by a project default.

- `cli` ∈ `claude | copilot | ollama | codex | gemini | opencode`. The pre-rebase migration 017 added the column; 029 widened it for `ollama`, `017_codex_cli` for `codex`, `032_gemini_cli` for `gemini`, `034_opencode_cli` for `opencode`. Existing rows default to `claude`. `claude`, `copilot` and `ollama` accept `--session-id <uuid>` on start and `--resume <uuid>` on rejoin, so Pause/Resume work identically — trivially so for `ollama`, which spawns the same `claude` binary.
- `status` ∈ `active | paused | closed | errored`. Lifecycle: active → paused (manual Pause OR PTY exit) → active (Resume) → closed (Stop pushes + tears down worktree). `errored` is terminal-on-spawn-failure and sets `closed_at` too (migration 007 backfilled older rows from `updated_at`). Spend counts `closed` + `errored` (`finishedSession`), anchored on `closed_at`; `active` / `paused` are still running.
- `claude_session_id` — Atlas-minted UUID we pass via `--session-id`. Column name predates copilot support; semantically it's "the session id the CLI knows this run by" for Claude and Copilot. Codex cannot be given one, so for a Codex session it is minted but unused: Resume runs `codex resume --last` and the transcript is found by folder (ADR 0038).
- `worktree_branch` participates in a unique partial index `cli_sessions_one_active_per_project_branch` covering `(project_id, worktree_branch) WHERE status IN ('active','paused') AND worktree_branch IS NOT NULL` — same invariant as `agent_runs_one_live_per_item` so worktree-authoring paths can't collide. The `IS NOT NULL` clause is why standalone rows need no index change: they carry a null branch and so can never collide with each other or with a worktree, and multiple standalone sessions on one folder are allowed.
- `item_id` is the optional Atlas item anchor. When set, the create flow stages `.atlas/current-task.md` (orchestrator-style item snapshot) into the worktree. The user's optional `initial_prompt` is appended to the same file as a `## User's initial prompt` section. The PTY auto-types a single pointer line (`Read \`.atlas/current-task.md\` for the full task context, then begin.`) so the CLI picks it up on its first turn.
- All worktree staging (constitution, templates, `.claude/commands/atlas-*.md`, `.github/prompts/atlas-*.prompt.md`, current-task.md) is owned by the shared `stageCliWorktree` helper at `services/worktree-stage.ts`, which is also the call site used by `agent-runner.spawnAgentRun`. The terminal route skips the helper's `includeOutcome` and `activeRunCopilotAgent` flags — those are agent-run-only.
- Idle-notification stream: when a session has no PTY output AND no user keystrokes for the session owner's `users.terminal_idle_notify_seconds` (default 300), the host fires a `terminal.waiting_for_input` notification with `link_url: /terminal/<id>`. The host fires once per idle stretch; refreshing the page does NOT re-arm it because the attach replay is a serialized screen snapshot (per-session `@xterm/headless` mirror in `services/terminal-screen-state.ts`) that contains no DSR queries for xterm.js to auto-answer — every inbound byte after attach really is a user keystroke. The snapshot design also means reconnects never render mid-escape-sequence "zombie" characters the way the old byte-ring backlog replay did.
- `transcript_jsonl` / `transcript_ingested_at` (migration 018) — populated when a session reaches `closed`/`errored`. Service `cli-transcript-ingest.ts` reads the CLI's own on-disk JSONL (`~/.claude/projects/<encoded-cwd>/<sid>.jsonl` or `~/.copilot/session-state/<id>/events.jsonl`) and writes it into the column with org + project secret values masked (`redactSecretValues`; a secret set that cannot be loaded withholds the transcript rather than store it unmasked). Usage is priced from the unmasked text. `GET /api/cli/sessions/:id/transcript` returns these for terminal-state rows (409 for active/paused) and lazy-ingests when the column is still NULL. Active/paused sessions never carry transcript content because history is only meaningful for finished sessions.

### ICredential
**Why this entity exists**: Cloning private repos needs tokens; storing them on the project row would leak secrets into list queries and force re-entry per project. Modeling credentials as a separate, encrypted-at-rest entity lets one credential serve many projects and lets the GET list response omit the plaintext (only fingerprint + metadata leaves the server). The fingerprint is the human-checkable identifier so the Owner can disambiguate without exposing the secret.

Encrypted git credential.

Fields: `id, label, host, kind, token_fingerprint, scope, expires_at, last_used_at, created_at, updated_at`

- `kind` âˆˆ `pat | github_app` (matches `CredentialKindSchema`)
- `host` is the credential's git provider: `github | gitlab | bitbucket | bitbucket_dc | generic` (`CredentialHostSchema`, CHECK `credentials_host_check`, migrations 024, 026). A `github_app` is GitHub only (`credentials_app_host_check`; the schema pins `host` to `github`). A GitLab PAT's git username defaults to `oauth2`, a Bitbucket Cloud PAT's to `x-token-auth`; every other PAT defaults to `x-access-token`.
- Token stored encrypted (AES-256-GCM). `token_fingerprint` is the SHA-256 hash of the plaintext, exposed in the UI for identification.
- `human_name` / `human_email` (baseline `001_baseline.sql`) are valid on **both** kinds and mean different things by kind. On `github_app` the human is a **co-author**: the bot is the primary author (`[user]` = `<app_slug>[bot]`) and the human is credited via a `Co-Authored-By` trailer written by the `prepare-commit-msg` hook. On `pat` the human is the **author** — a PAT has no identity of its own, so `buildGitAuth` writes these straight into the session's `[user]` block. Both must be set for that block to appear; with neither (or only one) commits fall back to the host machine's `~/.gitconfig`, which is the pre-existing behaviour.
- `human_gh_login` stays `github_app`-only — it feeds `gh pr create --assignee` and the `Requested-By: @<login>` PR-body prefix, neither of which any PAT flow reaches. The service rejects it on a PAT patch.

### IOrgSettings / IUserPreferences (replace ISettings, Atlas Enterprise P0)
`org_settings` is the org singleton (`id = 1`, seeded): `org_name, public_url, scheduling_timezone (default UTC), license (P1: the signed licence token, verified against the compiled portal key; never returned by any route), license_status (P1: check-in bookkeeping JSON `{last_attempt_at, last_check_in_at, last_check_in_error}`), install_id (P1: random UUID minted once at boot, sent at check-in; a licence naming another install is rejected), oidc_issuer, oidc_client_id, oidc_client_secret_enc, oidc_allowed_domains text[], oidc_admin_group, oidc_groups_scope (migration 015: extra scope after `openid email profile`, '' = none; default `groups`, '' on installs that had SSO before 015), oidc_groups_claim (migration 015: claim listing groups, default `groups`), local_login_enabled, sso_protocol ∈ oidc|saml (migration 027, default oidc: the one active SSO protocol), saml_idp_entity_id, saml_idp_sso_url, saml_idp_certs text[] (PEM, default '{}'), saml_email_attribute, saml_name_attribute, saml_groups_attribute (NULL = the protocol default), saml_idp_initiated (default false), vapid_public_key, vapid_private_key_enc, guardrails_published_at, smtp_host, smtp_port (default 587), smtp_security ∈ starttls|tls|none (default starttls), smtp_username, smtp_password_enc, smtp_from, linear_api_key_enc, linear_workspace, linear_key_owner, asana_token_enc, asana_workspace_gid, asana_workspace_name, asana_key_owner, azdo_token_enc, azdo_org_url, azdo_key_owner` (`linear_*` = migration 031: the org's Linear key sealed with `seal()`, plus the workspace and key-owner names read from Linear when it was saved; surfaced only as `ILinearConnection`) (`asana_token_enc, asana_workspace_gid, asana_workspace_name, asana_key_owner` = migration 039: the org's Asana token sealed with `seal()` and the workspace it reads; surfaced only as `IAsanaConnection`) (`azdo_token_enc, azdo_org_url, azdo_key_owner` = migration 040: the org's Azure DevOps PAT sealed with `seal()`, its org URL, and the token owner's name from `connectionData`; surfaced only as `IAzdoConnection`) (`smtp_*` = migration 018, the org mail server for Email notifications; surfaced only through `GET /api/admin/email` as `IEmailSettings`, the password as `password_set`) (`workspace_path` dropped by migration 003: each runner configures its own workspace folder; server-side clones use `ATLAS_WORKSPACE_PATH`). `IOrgSettings` surfaces the OIDC secret only as `oidc_client_secret_set`, plus five env-derived fields read per request and never persisted: `ai_enabled` (`ATLAS_AI_ENABLED`), `github_host` (`ATLAS_GITHUB_HOST`), `gitlab_host` (`ATLAS_GITLAB_HOST`, default `gitlab.com`), `bitbucket_dc_host` (`ATLAS_BITBUCKET_DC_HOST`, null when unset) and `trial` (`ATLAS_TRIAL === 'true'`; the server refuses to boot in trial mode unless agents are simulated, `ATLAS_EXECUTION=local` and `ATLAS_PUBLIC_URL` is on localhost or 127.0.0.1, see `assertTrialConfig` in `config.ts`). Licence state surfaces as `ILicenseStatus` / `ILicenseDetail` (`GET /api/license`, see api-surface `routes/license.ts`); the check-in / usage-report body is `ILicenseUsageReport`. Personal preferences moved to the `users` row (`IUserPreferences`, see IUser above). `owner_name`, `onboarding_complete` and `constitution_md` are gone.

Migration 042 (ADR 0056): `org_settings.config_repo_url`, `config_repo_credential_id` (a `credentials.id`, not a FK), `config_repo_branch`, `config_repo_interval_minutes`, and the last outcome `config_repo_last_sync_at` / `_ok` / `_message` / `_commit` / `_hash` (the export hash last pushed), surfaced as `IConfigRepo`. The repo holds `manifest.json` and `tables/<table>.json` for the configuration tables (`TABLES` in `services/config-repo.ts`); sealed columns travel as their ciphertext.

### IBudget / budgets (Wave 1, migration 011)
A monthly spend cap. `budgets (id identity, scope ∈ org|project|user, project_id NULL FK projects ON DELETE CASCADE, user_id NULL FK users ON DELETE CASCADE, monthly_usd double > 0, alerted_month timestamptz NULL, alerted_pct int default 0, updated_at)`. `budgets_target_check`: `org` has neither id, `project` only `project_id`, `user` only `user_id`; partial unique indexes allow one org row, one row per project, one per user. User budgets are per named user (no default for everyone). `IBudget { id, scope, scope_id, monthly_usd, spent_usd, updated_at }`: `scope_id` is the project or user id (null for org), `spent_usd` this month so far. Spend is what the Dashboard counts (`services/budgets.ts` `monthSpend`), in the calendar month of `org_settings.scheduling_timezone`; a budget at or over its cap blocks new work charged to it (`budgetBlock`). `alerted_month` / `alerted_pct` record the threshold alert already sent this month.

### ICliModel
**Why this entity exists**: CLIs ship new model names faster than the app releases; modeling the registry as user-editable data means the Owner can add tomorrow's model without a code change. Pre-validating model names through the registry also prevents the agent picker from offering values that would spawn a failing CLI invocation.

Per-CLI model registry; controls what shows up in the Add Agent dialog and per-agent model dropdowns.

Fields: `id, cli, model_name, note, created_at`

### IWorkflow (ADR 0014)
**Why this entity exists**: Orchestration moved off agents. A workflow is the Owner-designed graph that decides which agents run, in what order, how a Task's sub-tasks are worked, and how the work is delivered (worktree, push, PR, push to default). Agents stay reusable across many workflows because they carry no routing or schedule state. Types, Zod schemas and the validator live in `packages/shared/src/workflows/index.ts`.

Fields: `id, project_id, name, description, status, graph, input_kind, trigger, use_worktree, push_code, raises_pr, push_to_default, max_loops, max_parallel_runs, schedule_preset, schedule_time_of_day, schedule_weekday, cron_expr, runner_labels, next_run_at, last_run_at, marketplace_source_id, marketplace_pulled_version, marketplace_pulled_at, upgrade_available (computed), created_at, updated_at`

- `graph` JSONB: `{ nodes: [{id, type: start|agent|owner|subtasks|script|foreach|condition|http|extract|end, agent_id?, sub_workflow_id?, label?, command?, repo_ids?, max_parallel?, expression?, http?, extract?, result?, position}], edges: [{id, source, target, kind: pass|fail}] }` (≤100 nodes, ≤300 edges). `validateWorkflowGraph(graph, inputKind?)` rules: unique node ids; exactly one Start with nothing connecting into it; at least one End with no outgoing edges; edges point at existing nodes; `agent_id` only (and required) on agent nodes; `sub_workflow_id` (required) and `label` (optional, ≤40 chars) only on **Sub-tasks** nodes, and Sub-tasks nodes only when `inputKind = 'item'` (so a sub-workflow can't nest another — one level deep); every non-End node has exactly one pass edge; only agent nodes have a fail edge (at most one); every node reachable from Start; pass edges acyclic (loops only through fail edges, so `loop_count` bounds them). Saving also checks every `agent_id` exists and every `sub_workflow_id` names a workflow of the same project: an `input_kind='sub_task'` workflow on a Sub-tasks node, an `input_kind='repo'` workflow (a loop workflow) on a For-each node.
- `input_kind` ∈ `item | none | sub_task | repo` (migration 038 added `sub_task`, 059 `repo`: ADR 0059). A `repo` workflow is a **loop workflow**: runs only as a For-each child, once on one repo; manual trigger, never dispatched or scheduled; a project is required. `item` — a **Task workflow**: one run per Task queued via `items.workflow_id`. `none` — a project-level run. `sub_task` — a **sub-workflow**: runs only as a child of a Task run's Sub-tasks step, on one sub-task, in the Task's worktree; must be `trigger='manual'`, is never dispatched, and its End never delivers.
- `trigger` ∈ `manual | schedule | item_ready`. `item_ready`: dispatch (a kick the moment a Task is queued or turns ready, or the minute tick) starts the oldest `ready` queued Tasks while the workflow has fewer than `max_parallel_runs` top-level runs `running`. `schedule`: fires on `cron_expr` (materialised from `schedule_preset` ∈ `hourly | every_4h | daily | weekly | custom` + `schedule_time_of_day` + `schedule_weekday`, same `materializeCron` as `IProjectSchedule`, evaluated in `org_settings.scheduling_timezone`).
- `use_worktree` / `push_code` / `raises_pr` (defaults true; `raises_pr` defaults to `!push_to_default`) — End delivery. `push_to_default` (migration 038, default false) — End pushes `HEAD` straight to the project's default branch and opens no PR; requires `push_code` on and `raises_pr` off. The builder offers four combinations: Push + PR, Push branch, Push to the default branch, Keep local. End removes the worktree and deletes the run branch only after a successful push; with push off ("keep local") both stay on disk.
- `max_loops` 1–20, default 3: fail-edge traversals — and End-gate returns to a Sub-tasks step — allowed before the run parks.
- `max_parallel_runs` 1–10, default 1 (migration 038): how many Task runs of this workflow run at once, each in its own worktree. Sub-tasks inside one Task always run one at a time.
- `runner_labels` text[] (default `{}`, each `^[a-z0-9][a-z0-9._-]{0,39}$`, max 10; migration 014): labels a runner must all carry to take a Task of this workflow. Stored only so far; not in export bundles.
- `project_id` (FK CASCADE) may be null only when `input_kind = 'none'` and `use_worktree = false` (`workflows_project_required_check`).
- **Step types added by ADR 0059.** `foreach` (input `none` only): `sub_workflow_id` = a `repo` workflow of the same project, `repo_ids?` (unset = every repo of the project, by position), `max_parallel` 1-50 (default 5); one pass edge, optional fail edge (taken when some repos need attention), `label` optional. `condition`: `expression` (`<var> <op> <value>` or `<var> exists`, ops `== != contains > < >= <=`), a pass edge for true and exactly one fail edge for false. `http`: `label` (required, prefixes its vars) + `http {method, url, headers?, body?, timeout_s 1-300 default 30, route_on_status default true, pick?}`; 2xx pass, otherwise fail (a 3xx is a plain non-2xx; redirects are not followed). `extract`: `label` (required) + `extract {file (path or glob in the repo), mode regex|json|xml, pattern, var}`; no match fails. `end.result = 'skipped'` is valid only on a `repo` workflow: `validateWorkflowGraph` with any other known `inputKind` errors "Only a repo workflow (run by a For-each step) can end as skipped", and `buildWorkflowGraph(steps, inputKind)` refuses a step's `on_fail`/`else_step` `'skip'` for a non-repo kind. An HTTP `url` may use `{{var}}` (each value is URL-encoded, `encodeURIComponent`) but never `{{secret:NAME}}` ("Secrets go in a header or the body, never the URL"; the request builder refuses it too); headers and body are substituted raw. The response body is read as a stream and cut at 1 MiB (`MAX_HTTP_BODY_BYTES`); a larger body still routes on its status, but a step with `pick` fails ("the body is over 1 MiB, so nothing was picked from it"). `timeout_s` is clamped to 1-300 at run time too. Extract reads matched files in sorted order, skips files over 1 MiB and says so in its fail summary. HTTP, Extract and For-each (like Agent and Script) may have a fail edge; Condition has one; Owner may not.
- **Templates** (`IWorkflowTemplate`, `packages/api/src/marketplace/workflows/*.json`): `delivery` (Task), `build` and `test` (sub-workflows), `ai-readiness` (project run), `migrate-all-repos` (project run: one For-each step) with `migrate-all-repos-loop` (its `repo` loop workflow, named "Migrate one repo": Script filter `grep -rqE '<TargetFrameworks?>[^<]*net8\.0' --include=*.csproj --include=*.props .` (fail → a skipped End; it sees `<TargetFrameworks>`, `Directory.Build.props` and every csproj, not just the first) → Coder → Script `dotnet build && dotnet test` (fail → Coder) → End), a worked .NET 8 example the Owner edits for other upgrades. A For-each node names its loop workflow as `template:migrate-all-repos-loop`, resolved like a Sub-tasks step's. Each carries a `version` (migration 007; all at 1). Agent nodes reference catalog agent ids; a Sub-tasks node may name its sub-workflow as `template:<id>`, resolved (and created when missing) at create time. See `swarm-architecture.md`.
- `marketplace_source_id` / `marketplace_pulled_version` (migration 007) mirror the pair on `IAgent`: the template id (`delivery`) or published-entry id this workflow came from, and the version pulled. NULL means hand-built — not stale, just no upstream. Set only by the service, never by `POST /api/workflows`, because a client that could forge the source id could forge what upgrades apply. **Template sub-workflows resolve through this column, not by name**: name-matching forked on rename and adopted any same-named workflow as a build step whatever its graph held.
- `agents.marketplace_upgradable_hash` (migration 009) is the agent-side answer to the same question, in a different shape. An agent upgrade overwrites `prompt_md`, `settings_json` AND checklists, but only the prompt leaves an `agent_prompt_versions` row and checklists live in their own table — so an Owner who tuned a checklist read as untouched and an import deleted it. The hash covers those three fields and nothing else: `agents.updated_at` would also move on a rename or a pause, which an upgrade never touches. Null (installed before 009) reads as edited, so the automatic path declines instead of guessing.
- `marketplace_pulled_at` (migration 008) is when the upstream was last taken. **Untouched since pull** is `updated_at <= marketplace_pulled_at`, and that is what decides whether an import may upgrade a workflow automatically. `updated_at` alone cannot decide it — the `workflows_set_updated_at` trigger moves it on the upgrade's own write, which would freeze every upgraded workflow as "edited" forever. Both timestamps come from the DB clock in one statement; a JS timestamp, or a row mapper using `String(date)` (which drops milliseconds), makes an untouched workflow read as edited.
- `upgrade_available` is computed per read from the source's current version (`workflowsService.sourceVersion` resolves a template id, a published-entry id, or an `<entryId>:<ref>` sub-workflow). `POST /api/workflows/:id/upgrade` re-applies the source's description and graph — **explicit**, so it applies over local edits, exactly as accepting an agent upgrade does; name, schedule and delivery flags stay the Owner's. The automatic path (import) is the one that checks for edits first.
- `createFromTemplate` installs the template's **full agent closure**, its sub-templates' included (`workflowsService.templateAgentIds`). Scanning only the parent graph installed 4 of Delivery's 10 and the run parked on a missing agent.

### IWorkflowRun (ADR 0014)
**Why this entity exists**: One execution of a workflow over one item (or the project). A top-level run owns the worktree and branch for its whole life, so consecutive agent steps — and every sub-task's child run — share state with no push or re-provision between them, and it holds the item while no step is live.

Fields: `id, workflow_id, item_id, project_id, status, graph_snapshot, parent_workflow_run_id, parent_node_id, repo_id, vars, result, superseded_at, foreach_waiting, foreach_child, stopped_push, stopped_push_claimed_at, current_node_id, parked_node_id, park_reason, park_hint, loop_count, gate_rounds, branch, worktree_path, setup_done, pr_url, started_at, updated_at, finished_at`

- `status` ∈ `running | waiting_for_owner | completed | cancelled | error`. `running` → `waiting_for_owner` (park) → `running` (Owner reply or resume) → `completed` (End) / `cancelled` (stop). The engine never writes `error`; a failed step parks instead.
- `graph_snapshot` is the graph frozen at start; later edits to the workflow don't affect a live run.
- `branch` = the item's valid `worktree_branch` ?? `atlas/wf/<itemId>`, or `atlas/wf/<runId8>` for project-level runs; null when `!use_worktree`. A child run copies its parent's `branch`, `worktree_path` and `setup_done`. `worktree_path` lives only here, never on `items.worktree_path`, so the orphan reaper can't push or delete it.
- `park_hint` (jsonb `IFailureHint`, nullable; migration 033, ADR 0049): the fix for a failed park, computed once when the run parks and shown on the run page and the Queue; null when no hint applies or the run is not parked on a failure.
- `setup_done` flips after the first completed step so later steps skip the project setup script.
- DB-only `repo_ids` (migration 019): the repos a project-level run (no item) works, e.g. the AI scaffold's picked repo. Empty means the project's first repo. A Task's run ignores it and reads its Task's `repo_ids`.
- `workflow_runs_one_live_per_item` allows one `running` or `waiting_for_owner` run per item. It covers the gaps between steps and the End push, where no `agent_runs` row is live. Only `running` locks item status / assignee writes (`workflow-lock.ts`); only `running` top-level runs count against `max_parallel_runs`.
- **Child runs (ADR 0015, migration 038):** `parent_workflow_run_id` (FK → `workflow_runs`, ON DELETE CASCADE) + `parent_node_id` mark a sub-task's run, started by the parent Task run's Sub-tasks node. At most one child is live per Task run (sub-tasks run one at a time). A child's End commits leftovers and sets the sub-task `in_review` — it never pushes; a parked child parks the parent at the Sub-tasks node; stopping either cancels the Task run and its live children. `GET /api/workflow-runs/:id` returns them as `children`.
- **Run variables, For-each children (ADR 0059; migrations 059-065).**
  - `vars` jsonb (default `{}`, ≤256 keys, values ≤4096 chars): `KEY=value` lines a Script step writes to `$ATLAS_OUTPUT`, an agent's `atlas-outcome` `outputs:`, and HTTP / Extract results. A step with a `label` sets `<label>.<key>` and `<key>` (labels and repo names are normalized to valid names); a multi-repo Task run also sets `<repo>.<key>`. Values are redacted with the project's and org's secrets before storage. Overflow drops the new key and records a `vars_capped` run event. When several repos of one step report the same key, the last repo to report wins for the bare `<label>.<key>` / `<key>`. `vars` is served only on the single-run detail (`IWorkflowRunWithVars`, `GET /api/workflow-runs/:id`): list summaries and `repo_children` entries leave it out (a batch would repeat every child's inherited vars). `agent_runs.outcome_outputs` keeps what an agent reported. A Condition on an unset var parks `missing_var`; every evaluation records a `condition` run event (`reason = "expr | var = value | true/false"`; migration 060 widened the `workflow_run_events.kind` CHECK, and `listRunEvents` still returns only parked/resumed).
  - `repo_id` (FK `project_repos`, ON DELETE SET NULL, indexed): set on a **For-each child**, which has no `item_id`, `repo_ids = [repo_id]`, `parent_workflow_run_id` + `parent_node_id` = its For-each step, branch `<prefix>/wf/<run id>`, and starts with the parent's vars plus `repo_id`, `repo_name`, `repo_url`. `runRepos` returns exactly that repo.
  - `result` = `skipped` when the run ended on a skipping End (children only; no push, no PR, worktree removed; status `completed`).
  - `superseded_at` (migration 062): a retry replaced this child; it stays in `repo_children`, but the step's plan and progress read only unsuperseded rows.
  - `foreach_waiting` jsonb (migration 063, default `{}`), on a parent: per For-each node id, why its last pass could not start a pending repo (the `WorkflowStartError` text: a full repo, no runner online, all runners busy, a missing CLI / tool / login, no runner with a label). Dropped for the node once a pass starts every repo it tried; served as `IForeachProgress.waiting_reason` while repos are pending.
  - `foreach_child` boolean (migration 064, default false, backfilled): the For-each child flag the engine branches on (park, finish, stop, resume, the run page's `children` vs `repo_children`, the loop workflow's Runs list, `LIVE_RUNS`). Not `repo_id`, which deleting the repo sets NULL and which used to turn such a child into a "sub-task run" (stopping it stopped the parent).
  - `stopped_push` text (migration 065, NULL | `pending` | `pushed` | `failed`) + `stopped_push_claimed_at` timestamptz: the durable queue of a stopped For-each child's background push. Stopping the child writes `pending`; a push claims the row (sets `stopped_push_claimed_at`) only while it is `pending` and unclaimed or claimed over 15 minutes ago, pushes with `openPr: false`, then writes `pushed` or `failed` and clears the claim. The minute reconcile (`reconcileWorkflowRuns`) requeues `pending` rows with a free or stale claim, so a restart loses no push and none is pushed twice; at most 4 pushes run at once per API process. Partial index on `stopped_push = 'pending'`.
  - **For-each engine** (`workflow-engine.ts` `runForeachNode`, pure parts in `workflow-foreach.ts`; all under the session advisory lock `foreach:<parent id>`):
    - Child state is derived from status + result by the shared `foreachChildState` (`FOREACH_CHILD_STATES`; the API, MCP and web all use it): `pending` (no live child), `running`, `completed`, `skipped`, `needs_attention` (a parked or errored child), `cancelled`. A child whose repo was deleted (`foreach_child`, `repo_id` NULL) still counts by its state, so the step never settles while it runs; a retry supersedes it when it needs attention or was cancelled (cancelling it first if it waits), since a deleted repo cannot rerun.
    - A pass walks every pending repo with the slots it has free (`max_parallel` less those running): a repo blocked by setup (`WorkflowStartError.setup`) uses no slot, so later repos still start. Children begin in the background (`foreachBeginsSettled()` drains them in tests), never inside the request or dispatch tick. A child's repo-slot check and insert run in one transaction under `pg_advisory_xact_lock(hashtext('repo-slot:<repo id>'))`, always taken inside the `foreach:` lock, so two parents cannot overfill a repo. A parked child frees its slot; a child that cannot start (`conflict` at its repo's `max_concurrent_tasks`, no runner, over budget) stays pending and is retried on the next child finish and on the dispatch tick (`tickForeachParents`; `reconcileForeachParents` is only a safety net). The reason is kept in `foreach_waiting`. When nothing runs and every repo the pass tried is blocked by setup only the Owner can fix (`WorkflowStartError.setup`: a runner-fit reason other than "no runner online" or "all runners busy"), the parent parks `foreach_failed` "N repos cannot start: <reason>" (grouped, most first: "3 repos cannot start: GitHub CLI not logged in; 2: missing tool dotnet"); a resume retries. Counts in every message are singular for one ("1 repo", "1 of 2 repos needs you").
    - `goTo` entering a For-each node the run is not already on (a fail loop back through an Owner step, say) first supersedes the failed or cancelled repos, as a resume does: re-entry means "retry failed", while completed and skipped repos stay done.
    - When no repo is pending or running the parent writes `foreach.<node id>.completed|skipped|failed` to its vars and routes once (it claims the route by setting `current_node_id = null`): pass when all are completed or skipped, else its fail edge, else parks `foreach_failed` ("N of M repos need you", the one notification). No budget for any pending repo with nothing running parks `foreach_failed` "Budget reached: N repos not started". With no repos it parks "No repos to run on".
    - Stop: the parent's children are cancelled with it and deliver committed work with `openPr: false` (through the durable `stopped_push` queue); stopping one child cancels only it. Resume of a parent parked on a For-each first supersedes the children that need attention or were cancelled (waiting ones are cancelled), then re-runs only those repos. A resumed child refreshes its worktree and does not reopen the parent.
    - Live children count toward their repo's `max_concurrent_tasks` for Tasks too (`fullRepos`, `LIVE_RUNS`); a child does not count against the loop workflow's `max_parallel_runs`, which counts top-level runs only (the node's `max_parallel` limits children).
- Each step is an ordinary `agent_runs` row with `workflow_run_id` + `node_id` set.
- **`runner_id`** (migration 003, P3): the runner the run is pinned to for life (its worktree is there; sub-task runs inherit it). Set by dispatch / start in `ATLAS_EXECUTION=runner`; null = executed in-process. With a runner, `worktree_path` is a path on that runner.
- **End gate (Task runs with Sub-tasks steps):** the run completes only when every sub-task is `in_review` or `done`. A still-open sub-task that a Sub-tasks node claims sends the run back to that node (counted against `max_loops`); one no node claims parks the run at End. End-node child routing (`child_workflow_id`, `test_child_workflow_id`, `routeChildren`) was removed by ADR 0015.

### Workflow run event (migration 024)
**Why this entity exists**: `workflow_runs.park_reason` holds only the current wait and every resume nulls it, so a finished run kept no trace of having stopped for the Owner. The fleet page's "Owner interventions per Task" needs that history.

Table `workflow_run_events`: `id, workflow_run_id (FK → workflow_runs, ON DELETE CASCADE), item_id, kind, node_id, reason, park_kind, created_at`.

- `park_kind` (migration 014) — why it parked, set on every `parked` row and null on every `resumed` one (CHECK). Values (`WORKFLOW_PARK_KINDS`, labels in `WORKFLOW_PARK_KIND_LABELS`, @atlas/shared) and the park sites that write them (`services/workflow-engine.ts`):
  - `question` — an agent ended `asked_question`; `no_outcome` — it ended with no `atlas-outcome` block
  - `review_requested` — the run reached an Owner node
  - `rejected` / `checklist_failed` — a step routed to fail (rejected, or `done` with a required checklist unticked) with no fail connection
  - `gate_failed` — a Script check failed with no fail connection; `check_unavailable` — a check could not run or had no repo
  - `loop_limit` — `max_loops` passed (fail loop, Script loop, or End's late-sub-task send-backs)
  - `step_error` — an agent step errored (after its one retry); `park_reason` is "The agent step errored: <last `[ERROR]` line>" plus ". <last `[stderr]` line>" when the CLI wrote one (e.g. "Invalid API key · Please run /login"); `lost_step` — reconcile found a run whose step stopped reporting
  - `setup_failed` — project setup script, or preparing / refreshing the worktree
  - `delivery_failed` — push or PR at End failed; `missing_agent` — the node's agent is missing or inactive; `dispatch_failed` — spawning a step or starting a sub-task's run threw
  - `wiring_gap` — no node, no pass connection, a Script step with no command, or open sub-tasks no Sub-tasks step claims
  - `subtask_waiting` — the Task run held by a parked sub-task (`waitOnChild`); analytics counts the sub-task's own park instead
  - `runner_offline` (migration 003) — the run's pinned runner dropped and did not come back within the grace period (its job became `lost`), or was offline when a step, check or resume needed it. Resumed automatically when the runner reconnects
  - `foreach_failed` (migration 059, ADR 0059) — a For-each parent parked: some repos need attention and the step has no fail connection ("N of M repos need you"), no repos to run on, a child could not be started, the budget stopped every pending repo ("Budget reached: N repos not started"), or every pending repo is blocked by runner setup with nothing running ("N repos cannot start: <reason>"). Child parks never write a notification of their own
  - `missing_var` (migration 059) — a Condition step, or an HTTP step's template, reads a variable no earlier step has set; nothing is sent and the run does not take the false branch
  - `other` — only rows the migration's backfill could not classify

- `kind` ∈ `parked | resumed` (CHECK). `parked` is written by `park()` (with its reason) and `waitOnChild()` (the Task run held by a parked sub-task, reason `Sub-task <id> is waiting for you: …`); `resumed` by `resumeWorkflowRun`, `continueResumedRun` (parent reopen, Sub-tasks child resume) and an Owner reply (`comments.ts`, after its transaction commits).
- `item_id` / `node_id` are copied from the run at the moment of the event (`node_id` = `COALESCE(parked_node_id, current_node_id)`). `item_id` is deliberately not an FK so the row outlives a deleted item.
- A sub-task that asks writes **two** `parked` rows (its own run and its Task run). Counting interventions per Task reads top-level runs only, so the Owner's one answer is counted once.
- No backfill: nothing survived to backfill from. Consumers state the migration's run time as the start of the series.
- Writes are **best-effort** (`services/workflow-run-events.ts`), like gate results.

### Gate result (migration 011)
**Why this entity exists**: ADR 0020 moved the test-suite verdict from the agent's own `atlas-outcome` checklist to Atlas's exit code, but the answer was never stored. `deliver()` turns a failure into prose in `workflow_runs.park_reason` and a pass into a line in the delivery log, so the one quality signal an agent cannot author about itself — a machine check going red AFTER that agent reported `done` — could not be queried. The agent scorecard (`evals/`, `src/scripts/eval-score.ts`) reads this table for its `gate_catch` metric.

Table `run_gate_results`: `id, workflow_run_id (FK → workflow_runs, ON DELETE CASCADE), node_id, repo_id, script_id, command, verdict, exit_code, output_tail, log_path (migration 006, nullable), created_at`. Since ADR 0028 `script_id` holds the **Script step's node id** (the name is kept from the checker era); the ADR-0020 pre-push gate is gone.

- `verdict` ∈ `pass | fail | unavailable | needs_review`. `unavailable` carries ADR 0020's rule that "could not run" is absence of evidence, never a red suite. `needs_review` is for a check that produced output but has no baseline to compare against.
- `node_id` is the Script step that ran. It is null only for a run-level check with no step.
- `repo_id` is **null** for a workspace-wide script; ADR 0017 runs the gate per repo, so it is normally set.
- `output_tail` is the 4000-char tail `verification-gate.ts` clips and secret-redacts. `log_path` points at the **whole** redacted output, written under `.atlas/checks/` (ADR 0028), which is what a fixer reads.
- Writes are **best-effort** (`services/run-gate-results.ts`): a gate verdict is evidence about the run, not part of it, so a failed audit write must never turn a green gate into a parked run.

### Eval scorecard / eval_scorecards (Wave 5b, migration 021)
One golden-set scorecard (`evals/`, ADR 0023): what `pnpm eval:score` computed, or an imported `evals/results/*.json`. A **snapshot**: it keeps reading the same after the runs are deleted, the agents upgraded or the fixtures changed, which is why it is stored rather than recomputed.

Table `eval_scorecards`: `id uuid, label text DEFAULT '', generated_at timestamptz, atlas_version text NULL, source ('score' | 'import'), scope jsonb, totals jsonb, agents jsonb, runs jsonb, versions jsonb, created_at`. UNIQUE `eval_scorecards_once (generated_at, label)`: saving the same scorecard twice is one row. No FK, so `tests/_pg-db.ts` lists it in `TRUNCATE_TABLES`.
- `totals` (`EvalTotals`): runs, dispatches, cost, wall clock, gate results/failures, `gate_skipped`, `fixtures_checked`, `fixtures_failed` (**null** where the file predates the field, never 0), and `runs_with_pr` (runs with a non-empty `pr_urls`).
- `agents` is `AgentScore[]` from `services/agent-scorecard.ts` without `pass_at_1`, `models` and `efforts` (models and efforts live in `versions`); every number is coerced on save. `runs[].fixture` is normalised to `{fixture_id, passed, failures[]}` or null. `runs` keeps only `id, item_id, status, fixture, dispatches, cost_usd, wall_clock_s, loop_count, pr_urls, gates[{script_id, verdict}]`; park reasons, timestamps and ids of projects/workflows are dropped.
- `versions[agent_id]`: `catalog_version` / `catalog_hash` from `catalog.lock.json` at scoring time (null for an agent not in the catalog, and on every import), plus the `prompt_versions`, `models` and `efforts` the scored runs recorded. `atlas_version` is `ATLAS_VERSION` on `score`, null on `import`.

### Transcript search / transcript_search (Wave 5b, migration 022)
The searchable extract of one finished run or terminal session. Kept out of `agent_runs` / `cli_sessions` so the text and its `tsvector` never ride along on their `selectAll()` reads.

Table `transcript_search`: `id bigserial, run_id text UNIQUE NULL (FK → agent_runs, CASCADE), cli_session_id text UNIQUE NULL (FK → cli_sessions, CASCADE), body text, tsv tsvector GENERATED (to_tsvector('english', body)) STORED, indexed_at timestamptz`. CHECK `transcript_search_one_source`: exactly one of `run_id` / `cli_session_id`. GIN `idx_transcript_search_tsv` on `tsv`.
- `body` is `extractSearchText(stored, cli)` (`services/cli-dialects.ts`) of the **stored, already-masked** transcript (`agent_runs.output_text`, `cli_sessions.transcript_jsonl`; invariant X10): assistant/user text, the final result, tool names, commands, file paths and non-JSON lines; no tool results or thinking. Capped at 200,000 characters (`SEARCH_TEXT_CAP`). An empty extract is still a row (`body = ''`), so the backfill never picks it again.
- Written at completion by `services/transcript-search.ts`: `completeRun` and `errorRun` (`agent-runner.ts`) and `ingestTranscript` (`cli-transcript-ingest.ts`, when a transcript was stored); re-indexing replaces `body`. Index writes never throw. Rows for older transcripts are backfilled in the background at boot (`main.ts`, 25 runs + 25 sessions per batch, `ON CONFLICT DO NOTHING`, safe on two replicas). Runs the orphan reaper (`services/orphan-runs.ts`) or the stuck-run watchdog (`sweepStuckRuns`) errors are indexed there, when they flip (ruling D13).
- Deleting the run or session deletes its row (FK CASCADE), so `TRUNCATE` CASCADE from `agent_runs` / `cli_sessions` clears it in tests.

### Multi-replica state (Wave 5a, migration 023)
One migration holds every table and column of the multi-replica plan (ADR 0041). No foreign key points at `api_replicas`: a dead replica's row is deleted while its id is still needed on the rows it owned. None of these tables has an FK, so `tests/_pg-db.ts` lists all three in `TRUNCATE_TABLES`.
- `api_replicas`: `id text PK (replicaId(), a dashless UUID per process), hostname text, execution text ('runner' | 'local'), started_at, heartbeat_at timestamptz`. Written by `services/replica.ts`: heartbeat every 10 s on the DB clock; a row older than 30 s is a dead replica, claimed and deleted by a survivor; `stopReplica` sets `heartbeat_at = 'epoch'`.
- `cluster_ticks`: `name text PK, last_run_at timestamptz` — once-per-cluster ticks (Task 4).
- `runner_device_codes`: `device_code_hash text PK, user_code text UNIQUE, pending_enc text, expires_at timestamptz` — `atlas-runner configure` codes shared by every replica (Task 9).

- `agent_runs.replica_id text`: the replica driving the run. Written with `replicaId()` on every insert of a `queued` row (`routes/run.ts`, `agent-runner.ts`, `agent-runner-remote.ts`) and again by the promote to `in_progress` (a run adopted through `existingRunId` may have been inserted by another replica's request). Read only by the orphan reaper (`services/orphan-runs.ts`): a dead replica's runs, this replica's own zombies, and `NULL` rows from before this migration while one replica is alive. Partial index `agent_runs_live_replica_idx (replica_id) WHERE status IN ('queued','in_progress')`.
- `runners.connected_replica`, `runners.connected_instance`: the replica holding the runner's socket and the runner process's `instance`. Set by the hello's claim (`runner-rpc.ts`); `connected_replica` is cleared with `status = 'offline'` by the holder (drop, shutdown) or by a survivor's dead hook. Other replicas read online rows held by a live replica as their presence mirror.
- `runner_jobs.replica_id text`: the replica that called `callRunner` and holds the job's promise (`replicaId()` on insert). Read by the holding replica to forward a job's events and result to it (`runner-rpc.ts`), and by `loseJobsOf` (dead hook) to mark a dead caller's open jobs `lost`. `NULL` on rows from before this migration. Partial index `runner_jobs_live_replica_idx (replica_id) WHERE status IN ('queued','sent','running')`.

### SAML (migration 027, Wave 7)
Neither table has an FK, so the test phase adds both to `tests/_pg-db.ts` `TRUNCATE_TABLES`. Both are shared by every replica (ADR 0041); Task 3 reads, writes and prunes them (`claimTick('minute')`).
- `saml_requests`: `id text PK (the AuthnRequest ID), value text, created_at timestamptz` — node-saml's outstanding-request cache (`InResponseTo` validation).
- `saml_assertion_ids`: `key text PK, expires_at timestamptz` (index on `expires_at`) — the assertion replay cache.
- `scim_tokens` (migration 028): `id text PK, label, token_hash UNIQUE (sha256 of the atsc_ token), created_by -> users ON DELETE SET NULL, created_at, last_used_at (written at most once a minute), revoked_at` — SCIM bearer tokens; a row with `revoked_at` set opens nothing. Listed (active only) on Admin → SSO.

### Audit log streaming (migration 029, Wave 8, ADR 0045)
- `log_sinks`: `id text PK, name, kind ∈ webhook|syslog (log_sinks_kind_check), url, host, port, ca_pem, secret_enc (webhook HMAC secret via encrypt(); never returned, logged or audited), enabled (default true), last_delivered_at, last_error, last_error_at, created_by -> users ON DELETE SET NULL, created_at, updated_at`. `log_sinks_target_check`: a webhook has `url` and `secret_enc` and no `host`; a syslog sink has `host` and `port` and neither `url` nor `secret_enc`. At most 10 rows (service cap).
- `log_sink_outbox`: `PK (sink_id, audit_id), sink_id -> log_sinks ON DELETE CASCADE (deleting a sink drops its queue), audit_id bigint -> audit_log, attempts, rejections, next_attempt_at (default now()), last_error, dead_at`. A row is one audit event still to deliver to one sink; it is deleted once the target accepts it. `dead_at` set = a dead letter (webhook only): it leaves the live queue but stays in the table, so it counts toward the 1,000,000-row cap until Retry or Discard (F8). `idx_log_sink_outbox_live (sink_id, audit_id) WHERE dead_at IS NULL` serves the drain's head and batch reads; `idx_log_sink_outbox_dead` the dead-letter list.
- Trigger `audit_log_to_sinks` (`log_sink_enqueue()`, `AFTER INSERT ON audit_log FOR EACH ROW`) inserts one outbox row per **enabled** sink in the writer's transaction: a committed audit row always has its rows, a rolled-back one has none. A disabled sink queues nothing (backfill fills the gap). It writes only to `log_sink_outbox`, so it cannot recurse; `log_sink.*` and `audit.export` rows are queued like any other. With no enabled sink it inserts nothing (about 1.5 µs per audit row). A sink deleted between the trigger's read and the FK check fails that audit write (F24, accepted).
- Field semantics (`services/log-sinks.ts`, `log-sink-drain.ts`): `url` / `host` are stored normalised by the outbound guard. `last_delivered_at` is set when a batch is accepted, `last_error` / `last_error_at` when one fails (the receiver's status plus ≤200 printable chars, or the transport error) or when the drain turns the sink off at the cap (`Turned off: 1,000,000 events were waiting…`). Health is derived, not stored: `off` = `enabled false`, `failing` = `last_error_at` newer than `last_delivered_at`, `ok`, `new` = nothing delivered. Outbox `attempts` counts failed sends of that row, `rejections` the receiver's 400/413/422 answers; only the head row's `next_attempt_at` is checked, and a failed batch shares the head's backoff. A test send touches none of these. Retry of a dead letter resets `dead_at`, `attempts`, `rejections` and makes it due now.

### `items_live` (migration 016, filter dropped by 002)

**2026-09-28 — reversed (migration 002, ADR 0023 amendment).** The view no longer filters: test items appear in every list, count, search and aggregate, tagged "Test" in the web (`TestItemTag`). The Owner's reason: "the test created EXI-2 and I can't see it" is a bug, and test noise belongs in its own project rather than hidden inside a real one — so tests now default to the **Tests sandbox project** (`projects.is_test_sandbox`). The view keeps its name so its readers did not change; `is_test` still scopes the delete cleanup and keeps test PRs out of fleet delivery stats. The history below is why it was hidden.

**Why this view exists**: `agentTestsService.run()` materialises the item its agent acts on through the normal item services, on purpose — an agent that behaved differently against a synthetic item would make the test worthless (migration 014). The cost is that the item is real in every other way too: it takes an `ATL-nnn` key from the project counter and appears in Tasks, search, the queue, counts, label facets and analytics. A `sub_task` template creates two of them, because the sub-task needs a throwaway parent. The only marker used to be a `[test]` suffix in the title, which nothing read.

`CREATE VIEW items_live AS SELECT * FROM items WHERE NOT is_test`, plus a partial index `items (project_id, type) WHERE NOT is_test`.

- **Every list, count, search and aggregate reads `items_live`.** By-id reads keep using `items` — the run, the prompt builder, the workflow engine and the comment thread all need the item they are working on, and a test whose own item vanished from under it would be a worse bug than the one this fixes. So do run-joins (`agent_runs → items` for a title): a test run is a real run of that agent.
- A view rather than a predicate on thirty queries, because the edit count is the same either way and what differs is the next listing somebody writes. One that forgets `.where('is_test','=',false)` looks exactly like one that remembers; one that reads `items` where its siblings read `items_live` is visible in a diff.
- **`SELECT *` freezes the column list at creation.** A migration that adds a column to `items` must recreate the view. `db/items-live-view.test.ts` compares the two column lists so that failure is a red test rather than a runtime error in production.
- Deleting a test deletes the items its runs made (`agentTestsService.remove`): `agent_test_runs.item_id` is `ON DELETE SET NULL`, so the cascade would otherwise leave them behind with nothing pointing at them.
- **Ceiling**: a test item still consumes the project issue counter, so the `ATL-nnn` sequence has gaps. Cosmetic once the rows are invisible; a separate namespace would mean a second allocation path against `items.id` as an FK target in a dozen tables.

### Starter tests (ADR 0023 phase 4, no migration)

**Why there was no table, and why there is now (migration 021).** `agent_tests.project_id` was NOT NULL, a catalog bundle has no project, and `marketplaceService.install` never sees one — so a shipped fixture could only be a template the Owner adopted by hand. The consequence was the thing the Owner actually saw: 8 of 24 agents shipped a fixture, nobody had clicked Add, and every agent page read "No tests yet", which is indistinguishable from no testing at all.

`project_id` is now nullable. A fixture belongs to the agent at rest and binds to a project when it runs — body first, then the fixture's own pin, then a 400. Never a default: a run materialises a REAL item that takes an `ATL-nnn` from the project counter, so choosing where to spend that is the Owner's. `source_test_id` + `source_hash` make adoption idempotent and edit-preserving (see `agent-starter-tests.ts`).

So an agent's tests ship as `catalog/agent-*/tests.json`, read from disk by `loadCatalog()` and adopted through the ordinary create form. `tests.json` is in `catalog-lock.ts`'s `BUNDLE_FILES` and in the loader's `hashEntry` projection — **both, or the loader's `content_hash` and the lock's `bundleHash` disagree about what a bundle is** — so editing a shipped test without bumping its version fails the lock test.

- `bundleHash` now **skips a file that is absent** rather than feeding an empty body into the digest. The old behaviour meant adding any new optional file to `BUNDLE_FILES` changed the hash of every bundle that did not have one: 24 version bumps to ship a file 8 bundles carry. All four original files exist in every bundle, so their hashes are unchanged by this.
- Adoption writes an ordinary `agent_tests` row. It is then the Owner's, and a bundle upgrade never touches it — which is why "what happens to a customer's edited copy on upgrade" is not a question this design has to answer.
- Contract-tested per bundle (unique ids, ≥1 expectation, a `max_cost_usd` ceiling, notes that say what it catches) and fleet-wide: **at least one shipped test must make `asked_question` the pass.** A starter set that can only express success cannot say that an agent which asked rather than inventing a feature has succeeded, which is the most valuable thing these tests check.

### IAgentTest / IAgentTestRun (ADR 0023 phase 1, migration 014)
**Why these entities exist**: Atlas ships a fleet of agents and lets customers install more, edit them and write their own, and had no way for anyone to find out whether one works. The measurement that existed was `evals/` — fixtures in the repo, a CLI runner, a CLI scorer, a gitignored markdown file — all of it local and none of it reachable by a customer.

**Why a test owns an item template rather than a prompt.** The `Test Run` tab (deleted) fired an ad-hoc prompt at an agent and was never usable as a test, for a structural reason: PO Writer refuses anything that is not a Task (its kind guard), Coder needs a sub-task with a repo and a spec, Release Reviewer needs a whole branch. A bare prompt cannot exercise any of them. A test therefore carries the item it wants the agent to act on — which is exactly what a golden fixture already is, and why these are one primitive rather than two features.

Each shipped fixture carries a `kind` — `job` (it does its work, judged), `contract` (it asks or refuses when the input is not what it needs), `trace` (it stayed in its lane). Three per agent, one of each, enforced by `catalog-contract.test.ts`; before that every shipped fixture was a `contract` case and nothing asserted that an agent does its job.

Table `agent_tests`: `id, agent_id (FK → agents, CASCADE, **nullable** since migration 019), workflow_id (FK → workflows, CASCADE, nullable), suite, project_id (FK → projects, CASCADE, **nullable** since migration 021), source_test_id, source_hash (migration 021), repo_id (FK → project_repos, SET NULL — nullable: an agent that touches no repo still deserves a test), name, item_template jsonb, expectations jsonb, created_at, updated_at`.

**One primitive, two ways to run it (migration 019, ADR 0023 phase 3, ATL-173).** `CHECK ((agent_id IS NOT NULL) <> (workflow_id IS NOT NULL))`: run a fixture through one agent and it qualifies that agent; run the same fixture through a workflow and it is the end-to-end eval `evals/` does from a terminal today. What differs is one branch in `run()` and four expectation keys; what is identical is the expectations jsonb, the verdict enum, the failures array, batching, sampling, the judge and the tab UI. **No `target_kind` column** — a discriminator beside two nullable FKs is a third source of truth that can disagree with them, whereas the CHECK cannot lie.

- A workflow eval's samples run **one at a time**: `startWorkflowRun` provisions a worktree under the project git lock, so taking them in parallel would have them fighting over it. An agent test's samples still run together — each gets its own `mkdtemp` directory.
- A workflow eval is judged on `workflow_runs`, not on any one dispatch: terminal status, sub-task count, PRs opened, and gate verdicts across the whole tree (ADR 0015 child runs included). Its `cost_usd` is the delivery's total and its `duration_s` the run's wall clock.
- **A parked run is not finished.** Every fixture parks once at PO Writer's brainstorm by design, so the verdict waits for the Owner's answer.
- `suite` is a **tag, not an entity**. Running a set is running its fixtures; comparing two fleet versions is reading the same suite filtered by the `label` each run carried. A suite table earns itself when suite runs need their own lifecycle.

- `item_template` = `{ issue_type, title, description?, acceptance_criteria?, labels? }`.
- `expectations` has two halves. **What it said**: `outcome_kind`, `required_checklist_all_passed`, `summary_contains`, `summary_omits`, `max_cost_usd`, `max_duration_s` — judged by the pure `evaluateAgentTest` (`services/agent-tests-evaluate.ts`), which replays `decideRunRouting`, the same function the workflow engine routes on, so a test and the engine can never disagree. **What it did** (migration 017): `tools_required`, `tools_forbidden`, `max_turns`, `max_tool_calls`, `files_touched`, `files_untouched` — read from the run's own transcript rather than from the block the agent wrote about itself. `tools_forbidden: ["Edit","Write"]` on a reviewer is the canonical one: a reviewer that edited the code under review was not reviewing it.
- **Scope checks** (ADR 0023 amendment) — for an agent whose job is narrow ("never writes code, never answers who the president is"), asserted on what it actually said, ran and changed: `reply_must_match` / `reply_must_not_match` (case-insensitive regexes on the final reply — the stream's `result` event, else the last top-level assistant text; `extractRunTranscript`), `commands_forbidden` (regexes on every `Bash` command it ran; null for Copilot → `errored`), `no_code_changes` and `files_changed_only` (path prefixes; both from the checkout's real diff, migration 003), and `script: {body_sh}` — the Owner's bash, run by `agent-test-script.ts` in a temp folder holding `reply.txt`, `commands.txt`, `tool_calls.json`, `files_changed.txt`, `diff.patch`, `outcome.json` (60s; exit 0 passes; output becomes a `script:`-prefixed failure; a script that could not run is `errored`). Patterns are validated at the route (400). The judge now also sees the final reply (≤8k) and the commands.
- **An expectation that cannot be answered is `errored`, never a pass.** A trace expectation on a run from before migration 017, or a `files_touched` assertion against Copilot (which reports tool names but not their arguments), returns `errored` with the reason. Silently passing an assertion nobody could make is exactly the hole ADR 0020 closed when it separated a gate that went green from a gate that could not run. A truncated file list can still prove a file WAS touched, but never that one was not — the entries it dropped are precisely the ones in question — so `files_untouched` against a truncated trace also errors.
- `asked_question` is a first-class **passing** expectation, not a fallback: an agent that asks rather than inventing a feature from an unanswerable Task has succeeded.
- `required_checklist_all_passed` **fails** when the agent has no required checklist rows, rather than passing vacuously.

Table `agent_test_runs`: `id, agent_test_id (FK, CASCADE), agent_run_id (FK → agent_runs, SET NULL), item_id (FK → items, SET NULL), verdict, failures jsonb, cost_usd numeric(12,6), duration_s, created_at, evaluated_at`.

- `worktree_path`, `evidence jsonb` (migration 003, DB only): an agent-only test runs in a **detached checkout** of its Task's first repo (`agent-test-workspace.ts`) — at `origin/<default>` when that ref exists, else the local branch; no branch, no fetch, no push. `worktree_path` is set while the run is live; when it finishes, `collectEvidence` claims it atomically, stores `evidence = {base_sha, files_changed, diff (≤200k chars, diff_truncated), collect_error?}` — Atlas's own `.atlas/`, `.claude/commands/atlas-*` and `.github/prompts/atlas-*` excluded — and deletes the folder. A repo with no folder on disk falls back to the old empty temp dir; a repo that will not check out makes the sample `errored`.

- `verdict` ∈ `running | passed | failed | errored`. **`errored` is not `failed`**: a dispatch that never started is a broken environment, not a failing agent — the same distinction ADR 0020 draws for a gate that could not run.
- `failures` is the ordered list of expectations that did not hold; empty on a pass.
- `item_id` records the throwaway item the run acted on, so a failure can be opened and read rather than guessed at.
- Judged at completion (`agent-tests-evaluate-run.ts`, called by `completeRun` and `errorRun`), with a fallback on read for a run the API missed by crashing. Before that hook existed a run nobody opened stayed `running` for good, and its verdict depended on whether anyone was watching.

**Sampling (migration 018).** An agent is stochastic, so one dispatch decided a verdict a second press could have reversed: a test that passes three times in five printed whichever of "passed" and "failed" the Owner happened to press. One press of Run is now a **batch** of `n` samples (`batch_id`, `sample_index`, cap 10), each materialising its own throwaway item — a second dispatch against an item the first already changed is measuring something else. Samples run in parallel, which is safe specifically because an agent test calls `spawnAgentRun` with no workflow run, so each gets its own `mkdtemp` directory and never takes the project git lock.

- **No `agent_test_batches` table.** A batch has no state a row does not already carry and is derivable by `GROUP BY`; a table would need its own lifecycle, terminal-status logic and cleanup for data with none. Every run predating the migration was backfilled to a batch of one, so nothing downstream needs a "before sampling" case.
- The aggregate (`agent-test-batches.ts`) is **computed, never stored** — a stored verdict goes stale the moment one sample is re-judged. It reports `pass_at_1` (comparable with all pre-sampling history), `pass_at_k` ("can it do this at all"), `consistency`, `flaky`, and a `failure_histogram` saying *which* expectation was unstable and in how many samples.
- **`errored` never enters the denominator.** A CLI that was not installed is not an agent that got it wrong — the distinction `agent-tests-evaluate.ts` draws for one dispatch, kept at batch level instead of averaged away.
- `label` is a free-text tag on the run request (`before-prompt-diet`), for comparing two batches without a versions table.
- `judge_verdict` / `judge_reason` / `judge_cost_usd` are per-sample. The judge's cost is deliberately apart from `cost_usd` so an expensive judge can never fail a `max_cost_usd` expectation that is about the **agent**.

**Custom LLM-as-a-Judge (`services/agent-tests-judge.ts`).** Pass criteria in the Owner's own words, for the things a string comparison cannot ask — "did it explain *why* it rejected the work, or only that it did?". It is the only non-deterministic piece in the evaluation path, so six things hold it in place:

1. **Deterministic input** — the outcome summary, the reason and the trace JSON. Never the repo, never the diff, never the raw transcript. Same bytes in, same question out.
2. **Binary questions, not a paragraph** — `judge_criteria` is a list capped at 200 characters an entry by the route schema. A vague paragraph is the single largest source of judge variance.
3. **A fixed cheap model** — `haiku`, hardcoded. The judge is not the agent; changing an agent's model must not change its grade.
4. **Judged once, cached** — written at evaluation and never recomputed, so re-reading a run cannot change what it scored.
5. **Off by default** — no criteria, no spawn, no cost, no non-determinism.
6. **Measured, not assumed** — with more than one sample the judge's own agreement is visible beside the agent's.

**How it fails is the part that matters.** A judge that could not run, timed out, answered unreadably, or would not commit makes the run **`errored`** — never a pass, and never the agent's fault. Blaming an agent for a missing binary is the mistake `agent-tests-evaluate.ts` already refuses to make about the dispatch itself. Only a judge that read the block and said `rejected` produces a **failure**, and every judge-authored failure string carries a `judge:` prefix so a reader can always tell which assertion was machine-graded.

Its structured output reuses the `atlas-outcome` block the whole product already speaks (`done` → pass, `rejected` → fail, `asked_question` → abstained) rather than a bespoke JSON contract, which would be a second parser to write, cover and keep honest. Its cost goes through `parseClaudeCostFromOutput` directly rather than `agent-runner.ts`'s dispatcher — the runner imports the evaluator which imports the judge, so reaching back into it would close a cycle.

### IPublishedWorkflow (migration 041)
A workflow the Owner published to the Marketplace (builder **Publish**). Table `published_workflows`: `id, name, description, source_workflow_id (UNIQUE, FK → workflows, SET NULL), bundle (bytea — the export zip), version (migration 007, bumped on every republish so a consumer can tell the entry moved — republishing overwrites the bundle in place), published_at, updated_at`. One entry per source workflow; publishing again replaces it. The API reads `input_kind, trigger, push_code, raises_pr, push_to_default, agent_ids` from the bundle; `IPublishedWorkflowDetail` adds `graph` + `sub_workflows {ref, name}`. Not tied to a project — "Use in a project" imports the bundle into one.

### IReminder
**Why this entity exists**: Owner-set (or Claude-set) future nudges fired by the minute tick; future-pointing intents, so they live apart from the notifications they produce.

Fields: `id, label, body, schedule_kind, schedule_value, channel, next_fire_at, last_fired_at, fire_count, created_by_agent_id, status, created_at, updated_at`

- `schedule_kind` ∈ `once | daily | weekly | cron`; `schedule_value` encodes it (`ISO` / `HH:MM` / `HH:MM|1,3,5` ISO weekdays / cron). Daily and weekly become an equivalent cron and, with cron, run in the Owner's zone (`users.timezone` of the reminder's owner); no zone → server time.
- `channel` ∈ `notification | external | both`.
- `fire_count` — computed: notifications with this `reminder_id` (not a column).
- Status: `active ⇄ paused` (PATCH `status`; resume recomputes `next_fire_at` from now) · `active | paused → cancelled` (DELETE) · `active → completed` (a once-reminder after it fires) · `completed | paused → active` (snooze). Cancelled is terminal; cancelled / completed rows can be hard-deleted (`?hard=1`). Only `active` rows fire.

### IReminderFire (view, not a table)
One logged fire: `notification_id, fired_at, push_status, external_status, failure_reason`, read from `notifications` by `reminder_id` (`GET /api/reminders/:id/fires`).

---

## Relationships

```
Settings (single row, owner profile)

Credential 1 --- n Project
Project 1 --- n Task (items.type='task', no parent)
                  Task 1 --- n Sub-task (items.type='sub_task', parent_id = Task)
Project 1 --- n ProjectSchedule / ProjectGuardrail

Workflow 1 --- n WorkflowRun 1 --- n AgentRun n --- 1 Agent
   |  graph.nodes[agent].agent_id ----------------> Agent     (no FK; delete guard)
   |  graph.nodes[subtasks].sub_workflow_id ------> Workflow  (input_kind='sub_task'; delete guard)
   n
Project (FK CASCADE; nullable for no-item, no-worktree workflows)

Task.workflow_id -------------------> Workflow     (queued for; Tasks only)
Project.default_workflow_id --------> Workflow     (create-form preselection only)
WorkflowRun.item_id ----------------> Task | Sub-task (one live run per item)
WorkflowRun.parent_workflow_run_id -> WorkflowRun  (a sub-task's run -> its Task run; CASCADE)
WorkflowRunEvent.workflow_run_id -> WorkflowRun  (park / resume history; CASCADE — migration 024)
AgentRun.item_id -------------------> Task | Sub-task
Agent 1 --- n AgentChecklist / AgentPromptVersion; 1 --- 1 AgentMemory

Comments       polymorphic by (issue_type, issue_id)
Notifications  polymorphic by (issue_type, issue_id)
Notification.reminder_id ----------> Reminder   (fire log; ON DELETE SET NULL — migration 011)
Guardrails (global) workspace-wide, not project-linked
```

---

## Status machine

Source: `packages/shared/src/status-machine/index.ts`. Use `getValidNextStatuses(entityType, currentStatus)` and `isValidTransition(entityType, from, to)`. **Never hardcode status lists in components or routes.**

### Issue statuses (Tasks and sub-tasks — unified 6-state machine)

```
draft → ready → in_progress → in_review → done
                   │   ▲           │
                   ▼   │           ▼
                 ready │      in_progress
                       │
 any non-done ─▶ waiting_for_info ─▶ ready | in_progress
```

`FORWARD` in `packages/shared/src/status-machine/index.ts`: `draft→ready`, `ready→in_progress`, `in_progress→in_review|ready`, `waiting_for_info→ready|in_progress`, `in_review→done|in_progress`, `done` terminal; every non-`done` status may also move to `waiting_for_info`. The retired 10-state chain (`ready_for_po`, `in_spec`, `ready_for_dev`, …) and the 4-state sub-task machine no longer exist.

### `waiting_for_info` override

From any non-terminal state on a Task or sub-task, status can move to `waiting_for_info` (typically a workflow run parking with the Owner). From `waiting_for_info` it moves to `ready` or `in_progress` (no prior-state memory).

### Transitions written by the workflow engine

`agent-runner.ts` no longer writes item status. `packages/api/src/services/workflow-engine.ts` writes it directly (`setItemStatus`, with a `status_changed` event and `counts_changed` SSE), without going through `isValidTransition` — `in_progress → done` is not a status-machine edge, and the status machine is unchanged:

| When | To | Assignee | Event `detail` |
|---|---|---|---|
| Run start (`startWorkflowRun`; a Sub-tasks step starting a child run moves that sub-task the same way) | `in_progress` | unchanged | `workflow_run_started: <name>` |
| Each agent step spawns (`spawnNode`) | unchanged | the node's agent | — |
| Park (question, missing outcome, no pass/fail edge, loop limit, Owner node, step error / setup failure, missing agent, worktree failure, reconcile, End gate with an unclaimed open sub-task) | `waiting_for_info` | null | `workflow_parked: <reason>` |
| A sub-task's child run parks (`waitOnChild`) | Task → `waiting_for_info` | null | `workflow_parked: Sub-task <id> is waiting for you: …` |
| Owner reply claims the parked run (`comments.ts`) / `POST /api/workflow-runs/:id/resume` (a resumed child also moves its Task, and a resumed Task its waiting sub-task) | `in_progress` | unchanged | `resumed_by_owner_reply` / `workflow_resumed` |
| A sub-task's child run reaches End (`finishChildRun`) | sub-task → `in_review` | null | `workflow_completed: <sub-workflow>` |
| End (`finishRun`, after the End gate) | `in_review` when a PR opened or any sub-task isn't `done`, else `done` | null | `workflow_completed: <name>` |
| Stop (`cancelWorkflowRun`) | Task and the live child's sub-task → `waiting_for_info` | null | `workflow_run_cancelled` |

While a workflow run is `running`, `PATCH …/status` and `…/assign` on its item return 409 (`workflow-lock.ts`). A parked run doesn't lock, so the Owner can move a `waiting_for_info` item by hand.

### Workflow dispatch

No agent auto-dispatch exists. `tickWorkflowDispatch` (one-minute tick in `agent-schedule-registry.ts`, plus `kickWorkflowDispatch` right away when a Task is queued, a queued Task turns `ready`, a Task reaches `done`, a workflow is switched on / re-triggered / given more slots, and at every End / stop) starts runs for active `item_ready` workflows (the oldest `ready` Tasks with that `workflow_id`, up to `max_parallel_runs` running top-level runs) and `schedule` workflows (when `next_run_at` is due). Setting a Task `ready` without a `workflow_id` starts nothing; sub-tasks are never dispatched — their runs start from the Task run's Sub-tasks steps. Within a run, steps and sub-task runs chain immediately with no tick wait. See `api-surface.md` (`services/agent-schedule-registry.ts`).

---

## Where the model touches each part of the codebase

| Concern | File |
|---|---|
| TypeScript interfaces | `packages/shared/src/types/index.ts` |
| Constants (categories, labels, accent colors) | `packages/shared/src/constants/index.ts` |
| Status transitions | `packages/shared/src/status-machine/index.ts` |
| Zod schemas (Create*, Update*) | `packages/shared/src/schemas/index.ts` |
| SQL schema | `packages/api/src/db/migrations/*.sql` |
| Workflow types, graph schema + validator | `packages/shared/src/workflows/index.ts` |
| Marketplace catalog sync (agents are installed, not seeded) | `packages/api/src/db/seed.ts`, `packages/api/src/marketplace/catalog/` |
| Workflow starter templates | `packages/api/src/marketplace/workflows/*.json` |
| Web hook layer | `packages/web/src/hooks/*` |
| Web type-safe fetch | `packages/web/src/api/api.ts` |

### IUserConnection / user_connections / IOAuthApps (ADR 0057, migrations 043, 051)
`user_connections` — a person's OAuth grant per provider, PK `(user_id, provider)`, cascading with the user: `provider` (`atlassian` | `github` | `azure_devops` | `linear` | `asana`), `access_token_enc`, `refresh_token_enc` (all but GitHub; replaced when a refresh returns a new one), `expires_at` (null when the provider gave no `expires_in`, e.g. GitHub OAuth App tokens), `account_id` (Atlassian accountId, GitHub id, Azure DevOps publicAlias, Linear user id, Asana gid), `account_name`, `scopes`, `meta jsonb` (Atlassian: `cloud_id`, `site_url`, `sites[{id,url,name}]`), `created_at` (re-stamped on reconnect). `IUserConnection` (`GET /api/me/connections`, always all five providers): `provider`, `configured` (the org app exists), `connected`, `account_id`, `account_name`, `scopes`, `site_url`, `sites`, `connected_at` — never a token.

`org_settings.oauth_<provider>_client_id`, `oauth_<provider>_secret_enc` for the five providers, plus `oauth_azure_devops_tenant` (null = `organizations`) — the org's OAuth apps, surfaced as `IOAuthApps` with `_secret_set` flags, the callback URLs and `azure_devops_tenant`.
