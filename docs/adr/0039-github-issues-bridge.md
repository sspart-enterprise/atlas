# 0039. GitHub Issues Bridge

**Date:** 2026-11-11
**Status:** Accepted. Relates to [ADR 0016](0016-jira-bridge.md) (the Jira bridge).

## Context

The Jira bridge (ADR 0016) turns Jira issues into Atlas Tasks and reports progress back. Teams whose requirements live in GitHub Issues asked for the same thing. GitHub Issues is the second tracker; Linear is not being built.

The campaign row asked for `composeTaskDescription`, the status push and the transition to done to move behind one tracker interface. Reading `jira-sync.ts` showed they are not generic: `composeTaskDescription` reads Jira field shapes (issue type, fix versions, issue links, sub-tasks, wiki markup, attachments); `push` is built around ADF documents, the comment digest, `jira_status_map` transitions and `rememberJiraStatus`; `transitionToDone` uses Jira's transitions API, while GitHub's equivalent is one `PATCH`. What the two trackers really share is small: the scheduler's tick contract, quoting untrusted text at the trust boundary, the milestone wording, "which PRs does this Task have", and "this workflow takes Tasks in this project". Only those moved, to `services/tracker-common.ts` (`TrackerBridge`, `quoteUntrusted`, `milestoneLine`, `taskPullRequests`, `assertTaskWorkflow`). The Jira bridge is otherwise unchanged.

## Decision

A new bridge, `services/github-issues-sync.ts`, beside the Jira one, with no AI in it.

1. **Connection = the repo's own credential** (`project_repos.credential_id`, PAT or GitHub App, through `credentialsService.getToken`). There is no per-user GitHub connection. A repo with no server credential (runner-only setups) cannot have a source; creating one is refused with a message that says how to fix it. Polling through a user's runner would need a protocol change and a laptop that is online.
2. **A source = one repo + 1–10 labels + an optional workflow.** An open issue carrying *every* label is imported. At least one label is required: on a public repo anyone can file an issue, but only people with triage rights can label it, so the label is the approval. There is no free-text search query (GitHub's search API allows 30 requests a minute and 1,000 results).
3. **The source's creator owns the Tasks it imports**, as with Jira, because a Task runs on its owner's runner.
4. **Atlas closes the issue when the Task is `done`** (`state_reason: completed`), like Jira's transition to Done. Not `Fixes #n` in the PR body: that closes at merge, before the Task owner has verified, does nothing for workflows that push without a PR or merge into a non-default branch, and needs an engine change. The "ready for review" comment carries the PR URL, which GitHub turns into a cross-reference on the issue.
5. **Comment-back is milestones only**: queued, in progress, waiting on the owner, ready for review (+ PRs), done (+ PRs). A draft Task posts nothing (Atlas writes when it acts). There is no digest of Task comments (Jira has one): agent chatter does not belong on a possibly public issue.
6. **GitHub → Atlas follow is one rule:** an issue closed on GitHub while its Task is `draft` or `ready` moves the Task to Draft (unqueued) with a notification. A Task already being worked is left alone. Reopening on GitHub does nothing. Atlas's own close sets the row's `state` to `closed` first, so the next poll does not read it back as "closed on GitHub".
7. **Text is imported only before work starts.** Title, body and trusted comments are a snapshot refreshed while the Task is `draft`/`ready` (unless edited in Atlas). After that nothing more is imported; the Task links to the issue.
8. **Trusted comments only:** a comment is imported only when its `author_association` is `OWNER`, `MEMBER` or `COLLABORATOR`, and never one Atlas posted (`posted_comment_ids`). An issue whose *author* is not one of those is never refreshed after import, so an outsider's text is frozen **at import, not at labelling**: an edit the author makes between the label and the next poll (up to 5 minutes; GitHub tells the author when their issue is labelled) is what gets imported. Every piece of issue text in a Task description goes through `quoteUntrusted`.
9. **Polling, fixed at every 5 minutes per source** (`GITHUB_POLL_MINUTES`). No webhooks (the server is often not reachable from GitHub). No interval setting. The watermark is the time a pass *started*, minus 2 minutes, so an issue updated during a long pass is listed again.
10. **The UI lives on the project's existing `?tab=jira` tab**, whose label becomes `Trackers`. The tab key stays `jira` so links keep working.
11. **Out of scope:** Linear, issue attachments and images, assignee and milestone mapping, and status mapping (GitHub has only open and closed).

The scheduler's `jira` job is renamed `trackers` (nothing outside a log prefix used the name) and calls `tick(now)` on each bridge (`satisfies TrackerBridge`) in its own try/catch, before dispatch. Each bridge has its own in-process lock, so its tick and its project's "Sync now" (`POST /api/projects/:projectId/github-issues-sync`, project admin) never overlap.

## Consequences

- A new or changed issue reaches Atlas up to 5 minutes later; "Sync now" pulls at once. Milestone comments go out on the next one-minute tick.
- Cost per source per poll: one list call (up to 5 pages of 100), plus one comments call for each changed issue that has comments. Pushing costs one call per milestone, plus one to close at done. A rate limit stops the pass and says so once; the next poll retries.
- The label is the trust gate. Whoever can label an issue can put work in front of an agent; the text stays quoted, and an outsider's issue is frozen at import.
- **An outsider's text is frozen at import, not at labelling.** Edits made between labelling and the next poll are imported. A maintainer who labels an outsider's issue should re-read it on the Task before queueing work, or use a source with no workflow so each import waits for someone to pick one.
- **Comment-back is limited to the issue's own repo.** The ready-for-review and done comments list only pull requests in the issue's repo, so a private sibling repo's PR URL never reaches a public issue. The queued comment names the source's workflow; on a public issue that name is public.
- **Deleting a source does not stop comment-back or close-on-done** for the issues it already imported: the push keys on the issue's repo, not on its source (as with Jira). Their Tasks keep commenting until done, and close the issue then. To stop that, unlink the repo, or delete or finish the Tasks.
- **A source skips while its owner cannot own Tasks in the project** (inactive, or neither org admin nor a project member/admin: the same rule as reassigning a Task). Its failure notice goes to the project's admins.
- **The Task title carries the raw issue title** (`[<repo>#<n>] <title>`, unquoted). On a public repo an outsider writes that title and a maintainer approves it by labelling; it reaches the agent prompt as the Task title. The description's quoting does not cover it.
- Runner-only repos (no server credential) cannot use the bridge.
- The issue closes when the Task is done, not when the PR merges. A failed close is reported on the source and not retried (retrying would re-post the final comment).
- `UNIQUE (github_repo, number)` is global: a repo linked to two projects imports each issue into the first source that sees it only.
- **A repo unlinked and linked again strands its old rows.** `github_issues.repo_id` is `ON DELETE SET NULL`; those rows keep their `(github_repo, number)` but match no source, so the issues are neither refreshed nor re-imported and their Tasks are not pushed.
- **One bad issue stalls its source.** An error on one issue (for example its comments call failing) ends that source's pass; the issues after it in the list wait until that issue goes through.
