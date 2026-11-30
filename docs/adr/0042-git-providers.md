# 0042. Git Providers

**Date:** 2026-11-12
**Status:** Accepted. Relates to [ADR 0036](0036-secret-scoping-and-idp-groups.md) (one GitHub host, `credentials.host` names a provider) and [ADR 0039](0039-github-issues-bridge.md) (the GitHub Issues bridge).

## Context

Atlas spoke to one git host: GitHub (github.com or one GitHub Enterprise Server, ADR 0036). Shops on GitLab, or on another git server, could not use it at all. Wave 6 of the Enterprise II campaign asked for GitLab as a first-class host (merge requests, pipelines, issues) and for every other https git host to work at least as far as a pushed branch.

GitHub knowledge was spread over routes, the workflow engine, terminals, the PR-state sync and the runner. Adding a second host by branching on host strings at each of those places would have made every future host (Wave 6b adds Bitbucket) another pass over the same files.

## Decision

### One record per host

`packages/api/src/services/git-providers/` holds the `GitProvider` interface (`index.ts`) and one record per provider: `github.ts`, `gitlab.ts`, `generic.ts`. Callers ask `providerFor(gitUrl)` (a repo) or `prProviderFor(url)` (a PR/MR link) and branch on the record (`provider.pr === null` means push only), never on a host string or on `provider.id`. The two exceptions: `runnerFit` reads `provider.pr.cli`, and the credential gate reads `provider.id`. Nothing about the provider is stored on a repo: `IProjectRepo.provider` is derived on every read.

`GitProvider`:

- `id: GitProviderId` (`github | gitlab | generic`), `label`.
- `claims(host)`: true for a host this provider owns. Generic owns none.
- `assertRepoUrl(url)`: a 400 unless this provider accepts the URL as a repo URL.
- `repoSlug(gitUrl)`: the lower-cased repo path, or null.
- `pr: PullRequests | null`: null means the host has no pull-request support in Atlas.

`PullRequests`:

