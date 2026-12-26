# @atlas/mcp — AI Rules

## Responsibility

The Atlas tool catalog and the MCP server that serves it.
- `ALL_TOOL_REGISTRATIONS` (`src/registrations.ts`) is the one list of Atlas tools: one tool per action (ADR 0051). Each tool has an `audience` (`all` | `assistant`), a `risk` (`read` | `write` | `destructive`) and an optional `core` flag.
- The MCP server (stdio `src/index.ts`, or HTTP via `src/http-handler.ts` hosted by the API at port 4500) registers only the core tools plus `search_tools` / `call_tool`, over the `all`-audience tools (`src/tools/index.ts`).
- The API's Atlas Assistant (ADR 0050) imports the same registrations, `@atlas/mcp/meta` and `@atlas/mcp/api-client`, and reaches every audience.

This package does **not** access Postgres and does **not** spawn agents. It is a thin tool layer that calls `@atlas/api` over HTTP with the caller's bearer token (run token, terminal token or chat token).

---

## File Structure Rules

```
src/
├── index.ts / server.ts / http-handler.ts → stdio entry, server factory, per-request HTTP handler.
├── http-listener.ts / http.ts → HTTP listener shared with the API, and the entry that runs it as its own process.
├── config.ts             → ATLAS_API_BASE, ATLAS_MCP_TIMEOUT_MS, ATLAS_RUN_TOKEN.
├── api-client.ts         → Typed fetch wrapper (+ `call(method, path, body)`). The ONLY file that builds requests.
├── registrations.ts      → ToolRegistration type + ALL_TOOL_REGISTRATIONS.
└── tools/
    ├── index.ts          → AGENT_REGISTRY, MCP_DIRECT_TOOLS, registerAllTools.
    ├── meta.ts           → search_tools / call_tool (searchTools, runTool).
    ├── util.ts           → toToolResult, defined, resolveAgentId.
    └── items.ts, projects.ts, reminders.ts, notifications.ts, agents.ts, workflows.ts
```

---

## Hard Rules

- **No direct DB access.** This package never imports a DB driver. All data flows through `@atlas/api`. Enforced by AGENTS.md root rule "DB access is ONLY from packages/api".
- **No imports from `@atlas/api` or `@atlas/web`.** The only workspace dependency is `@atlas/shared` (types + status machine + Zod schemas).
- **All tool input schemas are Zod schemas.** Validate at the tool boundary. Return helpful errors on bad input.
- **Tool responses are JSON-serialized via `JSON.stringify`** and returned in the `content[0].text` field per MCP spec. Don't invent new content shapes.
- **No stdout writes outside the MCP transport.** `console.log` corrupts the JSON-RPC stream. Use `console.error` for any diagnostic logging.
- **Every request carries `Authorization: Bearer <token>`.** The API resolves it to a principal; its authz decides each call, not this package.
- **Agent and workflow management are `audience: 'assistant'`.** They never reach an agent's MCP connection (ADR 0014: only workflows route work). Every delete is `risk: 'destructive'`.

---

## Tool Naming

- snake_case verb_noun, one action per tool (`create_task`, `change_item_status`, `update_workflow`). No `op` / `action` discriminators: the 2026-07 merge was reversed (ADR 0051).
- A new tool goes in its group's array with `audience` and `risk`. `tools/catalog.test.ts` needs a row for it (100% coverage is enforced).

---

## What NOT to Do

- No `console.log` — it corrupts stdio JSON-RPC. Use `console.error` for diagnostics.
- No retries, no caching, no circuit breakers. If the API is down, return the error to the client.
