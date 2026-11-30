# Customer pilot checklist

The customer's admin runs this on their own install, with their own IdP, network and one member laptop. It covers what cannot be proved in-house (`.agents/release-readiness.md`, "The last 5%"): every step below is mocked or stubbed in our tests.

Fill in **Pass when** as you go. If a step fails, send us what its last column asks for. Never send a secret value, token or the master key.

## P1 Real IdP

| Do | Pass when | If it fails, send us |
|---|---|---|
| Configure **Admin → SSO** for your provider (`install.md` §4, Groups table). Set the Groups claim and Extra scope for your provider; set an **Admin group**; on one team set **IdP group** to a group you control. | A member signs in. A member of the admin group is an org admin. A member of the mapped group sees that team's projects after signing in, and loses them at the next sign-in after leaving the group. A person outside the allowed domains is refused. The team changes show in **Admin → Audit log** as System. | The IdP product and version; whether groups came from the ID token or userinfo; the exact error on the sign-in page; the `[oidc]` lines from the server log (no tokens). |
| Sign in as an SSO-only admin who is in no group (the IdP sends an empty list). | They are a member now, not an admin, and they are off every mapped team. No warning is logged: an empty list is known. | The person's role and teams before and after. |
| Sign in as someone the IdP sends no groups claim for (claim not configured), or a list with a non-string entry. | The person's role and teams are unchanged (groups unknown is not groups empty), and the server log has a `groups unknown` warning. | The server log lines. |
| Entra ID only: sign in as someone in more than 200 groups. | Their role and teams are left unchanged. Fix: **Token configuration → Groups assigned to the application**, then sign in again. | The log line, and whether the fix changed it. |
| Real SAML (Okta and/or Entra ID): configure **Admin → SSO → SAML 2.0** from the IdP's metadata (`install.md` §4a). Sign in from Atlas. Turn on **Allow IdP-initiated sign-in** and sign in from the app tile. Map a group to a team. | A member signs in. The app tile signs in with the switch on, and is refused with it off. A member of the mapped group joins the team and leaves it at the next sign-in after leaving the group. A person outside the allowed domains is refused. A Transient Name ID is refused. Rotating the certificate (paste new metadata) keeps sign-in working. | The IdP product; the `[saml]` lines from the server log (they carry no assertion); the exact error on the sign-in page. |
| SCIM (`install.md` §4b): create a token, **Test API credentials** (Okta) or **Test connection** (Entra). Assign a person: they appear in **Admin → Users**. Push a group: a team appears with the group as its IdP group. Unassign the person. | The test passes. The assigned person exists and holds a seat. After unassigning, the person is signed out at once, their runners are revoked, and the seat is free. Admin → Audit log shows the changes as System. Re-pushing a group you removed answers 409 until its team is re-mapped (known). | The IdP product; the SCIM lines from the server log (no tokens); the IdP's provisioning log entry. |

## P2 Corporate proxy

| Do | Pass when | If it fails, send us |
|---|---|---|
| Run `atlas-runner run` on a laptop behind the proxy, with the server outside it. | `/runners` shows it Online for 30 minutes with no reconnect loops. A Task streams output live. A terminal stays attached for 10 minutes idle. | The runner log, and the proxy product if the WebSocket drops. |

## P3 GitHub Enterprise Server (skip on github.com)

