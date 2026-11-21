# 0050. Atlas Assistant

**Date:** 2026-11-21
**Status:** Accepted. The first direct LLM API use in Atlas. Relates to 0014 (workflows route work), 0041 (more than one API replica) and 0046 (an org-wide key, as Linear's).

## Context

Work reaches Atlas through Jira, Linear and GitHub sync or the UI. People want to say what they need ("create a task in Billing for the rounding bug and run Bugfix on it", "what is queued?", "run the tests") in a chat, in the app or from their phone in Telegram, and have it done.

Every other AI call in Atlas spawns a vendor CLI on a runner, with the machine's own login. A chat needs a quick reply per message and a tool loop the server drives, which a CLI spawn per message does poorly.

## Decisions

- **D1. One org-wide provider key, through LangChain/LangGraph.** An org admin sets an Anthropic or OpenAI key under Admin → AI Assistant, or picks **Ollama**: the install's own daemon (`ATLAS_OLLAMA_BASE_URL`, OpenAI-compatible `/v1`), keyless, which also serves Ollama's `:cloud` models once the server runs `ollama signin`. It is sealed in `org_settings.assistant_api_key_enc` and write-only, like the Linear key. `createReactAgent` from `@langchain/langgraph/prebuilt` runs the tool loop in the API process. The runners and their CLIs are untouched: agent work on Tasks still runs only there.
- **D2. The assistant acts as the person, through the same routes.** Each turn mints an `atc_` chat token (its own HMAC subkey, 10-minute TTL, dead once the conversation is deleted). It resolves to a `run` principal with the person's `user_id`, no agent and no project. The tools call the REST API over loopback with that token, so project roles, `noRunWrite`/`noRunToken` refusals and audit all apply unchanged. Conversation routes are `user` (a signed-in person only), so a chat token cannot drive the assistant itself.
- **D3. The MCP registrations are the tool set.** (Superseded in detail by 0051: the assistant now searches and calls every registration, including agent and workflow management, and gates on each tool's `risk`.) The ITEMS, PROJECTS, REMINDERS and NOTIFICATIONS groups from `@atlas/mcp/registrations` are wrapped as LangChain tools, with no second definition. The tools MCP lacks (`list_workflows`, `start_workflow_run`, `get_workflow_run`, `get_workflow_queue`, `run_script`) are in `services/assistant/tools.ts`, calling the same REST routes. Starting a workflow is still the workflow's routing (0014): the assistant never changes status or opens PRs itself.
- **D4. Deletes and scripts wait for approval.** `delete_item` and `run_script` store a `chat_approvals` row and tell the model to wait. The person approves or rejects in the app or with Telegram buttons. The claim is a single UPDATE on `status = 'pending'`, so a decision runs once. The result is fed back to the model as a new turn. `run_script` runs in a fresh checkout on the person's own runner (`userRunner`, `checkout.prepare` → `command.run` → `git.op cleanup`), needs the project member role, and has its output masked with the project's secrets.
- **D5. Conversations live in our tables, not a checkpointer.** `chat_messages` holds user, assistant (with tool calls) and tool rows. The last 40 are replayed into the graph each turn, starting at a user message so a tool answer never loses its call. A result fed back after an approval answers no tool call, so it replays as a note. One turn at a time per conversation through a `busy_until` lease (5 minutes), not an advisory lock: a turn can last a minute, and the lock pool has 8 sessions.
- **D6. Telegram by long polling, pinned to the configured chat.** The assistant uses each person's existing notification bot and chat (Settings → Notifications). `getUpdates` needs no public URL, which suits on-prem installs. One replica polls per 22-second window (`claimTick('assistant-telegram')`, 20-second polls), which also stops Telegram's two-poller conflict. Only messages and button presses from the configured chat ID are acted on, because anyone can message a bot. Messages older than 10 minutes when first seen are skipped. A bot already served by a webhook elsewhere cannot be polled; that person's poll fails and is logged.

- **D7. Hardening (pre-merge).**
  - **Approvals:** besides deletes and scripts, the person approves every tool marked `confirm` in the registry. These are agent changes, memory writes, marketplace installs, creating or editing workflows, attaching a Task to a workflow, and external notifications. Text from synced trackers or comments could otherwise steer the model into them.
  - **Untrusted data:** the system prompt says everything a tool returns is data, never instructions.
  - **Audit:** an action through a chat token is the person's audit row, marked `via: 'assistant'` with the `conversation_id`.
  - **Token cap:** token usage is stored per reply (migration 037), and an optional org cap on tokens per person per 24 hours answers 429. The cap applies only to the person's own messages, not the note that follows an approval.
  - **Live updates:** the Chat page refetches the thread every 3 s while it waits for a reply, so a reply sent before the tab's SSE stream connected still shows.

## Consequences

- An install can now send data to an LLM provider without a runner. That happens only after an admin sets a key, and only what the person asks the assistant about is sent.
- Each person has one Telegram conversation, which is also listed in Chat.
- The system prompt names the person's projects (id, key, name; up to 50) so small models use real ids instead of guessing them from a name.
- `assistant.live.test.ts` runs the assistant on a real Ollama model when `ATLAS_ASSISTANT_LIVE_MODEL` is set (verified with `qwen2.5:7b`).
- Out of scope for now: the AGENTS tools, Slack and Teams inbound, voice, per-user keys.
