# Campaign: Atlas Enterprise II

## Context

Atlas's selling point is that the AI CLIs run on runners the customer controls, using the customer's own CLI logins, not inside a separate cloud product with its own subscription. Real development often needs machine setup (toolchains, SDKs, VPN, licensed tools, local services) that a shared cloud environment cannot change safely. On a runner the customer owns, it can.

The Enterprise-Ready campaign (`2026-11-10-enterprise-ready-campaign.md`, Waves 0–5) took Atlas from about 6.5/10 to about 7.5–8/10 against Factory and the GitHub stack. This campaign aims for 9/10. What still loses deals:

- GitHub only.
- OIDC only, with no SAML and no SCIM deprovisioning.
- The audit log can be downloaded but not streamed to a SIEM.
- No load numbers.
- Four CLIs.
- No Linear.
- A first run that assumes the reader already knows the product.

Hosted SaaS is out: runners have to connect from the customer's machines anyway. The customer pilot happens after this campaign.

The owner set the scope. I chose the order and the cuts:

- **Git providers come first.** A shop on any host but GitHub cannot use Atlas at all. A shop that wants SAML can usually use OIDC on the same IdP (Okta and Entra both support it), so missing SAML is a softer refusal.
- **Identity comes second**, because SCIM deprovisioning is a hard requirement in a security review.
- **Log streaming comes third**, for the same security review.
- **Load testing comes after the features that add load paths**, so the baseline measures what ships.
- **Polish comes last** because it builds on everything before it. It is not optional.

This file is the campaign, not the implementation plan. Each wave gets its own detailed plan and ADR before any code is written. ADR numbers below are the next free ones (0042 onward); a plan may renumber them.

## Rules for every wave

- One branch and PR (or a few) per wave; each item gets a detailed plan first.
- `packages/shared` is protected: each wave lists below whether it changes shared; the wave's plan lists the exact changes, and approving that plan is the approval.
- A runner-protocol change bumps `RUNNER_PROTOCOL_VERSION` (`shared/src/runner-protocol/index.ts:9`, now 3) once per wave, not per item.
- New state follows ADR 0041: nothing new kept in module memory that another replica needs; a timer that must fire once uses `claimTick`; one-at-a-time work uses `withAdvisoryLock` / `tryWithAdvisoryLock` (`services/cluster-lock.ts:13,54,65`).
- A new env var updates the settings schema in `@atlas/shared` (AGENTS.md).
- A new dependency is named and pinned in the plan, with why an installed one does not do.
- `.agents/` docs are updated in the same change (AGENTS.md self-update rule).
- Tests: the changed files' tests plus one e2e spec per item; the full release-readiness gates run once at the end of each wave.
- Smallest version that works. Anything under "Not doing" stays out until a customer asks.

## Wave 6 — Git providers ("anything is a git")

A GitLab, Bitbucket, Gitea or Azure Repos shop refuses today. Like Wave 4a did for CLI dialects, first extract the interface, then add providers.

Split in two (my call): five providers in one branch would be one very large PR, and Bitbucket Data Center's REST 1.0 API (different URLs, PR model, auth and build-status endpoint) is about as much work as Cloud. Splitting puts the interface, GitLab and the generic fallback (which together cover most refusals) in first, and gives the second provider family a proven interface to fit.

### Wave 6a — Interface, GitLab, generic git (large)

Branch `feat/wave-6a-git-providers`. Changes shared: yes. ADR 0042 (git-provider interface; GitLab; generic git). Items 1–3 and 5–7 below.

### Wave 6b — Bitbucket Cloud and Data Center (medium)

Branch `feat/wave-6b-bitbucket`. Changes shared: yes (provider and credential enums). ADR 0042 amended (Bitbucket section). Item 4 below. If the interface cannot absorb Data Center without a special case in a caller, the amendment says so and the interface changes, not the caller.

### Wave 6 items