| Do | Pass when | If it fails, send us |
|---|---|---|
| Set `ATLAS_GITHUB_HOST=<host>` (bare hostname, no `https://`) in the server's environment before first boot and restart. On each runner machine run `gh auth login --hostname <host>`. | The server boots (a bad value stops it at boot: `[boot] ATLAS_GITHUB_HOST check failed, refusing to start` with `ATLAS_GITHUB_HOST must be a bare hostname`). `gh auth status` is clean for every host it lists. | The boot error, and `gh auth status` output with tokens removed. |
| Create a service credential (PAT or GitHub App) on that host, then add a repo by its GHES URL. | The repo is accepted and clones. A `https://github.com/...` or look-alike host URL is a Generic git repo, so the GHES credential is refused on it: `<label> is a GitHub credential; github.com is a Generic git repo. Pick a Generic git credential.` (a PR link on another host: `pull_request URL must be a pull or merge request URL: https://<host>/<owner>/<repo>/pull/<number> or https://<gitlab host>/<group>/<project>/-/merge_requests/<number>`). | The exact error text. |
| Run a Task on that repo. | It ends with a PR on GHES and the link on the Task. Merging it moves the Task to `done` within one scheduler tick. A red check on the PR is shown. | The exact `gh` error text if PR creation fails. This step proves that `gh` takes the host from the checkout's remote, so no `GH_HOST` is needed. |
| Repeat once with the service credential on the repo and once without it. | Both reach `done` (without a credential, PR state is read through the runner). | Which variant failed and the error. |

## P3b GitLab, Bitbucket or another git host (skip on GitHub only)

