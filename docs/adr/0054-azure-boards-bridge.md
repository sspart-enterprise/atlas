# 0054. Azure DevOps Boards Bridge

**Date:** 2026-11-21
**Status:** Accepted. Unverified against a real Azure DevOps organization (see the checklist below). Relates to [ADR 0046](0046-linear-bridge.md) (the Linear bridge, which this one copies), [ADR 0039](0039-github-issues-bridge.md) (the GitHub Issues bridge, whose rules both follow) and [ADR 0042](0042-git-providers.md) (the issue-bridge engine it does not use).

## Context

Teams that plan in Azure DevOps Boards asked for what Jira, GitHub Issues, GitLab Issues and Linear already have: a work item becomes a Task, and the work item follows the Task to done. Azure DevOps is close to Linear in shape: one organization-wide credential instead of a repo's, a planning scope (a project and an area path) instead of a repo, a stable id, and named states instead of open/closed. The issue-bridge engine (`issue-bridge.ts`) is built around one repo at every step, so, as for Linear, fitting it to Azure DevOps would mean generalising it and touching GitHub and GitLab. `services/azdo-sync.ts` is therefore a copy of `services/linear-sync.ts`, with the differences below. It reuses `composeImported`, `ownerEligible`, `sameFailure`, `summarize`, the poll interval and `trackerLock`.

## Decision

1. **A personal access token, not an OAuth app**, set by an org admin together with the organization URL (`https://dev.azure.com/<org>` or `https://<org>.visualstudio.com`; any other URL is refused, so the token never goes to another host). Requests use Basic auth `base64(':' + PAT)`, `api-version=7.1`, and `X-TFS-FedAuthRedirect: Suppress`.
2. **One token per org**, sealed with `seal()` in `org_settings.azdo_token_enc`, with `azdo_org_url` and `azdo_key_owner`; only `IAzdoConnection` is returned. Saving probes `_apis/connectionData` and stores `authenticatedUser.providerDisplayName`. A bad PAT often answers 203 with an HTML sign-in page, or a 302 to sign-in, rather than 401: the client never follows a redirect and treats 401, 403, 203, any 3xx and any non-JSON 2xx as `credentials_invalid`. A token Azure DevOps refuses is not saved. Setting or clearing it is audited as `org.update` with `set`/`unset` only.
3. **A source is one Azure project, one area path, 1–10 work item types (default Task, Bug, User Story), a done state (default Closed), an optional workflow and 1–20 repos.** The area and the type are the approval, as the label is for Linear. The source's creator owns the Tasks it imports. Unlike Linear, saving a source checks the area against the project's areas and the done state against every type's states, because a typo would otherwise import nothing without saying so. The pickers are `azdo-projects`, `azdo-areas` and `azdo-states` (the states every chosen type has).
4. **Import filter:** WIQL `TeamProject = @project AND AreaPath UNDER '<area>' AND WorkItemType IN (…)`, then on a first sync `State NOT IN ('Closed', 'Done', 'Removed', <done state>)`, and on later polls `ChangedDate > watermark − 2 min` in any state, so a move to done is seen (`timePrecision=true`, single quotes doubled). The fields are read 200 ids at a time with `errorPolicy=omit`. The watermark follows Linear's rule.
5. **No comment import and no trust flag.** Azure DevOps has no guest users who can write work items, and the area is the approval, so every work item is trusted for refresh. Only `System.Description` is read. It is HTML, turned into plain text (tags dropped, breaks and list bullets kept, entities decoded, no new dependency) and then quoted like all tracker text.
6. **Text is refreshed only while the Task is `draft` or `ready`, and only if it was not edited in Atlas** (ADR 0039 decision 7).
7. **Status mapping is two rules.** At `done`, the work item is set to the source's done state (json-patch on `System.State`). A work item moved to a finished state (the three defaults plus the done state, ignoring case) while its Task is `draft` or `ready` moves the Task to Draft and notifies. Every other change is stored and ignored.
8. **Milestone comments** use `milestoneLine` and list every PR of the Task, as Linear's. Azure DevOps comments are HTML, so the text is escaped and the Task id is bold.
9. **Polling every 5 minutes, no webhooks** (ADR 0039 decision 9).
10. **Rows are keyed by the work item id**, which is unique in the organization and kept when the item moves to another project. The row stores `System.TeamProject`, because comments are posted under the project; a move refreshes it and the Task's link. A row whose source was deleted is claimed as Linear's is.
11. **A 429 is `rate_limited`.** Retry-After goes in the error's `details`, not its message, so the failure text repeats and the owner is notified once per streak. A rate limit ends the pull loop and the push pass.
12. **UI:** a fifth card on the Trackers tab (`?tab=jira`). An org admin connects on that card. The Task's link shows as `AB#<id>` under **Azure DevOps**.
13. **Test override** `ATLAS_AZDO_API_URL` replaces the org URL, under the shared loopback-only, test-run-only guard (`testApiBase`).

