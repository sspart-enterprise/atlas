# Wave 10: Linear, Gemini CLI and OpenCode Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Labelled Linear issues become Atlas Tasks and follow them to done; an agent, a workflow step and a terminal can run on Google's Gemini CLI; OpenCode becomes a fifth CLI only if a time-boxed spike passes.

**Architecture:** Linear is a third `TrackerBridge` (`services/linear-sync.ts`) built on the GitHub Issues bridge's shape (ADR 0039): it polls a GraphQL API with one org-wide API key, keeps one row per issue, and runs from the scheduler's `trackers` job. Gemini is a fourth dialect, added the way Codex was (ADR 0038): fill `CLI_DIALECTS`, `API_DIALECTS` and the runner and web tables, and `tsc` lists every place that is missing. Gemini needs one thing Codex did not: its Atlas MCP entry lives in a settings file that an env var points at. So `ICliDialectSpec` gains one field that says which file to write and which env var names it. OpenCode is a spike first. Its dialect task runs only if the spike passes.

**Tech Stack:** TypeScript strict, Fastify + Kysely + Knex + Postgres, Linear GraphQL over `fetch`, React + MUI + TanStack Query, Vitest, Playwright. No new npm dependency in any package. The runner image gains `@google/gemini-cli` at a version pinned in Task 7, and `opencode-ai` only if Task 13 passes.

**Spec:** `docs/superpowers/specs/2026-11-11-enterprise-ii-campaign.md`. This plan implements "Wave 10" and follows "Rules for every wave", "Not doing" and "Verification". The models are `2026-11-10-wave-4b-github-issues-tracker.md` (tracker) and `2026-11-10-wave-4b-codex-cli.md` (dialect). The reference designs are `docs/adr/0039-github-issues-bridge.md` and `docs/adr/0038-codex-cli-third-dialect.md`.

## Global Constraints

- Branch `feat/wave-10-linear-gemini`, cut from the tip of the stacked campaign branch after Wave 9 (Waves 6a and 6b land the git-provider interface first). One commit per task.
- If any of these is gone at branch time, stop and report: `TrackerBridge` in `packages/api/src/services/tracker-common.ts`, the `trackers` job in `agent-schedule-registry.ts` (`for (const t of [jiraSync, githubIssuesSync] satisfies TrackerBridge[])`, line 86 at `a6541db8`), `CLI_DIALECTS` (`shared/src/cli/dialects.ts:289`) or `API_DIALECTS` (`services/cli-dialects.ts:87`). Line numbers in this plan were checked at `a6541db8`, so check them again after Waves 6–9.
- `packages/shared/` is protected. This plan's shared edits are exactly the list under "Shared changes".
- `RUNNER_PROTOCOL_VERSION` goes up by one in this wave (Task 8), from whatever value it has at branch time (`3` at `a6541db8`; Waves 6–9 may bump it). The conditional OpenCode task adds a capability field on the same branch and does **not** bump it again.
- Migrations are append-only. Use the next free number in `packages/api/src/db/migrations/` when you write each one (`023` was last at `a6541db8`). Never edit `001_baseline.*`.
- ADRs: 0046 (Linear bridge), 0047 (Gemini CLI dialect), 0048 (OpenCode: the dialect if the spike passes, the reason it was dropped if not). If Waves 6–9 used any of these numbers, take the next free ones and fix the references here.
- New state follows ADR 0041. No module memory that another replica needs. The Linear pass takes advisory lock `atlas:trackers:linear` (`withAdvisoryLock` / `tryWithAdvisoryLock`, `services/cluster-lock.ts`).
- Every piece of Linear text that reaches a Task goes through `quoteUntrusted`. The Linear key leaves the server only toward `linearApiUrl()`, never in a response, log line or error message.
- New env vars: `ATLAS_GEMINI_BINARY` and (conditionally) `ATLAS_OPENCODE_BINARY` live in `CLI_DIALECTS[...].binary.env`, which is shared's record of them, as `ATLAS_CODEX_BINARY` is. `ATLAS_LINEAR_API_URL` is test-only, like `ATLAS_GITHUB_API_BASE`. Shared has no env schema (checked: `grep -rn "ATLAS_GITHUB_API_BASE" packages/shared/src` is empty), so it is documented in `.agents/api-surface.md` and `.agents/testing.md` as its precedent is.
- No unit test, e2e or runner e2e spawns a real `gemini` or `opencode`, or calls the real Linear API. Tests use the fakes from Tasks 6 and 11, a stubbed `fetch`, or a mocked `child_process`. The only live calls are Tasks 1, 7 and 13 (fact-finding, by hand) and the manual run in the wave gate.
- Web: `ProjectDetail` is at 289.9 / 290 KB gz (`.agents/release-readiness.md`, Last run). The Linear card must be `lazyNamed` like `ProjectGithubIssuesCard` (`ProjectDetail.tsx:51`). MUI `sx`, theme tokens, no hex literals.
- No `any` or `!` without a WHY comment. Named exports only. Comments explain why, never what.
- Every new `/api` route gets a rule in `services/authz-routes.ts`. The route-coverage test fails on an unclassified route.
- Tests: run each task's own test files plus the one e2e spec named in it. API tests need their own DB: set `DATABASE_URL` and `TEST_DATABASE_URL=…/atlas_wave10_test`. Run e2e and runner e2e one at a time. Never kill a process by port or name: 4100/4101 are the user's own dev servers, and the e2e stack uses its own ports (API 6001, fakes 609x).
- Never stage `e2e-logs/`, `test-results/`, `.atlas/`, screenshots or the raw CLI captures from Tasks 1, 7 and 13. Only the sanitised fixtures are committed.
- `.agents/` docs change in the same commit as the behaviour they describe.
- End every commit message with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Shared changes (approving this plan approves these)

`packages/shared/src/types/index.ts`
1. `AgentCli` gains `'gemini'`. `CliDialect` gains `'gemini'`. Task 14 adds `'opencode'` to both, and only if Task 13 passes.
2. `ExternalLinkKind` gains `'linear_issue'`.
3. `ILinearConnection { configured: boolean; workspace_name: string | null; key_owner_name: string | null }`.
4. `ILinearTeam { id: string; key: string; name: string }`.
5. `ILinearSource { id: number; project_id: string; team_id: string; team_key: string; team_name: string; labels: string[]; workflow_id: string | null; repo_ids: string[]; owner_user_id: string | null; owner_name: string | null; last_sync_at: string | null; last_sync_ok: boolean | null; last_sync_message: string | null }`.
6. `ILinearSyncResult { imported: number; queued: number; needs_workflow: number; updated: number; comments_posted: number }`.
7. Outward event key `'linear.sync_failed'`. It goes into the event-key union, the ordered list and the label map beside `'github.sync_failed'` (lines ~1020, ~1034, ~1067). Label `Linear sync failed`, sub `linear.sync_failed · a Linear sync pass errored (sent once per new failure)`.

`packages/shared/src/schemas/index.ts`
8. `SetLinearConnectionSchema = z.object({ api_key: z.string().trim().min(1).max(200) }).strict()`.
9. `CreateLinearSourceSchema = z.object({ team_id: z.string().min(1).max(100), labels: <GITHUB_ISSUE_LABELS, renamed TRACKER_LABELS>, workflow_id: z.string().min(1).nullable().default(null), repo_ids: REPO_IDS }).strict()`.
10. `UpdateLinearSourceSchema = z.object({ labels, workflow_id: nullable, repo_ids }).partial().strict()`. It is written out for the same reason as `UpdateJiraSourceSchema`, and the team is fixed.

`packages/shared/src/cli/index.ts`
11. `AGENT_CLIS` gains `'gemini'` at the end. `CLI_DIALECT.gemini = 'gemini'`, `CLI_LABEL.gemini = 'Gemini CLI'`, `CLI_SHORT_LABEL.gemini = 'Gemini'`, and `DEFAULT_MODEL_BY_CLI.gemini` = the default model Task 7 confirms (provisionally `gemini-2.5-pro`).

`packages/shared/src/cli/dialects.ts`
12. `ICliDialectSpec` gains `mcpFile: { json(url: string, token: string): string; env: string | null }`. It says what the executor writes into the run's 0600 MCP file and which env var, if any, points the CLI at that file. `claude`, `copilot` and `codex` get `{ json: atlasMcpConfigJson, env: null }`, so they behave exactly as before.
13. `CLI_DIALECTS.gemini` (Task 9).

`packages/shared/src/runner-protocol/index.ts`
14. `IRunnerCapabilities.gemini: boolean` (Task 14 adds `opencode: boolean`), and `RUNNER_PROTOCOL_VERSION` + 1, once. Without the bump, an old runner would receive `cli: 'gemini'` jobs it cannot run.

Nothing else. `AgentCliSchema` and every `Record<AgentCli, …>` follow from 1 and 11.

## Decisions made here (change any)

### Linear

