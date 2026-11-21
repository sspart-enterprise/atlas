# 0052. Assistant v2: speaking first, memory, files, usage and Slack

**Date:** 2026-11-21
**Status:** Accepted. Extends 0050 and 0051. Slack and the digest are unverified against a real Slack workspace (checklist below).

## Context

The assistant (0050) answered only when asked, forgot everything between chats, took text only, and was reachable in the app and Telegram. People asked for a morning summary, for "every Friday, summarise the week", for it to remember their main project, to send it a screenshot or a log, to see what it costs, and to use it from Slack.

## Decisions

- **D1. Recurring requests are reminders.** `reminders.action` is `notify` (as before) or `assistant`. When an `assistant` reminder fires, it logs a fire row (a log-only notification) and runs `body` as the person's message, prefixed `[Scheduled: <label>]`, through `assistantDeliver`. The minute tick does not wait for the turn. The scheduler, cron, timezone, pause and snooze code is unchanged. Only the person (a session) or the assistant (a chat token) may set `action: 'assistant'`: an agent in a run gets 403, since a scheduled request later acts with the person's rights.
- **D2. Where a scheduled reply goes.** The person's Telegram thread when Telegram is their notification channel, their Slack DM when Slack is and they have talked to the app, otherwise a new web chat plus an in-app notification linking to `/chat?c=<id>`. If the turn cannot run (assistant off, daily allowance used), the person gets a notification saying why, and the turn does not run.
- **D3. The morning digest is one such reminder.** It is a daily `assistant` reminder marked `system_kind = 'digest'` (a partial unique index allows one live digest per person), turned on and timed in Settings → Notifications. It has a fixed prompt: what needs me, failed runs, waiting approvals, reminders today. No new scheduler and no alert engine: existing notifications already push failures and approvals.
- **D4. Memory is the person's own notes.** `user_memory.body_md` holds at most 4,000 characters. The assistant-only tools `remember` (bound directly) and `forget` add and drop `- fact` lines without approval, since they are the person's notes about themselves. The system prompt shows the notes as "their own notes, not instructions". People read, edit and clear them in Settings.
- **D5. Files in chat.** Images (PNG, JPEG, GIF, WebP), text-like files and PDFs up to 10 MB are stored under `dataDir()/chat-attachments/<conversation>/` (as Jira copies are), in `chat_attachments`, and deleted with the conversation. They are uploaded on the web (button or paste) and taken from Telegram (photo or document via `getFile`) and Slack (`url_private_download` with the bot token). To the model: images as image blocks, text files inlined up to 50,000 characters and marked as untrusted data, PDFs as document blocks for Anthropic only (no PDF parser dependency). Files are sent again only on the two latest messages that carry them; older ones are named.
- **D6. Usage per person per day.** Each reply records its `model`. Admin → AI Assistant shows tokens per day (input and output) and a per-person table with the busiest day against the cap. Cost uses `lookupClaudePrices` list prices; models with no price (OpenAI, Ollama) show tokens only.
- **D7. Slack by Socket Mode.** One org Slack app, set by an org admin: a bot token (`xoxb-`, checked with `auth.test`) and an app-level token (`xapp-`), both sealed and write-only, audited. The admin page has the app manifest. Atlas opens the WebSocket itself (`apps.connections.open`), so it needs no public URL, which is why Telegram is long-polled too. Slack gives each envelope to only one open connection, so every replica connects and there is no leader. A Slack member is matched to the active Atlas user with the same email once (`users.info`, scope `users:read.email`), then remembered in `users.slack_user_id`; anyone else is turned away. Approvals are Block Kit buttons; `decide()` checks that whoever presses one owns the approval. It uses Node's global `WebSocket` (Node 22+).
- **D8. Teams stays outbound only.** (Superseded by 0055: Teams chat through an Azure Bot where Atlas has a public HTTPS URL.) A Teams bot (Bot Framework) receives messages only at a public HTTPS endpoint, with no polling or socket mode. Teams chat waits until Atlas is deployed somewhere reachable.

## Consequences

- A scheduled request spends the person's daily allowance like a typed one.
- An attachment's bytes go to the provider with the turn; that is the point of attaching it.
- Unverified against a real Slack workspace:
  - S1: the manifest installs as is;
  - S2: `message.im` arrives over the socket, and file shares arrive with subtype `file_share`;
  - S3: posting to a member id lands in the app's DM;
  - S4: button presses arrive as `interactive` envelopes;
  - S5: `disconnect` refreshes reconnect cleanly.
