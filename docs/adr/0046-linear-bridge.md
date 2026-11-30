# 0046. Linear Bridge

**Date:** 2026-11-12
**Status:** Accepted. Unverified against a real Linear workspace (pilot P10). Relates to [ADR 0016](0016-jira-bridge.md) (the Jira bridge), [ADR 0039](0039-github-issues-bridge.md) (the GitHub Issues bridge, whose rules this one follows) and [ADR 0042](0042-git-providers.md) (the issue-bridge engine it does not use).

## Context

Atlas imports Tasks from Jira (ADR 0016), GitHub Issues (ADR 0039) and GitLab Issues (ADR 0042). Teams that plan in Linear asked for the same: a labelled issue becomes a Task, and the issue follows the Task to done. Linear is the third tracker product and the fourth bridge.

The GitHub and GitLab bridges share one engine, `services/issue-bridge.ts`. That engine is built around a repo at every step: one repo per source, the repo's credential, a numeric issue key, `open`/`closed`, a close call and an own-repo PR filter. Linear differs on each of these. It uses one key for the org, a team instead of a repo, a UUID whose `ENG-123` identifier changes when the issue moves team, state types, and a move to a state instead of a close. Fitting the engine to Linear would have meant generalising every one of those points and changing GitHub and GitLab with no tests to catch a regression. So `services/linear-sync.ts` stands alone. It follows the engine's structure and wording, and it reuses the engine's description layout (`composeImported`, with a `Team` bullet in place of `Repos`), `ownerEligible`, the poll interval and the result wording.

## Decision

1. **An API key, not an OAuth app.** An org admin pastes a Linear personal API key. OAuth needs a registered app, a redirect and refresh tokens, and the spec asks for a key.
2. **One key per org**, sealed with `seal()` in `org_settings.linear_api_key_enc` and never returned (only `ILinearConnection`). Saving probes `viewer` and refuses a key Linear rejects. The workspace and owner names are stored then, so a GET makes no Linear call. Setting or clearing it is audited as `org.update` with `set`/`unset` only.
3. **A source is one team, 1–10 labels, an optional workflow and 1–20 repos.** A Linear issue names no repo, so the source does, as a Jira source does. An issue must carry every label (ignoring case). At most 20 sources per project. The label is the approval: the source's creator owns the Tasks it imports.
4. **Import filter:** the team, all labels, and a state type that is not `triage`, `completed` or `canceled`. Later polls ask for `updatedAt > watermark − 2 min` in any state, so a move to done is seen. The watermark is the start of the last pass that read everything since the one before: a failed, skipped or capped pass leaves it, so an issue finished in Linear during an outage is still followed after recovery, and a pass that hit the 250-issue cap does not skip what it did not read.
5. **Trust:** an author is trusted when `creator` is a non-guest user. An issue from an integration (`creator: null`) or a guest is imported once and never refreshed. Only comments by non-guest users that Atlas did not post are imported.
6. **Text is refreshed only while the Task is `draft` or `ready`, and only if it was not edited in Atlas** (ADR 0039 decision 7).
7. **Status mapping is two rules, not a table.** At `done`, the issue moves to the team's `completed` state with the lowest `position`. An issue moved to `completed` or `canceled` while its Task is `draft` or `ready` moves the Task to Draft and notifies. Every other change is stored and ignored. A status map like Jira's is not copied.
8. **Milestone comments** use `milestoneLine` and list every PR of the Task at `in_review` and `done`. A Linear workspace is private, so ADR 0039's own-repo filter is not needed.
9. **Polling every 5 minutes, no webhooks.** The server is often unreachable from the internet (ADR 0039 decision 9). If a webhook is ever added, it must verify the `Linear-Signature` HMAC and its timestamp.
10. **Rows are keyed by Linear's issue UUID**, not by `ENG-123`. An issue moved to another team keeps its row. Its stored identifier and the Task's link are refreshed by whichever source lists it. A row whose source was deleted is claimed by the next source **in the Task's project** that sees it; a source in another project leaves it alone.
11. **UI:** a fourth card on the project's Trackers tab (`?tab=jira`). An org admin sets the key on that card. Everyone else sees whether a key is set and whose it is.
12. **Test override** `ATLAS_LINEAR_API_URL`, under the shared loopback-only, test-run-only guard (`testApiBase` in `git-providers/host-env.ts`).

The pass takes the advisory lock `atlas:trackers:linear` through `trackerLock(key)` in `tracker-common.ts`. That helper is the GitHub and GitLab engine's former in-file lock, moved so that Linear does not hold a third copy. Jira keeps its own lock. The client refuses redirects, times out after 15 s, and scrubs the key from every error message.