1. **Extract `GitProvider`** (`services/git-providers/{index,github}.ts`). One record per provider, chosen from the repo URL's host (`providerFor(gitUrl)`). No stored column that could drift from the URL. Move behind it:
   - host and API base (`github-host.ts:9,41`)
   - repo-URL check (`assertGithubUrl`, `github-host.ts:48`; called at `routes/projects.ts:337`)
   - repo slug (`github-host.ts:60`)
   - PR URL parse (`external-links.ts:23`; also used at `routes/comments.ts:268`, `routes/cli-sessions.ts:1243`, `cli-sessions-remote.ts:379`)
   - PR title (`external-links.ts:37`)
   - PR state and CI (`external-links.ts:90,105,114`)
   - the runner-side PR read (`fetchGithubPrViaRunner`, `external-links.ts:156`)
   - the credential's git username (`git-credentials.ts:84`)

   `deliveryOps` (`workflow-engine.ts:1268`) and `followThroughRedCi` (`ci-follow-through.ts:29`) call the provider. "GitHub did not name the failing check" (`ci-follow-through.ts:25`) names the provider. GitHub behaviour must not change: the existing tests pass unedited.
2. **Runner side.**
   - `openPr` (`runner/src/git.ts:167`) and `gh.prView` (`runner/src/local-rpc.ts:81`) take a `provider`: `gh` for GitHub, `glab` for GitLab.
   - `probeCapabilities` (`runner/src/probe.ts:37`) also reports `glab` and `glab auth status`.
   - `runnerFit` (`runner-exec.ts:205`) requires the login of the provider of the Task's repos, not always `gh`. `RUNNER_WAIT.gh` (`runner-exec.ts:153`) gets a sibling for `glab`.
   - `deploy/runner/Dockerfile` installs `glab`.
   - Protocol bump.
3. **GitLab** (gitlab.com and self-managed). One host per install from `ATLAS_GITLAB_HOST` (default `gitlab.com`), read like `ATLAS_GITHUB_HOST`, with the same loopback-only test override (`github-host.ts:25`).
   - REST v4: create an MR (local mode and server credential); read the MR state (`opened`/`merged`/`closed`); read `head_pipeline` plus the failed jobs' names for CI follow-through.
   - Credential: a personal, project or group access token (git username `oauth2`).
   - Runner path: `glab mr create --source-branch --target-branch --title --description --yes` and `glab mr view --output json`.
   - A fake `glab` (`tests/runner-e2e/fake-glab.cjs`) and a fake REST API for e2e.
4. **Bitbucket (Wave 6b).** There is no Bitbucket CLI, so on both editions PRs are opened and read on the server with the repo's credential. The push still uses the runner's own git credential helper. A Bitbucket repo with no server credential is refused when it is added, with a message that says how to fix it (ADR 0039 decision 1 is the precedent).
   - **Cloud** (`bitbucket.org`). REST 2.0: create a PR, read its state (`OPEN`/`MERGED`/`DECLINED`/`SUPERSEDED`), read commit statuses. The credential is a Bitbucket API token (app passwords are being retired).
   - **Data Center** (self-managed). One host per install from `ATLAS_BITBUCKET_DC_HOST`, with the same loopback-only test override.
     - REST 1.0: `POST /rest/api/1.0/projects/{key}/repos/{slug}/pull-requests`; read the PR state (`OPEN`/`MERGED`/`DECLINED`).
     - CI: `GET /rest/build-status/1.0/commits/{sha}`.
     - PR URLs are `/projects/{KEY}/repos/{slug}/pull-requests/{n}`; clone URLs are `/scm/{key}/{slug}.git`. The provider's slug and PR-URL parsers handle both forms.
     - The credential is an HTTP access token (`Authorization: Bearer`; git over HTTPS takes it as the password).
   - Fakes of both APIs for e2e.
5. **Credentials.**
   - `credentials` gets a `provider` column (`github | gitlab | bitbucket | bitbucket_dc | generic`). `kind` stays `pat | github_app`, and `github_app` is GitHub only (`credentials.ts:27`; `shared/src/types/index.ts:124`, `schemas/index.ts:590`).
   - The Credentials page gets a provider picker.
   - The PR-state tick keeps its two paths, server credential or the owner's runner (`external-links.ts:224,286`), per provider.