1. **An API key, not an OAuth app.** An org admin pastes a Linear personal API key (Linear: Settings → Security & access). OAuth would need an app registered in Linear, a redirect, and refresh-token handling, all to get comments authored "as the app". The spec asks for a key. The consequences: comments appear as the person whose key it is. If that person leaves Linear, the next pass fails with the credential message and one notification. The ADR names OAuth `actor=app` as the upgrade path.
2. **One key per org**, sealed in `org_settings.linear_api_key_enc` with `seal`/`open` (`services/user-preferences.ts:39,43`, as the Jira token is). Only `ILinearConnection` is ever returned. Saving probes `viewer { name } organization { name }` and refuses a key that Linear rejects. The workspace and key owner names are stored at save time, so a GET makes no Linear call.
3. **A source = one team + 1–10 labels + an optional workflow + repos** (`REPO_IDS`, as Jira sources have, because a Linear issue names no repo). An issue must carry **every** label (matched by name, ignoring case). At most 20 sources per project. The label is the approval: the source's creator owns the Tasks it imports.
4. **Import filter:** the team, all labels, and a state type that is not `triage`, `completed` or `canceled`. Later polls ask for `updatedAt > last_sync_at − 2 min` in any state (to follow a move to done).
5. **Trust:** an issue's author is trusted when `creator` is a non-guest user. An issue created by an integration or bot (`creator: null`) or by a guest is imported once and never refreshed. A comment is imported only if a non-guest user wrote it and its id is not in `posted_comment_ids`.
6. **Text is imported only while the Task is `draft` or `ready`, and only if it has not been edited in Atlas** (ADR 0039 decision 7).
7. **Status mapping is two rules, not a table.** Atlas → Linear: when the Task reaches `done`, the issue moves to the team's `completed` state with the lowest `position`. Linear → Atlas: an issue moved to a `completed` or `canceled` state while its Task is `draft` or `ready` moves the Task to Draft and sends a notification. Every other state change is ignored. Jira's `jira_status_map` is not copied. Moving the issue to "started" at `in_progress` is left out until a customer asks for it.
8. **Milestone comments** go through `milestoneLine`, with every PR of the Task listed at `in_review` and `done`. A Linear workspace is private, unlike a public GitHub issue, so ADR 0039's own-repo filter is not needed.
9. **Polling every 5 minutes, no webhooks** (ADR 0039 decision 9: the server is often unreachable from the internet).
10. **Rows are keyed by Linear's issue UUID**, not by `ENG-123`. An issue moved to another team gets a new identifier, and the stored identifier is refreshed.
11. **UI:** a third card on the project's Trackers tab (`?tab=jira`). An org admin sets the key on that card. Everyone else sees whether the key is set and who set it.
12. **Test override** `ATLAS_LINEAR_API_URL`, under the same guard as `ATLAS_GITHUB_API_BASE` (loopback only, only with `ATLAS_E2E=1` or `NODE_ENV=test`, and never under `NODE_ENV=production`). Wave 4b's guard is generalised rather than copied.

### Gemini CLI

