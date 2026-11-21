# 0051. One tool per action, found through search

**Date:** 2026-11-21
**Status:** Accepted. Supersedes the 2026-07-01 tool consolidation (`.agents/mcp.md`). Relates to 0014 (only workflows route work) and 0050 (Atlas Assistant).

## Context

On 2026-07-01 the 35 MCP tools were merged into 13 enum-parameterized tools: `crud_agent` with five ops, `update_item` with nine actions, and so on. The aim was to cut the schema text small-context CLIs load per prompt. The merged tools proved hard for models to pick and fill: one schema carries every action's optional fields.

The Atlas Assistant (0050) also needs much more than items: managing agents and building workflows from a chat request.

## Decisions

- **D1. One tool per action, snake_case.** 61 tools in SEARCH, ITEMS, PROJECTS, REMINDERS, NOTIFICATIONS, AGENTS and WORKFLOWS, each with its own schema. Routes and authz are unchanged; tools that need no shaping call `IApiClient.call(method, path, body)`.
- **D2. Discovery, not a long list.** An agent's MCP connection registers `search_tools` (word match over name, group, title and description; returns JSON Schemas built from the Zod shapes, or names only past 8 matches), `call_tool` (validates with the tool's own Zod shape, then runs it) and six core tools (`search`, `get_item`, `create_sub_task`, `update_item_fields`, `change_item_status`, `add_comment`). That's 8 schemas, down from 13.
  - It is static on purpose. The HTTP host builds a fresh server per request (`http-handler.ts`), so `tools/list_changed` or tools enabled per session could never reach a CLI, and CLI support for them varies.
- **D3. `audience` and `risk` on every registration.**
  - `audience: 'all'` tools are what an agent's connection searches and dispatches.
  - `audience: 'assistant'` covers agent writes, the marketplace install, `list_cli_models` and every workflow tool. It is reserved for the Atlas Assistant, acting as a person: an agent that could edit agents or its own pipeline would undo 0014.
  - `risk: 'destructive'` (every delete, `prune_item_history`, `run_script`) waits for the person's approval in the assistant. So does any write marked `confirm` (agent and workflow changes, external notifications; ADR 0050 D7). Other creates and edits run straight away.
  - The API's authz remains the real guard: org admin for agent writes, project admin for workflow writes, and creating a project or setting its default workflow stays refused to every token.
- **D4. Workflows from steps.** `buildWorkflowGraph` (`@atlas/shared`) turns an ordered step list into a graph the editor draws:
  - steps are `{agent_id}`, `{script, label?}`, `{owner: true}` and `{subtasks, label?}`, each optionally `on_fail: <index>`;
  - the result is Start → steps → End on pass edges, with fail edges where named, at 140px rows like Tidy up.
  - `create_workflow` / `update_workflow` take `steps` or a raw `graph`. The server's `graph_errors` go back to the model to fix.
- **D5. Find anything, one way.** `search` looks across items (full text with project, type, status, label, assignee and age filters; an exact key like `ATL-12` is a direct read), projects, agents, workflows and reminders. Each kind goes through its UI route, so a role sees only what it may, and one kind refused does not hide the rest. Item tools take `issue_type` optionally: an item id is its key for both kinds, so a Task route's 404 means a sub-task. `list_comments` was cut, since `get_item` carries the thread. Added from routes no tool reached: `search_transcripts`, `get_dashboard`, `list_agent_runs` / `get_agent_run`, `resume_workflow_run`, `list_runners`, `edit_comment` / `delete_comment`, `list_labels`, `list_notifications` / `mark_notifications_read`.
- **D6. No generic create-or-update-anything tool.** One schema per action tells the model exactly which fields a Task, an agent or a workflow takes; a `create(kind, fields)` tool would trade that for guesswork. `search` + `search_tools` already make every action findable from a plain request.
- **D7. Renames follow the 2026-07 precedent.** The constitution and the 11 catalog prompts that named tools were rewritten, their manifests went from version 1 to 2 (an upgrade banner per agent), and `catalog.lock.json` was regenerated. No migration is needed: no allowlist stores tool names. `tool_catalog` is rebuilt at boot.

## Consequences

- A non-core tool costs an agent one extra round trip (search, then call) the first time in a session.
- Prompts an Owner edited keep the old names until they accept the upgrade. A stale name fails with "Unknown tool … use search_tools", which the model can recover from.
- Adding a tool means one registration with `audience` and `risk`. `tools/catalog.test.ts` fails until it has a row.