The pass takes the advisory lock `atlas:trackers:azdo`. The client times out after 15 s and scrubs the token and its Basic form from every error message.

## Verify against real Azure DevOps

Nothing is verified yet. The client was written from Microsoft's REST 7.1 reference with no organization available. On a real organization, check:

- A1: Basic `:<PAT>` with `X-TFS-FedAuthRedirect: Suppress` is accepted, and a revoked PAT answers 401 (or 203 / 302, which the client also treats as refused).
- A2: `GET _apis/connectionData?api-version=7.1-preview` returns `authenticatedUser.providerDisplayName`; if it needs another api-version, change it in `connectionData`.
- A3: `GET _apis/projects?$top=500` lists the projects; an org with more needs `continuationToken` paging.
- A4: `GET {project}/_apis/wit/classificationnodes/areas?$depth=5` returns the root named after the project, and the paths built from node names match `System.AreaPath`.
- A5: `GET {project}/_apis/wit/workitemtypes/{type}/states` lists state names for Task, Bug and User Story (Agile), and Product Backlog Item (Scrum).
- A6: `POST {project}/_apis/wit/wiql?timePrecision=true` accepts the query with `UNDER`, `IN`, `NOT IN` and an ISO timestamp in `ChangedDate > '…'`, and returns `workItems[].id`.
- A7: `GET _apis/wit/workitems?ids=…&fields=…&errorPolicy=omit` returns `fields` with `System.CreatedBy.displayName`, and a null for a deleted id. Asking for a field the process lacks must not fail the batch.
- A8: Bugs in the Agile and CMMI processes keep their text in `Microsoft.VSTS.TCM.ReproSteps`, not `System.Description`, so they import with no description today. Decide whether to read that field too.
- A9: `POST {project}/_apis/wit/workItems/{id}/comments?api-version=7.1-preview.4` with `{ text }` renders the HTML (`<b>`), and a comment on a deleted item answers 404.
- A10: `PATCH _apis/wit/workitems/{id}` with `application/json-patch+json` sets `System.State`, and a state the type lacks answers 400 (noted on the source, not retried).
- A11: a 429 carries `Retry-After`, and the `X-RateLimit-*` headers are worth honouring.
- A12: the html link `{org}/{project}/_workitems/edit/{id}` opens the item, including after it moves project.
- A13: a `*.visualstudio.com` org URL works for every call above.

## Consequences

- A work item reaches Atlas up to 5 minutes after it is created under the area. **Sync now** pulls at once.
- Comments appear as the PAT's owner. A PAT expires (at most a year): the next pass fails with the credential message and notifies once per failing streak. Disconnecting on purpose shows `Source skipped: Azure DevOps is not connected.` and notifies nobody.
- Any project admin can add a source for any project the PAT can see. Use a PAT whose owner sees only the projects Atlas should import from, with the Work Items (Read & write) and Project and Team (Read) scopes.
- Each source makes one WIQL call per poll plus one fields call per 200 matching items; saving a source makes one call for projects, one for areas and one per type for states.
- The done state is the source's, so a work item moved to another project is set to its old source's done state; if that project lacks the state, the failure is noted on the source and not retried.
- A milestone comment Azure DevOps refuses is retried up to 5 times (`azdo_issues.push_failures`); a comment on a deleted work item is given up at once.
- Removing a repo from the project strips it from every Azure DevOps source's repos.