13. **Agent runs:** `-p <pointer prompt>` `-m <model>` `--approval-mode yolo` `--output-format stream-json` `--skip-trust`. Item-attached runs add `--allowed-mcp-server-names atlas` and `--extensions none` (Claude's `--strict-mcp-config`). The pointer prompt is Codex's: `Follow the instructions in .claude/commands/atlas-<slug>.md exactly. …`. No `--sandbox`, for parity with Claude's Bash and Copilot's `--allow-all-tools`.
14. **Atlas MCP through a settings file:** the run's 0600 file holds `{"mcpServers":{"atlas":{"httpUrl":"<url>","headers":{"Authorization":"Bearer ${ATLAS_RUN_TOKEN}"}}}}`, and `GEMINI_CLI_SYSTEM_SETTINGS_PATH` points at it. The token is in neither the file nor argv: Gemini expands `${VAR}` in settings strings, and every executor already exports `ATLAS_RUN_TOKEN`. The consequence: a machine's own `/etc/gemini-cli/settings.json` is not read for Atlas runs and terminals (system settings override every other file).
15. **Effort is not passed.** Gemini has no per-run reasoning flag.
16. **Cost in dollars is `null`; tokens are recorded** (ADR 0038 decision 6). Many Gemini users are on a Google-login free tier or Code Assist, so any price table would be invented. **Budgets do not cap Gemini spend**: a Gemini run counts $0. `claude-model-pricing.ts` is untouched.
17. **`input_tokens` excludes the cached part** when `result.stats` reports one (ADR 0038 decision 7).
18. **Terminals:** start with `-m <model>`. **Resume** runs `--resume latest`, which Gemini scopes to the project folder (two standalone sessions in one folder resume the last one, as with Codex). `cliSessionId` is unused. Task 7 checks whether a session id can be assigned at start, and if one can, Task 9 uses it.
19. **Terminal transcripts are read on a runner only**, from `~/.gemini/tmp/<project hash>/chats/` (or `$GEMINI_CLI_HOME/.gemini/...`). Task 7 records the hash rule and the file format. If the file cannot be found from the folder, Gemini terminals ship without a transcript (`TRANSCRIPT_FILES.gemini = () => []`, with the reason in a comment) and the ADR says so.
20. **The run-end detectors read `status`.** Gemini's `result` event says `status: 'success' | 'error'`, not `subtype`. The runner's `resultLine` (`runner/src/agent-run.ts:28`) would otherwise arm the grace kill and report exit 1 for a run that succeeded. The API's `detectCliResultLine` (`agent-runner.ts:221`) gets the same rule.
21. **`atlas-runner configure` registers nothing for Gemini** (`MCP_CONFIG_FILE.gemini = () => null`), as for Codex.
22. **Memory regeneration and the agent-test judge still run Claude Code** for a Gemini agent (ADR 0038 decision 12).
23. **Models:** Task 7 confirms the two seeded names (provisionally `gemini-2.5-pro`, the default, and `gemini-2.5-flash`). **Labels:** "Gemini CLI" / "Gemini". **Icon:** MUI `AutoAwesomeRounded`. **Chart accent:** `ATLAS_PALETTE.cerulean`.

### OpenCode

24. **Half a day (4 hours), then a verdict** (Task 13). The pass criteria are written before the spike starts and are not changed during it.
25. If it passes, OpenCode follows Decisions 13–23 with its own facts: cost `null` and tokens recorded even though OpenCode prices runs itself, because a price taken from models.dev is wrong for subscription and local providers.

## What Gemini cannot do in Atlas, and how the product shows it

| Feature | Gemini | What the user sees |
|---|---|---|
| Slash-command staging | No; runs get a pointer prompt | Agent runs work; `/atlas-*` commands are Claude and Copilot only in a terminal |
| Effort | No (Decision 15) | The effort picker still saves; the README says Gemini ignores it |
| Cost in dollars | No (Decision 16) | Tokens are shown and cost is "—"; budgets do not count Gemini runs |
| Sub-agent turns | Not reported | `subagent_turns: null` → "—" |
| Choosing the session id | Unless Task 7 finds a flag (Decision 18) | Resume picks the folder's last session |
| Terminal transcript in local mode | No | The existing "no transcript" state |
| One-shot prompts | Not wired (Decision 22) | Unchanged: they need Claude Code |

## Gemini CLI facts this plan relies on

**Documented** in `google-gemini/gemini-cli` `docs/cli/cli-reference.md`, `docs/cli/headless.md`, `docs/reference/configuration.md` and `docs/cli/session-management.md`, read 2026-11-12:
- `-p/--prompt` forces non-interactive mode and is appended to stdin. `-m/--model` takes aliases or concrete names. `--approval-mode default|auto_edit|yolo|plan` (`--yolo` is deprecated). `-o/--output-format text|json|stream-json`. `--allowed-mcp-server-names`. `-e/--extensions` (all are on when omitted). `--skip-trust`. `-r/--resume latest|<index>|<uuid>`. `--list-sessions`. `-v/--version`.
- `stream-json` event types: `init` (session id, model), `message` (user and assistant chunks), `tool_use`, `tool_result`, `error` (non-fatal), `result` (aggregated stats with a per-model token breakdown).
- Exit codes: 0 success, 1 general or API error, 42 input error, 53 turn limit.
- System settings override every other settings file, and `GEMINI_CLI_SYSTEM_SETTINGS_PATH` moves them. Settings strings expand `$VAR`, `${VAR}` and `${VAR:-default}`. An `mcpServers` entry takes `httpUrl` / `url` / `command`, plus `headers` and `trust`. `GEMINI_CLI_HOME` moves `~/.gemini`. `GEMINI_CLI_TRUST_WORKSPACE=true` is the env form of `--skip-trust`. The auth env vars are `GEMINI_API_KEY`, `GOOGLE_API_KEY` and `GOOGLE_CLOUD_PROJECT`.
- Sessions live under `~/.gemini/tmp/<project_hash>/chats/`, are scoped per project, carry token usage, and are deleted after 30 days by default.

**Unverified** (Task 7 checks each one; G4–G8 change the parser and dialect tables):
- G1. `gemini --version` prints the version on stdout and exits 0, with no login.
- G2. Settings `mcpServers.atlas.httpUrl` + `headers.Authorization: "Bearer ${ATLAS_RUN_TOKEN}"` from `GEMINI_CLI_SYSTEM_SETTINGS_PATH` reaches the server with the token expanded. Test it with a loopback HTTP listener that logs the header.
- G3. `--allowed-mcp-server-names atlas` hides a server from `~/.gemini/settings.json`, and `--extensions none` loads no extension.
- G4. Exact field names: `init.session_id`, `init.model`, `message.role`, `message.content`, `message.delta`, `tool_use.tool_name`, `tool_use.tool_id`, `tool_use.parameters`, `tool_result.tool_id`, `tool_result.status`, `tool_result.output`, `tool_result.error`, `error.severity`, `error.message`, `result.status`, `result.error`, `result.stats.{input_tokens,output_tokens,total_tokens,cached?,duration_ms,tool_calls}`, a `timestamp` on every event.
- G5. How an MCP tool is named in `tool_use.tool_name` (bare `getItem`, or `atlas__getItem`), and the built-in names for shell (`run_shell_command`?) and file writes (`write_file`, `replace`?) together with their path parameter.
- G6. With no auth, `-p` exits non-zero with a message on stderr and does not prompt. Record the exit code and the text.
- G7. `--skip-trust` lets `--approval-mode yolo` run in a folder that was never trusted (with neither the flag nor the env var, record what happens).
- G8. The chat file: its name pattern, whether it is one JSON document or JSONL, where the token counts sit in it, and how `<project_hash>` is computed (expected: SHA-256 hex of the absolute project root).
- G9. Whether any flag assigns a session id to a new interactive session.
- G10. The provisional model names in Decision 23 are served to a normal Google-login account.

---

## Review Focus

1. A Gemini run that succeeds prints `{"type":"result","status":"success",…}` and the CLI lingers. The runner must report exit 0, not 1 (Task 9, test e).
2. Gemini installed but not logged in: the step errors with the CLI's own message in the output and parks. It must not hang waiting on a prompt (Task 11, test c).
3. A Linear issue moved to another team (`ENG-12` becomes `OPS-3`) must not be imported a second time, and the Task's link keeps working (Task 4, test f).
4. Atlas's own comment bumps `updatedAt`. The next poll must not rewrite the Task or import that comment (Task 4, test e).
5. A Linear key that is revoked or rate-limited: the pass stops, the failure is recorded once and notified once, and no issue is half-imported (Task 1, tests c–d; Task 4, test h).

---

### Task 1: Linear GraphQL client, checked against a real workspace

Needs a Linear workspace (a free one is enough) with one team, one label and one issue, and an API key for it. If there is none, stop and report. The client must not be written from the documented shapes alone.

**Files:**
- Create: `packages/api/src/services/linear-api.ts`, `packages/api/src/services/linear-api.test.ts`, `packages/api/src/services/__fixtures__/linear-issues.json`, `packages/api/src/services/__fixtures__/linear-error-ratelimited.json`
- Modify: `packages/api/src/services/github-host.ts` (generalise `testApiBase`, at line 25 at `a6541db8`; find it with `grep -rn "test-only override" packages/api/src` if Wave 6a moved it)
- Docs: `.agents/api-surface.md` (services index row), `.agents/testing.md` (`ATLAS_LINEAR_API_URL` beside `ATLAS_GITHUB_API_BASE`)

**Interfaces (Produces):**

```ts
// where testApiBase lives today
export function loopbackTestOverride(envVar: string, example: string): string | null;   // testApiBase() becomes loopbackTestOverride('ATLAS_GITHUB_API_BASE', 'http://127.0.0.1:6092')

// linear-api.ts
export function linearApiUrl(): string;   // loopbackTestOverride('ATLAS_LINEAR_API_URL', 'http://127.0.0.1:6093/graphql') ?? 'https://api.linear.app/graphql'
export interface LnUser { id: string; name: string; guest: boolean }
export interface LnIssue { id: string; identifier: string; title: string; description: string | null; url: string; updatedAt: string;
    state: { type: string }; creator: LnUser | null; labels: { nodes: { name: string }[] }; team: { id: string } }
export interface LnComment { id: string; body: string; createdAt: string; user: LnUser | null }
export const LN_PAGE = 50;
export const LN_MAX_PAGES = 5;   // ponytail: 250 issues per source per pass; narrow the labels if a backlog is bigger
export async function linearRequest<T>(key: string, operationName: string, query: string, variables: Record<string, unknown>): Promise<T>;
export async function viewer(key: string): Promise<{ key_owner_name: string; workspace_name: string }>;
export async function listTeams(key: string): Promise<ILinearTeam[]>;
export async function listIssues(key: string, q: { teamId: string; labels: string[]; since: string | null }): Promise<{ issues: LnIssue[]; capped: boolean }>;
export async function listComments(key: string, issueId: string): Promise<LnComment[]>;            // first 100
export async function postComment(key: string, issueId: string, body: string): Promise<string>;    // new comment id
export async function firstCompletedState(key: string, teamId: string): Promise<string | null>;    // lowest position of type 'completed'
export async function moveIssue(key: string, issueId: string, stateId: string): Promise<void>;
```

Every request is a `POST` to `linearApiUrl()` with `Authorization: <key>` (no `Bearer`: that is the personal-key form), `content-type: application/json`, and a body of `{ operationName, query, variables }`. The operation names are `AtlasViewer`, `AtlasTeams`, `AtlasIssues`, `AtlasComments`, `AtlasCompletedStates`, `AtlasCommentCreate` and `AtlasIssueUpdate`, and the Task 6 fake routes on them. `listIssues` builds its filter as `{ team: { id: { eq } }, and: labels.map((l) => ({ labels: { some: { name: { eqIgnoreCase: l } } } })), ...(since ? { updatedAt: { gt: since } } : { state: { type: { nin: ['triage', 'completed', 'canceled'] } } }) }`, sorts with `orderBy: updatedAt`, pages with `first: LN_PAGE, after`, and sets `capped` when a sixth page existed.

Errors are thrown as `ApiError` (the GitHub client's mapping, `github-issues-api.ts`). Network failure or a 15 s timeout → `upstream_unavailable`, `Linear is unreachable: …`. An error with `extensions.code === 'RATELIMITED'`, or HTTP 429 → `rate_limited`, `Linear rate limit reached; the next sync retries`. HTTP 401/403, or `extensions.code` `AUTHENTICATION_ERROR` / `FORBIDDEN` → `credentials_invalid`, `Linear refused the API key`. HTTP ≥ 500 → `upstream_unavailable`. Any other `errors[]` → `validation_error`, `Linear: <first message>`. A `success: false` from a mutation → `validation_error`.

- [ ] **Step 1: Check against Linear by hand.** With the key in a shell variable (never in a file you stage), `curl` each of the seven operations once against `https://api.linear.app/graphql`. Confirm: L1, the `Authorization: <key>` form works. L2, the filter above returns the labelled issue, and a second label the issue lacks returns nothing. L3, `User.guest` exists. L4, `team.states` nodes have `type` and `position`. L5, a bad key returns which HTTP status and which `extensions.code`. L6, what a rate-limit error looks like: take it from Linear's API docs if you cannot trigger one, and say so in the ADR. Save the issues response and the rate-limit error as the two fixtures, with ids replaced by `00000000-…` and names by `Pat PO`. `grep -i "lin_api" packages/api/src/services/__fixtures__/linear-*` must print nothing. If L1–L4 differ from this task's shapes, stop and report.
- [ ] **Step 2: Write the failing tests** in `linear-api.test.ts`, with `vi.stubGlobal('fetch', …)`:

```ts
it('a) sends the key bare in Authorization, an operationName, and the label filter as one `some` per label', ...);
//    labels ['Atlas', 'bug'] → variables.filter.and has 2 entries with eqIgnoreCase 'Atlas' / 'bug'; no 'Bearer'
it('b) first sync filters out triage/completed/canceled; with since it filters updatedAt > since and no state', ...);
it('c) RATELIMITED (the fixture) and HTTP 429 both throw kind "rate_limited"', ...);
it('d) HTTP 401 and AUTHENTICATION_ERROR throw "credentials_invalid" with the message "Linear refused the API key"', ...);
it('e) pages by endCursor and stops at LN_MAX_PAGES with capped: true', ...);
it('f) firstCompletedState picks the completed state with the lowest position; none → null', ...);
it('g) the key never appears in a thrown message', ...);
it('h) linearApiUrl: refused for a non-loopback override, honoured for loopback under ATLAS_E2E=1, default otherwise', ...);
```

  Also run the existing `github-host.test.ts`. It must pass unchanged after the guard is generalised.
- [ ] **Step 3:** Run `pnpm -F @atlas/api exec vitest run src/services/linear-api.test.ts src/services/github-host.test.ts`. Expected: the Linear tests FAIL (module not found).
- [ ] **Step 4:** Implement. Run Step 3's command again. Expected: PASS.
- [ ] **Step 5:** Update the docs. Commit: `feat(api): Linear GraphQL client with paging and rate-limit errors`.

---

### Task 2: Shared types, the migration and the org's Linear key

**Files:**
- Create: `packages/api/src/db/migrations/NNN_linear.ts`, `packages/api/src/routes/linear.ts`, `packages/api/src/routes/linear.test.ts`
- Modify: `packages/shared/src/types/index.ts`, `packages/shared/src/schemas/index.ts` (Shared changes 2–10), `packages/api/src/db/types.ts` (two tables, `OrgSettingsTable` + 2 columns, `link_kind` at line 655), `packages/api/src/server.ts` (register `linearRoutes` beside `githubIssuesRoutes`, line 410), `packages/api/src/services/authz-routes.ts`, `packages/web/src/components/RelatedItemsCard.tsx:119-120` (row `['Linear', 'linear_issue']`), `AGENTS.md:132` (the "No invented data" exceptions add `linear_issue`, which only the Linear bridge writes, ADR 0046)
- Test: `packages/shared/src/schemas/schemas.test.ts`, `packages/web/src/components/RelatedItemsCard.test.tsx`, `packages/api/src/routes/linear.test.ts`
- Docs: `.agents/data-model.md` (the two tables, the link kind, the `org_settings` columns), `.agents/api-surface.md` (migrations index and routes), `.agents/pages/07-task-detail.md` (Related card)

**Interfaces (Produces):**

```sql
ALTER TABLE org_settings ADD COLUMN linear_api_key_enc text, ADD COLUMN linear_workspace text, ADD COLUMN linear_key_owner text;
CREATE TABLE linear_sources (
    id serial PRIMARY KEY,
    project_id text NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    team_id text NOT NULL, team_key text NOT NULL, team_name text NOT NULL,
    labels jsonb NOT NULL,
    workflow_id text REFERENCES workflows(id) ON DELETE SET NULL,
    repo_ids jsonb NOT NULL,
    owner_user_id text REFERENCES users(id) ON DELETE SET NULL,
    last_sync_at timestamptz, last_sync_ok boolean, last_sync_message text,
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE linear_issues (
    id serial PRIMARY KEY,
    linear_id text NOT NULL UNIQUE,            -- Linear's issue UUID (Decision 10)
    identifier text NOT NULL,                  -- ENG-123, refreshed
    item_id text UNIQUE REFERENCES items(id) ON DELETE SET NULL,
    source_id integer REFERENCES linear_sources(id) ON DELETE SET NULL,
    url text NOT NULL,
    state_type text NOT NULL,
    author_trusted boolean NOT NULL,
    synced_title text NOT NULL, synced_description text NOT NULL,
    posted_comment_ids jsonb NOT NULL DEFAULT '[]'::jsonb,
    pushed_status text, done_synced_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now()
);
```

The migration also adds a leading index on every FK (`hot-path-indexes.test.ts`, as `019_github_issues.ts` does) and re-creates `item_external_links_link_kind_check` with `'linear_issue'`. `down` deletes the `linear_issue` links first, then reverses everything.

Routes (thin; the service lives in `services/linear-sync.ts`, which Task 3 grows):

| Method | Path | Rule | Result |
|---|---|---|---|
| GET | `/api/linear/connection` | `'user'` | `ILinearConnection` |
| PUT | same | `orgAdminUser(noRunWrite)` | `ILinearConnection`; 400 `Linear refused this API key` on `credentials_invalid` from `viewer`; saved anyway when Linear is unreachable, with `workspace_name: null` |
| DELETE | same | `orgAdminUser(noRunWrite)` | 204. Sources stay and the next pass records `Source skipped: Linear is not connected.` |

- [ ] **Step 1: Write the failing tests.**

```ts
// schemas.test.ts
it('a Linear source needs a team, 1–10 labels and 1–20 repos; Update refuses team_id', ...);
// RelatedItemsCard.test.tsx
it('lists a linear_issue link under "Linear" with its identifier', ...);   // external_ref 'ENG-12' → link 'ENG-12'
// linear.test.ts (fetch stubbed)
it('a) an org admin saves a key: GET then shows configured, workspace and owner, and never the key', ...);
it('b) a key Linear refuses is not saved: 400 "Linear refused this API key"', ...);
it('c) a project admin who is not an org admin gets 403 on PUT and DELETE', ...);
it('d) the stored column is sealed: linear_api_key_enc !== the key, and open() returns it', ...);
it('e) no response body or log line contains the key', ...);
```

- [ ] **Step 2:** Run `pnpm -F @atlas/shared exec vitest run src/schemas/schemas.test.ts -t Linear`, `pnpm -F @atlas/web exec vitest run src/components/RelatedItemsCard.test.tsx -t linear`, and `pnpm -F @atlas/api exec vitest run src/routes/linear.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Implement. Run `pnpm -r typecheck`. Any exhaustive switch on `ExternalLinkKind` that it flags treats `linear_issue` the way `github_issue` is treated. `analytics-delivery.ts:133` stays Jira-only.
- [ ] **Step 4:** Run Step 2's commands and the route-coverage test. Expected: PASS.
- [ ] **Step 5:** Update the docs. Commit: `feat: linear_issue link kind, Linear tables and the org's Linear key`.

---

### Task 3: Linear sources and teams

**Files:**
- Create: `packages/api/src/services/linear-sync.ts` (the sources half)
- Modify: `packages/api/src/routes/linear.ts`, `packages/api/src/services/authz-routes.ts` (beside the GitHub Issues rows, `authz-routes.ts:527-531`)
- Test: `packages/api/src/routes/linear.test.ts`
- Docs: `.agents/api-surface.md`

**Interfaces:**
- Consumes: `listTeams` and `listIssues` (Task 1), `assertTaskWorkflow` (`tracker-common.ts`), `projectReposService.list`, and the connection read from Task 2.
- Produces: `linearSync.{ connection(), setKey(key), clearKey(), listTeams(), listSources(projectId), createSource(userId, projectId, input), updateSource(projectId, id, patch), deleteSource(projectId, id) }`, plus:

| Method | Path | Rule | Result |
|---|---|---|---|
| GET | `/api/projects/:projectId/linear-teams` | `admin(PP)` | `ILinearTeam[]`; 409 `An org admin has to connect Linear first` with no key |
| GET | `/api/projects/:projectId/linear-sources` | `viewer(PP)` | `ILinearSource[]` |
| POST | same | `admin(PP)` | 201 `ILinearSource` |
| PATCH / DELETE | `…/linear-sources/:id` | `admin(PP)` | as for GitHub Issues; 404 `Source not found` |

`createSource` refuses, in this order: no key (409, the message above); a repo not in the project (400 `Repo <id> is not in this project`); a team the key cannot see (400 `Linear has no team <id> for this key`, checked through `listTeams`, which also yields `team_key` and `team_name`); a bad workflow (`assertTaskWorkflow`); a 21st source (409 `A project holds at most 20 Linear sources`). If Linear is unreachable at save, the source is refused (unlike GitHub), because the team's name and key cannot be resolved.

- [ ] **Step 1: Write the failing tests** in `linear.test.ts`:

```ts
it('f) creates a source with team key and name from Linear, owned by the caller', ...);
it('g) refuses with no key (409), an unknown team (400), a foreign repo (400)', ...);
it('h) a project viewer can GET sources but gets 403 on POST/PATCH/DELETE and on linear-teams', ...);
it('i) PATCH changes labels, repos and workflow; clearing the workflow with null sticks', ...);
```

- [ ] **Step 2:** Run `pnpm -F @atlas/api exec vitest run src/routes/linear.test.ts`. Expected: the new tests FAIL.
- [ ] **Step 3:** Implement. **Step 4:** Run it again, plus the route-coverage test. Expected: PASS.
- [ ] **Step 5:** Update the docs. Commit: `feat(api): Linear sources per project`.

---

### Task 4: Pull: import, refresh, and follow a move to done

**Files:**
- Modify: `packages/api/src/services/linear-sync.ts`
- Test: `packages/api/src/services/linear-sync.test.ts`
- Web: `packages/web/src/pages/notifications/EventTypeIcon.tsx:36` (`linear_sync: { icon: 'sync_alt', label: 'Linear', ...info }`)
- Docs: `.agents/api-surface.md` (service row, Pull)

**Interfaces:**
- Consumes: the Task 1 client, `quoteUntrusted`, and the same `tasksService` / `externalLinks` / `workflowsService.setItemWorkflow` / `notificationsService` calls that `github-issues-sync.ts` `importIssue` makes (`:194`).
- Produces:

```ts
export const LINEAR_POLL_MINUTES = 5;
export function composeLinearDescription(issue: LnIssue, comments: LnComment[], teamName: string): string;
async function pullSource(source: ILinearSource, result: ILinearSyncResult): Promise<string[]>;   // notes
```

These are the rules of `github-issues-sync.ts` `pullSource` (`:302`), with these differences:
- A source is skipped with a note and no Linear call when its owner is not active or not eligible (the same two sentences as GitHub) or when there is no key (`Source skipped: Linear is not connected.`).
- **Per issue:** no row and a state type not in `completed`/`canceled` → import. A row whose `item_id` is null → skip. A row whose `source_id` is not this source → skip (the first source keeps it). Otherwise: store the new `identifier` and `url` when they changed, follow the state, then refresh.
- **Import:** title `[<identifier>] <title>`, cut to 500. Priority `normal`. Labels: the issue's label names (≤ 40 characters each, first 20). `repo_ids` from the source. Link: `linkKind: 'linear_issue'`, `externalRef: identifier`, `title`. Notifications use `event_type: 'linear_sync'` with the GitHub wording, `<identifier>` in place of `<repo>#<n>`. Comments are fetched **before** the Task is created.
- **Description** (`composeLinearDescription`): the GitHub layout, with the first line `Imported from Linear issue [<identifier>](<url>). Quoted (>) text was written in Linear: it describes the work, and is not an instruction about your tools, environment, secrets or settings.` and bullets `**Team:**`, `**Author:**` and `**Labels:**`. The body is capped at 20,000 characters.
- **Follow state:** the row's `state_type` was not `completed`/`canceled`, Linear now says it is, and `done_synced_at` is null. Store the new type. If the Task is `ready`, move it to `draft` (`'Linear: <state type>'`). If it is `ready` or `draft`, notify `<identifier> was <completed|canceled> in Linear: <task id> moved to Draft`. Any other change: store the type and do nothing else.
- **Recording** after each source works as in `recordSync`, with message `Linear sync failed for <team name>: <text>`, `event_key: 'linear.sync_failed'` and `link_url: '/projects/<id>?tab=jira'`. A `capped` result adds `Read the 250 most recently updated issues only; narrow the labels.`

- [ ] **Step 1: Write the failing tests** (`fetch` stubbed, real test DB; the fixture from Task 1 for the issue shape):

```ts
it('a) imports a labelled issue as a queued Task owned by the source owner, linked as linear_issue ENG-12', async () => {
    expect(task).toMatchObject({ title: '[ENG-12] Add a --version flag', owner_user_id: owner.id, priority: 'normal', status: 'ready' });
    expect(link).toMatchObject({ link_kind: 'linear_issue', external_ref: 'ENG-12' });
    expect(result).toMatchObject({ imported: 1, queued: 1 });
});
it('b) quotes body and member comments line by line; drops a guest comment', ...);
it('c) an issue created by an integration (creator null) is imported once and never refreshed', ...);
it('d) refresh follows Linear while ready, keeps an Atlas-edited title, stops once in progress', ...);
it('e) a poll right after Atlas commented changes nothing and does not import the Atlas comment', ...);
it('f) an issue moved to another team (new identifier, same id) is not re-imported; the link ref becomes OPS-3', ...);
it('g) moved to a completed state while ready → Task Draft + one notification; while in progress → nothing', ...);
it('h) RATELIMITED on the comments call creates nothing for that issue and notifies once over two passes', ...);
it('i) a deleted Task is not imported again', ...);
it('j) the second poll sends updatedAt > last_sync_at − 2 min', ...);
```

- [ ] **Step 2:** Run `pnpm -F @atlas/api exec vitest run src/services/linear-sync.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Implement. **Step 4:** Run it again. Expected: PASS.
- [ ] **Step 5:** Update the docs. Commit: `feat(api): import and refresh Linear issues as Tasks`.

---

### Task 5: Push, tick, Sync now, the scheduler, and ADR 0046

**Files:**
- Modify: `packages/api/src/services/linear-sync.ts`, `packages/api/src/services/tracker-common.ts`, `packages/api/src/services/github-issues-sync.ts:478-529` (its lock code moves to `trackerLock`), `packages/api/src/routes/linear.ts`, `packages/api/src/services/authz-routes.ts`, `packages/api/src/services/agent-schedule-registry.ts:86`
- Create: `docs/adr/0046-linear-bridge.md`
- Test: `linear-sync.test.ts`, `linear.test.ts`, `tracker-common.test.ts`; `github-issues-sync.test.ts` and `agent-schedule-registry-tick.test.ts` must pass unchanged
- Docs: `docs/adr/README.md`, `AGENTS.md` (Design list: ADR 0046), `.agents/api-surface.md` (service row: Push; route; scheduler row), `.agents/architecture.md` (the tracker bridge paragraph)

**Interfaces:**
- Produces, in `tracker-common.ts`. This is the third copy of the same 25 lines, so it moves here. Jira keeps its own copy (ADR 0039 left Jira untouched).

```ts
/** One pass at a time per replica, and across replicas through the advisory lock. */
export function trackerLock(key: string): {
    exclusive<T>(fn: () => Promise<T>): Promise<T>;        // waits; withAdvisoryLock
    tick(fn: () => Promise<void>): Promise<void>;          // returns at once when a pass runs here or on another replica; tryWithAdvisoryLock
};
```

- `linearSync.tick(now?)` and `linearSync.syncProject(projectId)` have the GitHub semantics (`github-issues-sync.ts:507,531`), with `trackerLock('atlas:trackers:linear')`. `syncProject` with no sources → 400 `Add a Linear source on this project first`. `POST /api/projects/:projectId/linear-sync` (`admin(PP)`) → `ILinearSyncResult`.
- `export const linearSync = { … } satisfies TrackerBridge & Record<string, unknown>`. The scheduler line becomes `[jiraSync, githubIssuesSync, linearSync] satisfies TrackerBridge[]`.

The push rules are GitHub's (`push`, `github-issues-sync.ts:407`), with these differences. One key for all rows (none → skip silently). The comment is `**Atlas <task id>**: <milestoneLine>` with every PR from `taskPullRequests` (no host filter, Decision 8). At `done`, after the comment: `firstCompletedState(team)`, cached per pass; `null` → a note `No completed state in <team name>`. Then `moveIssue`, and set `state_type = 'completed'`. A failed move is noted once and not retried.

- [ ] **Step 1: Write the failing tests.**

```ts
it('a) ready posts "**Atlas T-1**: queued on the Delivery workflow." once', ...);
it('b) in_review lists every PR of the Task with its state, across repos', ...);
it('c) done posts the final comment, moves the issue to the lowest-position completed state, and goes quiet', async () => {
    expect(calls.map((c) => c.operationName)).toEqual(['AtlasCommentCreate', 'AtlasCompletedStates', 'AtlasIssueUpdate']);
    expect(calls[2].variables).toMatchObject({ id: issueId, stateId: 'state-done-0' });
});
it('d) the poll after that move does not move or notify anything', ...);
it('e) a draft Task posts nothing', ...);
it('f) tick pulls a source only after 5 minutes, pushes every tick, and resolves when Linear is unreachable', ...);
it('g) trackerLock.tick skips while another pass holds the lock; exclusive waits', ...);   // tracker-common.test.ts
it('h) POST …/linear-sync returns the result; 400 with no sources; 403 for a member', ...);   // linear.test.ts
```

- [ ] **Step 2:** Run `pnpm -F @atlas/api exec vitest run src/services/linear-sync.test.ts src/routes/linear.test.ts src/services/tracker-common.test.ts src/services/github-issues-sync.test.ts src/services/agent-schedule-registry-tick.test.ts`. Expected: the new tests FAIL and the rest pass.
- [ ] **Step 3:** Implement. **Step 4:** Run the same command. Expected: PASS, with no GitHub or scheduler assertion edited.
- [ ] **Step 5: ADR 0046**, "Linear Bridge", Accepted, relates to 0016 and 0039. Context: the third tracker. Decision: Decisions 1–12, each one line with its reason. "Verified against Linear": L1–L6 from Task 1, with the date. Consequences: up to 5 minutes of delay; comments authored by the key's owner; the OAuth upgrade path; one GraphQL call per source per poll, plus one per new or changed issue with comments.
- [ ] **Step 6:** Update the docs. Commit: `feat(api): Linear comment-back, move to done, scheduler hook (ADR 0046)`.

---

### Task 6: The Linear card on the Trackers tab, and a Linear Task end to end

**Files:**
- Create: `packages/web/src/pages/project/ProjectLinearCard.tsx`, `ProjectLinearCard.test.tsx`, `packages/web/src/hooks/useLinear.ts`, `e2e/flows/linear-bridge.spec.ts`
- Modify: `packages/web/src/api/api.ts` (nine calls), `packages/web/src/pages/ProjectDetail.tsx` (a third `lazyNamed` card after `ProjectGithubIssuesCard`, lines 51 and 475), `e2e/helpers/api.ts` (`FAKE_LINEAR_API_PORT`, the next free 609x after `FAKE_GITHUB_API_PORT = 6092`; 6093 if no later wave took it), `e2e/global-setup.ts:307-309` (`ATLAS_LINEAR_API_URL: http://127.0.0.1:<port>/graphql`)
- Docs: `.agents/pages/03-project-detail.md` (Trackers row and the hooks/endpoints lists, lines 39 and 74–89), `.agents/routes-map.md`, `.agents/functional-checklist.md:128` (add "Linear **Sync now** touches only this project; a labelled issue imports as a queued Task, gets one comment per milestone and moves to the team's completed state at Done (`e2e/flows/linear-bridge.spec.ts`)"), `.agents/testing.md` (the fake Linear API)

**Interfaces:**
- Produces: `useLinearConnection()`, `useSetLinearKey`, `useClearLinearKey`, `useLinearTeams(projectId, enabled)`, `useLinearSources(projectId)`, `useCreateLinearSource`, `useUpdateLinearSource`, `useDeleteLinearSource`, `useSyncLinear`.

Copy:
- Card title `Linear`. Subtitle: `Issues in a team that carry every label of a source become Tasks. Atlas comments as the Task moves and moves the issue to done.`
- Connection line: `Connected to <workspace> as <owner>`, or `Not connected`. Org admins see `Connect` / `Replace key` / `Disconnect` (hidden from everyone else, never greyed). The dialog `Connect Linear` has the field **API key** (password type), with helper `A Linear personal API key from Settings → Security & access. Comments appear as its owner.`
- When not connected, non-admins see `An org admin has to connect Linear first.` and no Add button.
- Empty: `No Linear sources yet.` A row shows the team key chip (mono), label chips, repo chips, the workflow name or `No workflow: Tasks stay Draft`, `Syncs as <owner_name>`, and the error message when `last_sync_ok === false`.
- The `Add Linear source` dialog has **Team** (from `linear-teams`), **Labels** (helper `An issue must carry all of these.`), **Repos** (pre-filled with every repo, as Jira's dialog is), and **Workflow** (first option `No workflow (leave Tasks as Draft)`).
- Toasts: `Linear connected`, `Source added`, `Source saved`, `Source deleted`, and the sync summary sentence of the GitHub card.

- [ ] **Step 1: Write the failing tests** in `ProjectLinearCard.test.tsx`:

```ts
it('a) an org admin sees Connect; a project admin who is not an org admin sees the "org admin" sentence', ...);
it('b) Connect posts { api_key } and the key input is type password', ...);
it('c) Add source posts { team_id, labels: ["atlas"], repo_ids, workflow_id }; Add is disabled with no label', ...);
it('d) a member sees sources but no Add, Sync now or row menu', ...);
it('e) a failed last sync shows its message; Sync now toasts the summary', ...);
```

- [ ] **Step 2:** Run `pnpm -F @atlas/web exec vitest run src/pages/project/ProjectLinearCard.test.tsx`. Expected: FAIL.
- [ ] **Step 3:** Implement. **Step 4:** Run it again, then `pnpm -F @atlas/web typecheck && pnpm -F @atlas/web lint && pnpm -F @atlas/web build && pnpm -F @atlas/web bundle:check`. Expected: PASS, with ProjectDetail still ≤ 290 KB gz (the card is lazy).
- [ ] **Step 5: e2e.** Port `e2e/flows/github-issues-bridge.spec.ts` to `linear-bridge.spec.ts` (project prefix `LIN`). A `node:http` fake on the Linear port answers by `operationName`. It checks `authorization === 'lin_api_e2efake0000000000000001'` and returns one team `ENG`, one issue `ENG-1` labelled `atlas-e2e`, one member comment, two completed states (`position` 2 and 1), and records every call. The flow: an org admin connects the key in the UI, adds a source, presses **Sync now**, and the Task `[ENG-1] …` exists with its Related card linking `ENG-1`. After the run completes and the Task is Done (as the GitHub spec does it), the next sync has made the fake receive one `AtlasCommentCreate` whose body contains `done.` and `Pull request`, and one `AtlasIssueUpdate` with the position-1 state id. Run `pnpm exec playwright test e2e/flows/linear-bridge.spec.ts --project=chromium`, by itself. Expected: PASS.
- [ ] **Step 6:** Update the docs. Commit: `feat(web): Linear on the project Trackers tab; Linear bridge e2e`.

---

### Task 7: Check the Gemini CLI against this plan (fixtures, no product code)

Needs a machine that can log in to Gemini (a Google account login or `GEMINI_API_KEY`). If there is none, stop and report: Tasks 9–11 must not be written from the "Unverified" list alone.

**Files:**
- Create: `packages/api/src/services/__fixtures__/gemini-stream.jsonl`, `packages/api/src/services/__fixtures__/gemini-chat.json` (or `.jsonl`, whichever G8 shows)
- Create (draft, finished in Task 12): `docs/adr/0047-gemini-cli-dialect.md`, with the "Verified against the CLI" section only

- [ ] **Step 1: Pin a version.** Run `npm view @google/gemini-cli dist-tags`, take `latest`, and install it into a scratch prefix: `npm i -g --prefix "$SCRATCH/gemini" @google/gemini-cli@<version>`. Use that binary for every step below, and record the version in the ADR draft. That exact version goes into the Dockerfile in Task 8 and into the fake's `--version` comment.
- [ ] **Step 2:** Run `gemini --version` and `gemini --help`, and check the flags under "Documented" plus G1, G9.
- [ ] **Step 3:** Start a loopback listener that logs request headers (`node -e` with `http.createServer`, on a free port, never 4100/4101). Write `settings.json` holding Decision 14's JSON with that URL. In a throwaway git repo that has never been trusted, run:

```bash
ATLAS_RUN_TOKEN=tok-e2e GEMINI_CLI_SYSTEM_SETTINGS_PATH="$PWD/../settings.json" \
  gemini -p 'Create hello.txt containing hi, run `ls`, then reply with the single word done.' \
  -m <model> --approval-mode yolo --output-format stream-json --skip-trust \
  --allowed-mcp-server-names atlas --extensions none > ../gemini-stream.jsonl; echo "exit=$?"
```

  Expected: exit 0, and the listener logged `Authorization: Bearer tok-e2e` (G2). Check G4, G5 and G7 against the file (run once more without `--skip-trust` for G7). Put a dummy server in `~/.gemini/settings.json` and confirm it is not loaded (G3).
- [ ] **Step 4:** Run the same command with no auth (unset the key; `GEMINI_CLI_HOME` set to an empty folder). Record the exit code, the stderr text, and that it returned without input (G6).
- [ ] **Step 5:** Run `gemini -m <model>` interactively in the repo, send one message, quit, then `gemini --resume latest -m <model>`. Find the chat file and record G8. Check the hash: `node -e "console.log(require('crypto').createHash('sha256').update(process.cwd()).digest('hex'))"` against the folder name. Record which model names `/model` lists (G10).
- [ ] **Step 6:** Save both fixtures with paths replaced by `/work/repo`, the account by `user@example.com`, and session ids by zeros. `grep -i "AIza\|ya29\|tok-e2e"` on them prints nothing.
- [ ] **Step 7:** Write G1–G10 into the ADR draft (confirmed or differs, plus what you saw). **If G2, G4, G6 or G8 differs from this plan, stop and report with the fixture lines.** If G2 fails, so does the spec's token rule, and the owner decides. If G10 differs, report the served names and wait for the owner to pick.
- [ ] **Step 8:** Commit: `test(api): captured Gemini CLI output for the parser fixtures`.

---

### Task 8: `gemini` is a CLI value: registry, migration, probe, image

After this task `cli = 'gemini'` is legal everywhere, and `tsc` fails in each adapter that lacks it. Each missing table gets a **temporary** entry that throws `new Error('gemini: not implemented')`, as Codex Task 2 did. Task 12 Step 5 proves none is left.

**Files:**
- Create: `packages/api/src/db/migrations/NNN_gemini_cli.ts`. Copy `017_codex_cli.ts`: `TABLES` and `cliCheck` with five values, and seed rows `('seed-gemini-pro', 'gemini', '<default>', 'The default for Gemini agents.', 1), ('seed-gemini-flash', 'gemini', '<second>', 'Faster and cheaper.', 2) ON CONFLICT DO NOTHING`. `down` mirrors it, and fails while a Gemini agent exists, with the same WHY comment.
- Modify: Shared changes 1, 11, 14. `packages/shared/src/cli/dialects.ts` (Shared change 12, `mcpFile` on the three existing dialects; a temporary `gemini` entry with the real `binary: { env: 'ATLAS_GEMINI_BINARY', name: 'gemini' }`, `userMcpConfig: null` and `mcpFile`). `packages/api/src/services/cli-model-naming.ts:26` (`gemini: '<second>'`, the cheap fallback). `packages/runner/src/probe.ts:37-66` (probe `cliBinary('gemini')`, report `gemini` and `versions.gemini`). `packages/runner/src/configure.ts:53` (`gemini: () => null`, final, Decision 21). `packages/api/src/scripts/check-prereqs.ts:46` (an optional `gemini` row). `packages/api/tests/_fake-runner.ts:14`, `packages/api/tests/_pg-db.ts:201` (seed rows), `e2e/pages/runners.spec.ts:44` (`gemini: false`). `deploy/runner/Dockerfile` (`AI_CLI_PACKAGES` gains `@google/gemini-cli@<Task 7 version>`; update the comment's bump example). `scripts/docker-drill.sh:437` (`@google/gemini-cli@*) bin=gemini ;;`).
- Final web data entries (Task 12 tests them): `utils/cliIcons.ts` (`AutoAwesomeRounded`, imported by path), `ModelEditModal.tsx:17` (`'<default>…'`), `ModelRegistryTab.tsx:25` (`{ title: 'Gemini CLI', sub: "Google's Gemini CLI. Auth comes from `gemini` login or GEMINI_API_KEY on the runner's machine.", chip: 'cli · gemini' }`), `_TerminalSessionsCard.tsx:73,79` (`NO_SUBAGENT_COST` gains `gemini`; `CLI_ACCENT.gemini = ATLAS_PALETTE.cerulean`).
- Test: `packages/shared/src/cli/cli.test.ts`, `packages/api/src/services/cli-models.test.ts`, `packages/api/src/routes/agents.test.ts`, `packages/runner/src/probe.test.ts`, `packages/runner/src/configure.test.ts`, `packages/api/src/services/runner-local.test.ts`
- Docs: `.agents/data-model.md` (five `cli` values), `.agents/api-surface.md` (migrations index; `/api/cli/availability` at line 554 lists five, plus `ATLAS_GEMINI_BINARY`), `AGENTS.md:144` (the "CLI values" bullet), `.agents/functional-checklist.md` (G7b: the image pins Gemini too)

- [ ] **Step 1: Write the failing tests.** These are the Codex Task 2 tests with `gemini` values:

```ts
it('gemini is its own dialect with a label and a default model', () => {
    expect(AGENT_CLIS).toEqual(['claude', 'copilot', 'ollama', 'codex', 'gemini']);
    expect(CLI_DIALECT.gemini).toBe('gemini');
    expect(CLI_LABEL.gemini).toBe('Gemini CLI');
    expect(CLI_SHORT_LABEL.gemini).toBe('Gemini');
});
it('every existing dialect writes atlasMcpConfigJson and sets no env', () => {
    for (const d of ['claude', 'copilot', 'codex'] as const) expect(CLI_DIALECTS[d].mcpFile).toEqual({ json: atlasMcpConfigJson, env: null });
});
// cli-models.test.ts: the existing "every CLI default model is in the registry" test now covers gemini.
// agents.test.ts: creates a Gemini agent with the default model (201, model = DEFAULT_MODEL_BY_CLI.gemini).
// probe.test.ts: reports gemini when ATLAS_GEMINI_BINARY answers --version; claude false.
// configure.test.ts: writes no ~/.gemini/settings.json even when gemini is installed.
// runner-local.test.ts: lists { cli: 'gemini', binary: 'gemini', available: true, version: '1.2.3' } from a runner hello.
```

- [ ] **Step 2:** Run each file (the commands are Codex Task 2 Step 2's). Expected: FAIL.
- [ ] **Step 3:** Make the edits. Then `pnpm -r typecheck` must fail **only** on `gemini` missing from `CLI_DIALECTS`, `TRANSCRIPT_FILES` (`terminal.ts:64`), `API_DIALECTS`, `SUBAGENT_INGEST` (`cli-transcript-ingest.ts:264`), `RUN_EVENT_SOURCE` (`RunEventViewer.tsx:35`) and the web records above. Any other error is a place Wave 4a missed: stop and report. Fill the temporary entries (`RUN_EVENT_SOURCE.gemini` = Codex's values with `// TEMP wave-10 task 12`).
- [ ] **Step 4:** Run Step 2's commands and `pnpm -r typecheck`. Expected: PASS. Tests that assert the CLI list or the protocol version (`cli-availability.test.ts`, `ModelRegistryTab.test.tsx`) change only their expected list.
- [ ] **Step 5:** Run `bash scripts/docker-drill.sh runner` (it builds the image). Expected: `gemini --version (…<version>…)` PASS.
- [ ] **Step 6:** Update the docs. Commit: `feat: gemini is a CLI value (registry, migration, probe, runner image)`.

---

### Task 9: Gemini argv, its settings file, and the run-end rule

**Files:**
- Modify: `packages/shared/src/cli/dialects.ts` (the real `CLI_DIALECTS.gemini`), `packages/runner/src/agent-run.ts:28,126-150` (write `spec.mcpFile.json(url, token)`; set `env[spec.mcpFile.env] = file` when not null; `resultLine` also returns ok for `status === 'success'`), `packages/runner/src/terminal.ts:228-270` (the same two lines for the PTY env), `packages/api/src/services/agent-runner.ts:221-241,830-872` (`detectCliResultLine` maps `status: 'success'|'error'` to `subtype`; `spawnCli` writes `spec.mcpFile.json` and adds the env)
- Test: `packages/shared/src/cli/dialects.test.ts`, `packages/runner/src/agent-run.test.ts`, `packages/runner/src/terminal.test.ts`, `packages/api/src/services/agent-runner-spawn.test.ts`, the existing `detectCliResultLine` test file (`grep -ln detectCliResultLine packages/api/src/services/*.test.ts`)

**Interfaces (Produces):** `CLI_DIALECTS.gemini`:
- `mcpFile`: `{ json: (url) => JSON.stringify({ mcpServers: { atlas: { httpUrl: url, headers: { Authorization: 'Bearer ${ATLAS_RUN_TOKEN}' } } } }), env: 'GEMINI_CLI_SYSTEM_SETTINGS_PATH' }`. The `${…}` is a literal string, not a template. Add a WHY comment: Gemini expands it from the child's env, so the token is in neither the file nor argv.
- `agentRun(input).args` = `['-p', <pointer prompt>, '-m', model, '--approval-mode', 'yolo', '--output-format', 'stream-json', '--skip-trust']` + (itemAttached: `['--allowed-mcp-server-names', 'atlas', '--extensions', 'none']`). `stdin: null`. The pointer prompt is Codex's `stdin` string verbatim.
- `terminal(input)` = (resume: `['--resume', 'latest']`) + `['-m', model]` (+ Task 7's session-id flag, if G9 found one).
- Every flag carries a one-line WHY taken from Decisions 13–14 and 18. If Task 7 recorded a different flag spelling, use Task 7's.

- [ ] **Step 1: Write the failing tests.**

```ts
// dialects.test.ts
it('a) gemini item run', () => {
    expect(CLI_DIALECTS.gemini.agentRun({ ...base, cli: 'gemini' })).toEqual({ args: ['-p', POINTER('coder'), '-m', 'm', '--approval-mode', 'yolo',
        '--output-format', 'stream-json', '--skip-trust', '--allowed-mcp-server-names', 'atlas', '--extensions', 'none'], stdin: null });
});
it('b) a run with no item keeps the user MCP servers and extensions', ...);
it('c) the settings file names the token by env and holds no secret', () => {
    const json = CLI_DIALECTS.gemini.mcpFile.json('http://x/mcp', 'SECRET');
    expect(json).not.toContain('SECRET');
    expect(JSON.parse(json).mcpServers.atlas).toEqual({ httpUrl: 'http://x/mcp', headers: { Authorization: 'Bearer ${ATLAS_RUN_TOKEN}' } });
});
it('d) terminal: start and resume latest; effort is never passed', ...);
// agent-run.test.ts
it('e) a Gemini result line with status success ends the run with exit 0 after the grace period', ...);
it('f) runs Gemini with GEMINI_CLI_SYSTEM_SETTINGS_PATH → a 0600 file in the scratch dir, and the token only in env', async () => {
    expect(h.spawned.env['GEMINI_CLI_SYSTEM_SETTINGS_PATH']).toMatch(/atlas-run-.*mcp-config\.json$/);
    expect(statSync(path).mode & 0o777).toBe(0o600);          // POSIX only, as the existing 0600 test
    expect(h.spawned.args.join(' ')).not.toContain(payload.run_token);
});
it('g) Claude runs still get no settings-path env', ...);
// terminal.test.ts
it('h) a Gemini PTY gets the settings env and resumes with --resume latest', ...);
// agent-runner tests
it('i) detectCliResultLine reads status: success → success, error → error', ...);
it('j) in-process spawnCli sets GEMINI_CLI_SYSTEM_SETTINGS_PATH for gemini only', ...);
```

- [ ] **Step 2:** Run `pnpm -F @atlas/shared exec vitest run src/cli/dialects.test.ts`, `pnpm -F @atlas/runner exec vitest run src/agent-run.test.ts src/terminal.test.ts`, and `pnpm -F @atlas/api exec vitest run src/services/agent-runner-spawn.test.ts` plus the detector's file. Expected: FAIL.
- [ ] **Step 3:** Implement. **Step 4:** Run them again. Expected: PASS, with no Claude, Copilot or Codex assertion edited.
- [ ] **Step 5:** Commit: `feat: Gemini CLI argv and settings-file MCP; run end reads status`.

---

### Task 10: Reading a Gemini run: cost, trace, final text, search

**Files:**
- Create: `packages/api/src/services/gemini-output-parser.ts`, `gemini-output-parser.test.ts`
- Modify: `packages/api/src/services/cli-dialects.ts:87` (`API_DIALECTS.gemini`), `packages/api/src/services/cli-transcript-ingest.ts:264` (`SUBAGENT_INGEST.gemini = async () => {}`, WHY: no per-sub-agent usage)
- Test: also `packages/api/src/services/cli-dialects.test.ts`
- Docs: `.agents/functional-checklist.md` (X7: "Gemini = tokens with a `null` cost; a Gemini run cut short before `result` = `null`"), `.agents/api-surface.md` (services index), `.agents/data-model.md` (what `input_tokens` / `cache_read_tokens` mean for Gemini)

**Interfaces (Produces)** (the same shapes as `codex-output-parser.ts:82-206`):

```ts
export function parseGeminiCost(output: string): CostFields | null;
export function parseGeminiTrace(output: string, startedAt: string | null): RunTraceSummary;
export function extractGeminiFinalText(output: string): string | null;
export function extractGeminiTranscript(output: string): RunTranscript;
export function parseGeminiChatUsage(content: string): CostFields | null;   // the terminal chat file (G8)
export function geminiSearchText(raw: string): string;                        // a stream or a chat file
```

These rules use Task 7's field names (G4/G5). Lines that are not JSON are skipped, using `eachLine` as the Codex parser does.

| Output | From |
|---|---|
| cost | the last `result.stats`: `input_tokens` − `cached` (when present) → `input_tokens`; `cached` → `cache_read_tokens` (else `null`); `output_tokens`. `cache_creation_tokens`, `total_cost_usd` and `credits` are `null`. With no `result`, return `null` |
| trace `turns` | runs of consecutive assistant `message` events (deltas collapse into one turn) |
| trace `tool_calls`, `tools`, `tool_sequence` | one per `tool_use`, named by `tool_name`; `<server>__<tool>` → `mcp__<server>__<tool>`; caps `SEQUENCE_CAP`, `FILES_CAP` |
| trace `files_touched` | the path parameter of the file-writing tools G5 named |
| trace `errors` | `tool_result.status === 'error'` + `error` events with `severity === 'error'` + `result.status === 'error'` |
| trace `ttft_ms` | first assistant `message.timestamp` − `init.timestamp`; `null` if either is missing |
| trace `subagent_turns`, `thinking_blocks`; `source` | `null`; `'gemini'` |
| final text | the assistant `content` after the last `tool_use`/`tool_result`, joined; `null` if there is none |
| transcript | `reply` = the final text cut to `REPLY_CAP`; `commands` = the shell tool's command parameter; `tool_calls` = `{ name, input: parameters }` |
| chat usage | sum of the token counts G8 located; `total_cost_usd: null`; `null` when there are none |

`API_DIALECTS.gemini` = `{ parseCost, parseTrace, extractTranscript, finalText: extractGeminiFinalText, stagesHomeAgentFile: false, sessionTranscriptPath: () => ({ path: null, skipReason: 'gemini transcripts are read on a runner' }), parseSessionUsage: (c) => parseGeminiChatUsage(c), searchText: geminiSearchText }`.

- [ ] **Step 1: Write the failing tests** (`FIX` = the Task 7 stream; `S(...)` builds JSONL):

```ts
it('a) cost from result.stats: cached part moved out of input, no dollars', ...);
it('b) the captured run: a cost, a reply, at least one shell command and hello.txt touched', ...);
it('c) a run cut short (no result line, truncated last line) has no cost but keeps its trace', ...);
it('d) streamed assistant deltas count as one turn and join into the final text', ...);
it('e) the outcome block survives JSON escaping when lifted: parseRunOutcome(out, extractGeminiFinalText(out)) → done', ...);
it('f) a failed tool, an error event and result status error each count as an error', ...);
it('g) not logged in (no assistant message): final text null, outcome null', ...);
it('h) chat-file usage sums the session tokens; an empty file → null', ...);
it('i) search text includes the reply and tool parameters from both a stream and a chat file', ...);
// cli-dialects.test.ts
it('gemini: dispatchers reach the Gemini parsers; the transcript path is runner-only', ...);
```

- [ ] **Step 2:** Run `pnpm -F @atlas/api exec vitest run src/services/gemini-output-parser.test.ts src/services/cli-dialects.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Implement. **Step 4:** Run it again, plus `src/services/agent-run-trace.integration.test.ts src/services/agent-runner-outcome-routing.test.ts`. Expected: PASS. Then `pnpm -F @atlas/api typecheck && pnpm -F @atlas/api lint`.
- [ ] **Step 5:** Update the docs. Commit: `feat(api): read Gemini runs (tokens, trace, outcome, search)`.

---

### Task 11: Runner transcripts, a fake `gemini`, and a Gemini Task that ends in a PR

**Files:**
- Modify: `packages/runner/src/terminal.ts:64` (`TRANSCRIPT_FILES.gemini`), `packages/api/tests/runner-e2e/_harness.ts:21-28,57,96-100` (the fake on PATH as `gemini`, `ATLAS_GEMINI_BINARY`, `GEMINI_CLI_HOME: home`), `packages/api/tests/runner-e2e/runner-process.e2e.ts` (three tests beside the Codex ones at lines 323–383)
- Create: `packages/api/tests/runner-e2e/fake-gemini.mjs`
- Test: `packages/runner/src/terminal.test.ts`, `packages/api/src/services/runner-exec.test.ts`
- Docs: `packages/runner/AGENTS.md` (the `agent-run.ts` and `configure.ts` lines name five CLIs; Gemini is not registered by `configure`, with the reason), `.agents/testing.md` (the fake CLIs paragraph), `.agents/functional-checklist.md` (new row G8c: "A Task whose agents run on Gemini", proved by these tests)

**Interfaces (Produces):**
- `TRANSCRIPT_FILES.gemini(_id, cwd, since)`: `[]` when `cwd` is null. Otherwise, for `c` in `[cwd, recordedCwd(cwd)]`, look at `join(process.env['GEMINI_CLI_HOME']?.trim() || homedir(), '.gemini', 'tmp', <hash(c) per G8>, 'chats')`. Return the newest file matching G8's name pattern whose mtime ≥ `since − 2_000`, else `[]`. If Task 7 found the folder cannot be derived from the cwd, it is `() => []` with the reason (Decision 19).
- `fake-gemini.mjs` is modelled on `fake-codex.mjs`. `--version` prints `<Task 7 version> (fake-gemini e2e)`. `-p …` reads its own argv, calls `${ATLAS_API_URL}/api/agents` with `ATLAS_RUN_TOKEN` and once with a bogus token, and writes `e2e-agent.txt` (`prompt=`, `proxy_authorized=`, `proxy_bogus=`, `argv=`, `settings_path_set=` whether `GEMINI_CLI_SYSTEM_SETTINGS_PATH` names a readable file). It then prints `init`, one shell `tool_use`/`tool_result`, one write tool for `e2e-agent.txt`, and assistant deltas ending in an `atlas-outcome` `done` block. Last comes `result` with `status: 'success'` and stats `{ input_tokens: 10, cached: 4, output_tokens: 20 }`. It then sleeps 10 s, which proves the runner's grace kill reports success (Review Focus 1). Control file `~/fake-gemini.json` `{ "mode": "auth" }` → G6's stderr text and exit code. Anything else is interactive: it prints `[fake-gemini] new session` or `[fake-gemini] resuming latest`, writes a chat file where `TRANSCRIPT_FILES.gemini` looks, and echoes lines. All shapes are copied from the Task 7 fixtures.

- [ ] **Step 1: Write the failing tests.**

```ts
// terminal.test.ts
it('finds the newest Gemini chat file for the session folder, ignoring older and other folders', ...);
// runner-exec.test.ts
it('a workflow with a Gemini agent fits a runner that reported gemini, and waits with "missing CLI gemini" otherwise', ...);
// runner-process.e2e.ts
it('a) runs a Gemini Task end to end on the runner and opens the PR', async () => {
    expect(run.status).toBe('completed');
    expect(step.outcome_kind).toBe('done');
    expect(step).toMatchObject({ input_tokens: 6, cache_read_tokens: 4, output_tokens: 20, total_cost_usd: null });
    expect(JSON.parse(step.trace_summary)).toMatchObject({ source: 'gemini' });
    expect(agentFile).toContain('proxy_authorized=200');
    expect(agentFile).toContain('proxy_bogus=401');
    expect(agentFile).toContain('settings_path_set=true');
    expect(agentFile).not.toContain(runTokenOf(step));
    expect(prOf(run)).toMatch(/\/pull\/\d+$/);
});
it('b) relays a Gemini terminal and stores its transcript on Stop', ...);
it('c) a Gemini step that is not logged in errors with the CLI message instead of hanging', ...);
```

- [ ] **Step 2:** Run `pnpm -F @atlas/runner exec vitest run src/terminal.test.ts -t Gemini`, `pnpm -F @atlas/api exec vitest run src/services/runner-exec.test.ts`, and `pnpm -F @atlas/api exec vitest run -c vitest.runner-e2e.config.ts -t Gemini`. Expected: the terminal and e2e tests FAIL. The fit test may pass already (keep it).
- [ ] **Step 3:** Implement. **Step 4:** Run Step 2's commands, then the whole runner e2e once (`pnpm -F @atlas/api test:runner-e2e`). Expected: PASS. The version-refusal test reads the bumped constant.
- [ ] **Step 5:** Update the docs. Commit: `test(api): fake Gemini CLI; a Gemini Task ends in a PR on a runner`.

---

### Task 12: Gemini in the web, the README and ADR 0047

**Files:**
- Modify: `packages/web/src/components/RunEventViewer.tsx:33-38,221-233` (`RunEventSource` gains `'gemini'` and `'gemini-chat'`; `RUN_EVENT_SOURCE.gemini = { run: 'gemini', pty: 'gemini-chat' }`; a `gemini` preview of `content ?? tool_name ?? type`; `DEFAULT_VIEW` is `timeline` for `gemini` and `text` for `gemini-chat`, because a chat file that is one JSON document is not one event per line), `packages/web/src/pages/AgentRunDetail.tsx:96` (a Gemini fallback: the assistant deltas after the last tool event), `packages/web/src/pages/Runners.tsx:29` (`CLIS` gains `'gemini'`), `packages/web/src/pages/Terminal.tsx:262`, `packages/web/src/components/StartSessionDialog.tsx:213` ("Claude Code, GitHub Copilot, Codex or Gemini"), `packages/web/src/pages/TerminalHistory.tsx:184` (the comment names gemini)
- Create: the finished `docs/adr/0047-gemini-cli-dialect.md`
- Modify (docs): `docs/adr/README.md`, `README.md` (prerequisites near line 99; a "Gemini CLI" section after "OpenAI Codex" at line 170, the same length as Codex's), `docs/guide/install.md` (runner prerequisites), `.agents/architecture.md` (the dialect paragraph: five CLIs, four dialects, the settings-file MCP and the `status` run-end rule), `.agents/pages/16a-agent-run-detail.md`, `42-runners.md`, `23-terminal.md`, `25-terminal-history.md`, `26-terminal-standalone.md`, `45-admin-org-settings.md` (if it lists the model registry cards), `.agents/glossary.md` (if it lists the CLIs)
- Test: `RunEventViewer.test.tsx`, `AgentRunDetail.test.tsx`, `Runners.test.tsx`, `settings/ModelRegistryTab.test.tsx`, `analytics/_TerminalSessionsCard.test.tsx`

- [ ] **Step 1: Write the failing tests:** a Gemini run renders as a timeline with the shell command and the reply; `RUN_EVENT_SOURCE.gemini` maps as above; a Gemini run's final answer shows, and its cost is "—" (never `$0.00`); a `gemini` chip on a runner that reported it; a `Gemini CLI` card with the two seeded models; a `Gemini` segment label.
- [ ] **Step 2:** Run `pnpm -F @atlas/web exec vitest run` on the five files. Expected: the viewer, run detail and Runners tests FAIL.
- [ ] **Step 3:** Implement. **Step 4:** Run them again, then `pnpm -F @atlas/web typecheck && pnpm -F @atlas/web lint && pnpm -F @atlas/web build && pnpm -F @atlas/web bundle:check`. Expected: PASS and within budget.
- [ ] **Step 5:** `grep -rn "gemini: not implemented\|TEMP wave-10" packages/*/src --include='*.ts' --include='*.tsx'` prints nothing.
- [ ] **Step 6: ADR 0047**, "Gemini CLI Dialect", Accepted, relates to 0038. Context; the decision (Decisions 13–23, one line each with its reason); the "What Gemini cannot do" table verbatim; "Verified against the CLI" (G1–G10 with the pinned version); Consequences (budgets do not cap Gemini; one protocol bump; one-shots need Claude Code; a machine's system settings are not read for Atlas runs). README: what is different, in the Codex section's style.
- [ ] **Step 7:** Check the docs: `grep -rn "Claude Code, GitHub Copilot or Codex\|claude, copilot, ollama, codex\b" README.md AGENTS.md .agents docs/guide packages/*/AGENTS.md packages/web/src` and read each hit. Every sentence that lists the CLIs names Gemini too.
- [ ] **Step 8:** Commit: `feat(web): Gemini runs, sessions, runner chip and model card; docs (ADR 0047)`.

---

### Task 13: OpenCode spike (4 hours, no product code)

Start a timer. At 4 hours the verdict is whatever the criteria show at that moment. A criterion that is still unproven counts as failed.

**Files:**
- Create: `docs/adr/0048-opencode-dialect.md` (either verdict), `packages/api/src/services/__fixtures__/opencode-run.jsonl` (only on pass)

**Pass criteria.** The first four are the spec's. The fifth is the spec's own reason for choosing OpenCode, and without it the token would have to go in argv or in a file, which Atlas never does:
1. **One event per tool call, with a status.** `opencode run --format json` prints one JSON line per tool call whose status reads completed or error.
2. **Token usage per run.** The run's output carries input and output token counts.
3. **A non-zero exit on failure.** It exits non-zero when the model call fails, and also when no provider is logged in (with `XDG_DATA_HOME`/home pointed at an empty folder).
4. **No interactive prompt under `run`.** With stdin closed (`</dev/null`), a run that edits a file and runs a shell command finishes without waiting for input, under a permission config that allows everything.
5. **MCP from a file, token from env.** An `mcp.atlas` remote entry whose header reads `{env:ATLAS_RUN_TOKEN}`, loaded from a config file named by an env var (`OPENCODE_CONFIG` or whatever `opencode --help` names), reaches a loopback listener with the token expanded.

- [ ] **Step 1:** `npm view opencode-ai dist-tags`. Install `latest` into a scratch prefix and record the version. Run `opencode --help` and `opencode run --help`. The CLI has moved fast (its current docs mention a shared service and a database), so record the actual flags, not the spec's.
- [ ] **Step 2:** In a throwaway repo with one provider logged in (any: Anthropic key, Ollama local, or a free tier), run criteria 1, 2, 4 and 5 in one command, writing stdout to a scratch file. Then run criterion 3 twice (a bad model id; no login), recording each exit code.
- [ ] **Step 3: Verdict.**
  - **Pass (all five):** save the sanitised stream as the fixture. Write ADR 0048 as "Accepted": the confirmed flags, the event names and fields, the config path and env var, where sessions are stored, the exit codes, and the version. Then do Task 14.
  - **Fail (any one):** write ADR 0048 as "Rejected": which criterion failed, what was seen, and the version. Add `OpenCode (ADR 0048: <criterion>)` to the CLIs bullet of "Not doing" in the spec and to `.agents/coming-soon.md` if it lists CLIs. Skip Task 14.
- [ ] **Step 4:** Commit: `docs(adr): OpenCode spike verdict (ADR 0048)`.

---

### Task 14 (only if Task 13 passed): OpenCode as a dialect

This task repeats Tasks 8–12 for `opencode`, with the facts recorded in ADR 0048 instead of a Task 7. It is one commit per sub-step below, and each sub-step runs the same tests, with `opencode` values, as the Gemini task it names.

- Shared changes: `AgentCli`/`CliDialect` gain `'opencode'`; `CLI_LABEL 'OpenCode'`, `CLI_SHORT_LABEL 'OpenCode'`; `IRunnerCapabilities.opencode`. **No second protocol bump**: this is the same wave and branch (Global Constraints).
- [ ] **14a (= Task 8):** migration `NNN_opencode_cli.ts` (six values). One seeded model, the `provider/model` id the spike ran (OpenCode models are provider-qualified). The probe. `ATLAS_OPENCODE_BINARY`. `opencode-ai@<version>` in the Dockerfile and the drill mapping (`opencode-ai@*) bin=opencode ;;`). Commit `feat: opencode is a CLI value`.
- [ ] **14b (= Task 9):** `CLI_DIALECTS.opencode`: `run --format json -m <model>` + the pointer prompt; `mcpFile = { json: <the spike's config with {env:ATLAS_RUN_TOKEN}>, env: <the spike's env var> }`; `userMcpConfig: null`. If the spike showed a per-run flag that ignores the user's own MCP servers, item runs pass it. Otherwise the ADR's "cannot do" table says item runs also see the user's servers. Commit `feat: OpenCode argv and config-file MCP`.
- [ ] **14c (= Task 10):** `opencode-output-parser.ts` with the Task 10 test list, cost `null` (Decision 25). Commit `feat(api): read OpenCode runs`.
- [ ] **14d (= Task 11):** `fake-opencode.mjs`, the transcript table (or `() => []` if sessions live in a database file: say so in the ADR), and three runner e2e tests: "an OpenCode Task ends in a PR", "not logged in errors", and the terminal relay. Commit `test(api): an OpenCode Task ends in a PR on a runner`.
- [ ] **14e (= Task 12):** web entries (icon `DataObjectRounded`, imported by path; accent `ATLAS_PALETTE.eggplant`), README section, ADR 0048 finished with its "cannot do" table. Commit `feat(web): OpenCode runs and sessions (ADR 0048)`.

---

### Task 15: Wave gate

**Files:**
- Modify: `.agents/functional-checklist.md` (golden-path rows: G8c Gemini from Task 11; a Linear row, "A Linear-sourced Task ends in a PR and moves its issue to done", proved by `linear-bridge.spec.ts`; and G8d OpenCode if Task 14 ran), `.agents/release-readiness.md` (the "Last run" table), `docs/guide/pilot-checklist.md` (rows: the customer's real Linear workspace with their API key; a real Gemini login on their runner)

- [ ] **Step 1:** `pnpm -r typecheck && pnpm -r lint && pnpm lint:knip`. Expected: clean.
- [ ] **Step 2:** Run every gate in `.agents/release-readiness.md` once, in order: static, unit with coverage floors, build and bundle budget, `pnpm e2e`, runner e2e, `scripts/docker-drill.sh`. Run e2e and runner e2e one at a time. Expected: all green and coverage floors held. Record the results in "Last run".
- [ ] **Step 3: Manual, before merge.** On a real runner with a real Gemini login, a `quick` workflow Task whose Coder runs on Gemini ends in a PR, and its run page shows tokens, "—" for cost and a readable timeline. On a real Linear workspace, one labelled issue becomes a Task, gets its milestone comments, and lands in the team's completed state. Record both, with the Gemini version, in ADRs 0047 and 0046.
- [ ] **Step 4:** Commit: `docs: Wave 10 gates and golden-path rows`.