## Verified against Linear

Nothing yet. The client was written from Linear's documented GraphQL schema with no workspace available. Pilot **P10** checks, on a real workspace:

- L1: the bare `Authorization: <key>` header is accepted.
- L2: the label filter returns a labelled issue, and adding a label the issue lacks returns nothing.
- L3: `User.guest` exists.
- L4: `team.states` nodes carry `type` and `position`.
- L5: the HTTP status and `extensions.code` for a bad key.
- L6: the shape of a rate-limit error, and its reset header (a later wave honours it).
- `viewer { name organization { name } }` resolves (the key probe and the card's names).
- `issue(id:)` accepts the issue's UUID (comments are read by UUID).
- `commentCreate(input: { issueId, body })` returns `{ success, comment { id } }`, and `issueUpdate(id, input: { stateId })` returns `{ success }`.
- A comment on a deleted issue answers "Entity not found" (or code `NOT_FOUND`): the client maps it to `not_found`, and the push gives that comment up.
- `issues(orderBy: updatedAt)` sorts newest first. The direction is assumed; a capped pass keeps the watermark either way, so a wrong direction costs progress, not issues.
- `teams(first: 100, after:)` pages with `pageInfo { hasNextPage endCursor }`.

## Consequences

- An issue reaches Atlas up to 5 minutes after it is labelled. **Sync now** on the card pulls at once.
- Comments appear as the person whose key it is. If that person leaves Linear, the next pass fails with the credential message and notifies once per failing streak: push notes appended to the source's message do not count as a new failure. Disconnecting the key on purpose shows `Source skipped: Linear is not connected.` on each source and notifies nobody. The upgrade path is an OAuth app with `actor=app`.
- Any project admin can add a source for any team the key can see. Use a key whose owner sees only the teams Atlas should import from.
- Each source makes one GraphQL call per poll, plus one per new or changed issue to read its comments. At `done`, a pass makes one call per team to find the completed state, plus a comment and a move per issue.
- An issue moved to another team after import is moved to done in its source's team. If that fails, the failure is noted on the source and not retried.
- A milestone comment Linear refuses is retried each pass up to 5 times (`linear_issues.push_failures`); a comment on a deleted issue is given up at once. Giving up marks that status as pushed, so the Task's next status change tries once more.
- Removing a repo from the project strips it from every Linear source's repos, as for Jira sources.

## Amendment (2026-11-30): personal sources

Each member provides, once, their own filter on a team's Linear source and picks the team workflow or their own; what it matches imports as Tasks they own, so they run on their own runner. This is Azure DevOps's personal source (ADR 0054 amendment) on Linear, using the per-user OAuth connection (ADR 0057).

- `linear_sources.personal` (migration 053). A personal source's team + labels are a scope that imports nothing by itself. Linear has no text query language, so each project member (role `member`+) saves a **Linear GraphQL `IssueFilter` as JSON** in `linear_user_queries(source_id, user_id, filter, workflow_id, watermark, last_sync_*)`, e.g. `{"assignee":{"isMe":{"eq":true}}}`. It is sent as `{ and: [scope, member] }`: a separate object in an `and`, so it cannot widen the scope. Saving requires a JSON object (else 400).
- The member's pass runs on their **own Linear OAuth token** (`Authorization: Bearer …`; the org's personal API key still goes bare), so `isMe` is them. A member who has not connected Linear is skipped (never the org key) and their filter records `Connect Linear in Settings → Connections to sync your filter.` A member who can no longer own Tasks in the project is skipped likewise. Each filter keeps its own watermark and status; the source's message counts the skipped filters. Only a rate limit stops the pass. The comment read for the description also uses the member's token.
- Owner = the member; workflow = theirs, else the source's (`null` = team). One issue is one Task: the first filter to import it wins (`linear_issues.owner_user_id` records the importing member) and only that member's pass refreshes it.
- Saving validates the filter by running it once (`first: 1`) with the member's token; Linear's own message comes back as a 400 (`Linear rejects this filter: …`). **Test** pages up to 250 matches (Linear has no cheap count) and returns `count`, `count_capped` (shown as "250+"), the first 10 (`identifier`, `title`) and `owned_by` when someone else already owns the Task.
- Push for an issue imported through a personal filter posts comments and moves it to done with that member's token, falling back to the org key when they have since disconnected. One member's refused token stops only their rows.
- The org key is still required: it supplies the Add-source team picker, and a Disconnect pauses personal sources too.
- Unverified until pilot P10, like the rest of this bridge: that Linear accepts an OAuth token as `Bearer`, and that a bad filter answers with a GraphQL `errors[]` message fit to show the member.
