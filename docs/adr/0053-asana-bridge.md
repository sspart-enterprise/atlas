# 0053. Asana Bridge

**Date:** 2026-11-21
**Status:** Accepted. Unverified against a real Asana workspace (checklist below). Relates to [ADR 0046](0046-linear-bridge.md) (the Linear bridge, which this one copies), [ADR 0039](0039-github-issues-bridge.md) (the rules both follow) and [ADR 0042](0042-git-providers.md) (the issue-bridge engine neither uses).

## Context

Teams that plan in Asana asked for what Linear users have: a task in an Asana project becomes an Atlas Task, and the Asana task follows the Task to done. Asana has the same shape as Linear where it matters to the bridge: one credential for the org, a container (an Asana project) that names no repo, and a stable id per task. So `services/asana-sync.ts` is a copy of `services/linear-sync.ts`, not a generalisation of it or of `createIssueBridge`. Copying keeps Linear untouched and each bridge readable on its own; the shared pieces (`composeImported`, `ownerEligible`, `milestoneLine`, `trackerLock`, the poll interval and the result wording) are already shared.

## Decision

1. **A personal access token, not an OAuth app**, as Linear decision 1. Sent as `Authorization: Bearer <token>`.
2. **One token per org**, sealed with `seal()` in `org_settings.asana_token_enc` and never returned (only `IAsanaConnection`). Saving probes `GET /users/me` and stores the owner's name plus one workspace: the `workspace_gid` the admin gave, or the token's first. Unlike Linear, an unreachable Asana saves nothing: without the workspace gid the token can list no projects. Setting or clearing it is audited as `org.update` with `set`/`unset` only.
3. **A source is one Asana project, an optional section, 0–10 tags, an optional workflow and 1–20 repos.** The project (and section) are read from Asana when the source is saved and are fixed after. A task must be in the section (any of its `memberships`) and carry every tag (ignoring case). Tags are optional because an Asana project is often already the approval; at most 20 sources per project. The source's creator owns the Tasks it imports.
4. **Import filter:** the first pass lists incomplete tasks (`completed_since=now`). Later passes list tasks modified since `watermark − 2 min`, incomplete or completed since then (`completed_since = modified_since = since`), so a task completed in Asana is seen once. The watermark rule is Linear decision 4. Section and tag filters are applied by Atlas, since the project-tasks endpoint has no such filter.
5. **No author trust and no comments.** The project-tasks list names no creator, and Asana has no label-style approval to re-check, so the text refresh rule (decision 6) applies to every imported task. Atlas reads only `name` and `notes`; `notes` is quoted through `quoteUntrusted` as every tracker's text is. Asana's stories (comments) are not imported, so the milestone stories Atlas posts need no filtering.
6. **Text is refreshed only while the Task is `draft` or `ready`, and only if it was not edited in Atlas** (ADR 0039 decision 7).
7. **Status mapping is two rules.** At `done`, Atlas sets `completed: true` on the task (`PUT /tasks/:gid`). A task completed in Asana while its Task is `draft` or `ready` moves the Task to Draft and notifies once. Reopening in Asana is stored only.
8. **Milestone stories** (`POST /tasks/:gid/stories {data:{text}}`) use `milestoneLine` and list every PR of the Task at `in_review` and `done`. Asana's `text` is plain, so there is no Markdown. A story Asana refuses is retried up to 5 passes (`asana_tasks.push_failures`); a 404 (deleted task) is given up at once.
9. **Polling every 5 minutes, no webhooks**, as ADR 0039 decision 9. A webhook, if ever added, must verify `X-Hook-Signature`.
10. **Rows are keyed by the task gid.** An orphaned row (its source deleted) is claimed by the next source in the Task's project that lists it, as Linear decision 10.
11. **UI:** a fifth card on the Trackers tab (`?tab=jira`), the Linear card's twin. An org admin sets the token (and optionally a workspace gid) on it.
12. **Test override** `ATLAS_ASANA_API_URL`, under `testApiBase` (loopback, test runs only). The e2e fake listens on 6088.

Errors: 429 → `rate_limited` (ends the pass; `Retry-After` is not honoured, the next poll is 5 minutes away); 401 → `credentials_invalid`; 404 → `not_found`; other 4xx, 403 included (one object the token cannot see, not a bad token) → `validation_error` with `errors[0].message`; 5xx, timeouts (15 s) and redirects → `upstream_unavailable`. The token is scrubbed from every message. The pass takes `trackerLock('atlas:trackers:asana')`.

## Verify against real Asana

Nothing yet. The client was written from Asana's documented REST API with no workspace available. On a real workspace, check:

