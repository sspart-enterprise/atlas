# Campaign: Atlas Enterprise-Ready

## Context

My rating put Atlas at about 6.5/10 against Factory and the GitHub stack (both about 8). Atlas already wins on deterministic workflows, data control and engineering quality. It loses on reach: work stops when a laptop closes, there is no spend control, only three CLIs, GitHub.com and Jira only, a single API replica, and no easy way to try it.

This campaign closes those gaps in six waves, ordered so that each wave removes the next thing a buyer would refuse on. You skipped the questions, so the order and the cuts below are my calls; change any of them.

This file is the campaign, not the implementation plan. Each wave gets its own detailed plan and ADR before any code is written.

## Rules for every wave

- One branch and PR (or a few) per wave; each item gets a detailed plan first.
- `packages/shared` is protected: each wave's plan lists its shared changes, and approving that plan is the approval.
- `.agents/` docs are updated in the same change (AGENTS.md self-update rule).
- Tests: the changed files' tests plus one e2e spec per item; the full release-readiness gates run once at the end of each wave.
- Smallest version that works. Anything listed under "Not doing" stays out until a customer asks.

## Wave 0 — Truth (small)

Make what exists correct before adding to it.

| Item | Where |
|---|---|
| Fix stale docs: onboarding wizard, MCP "401 until P4", missing `runner`/`mcp` packages, SQLite wording, cut-off sentence | `README.md`, `AGENTS.md`, `.agents/coming-soon.md`, `.agents/architecture.md:26,323`, `.agents/api-surface.md:84,86,164`, `.agents/data-model.md:37` |
| Delete the prompt-toolbar stub row (the toolbar no longer exists) | `.agents/coming-soon.md`, `.agents/pages/16-agent-detail.md:152` |
| Wire "Create from search" to the existing Task form | `packages/web/src/pages/Search.tsx:138`, `TaskNew.tsx:59` (add `?title=`) |
| Manual run start bypasses the one-Task-per-repo rule | `routes/workflows.ts:235` → reuse the repo-busy clause from `oldestReadyItem` (`workflow-engine.ts:1684`) |
| Queue page can show a "next" Task that dispatch will skip | `services/workflow-queue.ts:44,96` — share one query with `oldestReadyItem` |
| Runner code branches on raw `cli` instead of `CLI_DIALECT` | `packages/runner/src/agent-run.ts:116`, `terminal.ts:170`, `probe.ts:9` |
| `audit_log.runner_id` is never written | `services/audit.ts:8` |

## Wave 1 — Control (medium)

What an admin asks for in the first meeting.

1. **Budgets and spend alerts.** Monthly cap per org, project and user. New `budgets` table; one `assertWithinBudget()` placed beside the existing licence gate (`assertLicenseWritable` call sites and `dispatchPass`, `workflow-engine.ts:267,1014,1734`; `routes/run.ts:41`; `routes/cli-sessions.ts`). Spend is summed through the existing `spendScope`/`spendWhere` (`services/authz.ts:103`). Over budget blocks new work and never kills a running run. Alerts at 80% and 100% go through the existing notifications service. The Queue shows "over budget" using the existing `RUNNER_WAIT` reason pattern.
2. **Priority queue.** Add a `CASE` on `items.priority` ahead of `updated_at` in the shared query from Wave 0.
3. **Bulk queue.** One endpoint that loops `workflowsService.setItemWorkflow`; multi-select on the Tasks page.
4. **Audit export.** CSV download on `GET /api/admin/audit` reusing `listAuditPage`. No SIEM streaming yet.
5. **Slack notifications.** `transports/slack.ts` (about 30 lines, reuses `notify_webhook_enc`); make `channelConfigured` call `transports[provider].isConfigured` so the provider list lives in one place.
6. **Run receipt on the PR** (my suggestion, a differentiator). Post a PR comment listing the agents, models, gates passed and cost for the Task. All the data already exists (`agent_runs`, `item-cost-tree.ts`); the PR is already opened by `openPr` in `packages/runner/src/git.ts:167`.

## Wave 2 — Always-on (large)

The biggest gap: a Task runs only on its owner's online machine.

