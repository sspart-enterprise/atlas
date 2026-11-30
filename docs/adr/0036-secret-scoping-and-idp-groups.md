# 0036. Secret Scoping and IdP Groups

**Date:** 2026-11-11
**Status:** Accepted. Narrows [ADR 0032](0032-atlas-enterprise-multi-user.md) and [ADR 0035](0035-shared-runners.md).

## Context

ADR 0032 accepted that project secrets reach members' runners inside job payloads. Reading where a secret value can reach a job showed more than that:

| # | Path | Before |
|---|---|---|
| 1 | `agent.run` `setup[].script` | `substitute()` inlines referenced keys only |
| 2 | `agent.run` `redact` | every org + project value |
| 3 | `command.run` `redact` (the command itself is never substituted) | every value |
| 4 | `terminal` start for a project session | script + every value |
| 5 | `bundle`, `home_files`, `prompt.oneshot`, `repo.op`, `git.op`, `checkout.prepare`, `local.rpc` | no secret table is read |
| 6 | A `.env` written by the server | none |
| 7 | A file the setup script writes in the checkout, printed by a later job that ships no script | masked only because every value was sent |
| 8 | An agent calling a reveal route through the runner's `/api` proxy with its run token | any secret could be read into a run's output when the run's user was an admin |
| 9 | Service credentials | used on the server only |

A runner's stored output was masked only by the runner (`agent_runs.output_text` stored the lines as received), so narrowing what the runner is sent would have weakened masking unless the server masked too. Separately, Enterprise customers asked for SSO group → team mapping, GitHub Enterprise Server (GHES), and a trust review of the groups and secrets handling.

## Decision

### Secrets

1. **A job carries only referenced secrets.** `redact` holds the values of the `${variable.KEY}` keys referenced by the setup scripts (for the runner's OS) of the repos in that job's checkout, and only once a setup script has been shipped for that checkout: a workflow run's agent steps (a `skipSetup` retry too), its Script steps after `setup_done`, a project terminal. Every other job carries `[]`. Values shorter than 4 characters are never put in the list.
2. **The server masks too.** Everything a runner sends back that is stored or shown (agent output lines, the final output, setup-failure output, Script-step output and its reason) is masked on the server with the full org + project set, and so is the error text of a failed `agent.run`, `command.run` or `git.op` job and a project terminal's start failure. The error text of `checkout.prepare`, `repo.op`, `prompt.oneshot` and `local.rpc` jobs is passed on unmasked: those jobs are sent no secret. The full set never leaves the server. A `command.run` stores only `{ kind, exit_code, log_path }` in `runner_jobs.result`.
3. **A run or terminal token cannot reveal a secret.** The three reveal routes (`/api/environment-secrets/:key/value`, `/api/credentials/:id/token`, `/api/projects/:id/env/:key/value`) answer 403 `A run token cannot reveal a secret` to a `run` principal, even when the run's user is an admin. Nor can it write what decides who gets a secret: a setup script naming any `${variable.KEY}` is substituted and shipped to the next run, so writing one is reading that secret. `PATCH /api/projects/:id/repos/:repoId`, `PUT /api/projects/:id/env`, `PUT /api/environment-secrets`, `PUT /api/admin/sso` and the `/api/admin/teams` writes answer 403 to a `run` principal. Runs still act for their user everywhere else.

### Identity

4. **Groups scope.** New installs request `openid email profile groups`. An install that already has SSO configured is migrated to an empty extra scope, so an upgrade never changes what a working login requests (Entra ID and Keycloak reject an unknown scope). The admin opts in on Admin → SSO, where the groups claim name and extra scope are also set.
5. **The userinfo fallback is fail-closed, and only used when groups matter.** It is called when the ID token has no array under the claim name, the IdP publishes a userinfo endpoint, and an admin group or a mapped team is configured. If the call fails or names another subject the login fails (`oidc_failed`) and nothing changes.
6. **Groups unknown is not groups empty.** No array in the ID token or userinfo, or a list with a non-string entry, means "unknown": the org role and team memberships are left as they are and a warning is logged. This is also what an Entra ID group-overage token produces; resolving overage through Microsoft Graph is not built. The documented fix is Entra's "Groups assigned to the application".
7. **A mapped team belongs to the IdP.** At each SSO sign-in, for every team with `idp_group` set: in the group and not on the team, added as `member`; on the team and not in the group, removed (including someone added by hand). An existing member's role is never changed by the sync. One role, no per-team mapped role. Teams without `idp_group` are never touched. Accounts with a local password (break-glass) are skipped.
8. **Group match** is exact and case-sensitive, like `oidc_admin_group`. Entra ID sends group Object IDs.
9. **Sync audit rows** reuse `team.member.add` / `team.member.remove` with actor `null` ("System"), target the team, `detail { user_id, role, via: 'sso', group }`.

### GitHub host

10. **GHES is org-wide and deploy-level:** env `ATLAS_GITHUB_HOST` (default `github.com`), read through `services/github-host.ts` and checked at boot. Not per credential (PR links and runner-only repos have no credential, `credentials.host` is a provider name) and not an Admin field (it decides where service tokens go). Every API call goes to `githubApiBase()`, never to a host taken from a URL. One install uses github.com or one GHES host, never both.
11. **GHES is supported on the runner path only.** `ATLAS_EXECUTION=local` keeps `GH_TOKEN`-based `gh`, which is github.com-only. The runner needs no code change: `gh` takes the host from the checkout's git remote or the PR URL.

## Consequences

- A secret referenced by no setup script never leaves the server.
- Stored output is masked with the full set on the server, so a modified or old runner cannot weaken it.
- A setup script changed mid-run to reference a new secret: later jobs of that run mask it although their runner got it only in the mask list. Accepted; it is a secret that project's script uses.
- A failed job's `{ error }` is still stored in `runner_jobs.result` as the runner sent it. The runner can only echo values it was sent or its own environment, never an unreferenced Atlas secret. Accepted.
- A run can still write what its user can, except secret values, setup scripts, SSO and teams (decision 3).
- Live terminal bytes relayed to the terminal's own viewers are not masked (unchanged; the stored transcript is).
- Entra group overage and the any-host `gh` login probe are known limits, covered by pilot steps P1 and P3. A person removed from the IdP admin group keeps admin until their groups can be read.
- One GitHub host per install; `ATLAS_EXECUTION=local` is github.com-only.
- No runner-protocol change; `RUNNER_PROTOCOL_VERSION` is unchanged.

## Amendment (2026-11): per-repo secrets

A project with several repos needed different values for one key (each repo's own `DATABASE_URL`). Secrets gain a third tier, `repo_env_vars` (migration 049; `repo_id` → `project_repos` ON DELETE CASCADE, `UNIQUE (repo_id, key)`, AES-256-GCM like the project tier).

- **Precedence:** a repo's setup script substitutes `${variable.KEY}` from repo > project > org (`setupScriptFor` merges the three; `mergeSecrets` takes the tiers in order). Another repo's values never apply.
- **Masking:** decision 1 is unchanged (a job carries only what its scripts reference, which now may be a repo value). Decision 2's full server-side set is org + project + **every repo secret of the project**, appended rather than merged so two repos holding one key both mask (`secretValues`, the verification gate).
- **Routes:** `GET` / `PUT /api/projects/:id/repos/:repoId/env` and `GET /api/projects/:id/repos/:repoId/env/:key/value`, project admin, 404 for a repo that is not the project's. Decision 3 extends to them: the reveal is `noRunToken`, the write `noRunWrite`. Audit rows reuse `secret.update` / `secret.reveal` on the project with `scope: 'repo', repo_id`.

