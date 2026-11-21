# 0055. Teams as an assistant chat channel

**Date:** 2026-11-21
**Status:** Accepted, unverified against a real tenant (checklist below). Extends 0050 and 0052; replaces 0052 D8 ("Teams stays outbound only").

## Context

People chat with the assistant in the app, Telegram (long polling) and Slack (Socket Mode). Teams has neither: a Teams bot is an Azure Bot whose messages Microsoft's Bot Connector POSTs to one HTTPS endpoint. So Teams chat works only where Atlas is reachable from the internet.

## Decisions

- **D1. One org Azure Bot.** An org admin enters the bot's Microsoft App ID, a client secret and the tenant ID under Admin → AI Assistant. Save gets a Bot Connector token with them first (client credentials at `login.microsoftonline.com/<tenant>`, scope `https://api.botframework.com/.default`), so a wrong secret fails there. The secret is sealed and write-only, and changes are audited. The page shows the messaging endpoint, `<ATLAS_PUBLIC_URL>/api/teams/messages`, and warns when that URL is not HTTPS. The bot is single-tenant, which Microsoft requires for new bots.
- **D2. `POST /api/teams/messages` is public, guarded by the Bot Framework token.**
  - The route is in `PUBLIC_ROUTES` and is exempt from the Origin check; it answers 404 while the bot or the assistant is off.
  - Each call's JWT is verified with `node:crypto`, with no new dependency, against Microsoft's OpenID keys (fetched again on an unknown `kid`). It must be RS256, issued by `https://api.botframework.com`, with audience = our app id, within its lifetime (5 minutes' skew), endorsed for `msteams` when the key lists endorsements, and its `serviceurl` claim must equal the activity's `serviceUrl`. That last check means a forged activity cannot aim Atlas's replies, and its bot token, at another host.
  - The route answers 200 at once and handles the activity in the background.
- **D3. Personal chats only, matched by email.** Messages in channels or group chats are ignored. A sender is looked up by `users.teams_user_id` (the AAD object id). On first contact, Atlas reads their email from the conversation's member record (`GET v3/conversations/{id}/members/{user}`) and matches it to an active Atlas user; anyone else is told to ask for an invite. Each message stores the person's conversation id and `serviceUrl`, so the assistant can write first later.
- **D4. Same assistant, another thread.** The text loses Teams' light HTML. Files arrive in two forms: a `file.download.info` link (pre-authorised) or an inline image fetched with the bot token, and both become chat attachments (0052 D5). Replies are plain text in chunks of 4,000 characters. Approvals are an Adaptive Card whose Approve/Reject buttons come back as a message `value`; `decide()` checks the presser owns the approval. Scheduled requests (0052 D2) go to Teams when Teams is the person's notification channel and the bot has heard from them.
- **D5. Outbound Teams notifications are unchanged.** The existing Power Automate webhook stays as it is.

## Consequences

- Teams chat needs a public HTTPS Atlas; the on-prem installs that cannot offer one keep Telegram, Slack and the app.
- The bot sees only what people send it in a personal chat.
- Verify against a real tenant:
  - T1: the token from a single-tenant app's tenant endpoint is accepted by the Bot Connector;
  - T2: Teams' inbound JWT carries `serviceurl` and an `msteams` endorsement;
  - T3: the members call returns `email` or `userPrincipalName`;
  - T4: an Adaptive Card `Action.Submit` arrives as a message with `value`;
  - T5: a file sent in a personal chat arrives as `file.download.info`;
  - T6: posting to a stored conversation works days later.
