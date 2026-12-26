# `@atlas/mcp` â€” MCP server for agent + item operations

The `@atlas/mcp` package exposes the Atlas tool surface to MCP clients
(Claude Code, Cursor, Claude Desktop). It has **two** transports:

- **HTTP (recommended, single-entry config)** â€” hosted in-process by
  `@atlas/api` on the fixed loopback port `127.0.0.1:4500`. Boot path:
  `packages/api/src/plugins/mcp-host.ts` â†’ `packages/mcp/src/http-handler.ts`.
  One entry in `~/.claude.json` (`atlas` â†’ `url: http://127.0.0.1:4500/mcp`)
  serves both the dev (`pnpm dev`) and prod (`pnpm prod`) local stacks â€”
  whichever is currently running owns the port.
- **stdio (legacy / standalone)** â€” `packages/mcp/src/index.ts`. AI clients
  spawn `node packages/mcp/dist/index.js` and pass `ATLAS_API_BASE` as an
  env var. Kept for CI, sandbox testing, and environments where the API
  process can't host the MCP listener.

The server itself holds **no state** and touches **no database**. It is a thin
tool layer that calls `@atlas/api` over HTTP â€” at `http://127.0.0.1:4001`
(dev) or `http://127.0.0.1:4001` (prod), driven by whichever API process is
hosting it.

---

## Why this package exists

When the Owner or an agent runs a task, the AI client needs both **context**
(the parent Task, sibling sub-tasks, related comments) and **write access** (file
a sub-task, transition a Task, reply with context). The MCP server gives the
model a tool surface to pull exactly the slice of context it needs and apply
mutations through the same audited API path the UI uses.

Guardrails are deliberately **not** on the MCP
surface â€” they are one-time setup (the workspace constitution), and exposing them to agents risks self-modification
of the very rules that bind them. Guardrails are still applied to every
agent run via the constitution baked into the system prompt by
`buildConstitutionMarkdown()` in `packages/api/src/services/prompt-builder.ts`.

---

## Live tool catalogue

The authoritative list (name, group, audience, risk, core) is the table in
`.agents/api-surface.md` → **MCP tool catalogue**. It is generated from
`ALL_TOOL_REGISTRATIONS` (`packages/mcp/src/registrations.ts`), which
`services/tool-catalog-sync.ts` also projects into the read-only MCP Tools page.

**ADR 0051 (2026-11-21): one tool per action, found through search.** The 13
merged tools of 2026-07 were split into 61 single-action tools in eight groups:
SEARCH, ITEMS, PROJECTS, REMINDERS, NOTIFICATIONS, AGENTS, WORKFLOWS, and TOOLS for the
two meta tools. An agent's MCP connection registers only:
- `search_tools {query?, group?}`, which returns matching tools with their argument JSON schemas;
- `call_tool {name, args}`, which validates `args` with the tool's Zod shape and runs it;
- the core six: `search` (items by words, filters or key, plus projects, agents, workflows and reminders), `get_item`, `create_sub_task`, `update_item_fields`, `change_item_status`, `add_comment`.

That's 8 schemas loaded per session (13 before). Item tools take `issue_type` optionally; it is detected from the id. Discovery is static on purpose: the HTTP host builds
a fresh server per request, so `tools/list_changed` could never reach a CLI.