6. **GitLab Issues as a tracker** (cut this first if the wave runs long). The GitHub Issues bridge already has the right shape: labels as the approval, milestone notes, close at done, trusted authors only.
   - `services/gitlab-issues-sync.ts` beside `github-issues-sync.ts`, `satisfies TrackerBridge` (`tracker-common.ts:10`).
   - Registered in the `trackers` job (`agent-schedule-registry.ts:86`).
   - Advisory lock `atlas:trackers:gitlab-issues`.
   - A new link kind `gitlab_issue` (`shared/src/types/index.ts:1123`; CHECK as in migration `019_github_issues.ts:49`).
   - Amends the "no tracker links" rule (`AGENTS.md`, "No invented data").

   Bitbucket gets no tracker: Bitbucket shops track work in Jira, which Atlas already bridges.
7. **Generic git: the fallback for any other host** (Gitea, Forgejo, Azure Repos, a plain git server). `providerFor` returns it for any host that no other provider claims.
   - **What works:** clone, branch, commit and push. The repo URL must be `https://` with no userinfo; SSH remotes stay out (no SSH credentials). Auth is a server credential with `provider: generic` (a token or a username and password as HTTP basic auth through `buildGitAuth`, `git-credentials.ts:84`), or the runner's own git credential helper.
   - **"Open the branch" link.** An optional per-repo URL template (`project_repos.branch_url_template`, e.g. `https://git.example.com/{owner}/{repo}/src/branch/{branch}`) gives a link to the pushed branch. With no template there is no link, only the branch name.
   - **Delivery ends at "branch pushed".** `deliver()` (`workflow-engine.ts:1405`) skips `openPr` for a generic repo. This is not a failure: the run logs `branch pushed: <branch>`, the Task goes to review as it does after a PR, and the branch link (when there is one) is stored as an external link of a new kind `branch`, never in `items.pr_url`, so nothing treats it as a PR. The run receipt (`runReceiptLines`) has no PR to go on, so it is posted as an Atlas comment on the Task.
   - **What is skipped:** opening a PR or MR, PR state and merge detection (so no automatic move to `done` on merge), and CI follow-through. `runnerFit` requires no host CLI login for a generic repo.
   - **How the UI says so.** The repo row on the project Setup tab shows "Generic git: push only". Where the PR would be on the Task (`DetailsRailCard.tsx`), the Task shows "Branch pushed" with the link and the line "This git host has no pull-request support in Atlas: open the PR on the host and mark the Task done when it merges." Nothing is shown greyed out.

Shared changes: `CredentialKindSchema` + provider (`github | gitlab | bitbucket | bitbucket_dc | generic`), `ExternalLinkKind` (`gitlab_issue`, `branch`), `IRunnerCapabilities` (`runner-protocol/index.ts:12`), the `git.op` / `local.rpc` payloads, the repo `branch_url_template` field, and `ATLAS_GITLAB_HOST` / `ATLAS_BITBUCKET_DC_HOST` in the settings schema (6b adds its enum values and host).

## Wave 7 — Identity: SAML and SCIM (large)

Branch `feat/wave-7-saml-scim`. Changes shared: yes. ADRs 0043 (SAML 2.0) and 0044 (SCIM 2.0).

A security review asks for SAML, and for proof that a person who leaves loses access the same hour.

1. **Library: `@node-saml/node-saml`** (v5, TypeScript, maintained by the node-saml org, the core of passport-saml). It needs no Express: the `SAML` class gives the AuthnRequest URL, POST-response validation and SP metadata.
   - Pin it exactly, at or above 5.1.0 (the fix for CVE-2025-54419, a signature-verification bypass).
   - Check that the `xml-crypto` it resolves has no open advisory.
   - Add `xml-crypto` as a dev dependency to sign test fixtures.
