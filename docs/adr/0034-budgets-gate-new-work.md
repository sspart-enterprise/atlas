# 0034. Budgets Gate New Work

**Date:** 2026-11-11
**Status:** Accepted

## Context

Enterprise admins need to cap AI spend per organisation, project and user. Atlas already has one meaning of "spend": the figure Analytics and the Dashboard show, which is finished agent runs (agent tests left out) plus finished terminal sessions, charged to a user and a project by `runSpendCols` (`packages/api/src/services/budgets.ts`, `monthSpend`). A budget that counted anything else would disagree with the numbers people already look at.

Work in Atlas is long and stateful. A workflow run can park for days waiting on a reply, and while it is parked or running it holds its repo (ADR 0029). A terminal session has no natural end. So "stop at the cap" has to say what happens to work already started, and a cap needs one calendar that every viewer agrees on.

## Decision

Budgets are checked when work starts, beside the licence gate, and never stop running or parked work. The gate is `assertWithinBudget` / `budgetBlock`. It guards a top-level workflow start (`startWorkflowRun`, so manual Start now, the scheduler and the Queue all pass through it), the project run route, and terminal create, standalone and resume. The dispatch pass returns early under an org budget, and skips the one Task, without reporting a failure, under a project or user budget (a scheduled project run's refusal is reported, see Consequences). Sub-task runs, a run's later steps, delivery, `resumeWorkflowRun` and the comment-reply path are not gated: a parked run is work already started and holds its repo, and refusing its reply would also be silent. A paused terminal is the exception and does not resume when over budget, because a terminal has no end.

Spend is the Analytics definition, summed by `spendWhere` with a synthetic scope (org: none; project: that project; user: that user), so there is one meaning of "spend". The month is the calendar month in the org's scheduling timezone (`org_settings.scheduling_timezone`, UTC when unset), through `resolveWindow`. A viewer in that zone sees the same figure on Analytics `window=month`; a viewer in another zone sees Analytics shifted by the zone difference on the first and last day.

Who is charged follows `runSpendCols`: the person who started the run, else the Task owner, else the workflow's run-as user, and the Task's project. One function, `budgetSubjectFor`, defines this and is used by both the start gate and the Queue's wait reason, so the Queue never says "waiting" for a Task the gate would let through, or the reverse. Org, project and user budgets are checked in that order and the first one at or over its cap is reported. User budgets are per named user; there is no default for everyone. A project admin can set their own project's budget; the org budget still caps it.

Alerts go out at 80% and 100% of a budget, once per threshold per month. The tick job claims a threshold with one atomic `UPDATE ... RETURNING` on the `budgets` row (`alerted_month`, `alerted_pct`), so one tick or many send one alert. A jump from under 80% to over 100% sends only the 100% alert. Changing a budget replaces its row, which re-arms both thresholds. Recipients: org budget to org admins; project budget to that project's admins (org admins if it has none); user budget to that user. There is no Settings toggle, since an alert fires at most twice a month, and quiet hours still hold it.

The Queue shows one wait reason per Task, in order: over budget, unmet dependency, repo busy (`task_wait_reasons`, by Task id). It is per Task and not per owner like `RUNNER_WAIT`, because a budget can be per project. The repo-busy and dependency conditions are the same SQL fragments (`repoHolders`, `unmetDeps`, built on `sameRepo`) that dispatch uses, so the Queue, dispatch and manual start agree. (Amended by [ADR 0040](0040-parallel-tasks-per-repo.md): `repoHolders` and `sameRepo` were replaced by `fullRepos` and `repoAtLimitFor`, which count against each repo's `max_concurrent_tasks`.) Eval Tasks never wait for a repo, in dispatch as well as the Queue (a ruling made during the wave; before it dispatch still skipped them).

Shipped with the same wave, recorded here because they share its decisions:

- Dispatch and the Queue order by priority (`urgent`, `high`, `normal`, `low`), then oldest-updated, then id. A Task with no priority ranks as `normal`.
- Bulk queue (`POST /api/workflows/:id/queue`, up to 100 ids) queues the good ids and names each failure (a Sub-task, a done Task, a missing id). An id in a project the caller cannot see fails the whole request with 404. The UI selects Tasks from one project at a time.
- The audit log exports as CSV, for the Action filter currently selected. Cells are quoted and formula-leading values are neutralised. The export is not itself audited, as reading the audit log is not audited.
- Slack is a third notification channel (an incoming webhook). The plan sent Task text raw; it shipped escaping `&`, `<` and `>`, because Slack mrkdwn treats `<!channel>` and `<url|label>` as control sequences and a Task title could spoof them.
- A run receipt is a section of the PR description (`## Run receipt`), not a separate comment. `deliver()` already writes the description and both `openPr` paths rewrite it when the PR exists, so the receipt updates in place with no runner-protocol change (`RUNNER_PROTOCOL_VERSION` stays 2, no runner reinstall). A comment would need a new `git.op`, a bump to 3, and find-or-update logic in two places. Only Task runs get a receipt. It shows cost, visible to anyone who can read the repo, with no switch to hide it. Where the plan would have used the Analytics rollup, the receipt total is the sum of the rows the table shows, so the table and the total never disagree; it can therefore differ from Analytics by terminal-session spend. A run with no cost (Copilot) shows `n/a`; a deleted agent keeps its stamped name.

Rejected:

- A hard stop of running runs: it loses work already paid for and wedges a repo until someone intervenes.
- Reserving an estimate per run: there is no reliable estimate of what a run will cost.
- A per-viewer month: a cap needs one clock, so it is the org's timezone.
- A budget check in the reply and resume paths: see above, work already started is not refused.

## Consequences

- A month can end above its cap by whatever was in flight when it crossed. Work counts when it ends, so a long run started under the cap can finish well over it.
- An admin sees the same reason everywhere: the Queue shows `Over budget: <who>'s monthly budget is used up`, and a refused Start now or terminal create adds `. New work starts next month, or when an admin raises the budget.` The reason carries no amounts, because every Queue viewer sees it and spend is admin-only (Analytics); the 80% and 100% alerts and Admin → Budgets carry them. Raising the budget starts queued Tasks within a tick.
- A due scheduled project run over its project or user budget is consumed, not held, and reported like any failed dispatch (`workflow.failed` to admins, deduped hourly), so a nightly job that did not run says why. An org-level block holds the fire instead, since the pass returns before reading workflows.
- Eval Tasks are gated like any top-level start although their spend is not counted.
- The alert is claimed before it is created; if creating the notification fails, that threshold's alert is lost for the month (logged).
- The Queue sums spend once per distinct user and project pair with a budget; cheap now, worth grouping if an org sets hundreds of budgets.
- Migrations 011 (`budgets`) and 012 (Slack) landed; `admin/budgets` is one new lazy admin route.
- **Known limit: runs with no reported cost count as $0.** A run whose CLI reports no dollar figure stores `total_cost_usd` NULL (shown `—` or `n/a`) and `monthSpend` sums it as 0. This covers Copilot and, since ADR 0038, every OpenAI Codex run: Codex reports tokens only, so budgets do not cap Codex spend. Pricing Codex tokens would invent a figure for users who pay through a ChatGPT plan. A Codex login on a shared runner is spent by every project that uses the runner and is not capped by budgets; tokens are visible in Analytics. Follow-up: a token-denominated cap, or an org setting that keeps Codex off shared runners.
