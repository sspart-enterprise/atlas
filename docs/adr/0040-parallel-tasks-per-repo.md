# 0040. Several Tasks per Repo, Merged Before the PR

**Date:** 2026-11-11
**Status:** Accepted. Supersedes the first decision of [ADR 0029](0029-one-task-per-repo-and-idempotent-resume.md) ("one Task at a time per repo"); amends [ADR 0034](0034-budgets-gate-new-work.md)'s naming of the repo-busy SQL.

## Context

ADR 0029 limited every repo to one Task at a time after Apple Shop ran five Tasks in parallel on one repo: each branch changed the same files, the pull requests could not merge with each other, and each needed a hand-merged replacement. The limit fixed the conflicts and cost throughput. Teams whose Tasks rarely touch the same files asked for parallel Tasks back, and the conflicts that remain need handling before the PR is opened, not after.

## Decision

1. **A per-repo limit.** `project_repos.max_concurrent_tasks` (migration 020, 1–10, default 1) replaces the fixed "one". A Task starts only while each of its repos has fewer than that many other top-level runs `running` or `waiting_for_owner`. A parked run keeps its slot (ADR 0029's rule, kept). A multi-repo Task waits until every one of its repos has a free slot. `workflows.max_parallel_runs` still applies: both limits must have room. Eval Tasks stay exempt both ways.
2. **One condition for every path.** Dispatch (`oldestReadyItem`), a manual start or Continue (`startWorkflowRun`), the Queue's wait reason (`dispatchBlockers`) and CI follow-through (`repoAtLimitFor`) share one SQL fragment, `fullRepos` (built on `effectiveRepos`). It replaces `repoHolders` and `sameRepo` that ADR 0034 names. "`<repo>`: N Tasks are already running there" counts parked runs too, since they hold slots. When several of a Task's repos are full, the one named is the one whose oldest holder started first, so at limit 1 the message names exactly the Task it named before.
3. **End merges the default branch before the push.** When a delivery opens or updates a PR and the repo's limit is above 1, `deliver()` fetches the default branch and runs `git merge --no-edit origin/<base>` in the Task's checkout (`syncWithBase`, `services/sync-base.ts`), before the "has changes" check and the push. It is a built-in step, not a workflow node: a node would have to be added to every workflow, and raising the limit on a repo whose workflow lacked it would bring the conflicting PRs back.
4. **Merge, not rebase.** A Task branch is usually on the remote before End (`push_upstream` publishes it at checkout; a continued Task already has a PR). A rebase would rewrite those commits and need a force-push onto a branch under review. A merge is one commit, pushes fast-forward, and shows a conflict once. Teams that squash-merge never see it.
5. **Only above limit 1.** At the default limit delivery is exactly as before; a branch that conflicts with a moved default branch still opens a PR GitHub marks as conflicting. Merging at every limit is a separate, later decision.
6. **A conflict parks the run for the Task owner.** The merge is aborted (no `MERGE_HEAD`, no conflict markers) and nothing is pushed for that repo; the run parks at End as `delivery_failed` with the conflicting files (up to five, then a count), where the checkout is (`on the server, <path>` or `on runner <name>, <path>`) and the command to run there. The owner merges by hand, commits and resumes. Before it commits leftovers, End refuses a merge the owner has not finished: unresolved paths, a `MERGE_HEAD`, or conflict markers since `origin/<base>` (`git diff --check`) park the run again with what is left, so conflict markers are never committed and pushed. Resuming a run parked at End does not re-provision the checkout, so the rebase `ensureWorktree` does on other resumes never undoes that manual merge. No agent resolves conflicts. A fetch that fails parks the same way, with git's message (credentials embedded in a remote URL are masked).
7. **A clean merge is pushed without re-running the workflow's Script steps.** The PR's own CI checks the merged result; sending the run back to its gates needs a rule for "which step" the graph does not give.
8. **Git identity and runners.** Locally the merge uses the repo's credential config, as the push does, so the merge commit is authored by the credential's `[user]`. On a runner it goes through `git.op exec` (no protocol change); its output is masked on the server with every org and project secret, as `runnerGitOp` masks a failed job. When no identity is configured (the headless runner image), only the merge is given `Atlas <atlas@localhost>`.
9. **Left alone:** `push_to_default` workflows (their push already rebases on a non-fast-forward), workflows that keep the work local or push without a PR, and stop/cancel delivery (`deliver({ openPr: false })` does not merge).

## Consequences

- Throughput per repo is the admin's choice. Conflicts between parallel Tasks stop at End for the owner instead of reaching GitHub.
- PRs from repos above limit 1 can contain merge commits.
- Atlas does not re-verify a clean merge; CI on the PR does.
- A multi-repo Task whose second repo conflicts has already pushed and opened the PR of its first. Resuming re-pushes (already up to date) and finds the existing PR, so nothing is duplicated.
- Several Tasks in one clone fetch the default branch under each other. Because the merge runs before "has changes" compares against `origin/<base>`, an untouched repo of a multi-repo Task still counts as unchanged.
- A manual start racing a dispatch pass can exceed a repo's limit by one (it could at limit 1 before). A transactional lock is left for a later wave.
- When the remote Task branch moved during the run (for example GitHub's "Update branch" on the open PR), the push's non-fast-forward fallback (a plain `git rebase origin/<branch>`) drops Atlas's merge commit and replays the default branch's commits as the Task's own, so the PR shows them or the rebase parks. Follow-up: make that fallback a merge, or `--rebase-merges`.
- Several Tasks in one repo share the runner's (or server's) ports and databases their setup scripts use; a repo above limit 1 needs setup scripts that do not collide.
- The other three decisions of ADR 0029 (idempotent resume, no git-history tests, Atlas artifacts out of commits) stand.