2. **Signature handling (the XML signature wrapping hole).**
   - Require a signed assertion (`wantAssertionsSigned: true`).
   - Read identity only from the XML the library returns as verified, never by re-querying the original document.
   - Exactly one `Assertion`.
   - RSA-SHA256 or stronger; SHA-1 is refused.
   - `Audience` = our entity ID, and `Destination`/`Recipient` = our ACS URL.
   - `NotBefore`/`NotOnOrAfter` with 3 minutes of clock skew.
   - `InResponseTo` is checked on SP-initiated logins.
   - The IdP certificate is pinned from config (several allowed, for rotation) and never taken from `KeyInfo`.
   - The replay cache is a Postgres table (`saml_assertion_ids`, unique insert, pruned in the minute tick), never the library's in-memory cache (ADR 0041).
   - Tests, with fixtures signed in the test (`tests/_mock-saml.ts` beside `_mock-oidc.ts`):
     - wrapping variants XSW1–XSW8
     - a comment injected into the NameID (`a@evil.com<!---->.example.com`)
     - a signature over a different ID
     - an unsigned assertion inside a signed response
     - two assertions
     - a wrong certificate
     - an expired assertion
     - a wrong audience
     - a replay
     - SHA-1
3. **Flow.**
   - `GET /api/auth/saml/start` sends an HTTP-Redirect AuthnRequest. Its request ID goes in a `saml_requests` row (10 min), not a cookie: the IdP POSTs to the ACS cross-site, and a `SameSite=Lax` flow cookie like OIDC's (`oidc.ts:103`) is not sent on that POST.
   - `POST /api/auth/saml/acs` validates, provisions, sets the session and returns 303 to `/`.
   - `GET /api/auth/saml/metadata` exports SP metadata.
   - All three go in `PUBLIC_ROUTES` (`principal.ts:30`). The ACS also goes in `ORIGINLESS_ROUTES` (`principal.ts:47`), because its Origin is the IdP's.
   - IdP-initiated login (no `InResponseTo`) is an admin switch, off by default; when on, the replay cache still applies.
4. **One provisioning path for both protocols.**
   - Move `provision()` (`oidc.ts:172`) into `services/sso-provision.ts`. It takes `{ subject, email, name, groups }` and keeps the domain rule, seat check, admin-group rule and team sync (`teamsService.syncIdpTeams`, `teams.ts:94`) as they are.
   - SAML subjects go in a new `users.saml_subject` (persistent NameID, scoped by IdP entity ID), so OIDC links are untouched.
   - Email, name and groups come from configurable attribute names, with Entra and Okta defaults.
   - SAML has no `email_verified`. The ADR records that the admin-configured IdP vouches for the email, and the allowed-domain rule (`oidc.ts:181`) still applies.
5. **Config.**
   - New `org_settings` columns: IdP entity ID, SSO URL, certificates, attribute names, the IdP-initiated switch.
   - Metadata is imported by pasting or uploading the IdP's XML: parse the entity ID, the Redirect-binding SSO URL and the signing certificates. No metadata URL fetch (it would be server-side request forgery for little gain).
   - Admin → SSO (`AdminSso.tsx`, `PUT /api/admin/sso`, `routes/auth.ts:73`, `services/auth.ts:81`) picks OIDC or SAML; one protocol is active at a time.
   - `GET /api/auth/config` (`services/auth.ts:41`) says which one is active; the Login page button stays "Sign in with SSO".
6. **SCIM 2.0 provisioning** under `/api/scim/v2`, inside the existing gate (`isGatedPath`, `principal.ts:65`).
   - **Token.** A new principal kind `scim` from `Bearer atsc_…`, stored as sha256 in `scim_tokens` (created by, last used, revoked). It is allowed only on `/api/scim/v2/*`; `authz-routes.ts` refuses it everywhere else, as it does a runner token (`authz-routes.ts:386`). Admin → SSO shows the token once.
   - **Endpoints:** `ServiceProviderConfig`, `ResourceTypes`, `Schemas` (static).
   - **Users:** list with `filter` (`eq` on `userName`, `externalId`, `emails`: what Okta and Entra send), `startIndex`/`count`; get; create (`createUser`, `users.ts:51`, under the seat lock as at `oidc.ts:207`; no seat → SCIM 409); `PUT`; `PATCH`.
   - **Deprovision = deactivate.** `active: false` and `DELETE` both deactivate; nothing is hard-deleted (Tasks keep their owner). A system variant of `adminUpdateUser` (`users.ts:144`) runs the same side effects: sessions deleted and runners revoked (`users.ts:180-185`). It is audited as `via: 'scim'`.
   - **Groups map onto teams** by `teams.idp_group`, the same mapping OIDC uses:
     - Create links or makes a team with that `idp_group`.
     - `PATCH` membership adds or removes `team_members`.
     - `DELETE` unmaps (`idp_group = null`) and keeps the team.
   - Entra's quirks are handled and tested: `"op": "Replace"` in capitals, and `"False"` as a string.
   - A SCIM user later signs in by SSO and is matched by email, as OIDC already does.

