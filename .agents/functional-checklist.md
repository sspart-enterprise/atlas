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

Triage against [`coming-soon.md`](coming-soon.md) first — 6 controls toast or
sit disabled **on purpose**. A stub is not a bug.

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

## Cross-cutting invariants

| # | Invariant | Why |
|---|---|---|
| X1 | No stored secret in a list/get response. Plaintext only via a dedicated, signed-in reveal endpoint that logs `{tag:'secret_reveal'}`. | `environment-secrets`, `projects/:id/env`, `credentials/:id/token`, `settings/external-notification/reveal-*` |
| X2 | Every writer into `agents` calls `assertModelInRegistry` first. | `agents(cli, model)` has a composite FK to `cli_models` with ON DELETE RESTRICT; skipping it yields an opaque 500 |
| X3 | Agent-authored rows carry `agent_id` / `actor_agent_id`. A null renders as "Agent", or worse, as the Owner. | `commentsService.create` resolves from the item's live run |
| X4 | Badge counts agree with the page they link to, or the difference is labelled. | Was violated by the Agents badge (active-only vs a page listing all) — fixed 2026-09-12; the rule is what caught it |
| X5 | Status logic only from `@atlas/shared/status-machine`. | duplicated transition tables drift silently |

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
| `/projects/:id` (7 tabs: Overview, Tasks, Guard-rails, Repos, Jira, Setup, History) | **Manage Secrets**: write → reload → per-row Reveal returns the stored value (X1); Copy copies the real value; Reveal-all fans out one call per row; Save with an untouched row preserves it (`keep`) instead of blanking it; Save stays disabled until the stored set loads. Guard-rails tab writes reach `/projects/:id/guardrails`; the header pill and rail follow the rules. Setup: each repo's dialog round-trips both bodies. Jira **Sync now** touches only this project. A 500 on the project shows an error + Retry, not "Project not found". Tab state survives `?tab=` deep links. |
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
| `/admin/org` | Admins only (members: Not found, no sidenav/More-sheet Admin group; `PATCH /api/settings` 403 and nothing changes). Org name + scheduling timezone round-trip and survive a reload; Save is disabled until something changed; only changed fields are sent and audited as `org.update` with from/to; an unknown zone is 400; a new zone re-times scheduled workflows' `next_run_at`. No licence or SSO fields. |
| `/admin/license` | Admins only (members: Not found, no UserMenu entry). Seats `used of total`, expiry, install id; a bad key shows `License is not valid: …`; a good one shows "License installed." and updates the banner; Export usage report downloads `atlas-usage-<date>.json`. |
| `/settings` (Preferences) | Only Profile, Notifications, Help & About. Profile round-trips. No Environment tab and no Reset Workspace (`/api/settings/env`, `/api/settings/reset`, `/api/server/restart` 404). `?tab=secrets\|models\|jira` lands on the Admin page. External notification: token/webhook reveal + test send. |
| `/admin/secrets`, `/admin/models`, `/admin/jira` | Admins only (members: Not found, no sidenav Admin group). **Shared secrets**: reveal returns the stored value (X1); save with untouched rows preserves them. **Model registry**: removing a model still referenced by an agent or a catalog entry is refused with 409 and the reason is shown (X2). |
| `/admin/credentials` | Admins only (members: Not found); `/settings/credentials` redirects here. Fingerprint column is populated (not nulled server-side). Kind chip reflects `credential.kind`, not a literal. Edit-mode eye fetches the stored PAT; `github_app` reveal is refused. Blank token on save keeps the existing one. Delete is blocked or cascades sanely for projects/sessions referencing it. |
| `/guardrails` | Create / update / delete / save persist. Known gap: Discard only resets the dirty counter, it does not roll edits back. |
| `/notifications` | Unread count equals the sidenav badge. Mark-all-read clears both. Resend / cancel move `external_status`. Agent attribution on in-app rows resolves (2). |
| `/reminders` | Create with a channel persists; fire delivers; cancel removes it from the list and the scheduler. |

### Wave E — read surfaces

| Route | Route-specific checks |
|---|---|
| `/search` | Results equal what the entity pages show for the same query. Task and sub-task results land on `/tasks/:id` / `/sub-tasks/:id`. |
| `/scratch-pad` | 5s autosave survives a reload; delete is not soft-only. |
| `/analytics`, `/analytics/project/:projectId`, `/analytics/task/:taskId` | Totals equal the dashboard's and the entity pages'. Pagination does not drop or duplicate rows. Agent names come from the denormalized `agent_name`. |
| `/terminal`, `/terminal/standalone`, `/terminal/layout`, `/terminal/:id`, `/terminal/:id/history` | Session create → appears in the list and survives a reload. Pause/resume/stop reach terminal states. WS stream reconnects without losing the transcript. Standalone sessions carry their credential and commit under its identity. Diff panel matches `GET /api/cli-sessions/:id/diff`. |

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