- `noun` (`pull request` / `merge request`), `urlShape()` (for 400 messages), `parseUrl(url) → PrRef | null` (`slug` lower-cased as a map key, `path` in the host's case for API paths, `number`).
- `title(url)`: best-effort title at link time (GitLab: always `null`, there is no CLI on the server; delivery keeps the title it opened with).
- `read(url, token)`: PR state, head SHA and CI with a server credential. `readViaRunner(runnerId, url)`: the same through a runner's own CLI login. Both return `PrRead | null`.
- `open(input)`: opens on the server (local mode, or runner mode when `serverOpensWithCredential` and the repo has a credential).
- `runnerWire`: spread into the runner frames (`{}` for GitHub, `{ provider: 'gitlab' }`), so every GitHub frame is byte-identical to protocol 3's.
- `cli: 'gh' | 'glab'`: the CLI a runner must be logged into to open this host's PRs itself.
- `serverOpensWithCredential`: GitHub `false` (runner mode always uses the runner's `gh`, as before), GitLab `true`.

### The single host rule

`providerIdFor(gitUrl)` (`provider-id.ts`) takes the URL's host (`https`, `http`, `ssh`, `git@host:`; lower-cased; default ports dropped) and looks it up in `OWNED_HOSTS`: `githubHost()` (`ATLAS_GITHUB_HOST`, default `github.com`) → GitHub, `gitlabHost()` (`ATLAS_GITLAB_HOST`, default `gitlab.com`) → GitLab, any other host → generic. A URL with **no** host (`''`, a local path, `file://`) is GitHub, which is what those repos were before providers (the test project and the e2e fixtures use `''`). Every record's `claims` asks the same table (`ownerOf`), so `providerFor` and `claims` cannot disagree. The table lives apart from the records so modules in the runner-RPC import graph (`project-repos`, `runner-exec`) can resolve a provider without loading the records.

A boot step (`ATLAS_GITLAB_HOST check`) stops the server when `ATLAS_GITLAB_HOST` is not a bare hostname (a port is allowed) or equals `ATLAS_GITHUB_HOST`. `GET /api/settings` reports `gitlab_host` beside `github_host`; the web app classifies URLs with the same rule.

### The records

- **GitHub** wraps the functions that already existed (`github-host.ts`, `external-links.ts`'s PR readers, `openPullRequest`). Behaviour is unchanged; no GitHub test was edited except the ones the plan named.
- **GitLab** is REST v4 on the server (`https://<host>/api/v4`, `PRIVATE-TOKEN`) and `glab` on runners.
  - Repo URLs: https on the GitLab host, no userinfo, a project path of two or more segments (nested groups), optional `.git` / trailing `/`; `/-/` inside a repo URL is refused. MR URLs: `https://<host>/<group…>/<project>/-/merge_requests/<iid>`, with any tail (`/diffs`, `?tab=pipelines`).
  - Open: `POST /projects/:id/merge_requests`; a 409 (the branch already has an MR: a continued run or a multi-repo sibling pass) finds the open MR and updates its title and description. On the runner: `glab mr create`, and on "already exists" `glab mr update` + `glab mr view --output json`.
  - Read: the MR's state (`opened`/`locked` → open, `merged`, `closed`; anything else is a failed lookup) and its `head_pipeline`: `success` → success; `failed`, `canceled` → failure; `created`, `waiting_for_resource`, `preparing`, `pending`, `running`, `scheduled` → pending; `manual`, `skipped` or no pipeline → no CI seen. Failing checks are the failed pipeline's jobs without `allow_failure` (`name`, `<stage>: <failure_reason>`); jobs are read only when the pipeline failed. One pure fold (`gitlabPrRead`) serves the REST and the runner path.
  - Token: a personal, project or group access token (kind `pat`), scopes `api` + `write_repository`, Developer role; git username `oauth2`; fingerprint shown as `glpat_…`.
- **Generic** (`pr: null`): any https URL with two or more path segments on a host no provider owns (Gitea, Forgejo, Azure Repos, a plain git server). Clone, commit and push only.

### Credentials and the provider gate

`credentials.host` (CHECK widened to `github | gitlab | generic`, migration 024; a `github_app` stays GitHub only) is the credential's provider. A repo's credential must be of the repo's provider (`assertCredentialFitsUrl`):

- on create and on a credential change (`projectReposService`), a 400: `<label> is a <Provider> credential; <host> is a <Provider> repo. Pick a <Provider> credential.`;
- at **every run-time use**: `credentialsService.getToken(id, gitUrl)` refuses before it decrypts or mints, so a pair stored before the gate, or a host env changed since, never sends a token to the wrong host. Every credentialed git step passes the repo URL (`ensureWorktree`, push, `syncWorktreeWithBase`, `commitPending`, cleanup's `fetch --prune`, clone and reclone, the repo status route, the GitHub PR open, the issue bridges, the PR-state sync's credential lending). A mismatch is a configuration error, never retried as "auth unavailable".

`GH_TOKEN` / `GITHUB_TOKEN` are set only from a GitHub credential (`GitAuth.ghToken`; for a multi-repo run, the first GitHub repo's). A GitLab or generic token never reaches `gh`. The PR-state sync lends a project's fallback credential only from a repo of the PR's own provider.

### Token scoping

- A server-held token goes only to its provider's API base (`githubApiBase()` / `gitlabApiBase()`), never to a host read from a repo or PR URL. The loopback test override (`ATLAS_GITLAB_API_BASE`, as `ATLAS_GITHUB_API_BASE`) is honoured only in a test run, never with `NODE_ENV=production`, and only for a loopback URL without userinfo; otherwise every call for that provider throws.
- Git: a GitLab or generic credential with a repo URL writes its `AUTHORIZATION` header under `[http "https://<host[:port]>/"] extraheader` (`buildGitAuth`). Git matches that key on scheme, host and port exactly, so the token is not sent over plain http, to another host, or to a submodule on another host. With no repo URL (a standalone terminal) a GitLab credential is scoped to `ATLAS_GITLAB_HOST`. GitHub's block stays `[http]`, byte-identical to before. Every credentialed git call on the server after the first clone goes through that file, off argv (the first clone, `clone-runner.ts`, still carries the token in its URL, as it did before this ADR): the repo status route's `fetch` (`git-status.ts`, `buildGitConfig`) and reclone's `fetch`/`pull` included; the add-repo `ls-remote` check scopes its header to the URL it checks.
- Redirects: the urlmatch section only decides which requests start with the header, and git's default (`http.followRedirects=initial`) follows the first request's redirect with it. So the scoped section also sets `followRedirects = false` (git reads every `http.*` key per URL): a GitLab or generic host that redirects git traffic fails the request instead. libcurl (since 7.58) also drops a custom `Authorization` header on a cross-host redirect, which is GitHub's only protection, as before. The REST clients refuse redirects outright: the GitLab client (`glSend`, used by MRs and GitLab Issues) sets `redirect: 'manual'` and fails on any 3xx, so `PRIVATE-TOKEN` (a custom header `fetch` would forward) never follows one.

### Runners: glab and protocol 4

- The runner probes `glab` (installed, `glab auth status`) beside `gh`. `runnerFit` asks, for a Task that raises PRs and pushes code, for the `pr.cli` of each of its repos, skipping push-only repos and GitLab repos that have a server credential (the server opens those). So `glab` is required only for a GitLab repo without a credential. The wait reason is `GitLab CLI not logged in`. A runner terminal's Stop follows the same rule (the server opens a credentialed GitLab repo's MR), and a Stop that asked for a PR or MR and got none tells its user why (notification `pr_open_failed`), in local mode too.
- Every `glab` call that could carry a token is pinned: the runner compares the target host with `glab config get host` (glab's own resolution: `GITLAB_HOST`, then its config, then its default) and refuses any other host before glab runs. `glab mr create/update/view` take `--repo <the repo URL>` so glab talks to the host just checked, not whatever the checkout's remote says. The MR read is `glab api --hostname=<host> …` with the host as **one** argv token, so a host starting with `-` cannot be read as a flag. No token is ever in argv; the runner never handles a GitLab token. `GLAB_NO_PROMPT=true`.
- `RUNNER_PROTOCOL_VERSION` 3 → 4: `IRunnerCapabilities` gains `glab` and `logged_in.glab`; the `openPr` git op and the `gh.prView` local RPC gain an optional `provider: 'gitlab'` (absent = GitHub). The handshake needs an exact match, so every runner reinstalls.
- The shared-runner image pins `glab` (`GLAB_VERSION`, checksum-verified at build); `docker-drill.sh runner` checks the version.

### Generic git: push only

- Delivery pushes the branch and ends there. With no PR, the Task goes to `in_review` and the owner is notified (`needs_you`, "Branch pushed: <branch>"). There is no merge detection, so **the owner marks the Task done**.
- The run receipt (the would-be PR description) is posted once as a system comment on the Task, after a delivery with no failure (a parked delivery re-runs on resume). A resume after a later step threw (the worktree cleanup) finds this run's receipt already on the Task and does not post it again.
- A Task that also works on a generic repo never closes on its PRs merging (other repos' PRs, ADR 0017): the generic branch's merge is invisible to Atlas, so the owner marks it done.
- `branch_url_template` is stored for any repo but read only for a generic one (`branchUrl` runs only where `pr === null`).
- The Task's **Branch pushed** row shows the branch with a sentence that the host has no pull requests in Atlas; it links only when the repo has a branch link template. Repos show a `Generic git: push only` chip; a terminal's Stop dialog hides the "open a pull request" option.
- **`branch_url_template`** (`project_repos`, generic repos' Edit dialog): https, contains `{branch}`, at most 500 characters (schema); only `{owner}`, `{repo}` and `{branch}`, and none in the host (server). `branchUrl` fills placeholders only in the path after the template's literal `https://host[:port]`, encodes the branch one segment at a time, refuses empty, `.` and `..` segments, and drops any result that is not https on the template's own origin. A `branch` external link is written only when there is a URL; `items.pr_url` is never set.

### GitLab Issues

GitLab Issues is a second issue tracker on the same rules as ADR 0039 (labelled issues become Tasks owned by the source creator, polled every 5 minutes with the repo's credential, milestone comments, closed at Task done). The GitHub bridge's engine moved into `services/issue-bridge.ts` (`createIssueBridge(spec)`); `github-issues-sync.ts` and `gitlab-issues-sync.ts` are specs on it, with their own tables (`gitlab_issue_sources`, `gitlab_issues`, migration 025), link kind `gitlab_issue`, event `gitlab.sync_failed` and advisory lock `atlas:trackers:gitlab-issues`. GitLab differences: an author is trusted at project `access_level ≥ 20` (Reporter, the lowest role that can label); `system` notes are never imported; the labels `None` and `Any`, and commas, are refused (GitLab reads them as wildcards or lists), and the reader also skips an issue that does not carry every source label. The Trackers tab shows the card twice (`tracker` prop).

### Where this differs from the campaign spec

- **No `credentials.provider` column; the existing `host` is widened.** The spec said the credential "gets a `provider` column". ADR 0036 had already made `host` a provider name, and a second column could disagree with it. The wire field stays `host`. If a later wave wants the name `provider`, that is a rename migration with a small blast radius.
- **The runner's MR read is `glab api`, not `glab mr view --output json`.** `glab api` returns the same JSON the REST path gets, so one pure function folds both. `glab mr view` is still used after "already exists" on open.
- **The git username lives on the credential, not on the provider record.** The spec put it on the provider. A generic credential needs a username its owner chooses; the schema defaults it to `oauth2` for GitLab and `x-access-token` otherwise.

### Out of scope

A host per credential; two GitLab hosts; GitLab under a relative URL root (`https://example.com/gitlab`); SSH remotes; PR APIs for Gitea, Forgejo and Azure Repos; GitLab MR approvals and draft MRs.

## Consequences

- A repo's provider changes only when `ATLAS_GITHUB_HOST` / `ATLAS_GITLAB_HOST` or its URL changes. Changing a host env later turns its existing repos into generic ones; their stored credentials then fail the run-time gate with the mismatch message until re-picked.
- One GitLab host per install (gitlab.com or one self-managed host), as with GitHub.
- GitLab in runner mode needs either a server credential on the repo (the server opens and reads MRs over REST) or `glab auth login --hostname <host>` on every runner that takes its Tasks. A self-managed host also needs `GITLAB_HOST=<host>` on those runners, or the host pin refuses it.
- Every runner must be reinstalled for protocol 4.
- Generic Tasks never reach `done` on their own.
- Wave 6b adds Bitbucket (`bitbucket`, `bitbucket_dc`) by adding records and an `OWNED_HOSTS` entry; see the amendment below.

Known limits:

- **A standalone terminal gets an unscoped generic token.** A terminal on a folder (no repo) has no URL to scope a generic credential to, so it writes the `[http]` extraheader, as a GitHub credential always has. A GitLab credential is scoped to `ATLAS_GITLAB_HOST`.
- **GitLab under a sub-path is not supported** (`ATLAS_GITLAB_HOST` is a bare host; neither the API base nor the URL rules take a path).
- **Self-managed GitLab on a custom port:** set `ATLAS_GITLAB_HOST=gitlab.example.com:8443`, and on each runner `GITLAB_HOST` must resolve to the same `host:port` (glab's configured host is compared with the repo URL's host including the port); `:443` is dropped on both sides.
- **500 issues per source per sync** (5 pages of 100), as GitHub; the source says so and asks for narrower labels.
- **No PR APIs for Gitea, Forgejo or Azure Repos**: they are generic, push only.
- **The first clone and the add-repo `ls-remote` still carry the basic token in the clone URL** for GitHub, GitLab and Bitbucket Cloud: it is visible in `ps` on the clone host while the clone runs, and git's initial redirect is still allowed. Only Bitbucket DC (Bearer) uses the scoped config there.
- **SSH remotes are not supported**: there is no SSH credential. `git@` and `ssh://` URLs are refused on add.

## Amendment: Bitbucket Cloud and Data Center (Wave 6b, 2026-11-12)

### Context

Wave 6b of the campaign spec adds Bitbucket. Neither edition has a CLI, so the server opens and reads every Bitbucket PR over REST with the repo's credential (the `opensOnServer` path GitLab already has for repos with a credential).

### Decision

- **Interface changes, nothing else.** Three changes absorb both editions, and no caller branches on a Bitbucket id: a record may have `cli: null`, `opensOnServer(prs, repo)` replaces the inline "server opens" test at its two call sites plus `prLogins` (which skips such a repo), and `gitAuthHeader(host, username, token)` in `provider-id.ts` chooses the git HTTP header (Bearer for `bitbucket_dc`, basic for every other host). This meets the spec's condition that Data Center's Bearer git auth and the missing CLIs are absorbed by the interface. `OWNED_HOSTS` gains `bitbucket.org` and, only while set, `ATLAS_BITBUCKET_DC_HOST`. `credentials.host` widens to five values (migration 026).
- **Bitbucket Cloud** (`bitbucket`, host `bitbucket.org`, API `api.bitbucket.org/2.0`): a repository, project or workspace access token sent as `Authorization: Bearer`. Git HTTPS uses the same token with the basic header and the credential's username. REST uses `redirect: 'manual'` and treats a 3xx as a failure, so the token never follows a redirect. While a PR is open the reader resolves the full 40-character commit SHA (`GET .../commit/{hash}`) and reads commit statuses on that SHA (statuses on the short hash are not read); if that lookup fails CI is null. A branch name goes into the BBQL query with `"` and `\` backslash-escaped. An unknown PR state reads as null, never as CI to act on.
- **Bitbucket Data Center** (`bitbucket_dc`): one host per install from `ATLAS_BITBUCKET_DC_HOST` (bare host, optional port, no context path), REST 1.0 (`/rest/api/1.0`, build status at `/rest/build-status/1.0/commits/{sha}`), HTTP access token as Bearer for REST and for git HTTPS (`AUTHORIZATION: Bearer` via `gitAuthHeader`). The git config is scoped to `[http "https://<host>/"]` with `followRedirects = false`, also for a standalone terminal with no repo URL. A repo is added by its `/scm/<KEY>/<repo>` clone URL (`/scm/~user/<repo>` for a personal repo, lower-case); browse and `/projects/...` URLs are refused because git cannot clone them. A DC credential is refused while the host is unset (its token has nowhere to go), and DC URLs are then generic.
- **Tokens with a control character are refused for every provider** (400 naming the credential, never the token), because a Bearer token is written raw into a git config line.
- **First clone and add-repo check.** For `bitbucket_dc` the first clone (`clone-runner.ts`) and the add-repo `ls-remote` send the token as the Bearer extraheader and never in the URL userinfo. GitHub, GitLab, generic and Bitbucket Cloud behave as before: Cloud takes the basic URL-userinfo path for the first clone and the add-repo check.
- **Upgrade effects** (provider is derived per read from the URL): a 6a-era `bitbucket.org` repo becomes a Bitbucket Cloud repo, so a Generic credential on it is refused by the provider gate and it is refused with the mismatch message (in local mode pushes and PRs both stop; in runner mode the push still lands with the runner's own git credentials and only the server-side PR fails) until a Bitbucket Cloud access token is attached on the Repos tab; it also now closes the Task on a merged PR (rule M1), stops recording "Branch pushed" links, and leaves any `branch_url_template` stored but unused.

### Consequences

- A Bitbucket repo always needs a server credential; the server opens and reads its PRs.
- In runner mode the runner still pushes with its own git credentials for the host; Atlas never sends the server token to a runner. The runner protocol is unchanged (4).
- One Data Center host per install, no context path. With `ATLAS_BITBUCKET_DC_HOST` unset, DC URLs are generic.
- Bitbucket Cloud user API tokens are not supported: app passwords were retired on 2026-06-09, and Cloud API access here uses repository, project or workspace access tokens. A workspace that cannot issue those cannot connect.
- Unverified against live servers (pilot checklist P3b): DC Bearer over git HTTPS, DC build-status path, DC `~user` personal keys in lower-case, Cloud short-hash to full-SHA resolution, Cloud access-token push over git.

## Amendment: link-only repos and the repo picker (B2, 2026-11-30)

### Context

Adding a repo cloned it into the server's workspace (`mode:'clone'`) or registered a folder already there (`mode:'connect'`). Under `ATLAS_EXECUTION=runner` that clone is never used: each runner keeps its own (`runner_checkouts`). A non-technical user also had to type the URL.

### Decision

- `POST /api/projects/:id/repos` takes `mode:'link'`, the UI default. It checks the chosen org credential fits the URL's provider (`assertCredentialFits`) and can read it (`git ls-remote`, the check connect already ends with), then stores the repo with **no server folder**: `git_path = ''`. Nothing is cloned. Clone and connect stay, under Advanced, for `ATLAS_EXECUTION=local`.
- No migration: an empty `git_path` already meant "no clone on this machine" to the readers that guard it (the engine's local path, the diff, cleanup, purge). The readers that did not guard it now refuse with 409 rather than run `git -C ''` (the API's own cwd): repo status, Pull from remote, local-mode reveal and local-mode terminals. Runner-mode terminals and agent tests no longer need a server path: the runner clones from `git_url`.
- A provider record may carry `listRepos(cred, token, q)`: the repos the credential can see, at most 200, each `{owner, name, full_name, clone_url, default_branch, private}`. GitHub (App: installation repositories; PAT: `/user/repos`, filtered here by name), GitLab (`membership=true&search=`), Bitbucket Cloud (`role=member`, `full_name ~`) and Data Center (`name=`) have one; generic git has none, so `GET /api/credentials/:id/repos` answers `{supported:false}` and the picker falls back to a pasted URL. The route branches on the credential's provider record, never a host string, and sends the token only to that provider's API base.
- The list is for the project admin adding the repo: the rule is admin of the `project_id` in the query, never a run token.

### Consequences

- Under `ATLAS_EXECUTION=local` a linked repo cannot run (the engine refuses with "has no cloned repository on disk"); use Clone on the server there.
- A Data Center listing has no default branch; the picker falls back to `main`, which the user can change before linking.