Shared changes: `UpdateSsoSchema` / `IAuthConfig` for SAML, SCIM types, new `AuditAction`s.

## Wave 8 — Log export and streaming (medium)

Branch `feat/wave-8-log-export`. Changes shared: yes. ADR 0045 (audit-log streaming).

The same security review asks for "logs in our SIEM".

1. **Audit export with filters.**
   - `AuditQuerySchema` (`routes/users.ts:11`) gains `format: csv | json` (JSON is NDJSON, streamed like the CSV) plus `from`, `to` and `target_type`.
   - `listAuditPage` and `auditCsv` (`services/audit.ts:61,102`) take the same filters.
   - Admin → Audit (`AdminAudit.tsx`) gets a date range and a Download menu.
   - The export is itself audited.
2. **Durable outbox.**
   - `log_sinks`: kind `webhook | syslog`, target, secret encrypted like the OIDC secret, enabled, last error, last delivered.
   - `log_sink_outbox` (`sink_id`, `audit_id`, `attempts`, `next_attempt_at`) is filled by an `AFTER INSERT` trigger on `audit_log`, one row per enabled sink. The trigger runs in the writer's transaction, so a committed audit row cannot be lost.
   - **Delivery:**
     - Every replica runs a 5-second drain loop. Each sink drains under `tryWithAdvisoryLock('atlas:logsink:<id>')`, so one replica delivers per sink, in audit-id order, in batches of up to 100.
     - Rows are deleted only after the target accepts them. Delivery is at least once: receivers dedupe on the event ID.
     - Backoff is capped at 1 hour.
     - A sink whose outbox passes 1M rows is disabled, and admins are notified. A dead sink must not fill the disk.
3. **HTTPS webhook.**
   - `POST` with a JSON array.
   - `X-Atlas-Signature: t=<unix>,v1=<hex HMAC-SHA256(secret, t + "." + body)>` and `X-Atlas-Delivery: <id>`.
   - HTTPS only.
   - The receiver-side check is documented in `docs/guide/install.md`.
4. **Syslog.**
   - RFC 5424 messages over TLS, with RFC 5425 octet-counting framing, using `node:tls`. No new dependency.
   - An optional CA PEM.
   - The message body is the audit entry as JSON.
   - SD-ID `atlas@32473` (the documentation PEN) until we register one.
5. **Admin UI.** A "Log streaming" section in Admin → Audit: add, edit or disable a sink; "Send test event"; last delivery and last error. `audit.ts:8` already promises that `detail` holds no secret values, so nothing extra needs masking.
6. **Run and agent logs: reuse the transcript export.**
   - These already exist: the run transcript (`routes/run.ts:203`) and the Task zip (`routes/tasks.ts:42`, `taskTranscriptZip`, `transcript-search.ts:137`).
   - **Gap 1:** the Task zip leaves out each workflow run's event timeline (`workflow-run-events.ts`) and Script-step results (`GET /api/workflow-runs/:id/gate-results`, `routes/workflows.ts:261`). Add them as `run-<id>-events.json` and `run-<id>-checks.json`, so one zip is the whole record.
   - **Gap 2:** a terminal transcript (`routes/cli-sessions.ts:1359`) can be viewed but not downloaded. Add `?download=1` and a Download button on the terminal history page.
   - All of these are audited as `transcript.export`.

Shared changes: `AuditAction`s, log-sink types and schemas.

## Wave 9 — Load and soak (medium)

Branch `feat/wave-9-load-soak`. Changes shared: none expected. ADR only if a fix changes architecture.

The last unproven row of `.agents/release-readiness.md` ("Load: many runners and concurrent Tasks against one server") becomes a number.

