# 0058. Work visibility scope

**Date:** 2026-11-30
**Status:** Accepted. Extends the spend scope (owner ruling 2026-10-29) from spend to every item and run.

## Context

Project membership decided what you could read. Every member of a project saw every Task, run, transcript, queue row and count in it. The owner's ruling: "if user A logs in he can only see his metrics and his items. When admin logs in he can see everyone's data. Why does user A need to see and monitor agents' work for user B?"

Analytics already had that rule for spend (`spendScope` / `spendWhere` in `services/authz.ts`): your own spend, plus every project owned by you or by someone below you in the reporting line (`users.manager_id`), with org admins seeing everything.

## Decision

**One scope for work and spend.** `spendScope` is renamed `workScope`. `spendScope`, `spendWhere` and `ISpendScope` stay as aliases. A member's scope is:
- their own Tasks (`items.owner_user_id`; a sub-task follows its Task's owner);
- their own runs: an agent run's `triggered_by_user_id`, else its Task's owner (`runSpendCols`); a workflow run's item owner, else `started_by_user_id` (`workflowRunWorkCols`);
- everything in projects that they, or anyone below them in the reporting line, hold `admin` on.

Org admins, and runs nobody started, see everything. A run token reads as its run's user. Project visibility (`visibleProjectIds`) still applies first, so the work scope only ever removes rows.

**Lists and metrics** add `workWhere(scope, ...cols)` next to their project filter. This covers Tasks, sub-tasks, labels, the issue tree, search (items and transcripts), the Queue, the dashboard (KPIs, pipelines, In motion, Today's pass, agents running), every count (sidenav, queue-by-agent, task stats, project counts, project task summary), run lists (`/api/run`, agent runs, commit verifications, workflow runs), project health and the project analytics drill-down. Services default to `null`, so dispatch and the engine see everything as before.

**Detail and writes** are checked in the route table. An `IProjectRule.scope` resolves the item's or run's owner and project. Below project admin, `assertInWorkScope` answers **404**, as it does for a project you are not in: you cannot learn the row exists. Reads and writes are both covered: item, sub-task, comments, links, attachments, activity, reply, workflow runs, agent runs, diffs, transcripts, start/stop/queue. A project-less row (an ad-hoc run) is checked too.

**SSE.** `itemScope` and `runScope` return `{ work: { ownerUserId, projectId } }`. That reaches the owner, streams whose `workProjects` hold the project, and org admins. So another member's live agent output and run completions no longer reach you. `workflow_run_updated` for an item's run follows the item.

**Web.** Nothing changed. Members just get fewer rows, and no page had a team or everyone filter to hide.

## Consequences

- An unowned Task (no `owner_user_id`) is visible only to project admins.
- A project `viewer` who owns nothing sees an empty project.
- Create-time `counts_changed` pings still go project-wide (ids only). Ceiling: a member's client refetches counts when someone else creates a Task. (Run status pings closed in the amendment below.)
- A manager's reporting-line reach is through projects their reports *admin*, as for spend. A report's own Tasks in a project the report merely belongs to are not included.
- A change to `users.manager_id` does not refresh open SSE streams. They pick it up on reconnect.

## Amendment: run live events, 2026-11-30

`run_queued`, `agent_status` and the setup-result event were still sent with `projectScope`, so every project member's client heard about everyone's runs. They now use `runStartScope(triggeredBy, itemId, projectId)` in `services/sse-streams.ts`: who triggered the run, else its item's owner (`itemScope`), with the project's admins, the same audience as `runScope` but without needing the run row. `agent-runner.ts` and `agent-runner-remote.ts` compute it once per run and reuse the promise so the run's events keep their order. Run-now's `run_queued` in `routes/run.ts` is sent after its INSERT and uses `runScope(runId)`. Covered in `routes/events.test.ts`.

The task list's Reporter / Assignee chips (`TaskTable`, `MobileTaskList`) now name each row's Task owner (`owner_user_id`), not the viewer, since an admin's list holds other people's Tasks.