- A1: `Authorization: Bearer <PAT>` is accepted, and a revoked PAT answers 401 (not 403).
- A2: `GET /users/me?opt_fields=name,workspaces.name` returns `data.name` and `data.workspaces[].{gid,name}`.
- A3: `GET /workspaces/:gid/projects?archived=false&opt_fields=name&limit=100` pages with `next_page.offset`, and `GET /projects/:gid/sections` lists sections with `gid` and `name`.
- A4: `GET /projects/:gid/tasks?completed_since=now` returns incomplete tasks only, and honours `modified_since` on this endpoint (if it does not, every pass lists the whole project: slower, still correct).
- A5: with `completed_since=<ISO time>`, a task completed after that time is listed with `completed: true`.
- A6: `opt_fields=name,notes,permalink_url,modified_at,completed,memberships.section.gid,tags.name` yields those fields, and `memberships[].section.gid` names the section in this project.
- A7: `POST /tasks/:gid/stories` with `{data:{text}}` creates a comment (201, `data.gid`), shown as the token's owner.
- A8: `PUT /tasks/:gid` with `{data:{completed:true}}` completes the task.
- A9: a story on a deleted task answers 404 with `errors[0].message`.
- A10: the 429 body and `Retry-After` header, and whether the documented per-minute limit is hit by a 20-source project.
- A11: `permalink_url` opens the task for a workspace member.

## Consequences

- A task reaches Atlas up to 5 minutes after it is created or tagged. **Sync now** pulls at once.
- Stories appear as the token's owner. If that person loses access, the next pass fails with the credential message and notifies once per failing streak; a deliberate Disconnect shows `Source skipped: Asana is not connected.` and notifies nobody.
- Any project admin can add a source for any project the token sees in its workspace. Use a token whose owner sees only what Atlas should import.
- Each source makes one paged call per poll and no per-task reads. At done, a pass makes one story and one update per task. A failed completion is noted on the source and not retried.
- A token in several workspaces reads only the chosen one; connecting again with another `workspace_gid` switches it. The admin enters the gid by hand (a picker would need a second round trip before saving).
- Removing a repo from the project strips it from every Asana source, as for Jira and Linear sources.

## Amendment (2026-11-30): personal sources

Each member provides, once, their own filter on a team's Asana source and picks the team workflow or their own; what it matches imports as Tasks they own, so they run on their own runner. This is Azure DevOps' personal source (ADR 0054 amendment) on Asana, using the per-user OAuth connection (ADR 0057).

- `asana_sources.personal` (migration 054). A personal source's Asana project (+ section, tags) is a scope that imports nothing by itself. Asana has no query language, so each project member (role `member`+) saves a small **filter** in `asana_user_queries(source_id, user_id, filter, workflow_id, watermark, last_sync_*)`: JSON text `{"assignee":"me"|null,"tags":[…],"section":"<name or gid>"|null}` (`AsanaUserFilterSchema` in `@atlas/shared`; strict, at most 10 tags, at least one condition; stored normalized). Atlas lists the source's tasks and keeps those that pass both the source's section/tags and every condition the filter sets. The UI writes the JSON from plain controls (Assigned to me, Tags, Section); nobody types it.
- The member's pass lists with their **own Asana OAuth token**, and `"me"` is their Asana user gid (`connectedAccount(user, 'asana').account_id`, read at connect time). A member who has not connected Asana is skipped (never the org token) and their query records `Connect Asana in Settings → Connections to sync your query.` A member who can no longer own Tasks in the project is skipped likewise. Each query keeps its own watermark and status; the source's message counts the skipped queries. Only a rate limit stops the pass.
- Owner = the member; workflow = theirs, else the source's (`null` = team). One task is one Task: the first query to import it wins (`asana_tasks.owner_user_id` records the importing member) and only that member's pass refreshes it.
- Saving validates by listing the source's tasks once with the member's token; Asana's refusal comes back as a 400. **Test** returns the count, the first 10 (`gid`, `name`) and `owned_by` when someone else already owns the Task. Both list the whole project (Asana has no server-side filter on a project's tasks); fine for the project sizes a team source covers.
- The section picker reads the source project's sections on the org token (`GET /api/asana/sources/:id/sections`): the admin already exposed that project.
- Push for a task imported through a personal filter posts stories and completes the task with that member's token, which now asks for `stories:write` and `tasks:write` (ADR 0057). A grant made before those scopes, a revoked grant, or any other 400/401/403 on that token falls back to the org token for that write; so does a member who has since disconnected.
- The org connection is still required: it supplies the workspace, the Add-source pickers and the fallback writer.