1. **Harness** in `packages/api/tests/load/` (run with `pnpm -F @atlas/api test:load`; not part of `pnpm test`).
   - **Protocol-level fake runners**: many per process, over a real WebSocket to `/api/runners/connect`. They speak `hello`/heartbeat and answer `checkout.prepare`, `agent.run`, `command.run`, `git.op` and PTY frames with canned results and configurable delay. This differs from `tests/_fake-runner.ts`, which skips the socket.
   - **Drivers:**
     - N Tasks queued on the `quick` workflow
     - M SSE clients on `/api/events`
     - K terminal WebSockets typing and reading
   - **Targets:** one replica, and two replicas, reusing the `tests/runner-e2e/_harness.ts` two-replica setup (as `two-replicas.e2e.ts` does) or `deploy/docker-compose.ha.yml`.
2. **What it records.**
   - Dispatch latency (queued → running) and runs completed per minute.
   - SSE delivery latency (server stamp → client) on the same replica and across replicas.
   - API p50 and p95.
   - Postgres connections by `application_name`.
   - Open SSE streams and runner sockets per replica.
   - Bus NOTIFYs per second.
   - RSS per replica.
   - Raw results go to a gitignored folder; the summary goes to the readiness doc.
3. **Soak.** Two hours at a steady mid load. It passes when:
   - RSS stays within 10% after warm-up.
   - No `runner_jobs` or `cli_sessions` rows are left non-terminal.
   - No run is stuck.
   - Zero lost SSE events per client sequence.
4. **Suspects to check first:**
   - the main pool's `max: 10` (`db/kysely-client.ts:13`)
   - the unbounded bus send chain (`replica-bus.ts:75`, marked `ponytail:`)
   - one NOTIFY per PTY frame (ADR 0041 decision 9)

   Fix only what is cheap: a pool size, a batch, a missing index. Anything bigger goes in the readiness doc as a known ceiling with its number.
5. **Baseline.** A new "Load baseline" section in `.agents/release-readiness.md`: machine, N/M/K, the numbers for one and two replicas, the soak result, and the command to rerun it. The "Load" bullet in "The last 5%" shrinks to what only a customer network can show.

## Wave 10 — Reach: Linear, Gemini CLI, OpenCode (medium)

Branch `feat/wave-10-linear-gemini`. Changes shared: yes. ADRs 0046 (Linear bridge), 0047 (Gemini CLI dialect), 0048 (OpenCode dialect, if included).