| Do | Pass when | If it fails, send us |
|---|---|---|
| Set `ATLAS_GITLAB_HOST` (bare hostname; skip for gitlab.com), add a GitLab credential under **Admin → Service credentials** and a repo (nested group if you use them). | The repo clones. A GitHub credential is refused on it with `<label> is a GitHub credential; <host> is a GitLab repo. Pick a GitLab credential.` | The exact error. |
| Run a Task on it, once with the credential on the repo (merge request over REST) and once in runner mode without it (the runner's `glab`; set `GITLAB_HOST` on the runner for self-managed). | A merge request with the run receipt in its description; a red pipeline shows its failed job names on the Task and starts the CI follow-through; merging moves the Task to `done` within one scheduler tick. | The `glab` version and its error text, or the server log's GitLab status line. |
| Bitbucket Cloud: add a repository access token (`repository:write`, `pullrequest:write`) and a repo; run a Task in local and in runner mode. | A PR with the run receipt; a failed build status names its key; merging moves the Task to `done` within one scheduler tick; a continued run updates the same PR. The first PR read resolves the 40-character commit SHA so statuses show. Pushing with the access token works over git. | The server log's Bitbucket status line and the error text. |
| Bitbucket Data Center: set `ATLAS_BITBUCKET_DC_HOST`, add an HTTP access token and a `/scm/` repo; run the same. | As Cloud, plus the server clone and push work with the Bearer token over git HTTPS, build status comes from `/rest/build-status/1.0/commits/{sha}`, and a personal repo (`/scm/~user/repo`, user lower-case) clones. | The DC version, and the push or REST error. |
| Bitbucket Cloud and Data Center: have a reviewer approve a PR, then continue the run. | PR update keeps reviewers and approvals (Cloud and DC). | Which edition, and the reviewer list before and after. |
| On any other git host: add a repo with a **Generic git** credential and a branch link template, run a Task. | The branch is on the host; the Task is in review with **Branch pushed** and the link; its comments hold the run receipt. | The host product and version, and the push error. |

## P4 Secrets

| Do | Pass when | If it fails, send us |
|---|---|---|
| Create two org secrets. Reference one from a repo's setup script (`${variable.KEY}`), leave the other unreferenced, and have the setup script `echo` the referenced one. Run a Task. | The transcript shows neither value; the echoed secret shows `***`. | The transcript with any real value removed. |
| On the runner, check the job the server sent (runner log at debug level, or a proxy capture). | The unreferenced secret's value is nowhere in it. | Which frame (`agent.run`, `command.run`, `terminal`) carried it. |
| From a running Task or terminal, call the secret reveal route with its token (`GET /api/environment-secrets/<key>/value`), even for an admin's Task. | 403 `A run token cannot reveal a secret`. An admin signed in from the browser can still reveal it. | The response. |
| With the same token, set a repo's setup script (`PATCH /api/projects/<id>/repos/<repoId>` with `setup_sh_body`). | 403 `A run token cannot change secrets, setup scripts, SSO or teams`. | The response. |

## P5 Real CLIs and billing

| Do | Pass when | If it fails, send us |
|---|---|---|
| Run one Task with Claude Code and one with Copilot on real accounts. | The cost on the Task matches the provider's usage page for that period within 5%, or shows "unknown" where the CLI reports none (Copilot without an AI Credits line). | Both numbers, the period, and the CLI version. |

## P6 Windows

| Do | Pass when | If it fails, send us |
|---|---|---|
| On a Windows runner with PowerShell 5.1, run `scripts/bootstrap.ps1`, then a Task on a repo with a `.ps1` setup script. | The Task reaches a PR. | The PowerShell error and `$PSVersionTable`. |

## P7 Load

| Do | Pass when | If it fails, send us |
|---|---|---|
| Record how many runners and concurrent Tasks you expect in month one, then run that load. | Every Task reaches a PR or a named park reason. The Queue page loads in under 2 s. The server's memory is flat after an hour. | Both numbers, the server's memory graph, and the Queue page's load time. |

## P8 Golden path

| Do | Pass when | If it fails, send us |
|---|---|---|
| Walk G1–G19 of `.agents/functional-checklist.md` on this install. Include G11 (set the org budget below this month's spend, then raise it), G12 (register a shared runner from the Docker image in `install.md` §6, turn shared runners on for one project, take the owner's runner offline) and G13 (the secrets in P4). Skip the git hosts (G9b, G9c), AI CLIs (G8b, G8c) and trackers (G18) you do not use; walk G15 only on a two-replica install (`install.md` §7a), G16 with P1, G17 with P9, G18 with P10, and G8c with P11. G20 (the load baseline) is ours; your load is P7. | Each row's "Pass when" holds. | The row number and what you saw instead. |

## P9 Your SIEM

| Do | Pass when | If it fails, send us |
|---|---|---|
| Send the audit log to your real SIEM over a webhook, through a relay that verifies `X-Atlas-Signature` and adds the SIEM's own credentials (Splunk HEC, Datadog; `install.md` §7b). Use **Send test event**, then change a setting in Atlas. | The test event (id `test-<uuid>`) and the change are searchable in the SIEM, the change's event id equals its audit row id, and a tampered body fails the signature check at the relay. | The relay's log (no secrets), the sink's health and last error. |
| Send to rsyslog or syslog-ng over TLS on port 6514, with your CA pasted into the sink. Raise the receiver's message size limit. | Events are searchable with the `atlas@32473` structured data, and a large event (a long `detail`) arrives whole. | The receiver's log, its size limit, the sink's last error. |
| Stop the receiver for 10 minutes while changes are made in Atlas, then start it. Then, on a two-replica install (`install.md` §7a), kill the replica while the backlog drains. | Nothing is lost: every event is in the SIEM after the receiver is back (duplicates are fine and share an id), also after the replica kill. | The count of events expected against found, and the sink's pending and dead counts. |

## P10 Linear (skip if you do not use Linear)

Atlas's Linear client was written from Linear's documented GraphQL schema, with no workspace to try it on (ADR 0046). Use a key whose owner sees only the teams Atlas should import from.

| Do | Pass when | If it fails, send us |
|---|---|---|
| L1: on the project's Trackers tab, connect a Linear personal API key. | The card shows the workspace and the key owner's names (`viewer.organization`), with no `Bearer` prefix on the key. | The card's message and the API log line (no key). |
| L5: connect a revoked or mistyped key. | It is refused with "Linear refused this API key". | The HTTP status and the error's `extensions.code`. |
| L2: add a source for one team with a label, then **Sync now**. Add a second label the issue lacks and sync again. | The first sync imports `[ENG-n] …` with a Related link to the issue; with the extra label nothing new is imported. | The source's last sync message. |
| L3: label an issue created by a guest, and one by a member. | Both import; only the member's issue is refreshed when its text changes in Linear. | Both identifiers and the Task descriptions. |
| Teams: on a workspace with more than 100 teams, open **Add Linear source**. | Every team is offered. | The team count and the last team offered. |
| Move the Task through Ready, In progress, In review and Done. | One Atlas comment per milestone on the issue (`commentCreate`). | The issue's comment history. |
| L4: at Done. | The issue moves to the team's lowest-position completed state (`issueUpdate` with `stateId`), and the next poll moves and notifies nothing. | The team's workflow states and the source's message. |
| Move an imported issue to another team. | The Task's link shows the new identifier; the issue is not imported again. | Both identifiers. |
| Complete an issue in Linear while its Task is Ready. | The Task moves to Draft with one notification. | The notification list. |
| With the key disconnected, complete an issue in Linear, then reconnect and wait a poll. | The Task still moves to Draft. Disconnecting notified nobody. | The source's message before and after. |
| Revoke the key in Linear while a Task has an unsent milestone comment, and wait for two polls. | One "Linear sync failed" notification across both passes. | The notification list and the source's message. |
| Delete an imported issue in Linear, then move its Task. | One "Could not comment … (gave up on this update)" note, and no further comment attempts for that status. | Linear's error text (`message`, `extensions.code`). |
| L6: sync until Linear rate-limits the key (or ask Linear support for the limit). | The source shows "Linear rate limit reached; the next sync retries" and recovers. | The error body and the rate-limit reset headers. |
| On a team with more than 250 matching issues, sync once. | The note "Read 250 issues only (the page cap)" appears; the 250 imported are the most recently updated (`orderBy: updatedAt` is newest first). | The updated dates of the first and last issue imported. |

## P11 Gemini CLI (skip if you do not use Gemini)

Atlas's Gemini support was read from the `@google/gemini-cli@0.68.0` package source and never run against a logged-in CLI (ADR 0047).

| Do | Pass when | If it fails, send us |
|---|---|---|
| Log in to Gemini on a runner (`gemini` once, interactively, or `GEMINI_API_KEY`), then run one Task with the Gemini CLI. | The Task reaches a PR. | The run's stderr and `gemini --version`. |
| Save that run's raw stream (`-o stream-json`). | Its events nest as ADR 0047 G4 lists (`init`, `message`, `tool_use`, `tool_result`, `result` with `stats.models`), the run detail shows the tools and the files written, and `git status` in the worktree is clean (no `.gemini/`). Send us the stream: it becomes the parser's fixture. | The saved stream (no secrets). |
| Before the run, look at the runner user's `~/.gemini/settings.json`; after it, again. | It gained only `mcpServers.atlas` (`url: "${ATLAS_MCP_URL}"`, `Bearer ${ATLAS_RUN_TOKEN}`), every other key kept. With a comment added to the file, the next Gemini run fails at once and names that entry. | The file before and after (no secrets). |
| Watch the Atlas MCP server's log during the run. | Its requests carry `Authorization: Bearer <token>`: the settings file's `${ATLAS_RUN_TOKEN}` was expanded at settings load (Gemini's MCP transport would not expand a *TOKEN* variable itself, so re-check this on every CLI upgrade). | The request headers with the token masked. |
| Run a Task on a runner with no Gemini login. | It fails at once with exit code 41 and Gemini's "Please set an Auth method" text, without prompting. | The exit code and stderr. |
| Run one in a folder Gemini does not trust, with Atlas's `--skip-trust` removed (or note that it is present). | With `--skip-trust` the run proceeds; without it, exit code 55. | The exit code and stderr. |
| Open a Gemini terminal, close it, then **Resume**. Also open one, stop it before typing anything, then **Resume**. | The same session resumes (`--resume <uuid>`); the never-prompted one starts fresh instead of exiting with code 42. | The terminal's first lines. |
| Open a Gemini terminal in a folder Gemini has never trusted. | Gemini asks to trust it; Atlas tools (`/mcp`) are absent until it is trusted. Note whether trusting loads them without a restart. | What `/mcp` lists before and after. |
| Run one Task on `gemini-2.5-pro` and one on `gemini-3.5-flash`. | The model names are the ones your login is served, and each Task's cost matches Google's price list for that period within 5%. `gemini-3.5-flash` is priced at the Gemini 3 Flash list price and Gemini's internal `gemini-3.1-flash-lite` calls at the Gemini 2.5 Flash-Lite price, both as stand-ins. | Both costs, the token counts, and Google's prices. |

## P13 OpenCode (skip if you do not use OpenCode)

Atlas's OpenCode support was checked against `opencode-ai@1.19.5` and a local Ollama model only (ADR 0048).

| Do | Pass when | If it fails, send us |
|---|---|---|
| Log in to a hosted provider on a runner (`opencode auth login`), add its `provider/model` id in **Admin → Model registry → OpenCode**, and run one Task with OpenCode. | The Task reaches a PR; its run page shows tokens, cost `—` and the tools it called (`mcp__atlas__…` among them). | The run's stderr and `opencode --version`. |
| Run a Task on a runner with no provider logged in. | It fails at once with `Model not found: <id>` in the step output, without prompting. | The exit code and stderr. |
| Put an `opencode.json` that defines its own `atlas` MCP server in the repo, then run a Task. | The run still reaches Atlas (its `OPENCODE_CONFIG_CONTENT` entry wins); the repo's server is never called. | The repo file and the run's stderr. |

## P12 Your own runner machine and CLI logins

Atlas checks Claude Code's login with `claude auth status` (verified on Claude Code 2.1). It cannot yet tell whether Codex, Copilot or Gemini is logged in: the runner page shows **Login not checked** for those, because no status command has been verified to answer without a prompt and without logging anyone out (ADR 0049). Use a test account for the logged-out rows, never your own working login.

| Do | Pass when | If it fails, send us |
|---|---|---|
| On the customer's own runner machine, put its toolchain and proxy in the env file (`~/.atlas-runner/<name>/env`, mode 600: for example `JAVA_HOME`, `HTTPS_PROXY`, a private registry token), press **Re-check** on its page, then run one Task end to end on it. | The page lists the toolchain with its version and the env-file **key names** only. The Task's setup script, build and push go through the proxy and end in a PR. No value from the env file appears anywhere in Atlas: run page, Queue, notifications, Admin → Audit log; values of 8 or more characters show as `***`. | The runner log lines that mention the env file (they name keys, never values), and the step that failed. |
| For each AI CLI you use, run its candidate status command logged in and logged out: `claude auth status`, `codex login status`, `copilot auth status`, `gemini auth status`. | Each exits 0 logged in and non-zero logged out, prints no prompt and makes no model call. Record the exit codes and the CLI version: they fill the table in ADR 0049, and a command that passes is switched on in the next release. | The command, its exit code and output (no tokens), and `<cli> --version`, on each OS you run (macOS, Linux, Windows). |
| Log one CLI out on a test runner, then queue a Task that uses it. | The Task parks, and the hint names the runner and the login command Atlas shows for that CLI: `claude auth login`, `codex login`, `copilot` then `/login`, or `gemini` (run it once and pick a sign-in method). For Claude Code the runner's page shows it too ("Not logged in" with the command); for the others it does not yet: until P12 verifies their login checks, their Login column reads "Login not checked" with no command. | The park message and the CLI's own error text. |
| Copilot: run `copilot`, then type `/login`, as the user the runner runs as. | The login completes and a Copilot Task runs. If your Copilot version logs in some other way, the hint's `copilot then /login` is wrong. | `copilot --version` and the login steps that worked. |
| GitHub Enterprise Server (skip on github.com): trigger a GitHub SSO authorization failure (a PAT not yet authorized for your SSO organization) and read the hint. | The hint's command uses your repo's host: `gh auth refresh -h <your GHES host>`. | The hint text and your GHES hostname. |
| `gh` and `glab` on the runner page. | Each reads logged in or not as `gh auth status` / `glab auth status` does, for every host you use (`gh auth login --hostname <host>` for GHES). | `gh auth status` and `glab auth status` output with tokens removed. |

The pilot is done when P1–P13 pass, or each failure has an issue with what was sent. P10, P11 and P13 apply only if you use Linear, Gemini or OpenCode.