Every registration has an `audience`. `all` tools are reachable by agents in runs. `assistant` tools
(agent writes, the whole WORKFLOWS group, the marketplace install path,
`list_cli_models`) are reachable only by the Atlas Assistant, which acts as a
person (ADR 0050). Every registration also has a `risk`: `destructive` (deletes,
`prune_item_history`, the assistant's `run_script`) waits for the person's
approval in the assistant.

Adding a tool means one entry in the relevant `tools/<group>.ts` array, with `audience` and
`risk` set. `tools/catalog.test.ts` fails until the new tool has a row in its table.

---

The Atlas Assistant (ADR 0050/0051, `packages/api/src/services/assistant/tools.ts`):
- searches and dispatches **every** registration plus its own `run_script`, using `searchTools` from `@atlas/mcp/meta`;
- binds the core tools plus `get_dashboard`, `create_task`, `list_projects`, `list_workflows` and `start_workflow_run` directly;
- calls the API with `createApiClient` (`@atlas/mcp/api-client`) and a chat token.

## Transport

Two transports, share the same tool registrations (`registerAllTools()`):

### HTTP (recommended)

- Listener: `127.0.0.1:4500/mcp`, bound by the API process via
  `startMcpHost()` (`packages/api/src/plugins/mcp-host.ts`).
- Uses `StreamableHTTPServerTransport` from
  `@modelcontextprotocol/sdk/server/streamableHttp.js` in stateless mode
  (`sessionIdGenerator: undefined`) â€” each request is independent, no
  in-memory session table to leak across API restarts.
- **First-boot-wins.** Whichever API instance (dev or prod) calls
  `listen(4500)` first owns the port. The second instance catches
  `EADDRINUSE`, logs `[mcp] port 4500 in use â€” running API-only`, and
  serves its own `/api/*` traffic without MCP. To hand MCP over, stop the
  owning instance and start the other.
- Opt-out via `ATLAS_HOST_MCP=false` on a given instance â€” useful when
  running a second stack headless or in CI.
- Own process: `packages/mcp/src/http.ts` (`pnpm -F @atlas/mcp start:http`) serves the same listener (`http-listener.ts`) on
  `ATLAS_MCP_PORT` against `ATLAS_API_BASE`. Pair it with `ATLAS_HOST_MCP=false` and the same `ATLAS_MCP_PORT` on the API. It exits if the port is taken.
- `ATLAS_MCP_PORT` moves the listener off 4500 for a second stack that needs its own MCP (a test stack whose agents must reach its own database). Item-attached agent runs receive the port via `--mcp-config`; runs using the Owner's `~/.claude.json` still reach 4500.
- Loopback only.
- **Auth (Atlas Enterprise P0).** Every API call needs a principal. Each agent run gets a signed run token (`services/run-token.ts`, `atr_<payload>.<hmac>`, keyed from `ATLAS_MASTER_KEY`, valid only while its `agent_runs` row is `queued`/`in_progress`). The Claude dialect spec (`CLI_DIALECTS`, `atlasMcpConfigJson`) puts it in the run's `--mcp-config` as `headers.Authorization` (strict for item runs; non-strict for item-less runs so it overrides only the user's `atlas` entry). `http-handler.ts` builds each request's MCP server with `bearerToken` taken from that inbound header, and `api-client.ts` sends `Authorization: Bearer <token>` on every request, reads included. The API credits writes to the token's `agent_id` (`principalAgentId`), so identity can no longer be self-declared. A client on the global `~/.claude.json` entry (interactive terminals) carries no token and gets 401 until P4. Copilot-dialect runs and runner terminals get the same token through `--additional-mcp-config` (a 0600 `@file` in both local and runner mode); the same-named `atlas` entry overrides the headerless one `atlas-runner configure` writes to `~/.copilot/mcp-config.json`. Codex-dialect runs and terminals get the URL by `-c mcp_servers.atlas.url=<url>` and `-c mcp_servers.atlas.bearer_token_env_var=ATLAS_RUN_TOKEN`: Codex reads the token from the child env, so it never appears in argv.

### stdio (legacy)

- `packages/mcp/src/index.ts` + `StdioServerTransport`. AI client spawns it
  as a child process.
- Diagnostic logs go to `stderr` (the stdio transport owns `stdout`).
  `console.log` inside the server would corrupt the JSON-RPC stream â€” code
  uses `console.error` instead.
- The `ATLAS_API_BASE` env var pins the API it talks to. Without the
  HTTP transport's "follow whichever stack is up" behaviour, switching
  between dev and prod under stdio requires a config edit.

---

## Workflows the tool surface supports

Non-core tools below are run as `call_tool { name, args }` after
`search_tools` shows their schema.

### PO Writer splitting a Task
`get_item { issue_type: 'task', id }` returns the Task, project, `sub_tasks`,
comments, links and activity in one round trip. Then, per capability:
- `create_sub_task { task_id, title, acceptance_criteria, labels: ['dev'], agent_id }`;
- a `[QA]` twin labelled `qa`;
- `link_items { relation_type: 'tested_by' }` from twin to dev (ADR 0015).