1. **Linear as a third tracker.**
   - `services/linear-sync.ts`, `satisfies TrackerBridge`, registered at `agent-schedule-registry.ts:86`, advisory lock `atlas:trackers:linear`.
   - GraphQL API with an org-admin API key, encrypted like the Jira token.
   - A source = one Linear team + 1–10 labels + an optional workflow (ADR 0039's rules: the label is the approval, 5-minute polling, the source creator owns the Tasks, text imported only before work starts, `quoteUntrusted`).
   - Milestone comments through `milestoneLine`. At `done`, move the issue to the team's first `completed` state.
   - Link kind `linear_issue`; the "no tracker links" rule is amended again.
   - The UI goes on the project's Trackers tab (`?tab=jira`).
2. **Gemini CLI as a dialect.**
   - Fill `CLI_DIALECTS` (`shared/src/cli/dialects.ts:289`) and `API_DIALECTS` (`services/cli-dialects.ts:87`).
   - A migration adds `gemini` to the four `cli` CHECKs and seeds models (verified at plan time).
   - `gemini-output-parser.ts` reads `--output-format stream-json` (`init`, `message`, `tool_use`, `tool_result`, `error`, `result` with stats); tokens are recorded and cost is `null`, as in ADR 0038 decision 6.
   - Agent runs: `-p`, `-m`, `--approval-mode yolo`.
   - The Atlas MCP comes from a 0600 settings file the run points `GEMINI_CLI_SYSTEM_SETTINGS_PATH` at, with the token read from `$ATLAS_RUN_TOKEN` by env expansion, so it never reaches argv. Verify this against the CLI.
   - The runner probe reports `gemini` (`runner/src/probe.ts:37`, `cliBinary`, `ATLAS_GEMINI_BINARY`).
   - A fake `gemini` in `tests/runner-e2e/`.
   - `deploy/runner/Dockerfile` installs it.
   - Terminals and transcripts (`~/.gemini/tmp/<hash>/chats/`) are verified on the CLI first. If they don't fit, the terminal ships without a transcript, as Codex does in local mode.
   - The ADR gets a "what Gemini cannot do" table like ADR 0038's.
3. **One more CLI: OpenCode** (`sst/opencode`, MIT), included only if a half-day spike passes.
   - **Why OpenCode:**
     - It is open source and popular.
     - It runs on any model provider, including local Ollama, Bedrock and Vertex. That fits "the customer controls the machine and the model".
     - `opencode run --format json` emits structured events.
     - MCP is configured by a file that can read the token from env (`{env:ATLAS_RUN_TOKEN}`).
   - **The spike must show:**
     - one event per tool call, with a status
     - token usage per run
     - a non-zero exit when a run fails or has no login
     - no interactive prompt under `run`
   - If any of these fails, OpenCode goes to "Not doing" and the ADR says why.
   - **Rejected:**
     - Aider: no structured output.
     - Amp and Cursor CLI: they need the vendor's cloud account, which cuts against the USP.

Shared changes: `AgentCli`/`CliDialect` + `CLI_DIALECTS`, `IRunnerCapabilities`, `ExternalLinkKind`, protocol bump.

## Wave 11 — Polish and the USP (large)

Branch `feat/wave-11-polish`. Changes shared: yes. ADR 0049 (runner environment).

What an evaluator sees in the first hour, and what makes "runs on your machine" visibly better rather than just different.

1. **First-run onboarding.**
   - A "Get started" checklist on the Dashboard (`pages/dashboard/DashboardEmptyState.tsx`, shown from `Dashboard.tsx:39`), worked out from data with no new table:
     - runner installed and online (`GET /api/runners`)
     - CLI found and logged in (runner capabilities)
     - first project (admins) or first project joined (members)
     - first Task run, ending in a PR
   - **Each step links somewhere:**
     - the install commands, with this server's URL filled in (`npm i -g <server>/runner/atlas-runner.tgz`, `atlas-runner configure --url …`)
     - `/runners/connect`
     - project create
     - TaskNew with the `quick` workflow
   - Admins also see SSO, licence and a git credential.
   - The checklist hides once every step is done.
2. **Runner environment, first class.** Repo setup scripts already exist (`project_repos.setup_sh_body`/`setup_ps1_body`, `setupScriptFor`, `project-setup-runner.ts:71`), as do project env vars and secrets, admin-edited labels (`PATCH /api/admin/runners/:id`, `routes/runners.ts:76`), and probed versions (`IRunnerCapabilities.versions`). Close these gaps:
   - **"This runner's environment" view.** A runner detail page `/runners/:id`, opened from `Runners.tsx:85`, which today shows only CLI chips. It shows:
     - OS and architecture
     - runner version
     - workspace path
     - each CLI with its version and login state
     - toolchain versions
     - labels and slots
     - the local env keys (never values)
     - the checkouts on it (`runner_checkouts`)
     - recent runs
   - **Toolchains.** The probe adds a fixed list of tools (`node`, `pnpm`, `npm`, `python3`, `java`, `go`, `dotnet`, `docker`, `make`) plus `ATLAS_RUNNER_TOOLS` for extras. A project can list required tools; `runnerFit`'s `missing()` (`runner-exec.ts:197`) waits with "missing tool X", like a missing CLI.
   - **Per-runner environment.** `~/.atlas-runner/<name>/env` (KEY=VALUE, 0600) is merged into every job's env on that runner. Machine-specific values (JAVA_HOME, proxy, an internal registry token) stay on the machine, which is the USP. Only the key names go to the server, in `hello`.
   - **Labels.** A member edits the labels of their own personal runner (today org admins only: `Runners.tsx:36`). On a personal runner a label steers only its owner's Tasks.
   - **Test setup.** "Test on my runner" on the project Setup tab (`pages/project/SetupTab.tsx`) runs a repo's setup script in a scratch checkout on the caller's runner and shows the masked output.
   - Protocol bump.
3. **Actionable errors** for the top failure paths. One pure module, `services/failure-hints.ts`, turns a failure into `{ kind, message, fix }`, tested with real CLI strings. It builds on the patterns in `step-error-retry.ts:18` (the `ponytail:` there asks for a typed kind). The hint goes into park messages, the run page and the Queue.
   - **Runner offline** (`RUNNER_WAIT.none`, `runner-exec.ts:150`): which runner, last seen, the exact `atlas-runner run --name <n>` to run.
   - **CLI not logged in**: the runner's name and `claude login` / `codex login` / `gemini` / `gh auth login` / `glab auth login`.
   - **Credential auth failures** (expired PAT, GitHub App mint error `GhApiError`, `github-app-tokens.ts:85`): which credential, and a link to Credentials.
   - **Git push refused** (`runner/src/git.ts:140`; `workflow-engine.ts:1401`): protected branch, no write permission, a hook rejection or a non-fast-forward, each with its own fix.
   - **Budget blocked**: admins get a link to Admin → Budgets; members are told who to ask.
4. **Evaluator docs.**
   - The `README.md` top becomes product positioning around the USP: your machines, your CLIs, your logins, your network. The contributor setup moves to `docs/guide/development.md`.
   - `docs/guide/comparison.md`: Atlas, Factory and the GitHub stack, row by row (where the agent runs, environment control, data location, CLIs and models, git providers, trackers, SSO/SCIM, audit streaming, cost model). Dated, and only claims we can cite.
   - `docs/guide/install.md` opens with a 15-minute evaluator path: trial stack → real runner → first PR.
5. **UI consistency and accessibility sweep.**
   - Extend the axe checks (`@axe-core/playwright`, already a dependency; `e2e/a11y/`) to every page in `.agents/routes-map.md`.
   - Fix every serious and critical finding.
   - Add a keyboard pass on the admin pages and the Queue.
   - Use one page-header pattern.
6. **Empty states.** Every list page uses `EmptyState` / `HeroEmptyState` (`components/`) with one next action and the copy from its page doc. The sweep lists pages without one; `.agents/pages/*` is updated to match.

Shared changes: `IRunnerCapabilities` (tools, env keys), project required-tools schema, protocol bump.

## Not doing (until a customer asks)

- **SAML:** encrypted assertions, single logout, signed AuthnRequests, metadata URL fetch.
- **SCIM:** bulk operations, `/Me`, enterprise-extension attributes beyond `externalId`.
- **Git hosts:** PR APIs for Gitea, Forgejo and Azure Repos (they get generic push-only git), SSH remotes.
- **Trackers:** Bitbucket issues.
- **Log export:** log sinks other than webhook and syslog (no Splunk HEC, Datadog or S3 connectors; the webhook covers them through their HTTP intake); a bulk admin export of every transcript by date.
- **CLIs:** Aider, Amp, Cursor CLI.
- **Other:** hosted SaaS; a stored onboarding state.

## Verification

- **Per item:** its own unit tests plus one e2e spec, written test-first.
- **Per wave:** every gate in `.agents/release-readiness.md` (static, unit with coverage floors, build and bundle budget, `pnpm e2e`, runner e2e, `scripts/docker-drill.sh`), with the "Last run" table updated.
- **New golden-path rows** in `.agents/functional-checklist.md`:

  | Wave | Row |
  |---|---|
  | W6a | A GitLab Task ends in an MR whose state and pipeline Atlas follows; a Task on a generic git host ends at "branch pushed" with its link and receipt |
  | W6b | A Bitbucket Cloud Task and a Bitbucket Data Center Task each end in a PR whose state Atlas follows |
  | W7 | SAML login with team mapping; a SCIM deactivate ends the person's sessions and runners at once |
  | W8 | An audit event reaches a webhook and a TLS syslog receiver, signed, and survives a replica kill |
  | W9 | The load baseline reruns within 20% of the recorded numbers |
  | W10 | A Linear-sourced Task, and a Gemini Task, end in a PR |
  | W11 | A new user goes from the checklist to a first PR without the docs |

- **New `docs/guide/pilot-checklist.md` rows:** the customer's real SAML IdP and SCIM client (Okta or Entra), their GitLab, Bitbucket or other git host, their SIEM, their load.
- **Done** when every wave is merged with its gates green, and the pilot customer has run the golden path on their own IdP, git host and network.
