# 0035. Shared Runners

**Date:** 2026-11-11
**Status:** Accepted. Amends [ADR 0032](0032-atlas-enterprise-multi-user.md).

## Context

Under ADR 0032 a queued Task ran only on its owner's online `atlas-runner`, with that person's git, `gh` and AI-CLI logins. A Task whose owner had closed their laptop waited, however long, and a Task with no owner never ran. Customers asked for always-on machines (a server or a container) that keep the queue moving at night and pick up ownerless work, without handing those machines anyone's personal logins.

## Decision

A **shared runner** is a `runners` row with `user_id` NULL (migration `014_shared_runners.ts`). It is the same `atlas-runner` program and protocol (`RUNNER_PROTOCOL_VERSION` stays 2), packaged for headless machines as a Docker image and a systemd unit (`deploy/runner/`, `docs/guide/install.md`).

1. **PRs from a shared runner are authored by the account logged in on that machine** (a bot), commits carry that machine's git identity, and AI usage bills to that machine's key. Atlas still records the run against the Task and its owner: `workflow_runs.started_by_user_id` is the owner and the run token acts as the owner, unchanged.
2. **Shared runners are off per project until an org admin turns them on** (`projects.shared_runners`, default false). Only an org admin may change it, not a project admin (`PATCH /api/projects/:id` calls `requireOrgAdmin` when the body carries `shared_runners`). No per-team or per-runner allow-list.
3. **Which work may use a shared runner:** queued Tasks, a manual Start now of a Task, and scheduled project runs, all through `runnerFit` (`services/runner-exec.ts`). **Never:** terminals, Run-now, agent tests, manual memory regeneration, reveal, the folder picker; these go through `userRunner`, which reads only the caller's own runners. A manual project-level run (no Task, including the AI-readiness scaffold) also needs its starter's own runner. Memory regeneration that follows a run uses that run's runner, shared or not.
4. **Owner first:** among runners that can take the Task and have a free slot, the owner's always wins over a shared one, then fewest running Tasks. A busy owner runner does not hold the Task back when a shared one is free.
5. **A Task with no owner** runs on a shared runner when its project allows them; otherwise it waits with "no runner online".
6. **Labels are set by org admins only**, on any runner (`PATCH /api/admin/runners/:id`, or at approval for a shared runner). A workflow's `runner_labels` must all be on the runner; otherwise the Task waits with "no runner labelled X". Labels steer; they are not access control (a project admin can type any label on a workflow).
7. **`max_parallel_jobs` means Tasks running at once on the runner** (top-level workflow runs in `running`). Interactive work never counts against it and is never limited by it. Org admins can edit it, 1–32; the UI calls it "Tasks at once".
8. **Members do not see shared runners** on My runners (`GET /api/runners` lists the caller's own). Org admins see them on Admin → Runners. The Queue's wait reason is how a member learns a Task is waiting.
9. **Headless registration reuses the device code.** `atlas-runner configure` prints the link and code to stdout (`docker logs`, the SSH session) and waits 10 minutes; an org admin opens the link on any machine and ticks "Shared runner" (`POST /api/runners/approve` with `shared: true, labels`; a member gets 403 and the code stays pending). No registration token, no new endpoint. Approving a shared runner under a name that already exists rotates that row's token and disconnects the old process.
10. **PR state for a repo with no server credential** is read through the owner's runner, else through the runner that ran the Task's latest top-level run (a shared one), when online. This read can reach a shared runner after the project's switch is turned off; it is a read-only `gh pr view` on a machine that already held the code.
11. **CLI availability** (`/api/cli/availability`) also counts online shared runners, so a member with no runner of their own is not told every CLI is missing.
12. **Workflow export bundles do not carry `runner_labels`**; labels are install-specific, and an imported workflow starts with none.
13. **`configure`'s last line** is `Runner "<name>" is connected. Config: <file>` (it said "connected to your account", untrue for a shared runner).

## Consequences

- **Authorship and credentials depend on which runner took the Task.** Because of Decision 4, in a project with shared runners on, the same owner's Task is authored by the owner when their runner has a free slot and by the shared machine's bot when it does not. The git identity, the `gh` account that opens the PR, the AI key that pays, and the machine that receives the job's secrets all follow from momentary load, not from a setting. Reviewers then see a bot author; the Task, its owner and the run are named in Atlas (and in the PR receipt from Wave 1). A project that needs every PR under its owner's name keeps the switch off.
- **AI usage on a shared runner bills to that machine's key.** Atlas budgets and cost reports still count it against the Task's project and owner.
- **Secrets go to the machine.** Every project with shared runners turned on sends its job secrets (setup scripts with secrets substituted, the redaction list) to that machine. Until Wave 3 narrows the redaction list, that list is the project's and the org's full secret set (`secretValues`).
- **No isolation between allowed projects on one machine.** All allowed projects share one OS user on a shared machine. A Script step or agent from one can read another's clones there and the machine's GitHub and AI credentials. So: only an org admin turns a project on; give the bot account access to those projects' repos and nothing more; put projects that must not see each other on different installs. Labels do not separate projects.
- **No interactive access.** Nobody opens an Atlas terminal, Run-now, agent test, folder picker or reveal on a shared runner (404 "Runner not found" when one is named). Step output and transcripts are stored on the server and follow project roles as before. The CLI's own transcript files and the worktrees on the machine are readable by whoever administers it.
- **A shared runner depends on no user.** Deactivating whoever approved it changes nothing (`runnerByToken` admits a NULL owner; `revokeRunnersOf` never matches it). Only an org admin revokes or relabels it, and each change is audited: `runner.register` with `detail.shared` and `detail.labels`, `runner.update`, `runner.revoke`, `project.shared_runners`.
- **Not done:** per-team or per-runner project lists, admin alerts when a shared runner goes offline, runner pools, autoscaling and priorities. Admin → Runners shows status; add the rest when a customer asks.
- **Verified by** `runner-process.e2e.ts` ("completes a Task on a shared runner while its owner's runner is offline": real runner processes, the commit author is the shared machine's identity, a terminal on the shared runner is 404), with unit coverage in `runner-exec.test.ts`, `routes/runners.test.ts`, `routes/projects.test.ts`, `external-links.test.ts` and `e2e/pages/runners.spec.ts` (golden path G12).