### Coder picking up a sub-task
`get_item { issue_type: 'sub_task', id }` (the parent `task` carries the
Architect's `spec_md`), `search { query, kinds: ['item'] }` to spot duplicates, then
`add_comment` for notes a later step needs. The agent does not move state or
record the PR: it ends with the `atlas-outcome` block and the workflow routes
(ADR 0014, 0015).

### Item maintenance
`update_item_fields`, `change_item_status` and `assign_item` (the last two
refuse while a workflow run holds the item), `link_items` / `unlink_items`,
`add_external_link` / `remove_external_link` (PR / MR URLs on the install's
git hosts), `prune_item_history`, `delete_item`.

### Agents and workflows (Atlas Assistant only)
- **Agents:** `list_agents`, `get_agent`, `list_cli_models`, then `create_agent` / `update_agent` / `set_agent_checklists`.
- **Marketplace:** `search_marketplace_agents` → `install_marketplace_agent`.
- **Workflows:** `create_workflow { name, project_id, steps }`. `steps` is an ordered list (`{agent_id}`, `{script, label?}`, `{owner: true}`, `{subtasks, label?}`, and since ADR 0059 `{foreach, repo_ids?, max_parallel?}`, `{condition, else_step}`, `{http, label}`, `{extract, label}`; agent, script, HTTP and extract steps optionally `on_fail: <index>`) that `buildWorkflowGraph` (`@atlas/shared`) lays out as Start → steps → End. `on_fail: 'skip'` / `else_step: 'skip'` instead of an index goes to a skipped End (`end-skipped`, `result: 'skipped'`, valid in a `repo` workflow only), added once and only when a step names it.
- **Then:** `set_item_workflow` / `queue_items` / `start_workflow_run`, and `get_workflow_run` / `get_workflow_queue` / `stop_workflow_run`.
- **What agents may do:** in runs they keep `list_agents`, `get_agent`, `get_agent_memory` and `update_agent_memory` (their own procedural memory). The constitution forbids them agent and workflow writes.

---

## Configuration

| Env var | Default | Purpose |
|---|---|---|
| `ATLAS_API_BASE` | `http://127.0.0.1:4001` | Base URL of the `@atlas/api` server |
| `ATLAS_MCP_TIMEOUT_MS` | `15000` | Per-request HTTP timeout |
| `ATLAS_RUN_TOKEN` | _(empty)_ | A run token, sent as `Authorization: Bearer` on every request. Agent runs get one in their env; without it every API-backed tool answers 401. |

The MCP server expects the API server to already be running. If the API is
down, individual tool calls return an error carrying the HTTP status and a
response snippet.

---

## Registering with an AI client

### HTTP (recommended)

Start the API at least once (`pnpm dev` or `pnpm prod`) so port 4500 is live.
Then add ONE entry to `~/.claude.json` â€” never edit it again:

```json
{
  "mcpServers": {
    "atlas": {
      "url": "http://127.0.0.1:4500/mcp"
    }
  }
}
```

Restart Claude Code. All 31 picker tools appear in the tool list. The same
config follows whichever stack you have running: stop dev, start prod, and
the next MCP call lands on prod without touching `~/.claude.json`.

### stdio (legacy)

Build the package: `pnpm --filter @atlas/mcp build`. Entry point is
`packages/mcp/dist/index.js`. Example config:

```json
{
  "mcpServers": {
    "atlas": {
      "command": "node",
      "args": ["<absolute-path-to-repo>/packages/mcp/dist/index.js"],
      "env": { "ATLAS_API_BASE": "http://127.0.0.1:4001" }
    }
  }
}
```

Switch the env var to `http://127.0.0.1:5001` (prod) by editing this file
and restarting the client â€” stdio doesn't auto-follow the running stack.

---

## How agent runs see this server

Each spawned CLI gets the `atlas` server through its dialect's MCP config
(`packages/shared/src/cli/dialects.ts`), at `ATLAS_MCP_URL` on the API's
loopback host or the runner's local MCP proxy. It is authenticated with the
run's token. The CLI allows the whole `atlas` server; which tools a run can
reach is decided by `audience` (above) and by the API's authz on every call.
The constitution (`buildConstitutionMarkdown` in
`packages/api/src/services/prompt-builder.ts`) explains `search_tools` /
`call_tool` and forbids agent and workflow writes.

**Attribution.** Since Atlas Enterprise P0 the acting agent is the run token's `agent_id` (`principalAgentId` in `services/principal.ts`). The `agent_id` argument and the `x-atlas-agent-id` header the client still forwards are ignored by the API: a caller can no longer claim to be another agent.

The `tool_catalog` table (read-only directory at `GET /api/tool-catalog`)
still lists every Atlas MCP tool the server exposes. It's informational â€”
useful for discoverability â€” but no longer drives enforcement.

---

## Hard rules (from `packages/mcp/AGENTS.md`)

- No direct DB access. The package never imports `better-sqlite3` or `pg`. All data flows through `@atlas/api`.
- No imports from `@atlas/api` or `@atlas/web`. The only workspace dep is `@atlas/shared`.
- No `console.log` â€” corrupts JSON-RPC. Use `console.error` for diagnostics.
- No HTTP server, no port binding. Transport is stdio only.
- Writes go through API routes that already validate via the shared Zod schemas; the MCP layer does not duplicate validation logic, only documents the writable fields per tool.

---

## Tool consolidation (2026-07-01), superseded by ADR 0051

On 2026-07-01 the 35-tool surface became 13 enum-parameterized tools
(`crud_agent`, `agent_memory`, `marketplace_agent`, `search_item`, `create_item`,
`get_item`, `update_item`, `delete_item`, `listProjects`, `getProject`,
`crud_reminder`, `search_reminder`, `sendExternalNotification`), to cut the
schema load in small-context CLIs.

On 2026-11-21 ADR 0051 split them back into single-action snake_case tools
behind `search_tools` / `call_tool`, which keeps the schema load lower still
(8 direct). Mapping:
- `update_item`'s actions → `update_item_fields`, `change_item_status`, `assign_item`, `add_comment`, `link_items`, `unlink_items`, `add_external_link`, `remove_external_link`, `prune_item_history`.
- `create_item` → `create_task` / `create_sub_task`.
- `crud_agent` / `agent_memory` / `marketplace_agent` → the AGENTS group.
- `crud_reminder` / `search_reminder` → `create_reminder` … `search_reminders`.
- `listProjects` / `getProject` → `list_projects` / `get_project`.
- `sendExternalNotification` → `send_external_notification`.

The catalog prompts were rewritten and their manifests bumped from 1 to 2, so installs
get one Accept-Upgrade banner per agent. Prompts an Owner edited keep the old
names until they accept it.

## Removed from MCP surface (2026-05-28)

- **Workspace guardrails** (`listGuardrails`, `createGuardrail`, `updateGuardrail`, `deleteGuardrail`) â€” removed. Guardrails are the constitution that binds every agent; exposing CRUD to the same agents lets a hallucination or prompt injection erase the safety rules. Guardrails continue to flow into every agent prompt via `buildConstitutionMarkdown()`; REST routes (`/api/guardrails*`) stay for the web UI.
- **Project guardrails** (`listProjectGuardrails`, `createProjectGuardrail`, `updateProjectGuardrail`, `toggleProjectGuardrail`, `deleteProjectGuardrail`) â€” removed for the same reason; per-project rules are Owner-curated in the UI.
- **Auto-fetch schedules** (`listSchedules`, `upsertProjectSchedule`, `deleteProjectSchedule`, `triggerProjectAutoFetch`) â€” removed. Auto-fetch itself was removed in Enterprise P5.

## What's deferred (C03 scope boundary, 2026-05-27)

- **Comment edit** â€” `PATCH /api/comments/:id` exists but no MCP tool; audit-trail concern. Revisit if Owner asks.
- **Run spawning** â€” `POST /api/run` exists but no MCP tool; agent steps are chained by workflows (ADR 0014), not ad-hoc MCP spawns.
- **Project lifecycle** â€” clone / connect / reclone / delete project are onboarding flows; stay Owner-only.
- **Workspace settings**, **model registry writes**, **notification settings** â€” explicitly excluded by `requirments_new.md` L19. (The Atlas Assistant may read the registry: `list_cli_models`, ADR 0051.)

MCP `resources/*` (subscribable feeds) and HTTP transport remain deferred â€”
the stdio child-process model serves every current consumer.