- **Shared runners.** `runners.user_id` becomes nullable, add `labels text[]`; an admin-approved variant of the device-code flow (`services/runners.ts`, `routes/runners.ts:40`); widen the owner filter in `runnerFit` and `userRunner` (`services/runner-exec.ts:133,187`); a rule for owner-less runners in `services/principal.ts`.
- **Workflow targeting.** A workflow can require labels; match inside `runnerFit`'s `missing()`.
- **Headless packaging.** A Docker image and a systemd unit for `atlas-runner`, documented in `docs/guide/install.md`.
- **Fallback rule.** A Task goes to its owner's runner first, then to a fitting shared runner.
- Also make `max_parallel_jobs` mean one thing (it counts runs in `runnerFit` and jobs in `userRunner`).

Decision needed in this wave's plan: a shared runner uses its own machine logins (a bot GitHub account and an org AI key), so PRs from it are authored by the bot, not the Task owner.

## Wave 3 — Trust (medium)

What a security review will ask.

1. **Secret scoping.** Today every runner gets every org and project secret value in the `redact` list (`services/runner-exec.ts:89`). Send only the secrets actually substituted into that job (`secret-substitution.ts`); an unreferenced secret cannot appear in output, so it needs no masking.
2. **OIDC groups that work with real IdPs.** Request a `groups` scope, configurable claim name, userinfo fallback (`services/oidc.ts:111,138`).
3. **Group → team mapping.** `teams.idp_group` column; sync `team_members` inside `provision()` (`oidc.ts:126`); a `setMember` variant that audits without `req` (`services/teams.ts:81`). Removes the last row in `coming-soon.md` that matters.
4. **GitHub Enterprise Server.** One base-URL setting threaded through `external-links.ts:19,67`, `github-app-tokens.ts:106`, `credentials.ts:456`, `shared/src/schemas/index.ts:686`, plus `GH_HOST` on the runner.
5. **Start the customer pilot here.** Real IdP, corporate proxy, GHES and load are the "last 5%" in `.agents/release-readiness.md` that cannot be proven in-house.

## Wave 4 — Reach (large)

1. **Dialect adapter, then Codex CLI.** Today each dialect is an if/else in about 15 files. First extract one adapter per dialect (build argv, parse trace, parse cost, transcript path) used by both `packages/runner/src/agent-run.ts` and `services/agent-runner.ts`; then add Codex as the third adapter. Gemini follows the same path if wanted.
2. **Parallel Tasks per repo.** Turn the repo-busy clause into a per-repo limit (default stays 1) and add a "rebase onto default branch before PR" step, which is the problem ADR 0029 was avoiding. Supersedes ADR 0029.
3. **GitHub Issues as a second tracker.** Pull the generic parts of `services/jira-sync.ts` (scheduler hook, `composeTaskDescription`, status push, transition to done) behind one interface with two implementations. Needs a new external link kind and an amendment to the "no tracker links" rule (`AGENTS.md:130`).
4. **Email notifications.** `nodemailer`, org SMTP settings encrypted like the OIDC secret, recipient is `users.email`.

## Wave 5 — Scale and proof (large)

1. **More than one API replica.** Postgres advisory lock around the minute tick and dispatch pass; `LISTEN/NOTIFY` for SSE fan-out (`services/sse-streams.ts`, `routes/events.ts`); a `runners.connected_replica` column with forwarding in `callRunner` (`services/runner-rpc.ts`); move `project-git-lock.ts` to `pg_advisory_lock` as its own comment suggests.
2. **Transcript search and export.** A tsvector over run output following the existing `items.search_tsv` pattern (`001_baseline.sql:729`), scoped by `visibleProjectIds`; export per run and per Task.
3. **Evals in the product.** Show the golden-set scorecard (`evals/results/`, `scripts/eval-score.ts`) on the existing fleet performance page instead of a gitignored Markdown file.
4. **Try it in five minutes.** A compose override with simulated mode and `ATLAS_EXECUTION=local`, a small demo seed, and a built-in trial licence, so a prospect needs no runner and no AI key.

## Not doing (until a customer asks)

SAML, SCIM, SSH key credentials (remove the disabled radio instead), GitLab/Bitbucket, Linear, SIEM streaming, a hosted SaaS.

## Verification

- Per item: its own unit tests plus one e2e spec, written test-first.
- Per wave: every gate in `.agents/release-readiness.md` (static, unit with coverage floors, build and bundle budget, `pnpm e2e`, runner e2e, `scripts/docker-drill.sh`), with the "Last run" table updated.
- New golden-path rows in `.agents/functional-checklist.md`: budget blocks dispatch (W1), a Task completes with the owner's runner offline (W2), a member's runner receives only referenced secrets (W3), a Codex Task ends in a PR (W4), a Task survives one replica being killed (W5).
- Campaign done when the pilot customer has run the golden path G1–G10 on their own IdP and network.
