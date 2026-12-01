# Installing Atlas Enterprise (on-prem)

Atlas Enterprise is one server per organisation: a Docker image with the API and the web app on one
origin, plus Postgres. The AI agents and git never run on the server. Each person runs
**`atlas-runner`** on their own machine, and it runs their Tasks with their own git, `gh` (or `glab` for GitLab) and
Claude Code / Copilot logins.

This guide covers the server (install, first boot, SSO, licence), connecting runners, and upgrades and
backups. The everyday app is described in the [user guide](README.md).

---

## Evaluate in 15 minutes

Three steps on one machine with Docker, Node.js 22 or newer and one AI CLI you already use (`claude`,
`codex`, `copilot`, `gemini` or `opencode`). Each step says what you should see before you go on.

**1. Trial stack (5 minutes).** From a checkout of this repository:

```bash
docker compose -f deploy/docker-compose.trial.yml up --build
```

Open the `http://localhost:8080/setup#token=…` link the log prints and create your account
([`trial.md`](trial.md) has the details). *You should see* the Dashboard, the **Trial** badge in the
top bar, and `TRY-1` running to **Done** with simulated agents.

**2. A real runner (5 minutes).** The trial cannot run real agents or runner jobs, so swap it for a
real server on the same port. Stop the trial (`docker compose -f deploy/docker-compose.trial.yml down -v`),
then follow [§2](#2-install-the-server) with `ATLAS_PUBLIC_URL=http://localhost:8080` and no ingress,
and create your account with the setup token the log prints ([§3](#3-first-boot-the-setup-token)).
Then install a runner on the same machine, with the commands **My runners** shows:

```sh
curl -fsSLo atlas-runner.tgz http://localhost:8080/runner/atlas-runner.tgz
npm i -g --allow-scripts=node-pty,esbuild ./atlas-runner.tgz
atlas-runner configure --url http://localhost:8080
```

Answer its questions (the defaults are fine), open the link it prints, approve it, and say yes to
starting the runner. If your AI CLI is not signed in yet, sign in before you start it
(`claude auth login`, `codex login`, `copilot` then `/login`, run `gemini` once, or `opencode auth login`). *You should see* the
runner **Online** on **My runners**; its page (click its name) lists your CLI with its version (the
Login column reads "Logged in" for Claude Code and "Login not checked" for the other AI CLIs) and the toolchains it found.

**3. First PR (5 minutes).** Follow the **Get started** checklist on the Dashboard: add your repository
as a project. A new server has no **Quick change** workflow yet: the checklist's **Add Quick change**
installs it from the Marketplace. Then the checklist's **New Task** opens a Task with Quick change
selected; write a one-line goal and submit. *You should see* the Task go from Queued to In review with
a pull request (or a pushed branch on a host without pull requests) linked on the Task, and the
checklist's first four steps ticked. As the org admin you also see the organisation steps (single
sign-on, licence, a git credential); the card hides itself only when those are done too, or when you
hide it.

## 1. What you need

Only want to look around first? [`trial.md`](trial.md) starts a throwaway demo with one command.

- A Linux host with Docker Engine 24+ and Docker Compose v2.
- A DNS name and a TLS-terminating ingress or load balancer (nginx, Traefik, an ALB, …) in front of
  the container. Atlas speaks plain HTTP on one port and expects TLS to end in front of it.
- Outbound HTTPS from the server to your identity provider (for SSO) and, for online licences, to the
  License Portal.
- On each developer machine: Node.js 22 or newer, git, and the AI CLIs they use (`claude`, `copilot`,
  or Ollama), already logged in. `gh` logged in if workflows open pull requests on GitHub; `glab` logged in for GitLab repos that have no
  server credential (see [GitLab](#gitlab)).
- If you point `DATABASE_URL` at your own Postgres instead of the bundled one: connect directly or
  through a **session**-mode pooler. Transaction pooling (PgBouncer `pool_mode=transaction`) breaks
  `LISTEN/NOTIFY` and the advisory locks Atlas holds while it dispatches work and runs migrations,
  even with one replica. Do not set `idle_in_transaction_session_timeout` or
  `idle_session_timeout` for the Atlas user: they can abort a boot or drop a held lock.

## 2. Install the server

From a checkout of the Atlas repository (or the release bundle):

```sh
cp deploy/.env.example deploy/.env
```

Fill in `deploy/.env`:

| Setting | What to put there |
|---|---|
| `POSTGRES_PASSWORD` | A long random string. Postgres runs only on the compose network. |
| `ATLAS_PUBLIC_URL` | The `https://` origin people open, for example `https://atlas.acme.com`. Browser writes must come from this origin; SSO redirects and the runner download use it. |
| `ATLAS_MASTER_KEY` | Base64 of 32 random bytes: `node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"`. Every stored secret (SSO client secret, git credentials, project secrets) is encrypted under it. |
| `ATLAS_HTTP_PORT` | The host port your ingress forwards to (default 8080). |
| `ATLAS_TRUST_PROXY` | Your reverse proxy's address or CIDR (a comma list for several, for example `10.0.0.5,10.1.0.0/16`), so the audit log and login throttling see real client addresses. Prefer this to `true`: `true` believes any client's own `X-Forwarded-For` header, so anyone who reaches the server can pose as any address and dodge per-address sign-in limits. |
| `ATLAS_GITHUB_HOST` | Optional. `github.com` (default), or the hostname of one GitHub Enterprise Server, for example `github.example.com`. See [GitHub Enterprise Server](#github-enterprise-server). |
| `ATLAS_GITLAB_HOST` | Optional. `gitlab.com` (default), or the hostname of one self-managed GitLab, for example `gitlab.example.com`. Must differ from `ATLAS_GITHUB_HOST`. See [GitLab](#gitlab). |
| `ATLAS_BITBUCKET_DC_HOST` | Optional. The hostname of one Bitbucket Data Center, for example `bitbucket.example.com` (no context path). Must differ from the GitHub and GitLab hosts. Unset: Data Center URLs are generic. Bitbucket Cloud needs no setting. See [Bitbucket](#bitbucket). |
| `ATLAS_LICENSE`, `ATLAS_LICENSE_PORTAL_URL` | Optional. See [Licence](#5-licence). |

> **Keep `ATLAS_MASTER_KEY` with your database backups.** Without it, a restored database cannot
> decrypt any stored secret. Never change it on a running install.

Build and start:

```sh
docker compose -f deploy/docker-compose.yml --env-file deploy/.env up -d --build
```

The `atlas` container runs the database migrations, then starts the server. Check that it is up:

```sh
curl -fsS http://localhost:8080/api/health
```

Point your ingress at that port and open `ATLAS_PUBLIC_URL`.

## 3. First boot: the setup token

A fresh install has no users. The server prints a **setup token** to its log:

```sh
docker compose -f deploy/docker-compose.yml --env-file deploy/.env logs atlas | grep "setup token"
# [setup] No users yet. Open /setup and enter this one-time setup token: 3vN…
```

Open `https://atlas.acme.com/setup` and enter the token. The wizard creates the first **org admin**
(a break-glass email + password account), the organisation name and timezone, and optionally the
licence and SSO. After setup, `/setup` is closed and the token no longer works. The token is derived from
`ATLAS_MASTER_KEY` and the install, so a restart before setup is finished prints the same token.

Keep the break-glass account even after SSO works: it is how an admin signs in if the identity
provider is unreachable.

## 4. Single sign-on (OIDC)

Atlas signs people in with any OpenID Connect provider (Entra ID, Okta, Google Workspace, Keycloak, …).

1. Register an application (web, authorization code flow with PKCE) in your identity provider.
   - Redirect URI: `https://atlas.acme.com/api/auth/oidc/callback`
   - Scopes: `openid email profile`, plus the provider's groups scope if it needs one (table below)
   - Add a **groups** claim to the ID token, and create a group for Atlas org admins.
2. Enter the issuer URL, client id, client secret, the allowed email domains and the admin group in the
   `/setup` wizard. To change them later, an org admin uses **Admin → SSO** (`/admin/sso`; leaving the
   client secret blank keeps the stored one). Turning local (password) sign-in off has no UI yet: send
   `PUT /api/admin/sso` with `local_login_enabled: false`; it is refused until SSO is configured.
3. The login page now shows **Sign in with SSO**. The first sign-in creates the user (it needs a free
   licence seat). Members of the admin group become org admins; everyone else is a member.

### Groups

Atlas reads a person's groups from the claim named in **Groups claim** (default `groups`) and asks
for the **Extra scope** after `openid email profile`. A new install asks for `groups`; an install that
already had SSO before this setting existed asks for nothing extra until an admin sets it, because
some providers refuse a scope they do not know.
The `/setup` wizard has no Extra scope field, so a new install always asks for `groups` at first.
On Entra ID or Google Workspace (blank in the table below), the first SSO sign-in fails with
`invalid_scope` until you sign in with the setup admin's password and clear **Extra scope** on
**Admin → SSO**.

| Provider | Extra scope | Groups claim | Notes |
|---|---|---|---|
| Okta | `groups` | `groups` | Add a groups claim to the authorization server. |
| Entra ID | blank | `groups` | Values are group Object IDs, not names: put the Object ID in **Admin group**. Add the groups claim under **Token configuration** and choose **Groups assigned to the application**: a user in more than 200 groups otherwise gets a token without the list ("overage"), which Atlas reads as groups unknown. |
| Keycloak | `groups` | `groups` | Create a `groups` client scope with a **Group Membership** mapper and add it to the client. Matching is exact: turn off **Full group path** in the mapper, or write the group with its leading slash (`/engineering`). |
| Google Workspace | blank | — | Google sends no group claim; manage admins in **Admin → Users** instead. |

When the ID token has no list under the claim and an admin group or a team's IdP group is set, Atlas asks the provider's
userinfo endpoint. If that call fails, or answers for a different user, the sign-in fails and nothing
changes. If neither the token nor userinfo lists groups, Atlas treats the groups as unknown: the
person's role and teams are left as they were and a warning is logged. A list with anything but
plain strings in it counts as unknown too. So someone removed from the admin group in
the provider keeps admin until their groups can be read again; demote them in **Admin → Users** if
that matters.

A team can follow an IdP group: set **IdP group** on the team in **Admin → Teams**. At each SSO
sign-in, a person in that group who is not on the team joins it as Member, and a person on the team
who is not in the group leaves it, including someone added by hand. A role an admin raised for a
synced person stays. Teams with no IdP group are never touched, nor are accounts with a local
password (break-glass). Group values match exactly, case included (Entra ID: the group's Object ID).
These changes appear in **Admin → Audit log** as System.

Only verified email addresses in the allowed domains can sign in. An org admin can turn off password
sign-in (`local_login_enabled: false`) once SSO works.

### Email notifications

People can choose Email as their notification channel. Messages go to their sign-in address. An org
admin sets the mail server once under **Admin → Email**: the SMTP host and port, the security
(STARTTLS on 587, TLS on 465, or None for an unauthenticated internal relay on 25), a username and
password if the server needs a sign-in, and the From address. **Send test email** sends a test to
your own address. STARTTLS is required when selected: a server that does not offer it fails the
send rather than receiving the password in clear. Certificates are always verified. If your mail
server uses a private CA, mount its certificate and set `NODE_EXTRA_CA_CERTS=/path/to/ca.pem` on the
server container. The server needs outbound access to the mail server.

## 4a. Single sign-on (SAML 2.0)

Atlas also signs people in with SAML 2.0 (Okta, Entra ID, any SAML IdP). One protocol is active at a time: choose **SAML 2.0** on **Admin → SSO**. The OIDC settings are kept, so you can switch back. People who signed in by OIDC are linked by email on their first SAML sign-in and keep their role, teams and Tasks. The allowed email domains and the admin group are shared with OIDC.

What to give the IdP (shown with copy buttons on **Admin → SSO**; replace `atlas.acme.com` with your `ATLAS_PUBLIC_URL`):

| Field | Value |
|---|---|
| Entity ID (Audience) | `https://atlas.acme.com/api/auth/saml/metadata` |
| ACS URL (Reply URL, Single sign-on URL) | `https://atlas.acme.com/api/auth/saml/acs` |
| SP metadata | the Entity ID URL above serves it as XML, for IdPs that import it |

The ACS URL is compared as an exact string: scheme, host and port must equal `ATLAS_PUBLIC_URL`, with no trailing slash. Atlas never fetches your IdP's metadata URL: download the metadata and paste it (or upload the file) into **Admin → SSO**. Metadata with XML comments is refused: delete them first.

**Attributes** Atlas reads: `email`, `displayName` and `groups`. Entra's long claim names work too. If the Name ID is an email address Atlas uses it when no email attribute is sent. A **Transient** Name ID is refused: use **Persistent** or **EmailAddress**.

### Okta

1. **Applications → Create App Integration → SAML 2.0.**
2. **Single sign-on URL** = the ACS URL. **Audience URI (SP Entity ID)** = the Entity ID. Name ID format **Persistent** or **EmailAddress**, not Transient.
3. Attribute statements: `email` = `user.email`, `displayName` = `user.displayName`. Group attribute statement: name `groups`, with a filter that matches the groups you want sent (for example the Atlas groups).
4. After saving, open **Sign On**, copy the **Metadata URL**, open it in a browser, save the XML to a file, and paste it into **Admin → SSO**. Assign people or groups to the app.

### Entra ID

1. **Enterprise applications → New application → Create your own**, then **Single sign-on → SAML**.
2. **Identifier (Entity ID)** = the Entity ID. **Reply URL (ACS)** = the ACS URL.
3. Attributes and claims: `email` = `user.mail`, `displayName` = `user.displayname`. **Unique User Identifier** = `user.objectid` is recommended: a UPN that changes would otherwise orphan the person's link.
4. Add a groups claim, **Groups assigned to the application**. Group values are Object IDs, not names: put the Object ID in **Admin group** and in a team's **IdP group**. (Groups assigned to the application avoids the "overage" case, where more than 200 groups arrive as a link that Atlas reads as groups unknown.)
5. Download **Federation Metadata XML** and paste it into **Admin → SSO**.

### Groups and teams

They behave as in OIDC (§4, Groups): at each sign-in a person joins the teams whose **IdP group** they are in and leaves those they are not in. If the assertion carries no groups attribute, teams and role are left alone.

### Certificate rotation

Atlas trusts exactly the certificates in the last pasted metadata: a paste replaces the stored certificates, it never merges with them. To rotate without a gap, paste metadata that lists both the old and the new certificate, which Okta and Entra ID publish while a rotation is in progress, then paste again after the IdP drops the old one. If your IdP's metadata only ever lists the active certificate, paste it right after you activate the new one; sign-in fails between the two steps.

### IdP-initiated sign-in (app tile)

**Allow IdP-initiated sign-in** lets people start from the Okta or Microsoft app tile. **Off is safer, and it is off by default:** with it on, a signed response posted from a foreign page can sign a browser in (login CSRF), because there is no Atlas request to bind it to. Turn it on only if people need the tile. Sign-in from Atlas works either way.

Known limit: if the IdP changes a person's Name ID, sign-in fails with "sso_failed" until an admin clears their link.

## 4b. SCIM provisioning

SCIM 2.0 lets the IdP create, update and deactivate people and push groups as teams. It works with OIDC or SAML sign-in. It never sees, changes or links an account with a local password (the break-glass admin).

1. **Admin → SSO → SCIM tokens → New token.** Label it (for example `Okta`). Copy the secret from the dialog: **it is shown once**. Only its hash is stored.
2. **Base URL** (shown on the same card): `https://atlas.acme.com/api/scim/v2`.
3. Rotation: create a new token, paste it into the IdP, revoke the old one. A revoked token fails at its next request.

### Okta

**Provisioning → Integration → Configure API integration** (the app must have SCIM 2.0 enabled), then:

- SCIM connector base URL = the base URL. Unique identifier field for users = `userName`.
- Supported provisioning actions: **Push New Users**, **Push Profile Updates**, **Push Groups**.
- Authentication mode: **HTTP Header**, Authorization = `Bearer <token>`. Use **Test API Credentials**.
- **To App**: enable **Create Users**, **Update User Attributes**, **Deactivate Users**. Push groups from **Push Groups**.

### Entra ID

**Provisioning → Automatic.** **Tenant URL** = the base URL, **Secret Token** = the token, **Test Connection**. The default attribute mappings work: Atlas stores `userName`, `externalId`, `displayName`, the name parts and the primary email, and ignores the rest (title, addresses, manager and so on) without error. Add the groups mapping if you want groups: it uses the group's Object ID as `externalId`, the same value the SAML groups claim carries.

### What it does

- A created person is a **member** and takes a licence seat at once, before their first sign-in (a create with no free seat fails with 409). Role changes stay in Atlas (the admin group).
- **A group pushed from the IdP becomes a team** whose IdP group is the group's Object ID (Entra) or name (Okta). Pushing adds members; it never changes a role. Members who are not yet provisioned, or who are break-glass accounts, are skipped. Removing a group from the push unmaps the team (**IdP group** cleared) but keeps the team, its projects and people.
- **Deactivating a person** (unassign, or `active: false`) in the same request: signs them out, pauses their terminals (kept on disk, not stopped, so nothing is pushed in their name), revokes their runners, refuses their run and terminal tokens, closes their live streams and frees their seat. Agent runs they had already started finish. If a step fails, Atlas answers with an error so the IdP retries, and the retry finishes it.
- **Reactivating** (assign again, or `active: true`) works from the IdP, and from **Admin → Users**. Either way it needs a free seat (409 without one).
- **A person who already signed in by SSO** is linked, not duplicated, when the IdP first pushes them: Atlas matches the pushed primary email to an account with no SCIM link and no password. This covers Entra, whose `userName` is the UPN rather than the email.
- Every SCIM change is in **Admin → Audit log** as System, with `via: scim`.

Known limits:

- SCIM **does not check the allowed email domains** when it creates a person (SSO sign-in does). Anyone you assign in the IdP gets an account and a seat; scope your IdP assignments accordingly.
- After a group is **removed** (DELETE), its team keeps its name, so pushing the same group again answers 409 until an admin sets **IdP group** on that team in **Admin → Teams**.
- There is no throttle on failed SCIM tokens; the token carries 256 bits.

## 5. Licence

The licence sets the number of seats (active people) and the expiry date. Without one, Atlas lets
the people who already exist keep signing in, but nobody new can join.

- **Install or renew:** upload the licence in **Admin → License** (or give it at `/setup`, or set
  `ATLAS_LICENSE` in `deploy/.env`; an env licence is applied at boot only when it is newer than the
  installed one).
- **Online licences** check in once a day with the License Portal when `ATLAS_LICENSE_PORTAL_URL` is
  set. Offline installs leave it empty and upload renewals by hand. **Admin → License → Export usage
  report** produces the file your vendor may ask for.
- **Expiry:** after the expiry date a grace period starts (a banner warns everyone); after grace Atlas
  is read-only: no new workflow runs, terminals or runner jobs until a renewed licence is uploaded.

## 6. Connecting runners

Each person connects one or more machines from **My runners** (`/runners`), which shows these commands
with your server's address filled in:

```sh
curl -fsSLo atlas-runner.tgz https://atlas.acme.com/runner/atlas-runner.tgz
npm i -g --allow-scripts=node-pty,esbuild ./atlas-runner.tgz
atlas-runner configure --url https://atlas.acme.com
```

- The package comes from your server, at your server's version. Re-run the `curl` and `npm i -g` lines
  after every server upgrade. The tarball is downloaded first because npm 12 refuses to install from
  a URL by default. (`--allow-scripts` is needed by npm 11+, which otherwise skips the native
  terminal module's install step; older npm ignores it.)
- On a terminal, `configure` asks for anything you did not pass, one question per line: the server
  URL (checked against `/api/health`), the runner name (default: this machine's short hostname), the
  workspace folder (default `~/atlas-work`, created if missing) and the proxy port (blank: the first
  free one from 4510). It then checks the machine and offers a fix where it can:
  - **git identity** (`git config --global user.name` / `user.email`): asks for and sets any that are missing.
  - **`gh`** (and `glab` if installed): when logged out, after approval it offers to log `gh` in with
    your Atlas GitHub connection (**Preferences → Connections**; the token goes to
    `gh auth login --with-token` on stdin and is never shown, then `gh auth setup-git`), or to run
    `gh auth login` for you.
  - **AI CLI**: lists which of claude, copilot, codex, gemini and opencode it found, each logged in,
    not logged in (with how to log in) or login not checked; only Claude Code is checked
    (`claude auth status`). With none it tells you how to install Claude Code (`claude`, then `/login`).
  - **Machine-only variables**: `KEY=VALUE` lines until a blank one, appended to `~/.atlas-runner/<name>/env`.
- Scripts and CI pass every flag (`--url`, `--name`, `--workspace`, optional `--proxy-port`) and get
  no questions; without a terminal, a missing flag prints the usage and exits 1, as before.
- `configure` prints a code and a link to `/runners/connect`. Open it while signed in and approve it
  **as yourself** (not as a shared runner, for your own machine): the runner is now yours, and its
  token is saved under `~/.atlas-runner/<name>/`. It then checks your Atlassian connection: "Jira is
  connected as <account>.", or "Jira is not connected. Connect it once in Atlas:
  <url>/settings?tab=connections" (an older server without `/api/runner/connections` gets the plain
  reminder), and offers to start the runner; later, start it with
  `atlas-runner run --name <name>`.
- `run` connects outbound over one WebSocket to `wss://<your server>/api/runners/connect`, so the
  machine needs no inbound port. The runner shows **Online** on My runners, with the CLIs it found.
- Agent steps run the AI CLIs on that machine. Start it with `ATLAS_AI_ENABLED=false` only for a dry
  run of the setup: the runner then simulates agent runs, says so when it comes online, and shows a
  `simulated` chip on My runners.
- The runner hosts the Atlas MCP endpoint for its agents on a local port: `configure`
  picks the first free one from 4510 (so a runner on the server's machine never collides with the
  server's MCP on 4500) and saves it; `--proxy-port` on `configure` sets it yourself. `configure` also registers that endpoint as the `atlas` MCP server for
  the AI CLIs it finds: `~/.claude.json` for Claude Code (and Ollama, which runs it;
  `CLAUDE_CONFIG_DIR` moves it) and `~/.copilot/mcp-config.json` for Copilot (`COPILOT_HOME`).
  Other entries in those files are kept, an identical `atlas` entry is left alone, and a file that
  is not valid JSON is never rewritten (configure prints the URL to add by hand). With
  `--proxy-port 0` the port changes every run, so nothing is registered. Nothing is written to
  `~/.codex/config.toml`: Codex runs and terminals get the Atlas MCP server by flag. If that file
  already has an `[mcp_servers.atlas]` entry of your own (for example a stdio one), Codex terminals
  and runs that are not on a Task merge it with Atlas's flags and may fail to reach Atlas; remove or
  rename it.
- Codex (`@openai/codex`) needs `codex login` once per machine, as the user the runner runs as.
- Gemini CLI (`@google/gemini-cli@0.68.0`) needs a sign-in (run `gemini` once) or `GEMINI_API_KEY`
  in the runner's environment, as the user the runner runs as. `configure` registers nothing for it.
  Instead, before each Gemini run and terminal, Atlas upserts this entry into that user's
  `~/.gemini/settings.json` (`$GEMINI_CLI_HOME/.gemini/settings.json` if set):
  `"atlas": {"url": "${ATLAS_MCP_URL}", "type": "http", "headers": {"Authorization": "Bearer ${ATLAS_RUN_TOKEN}"}}`.
  Every other key is kept, and the file is written atomically (0600 if new).
  Gemini fills both variables from the run's environment, so no token is stored. In your own
  `gemini` sessions they are unset, and the entry only produces a connection warning for `atlas`.
  If the file has comments, Atlas does not rewrite it: the run fails and names the entry to add
  by hand. The machine's system settings (`/etc/gemini-cli/settings.json` and the like) are not
  touched and apply as usual (ADR 0047).
- OpenCode (`opencode-ai@1.19.5`) needs a provider logged in (`opencode auth login`, or the provider's
  own key in the runner's environment), as the user the runner runs as. `configure` registers nothing
  for it: each run and terminal gets Atlas's MCP server in `OPENCODE_CONFIG_CONTENT`, holding only
  `{env:ATLAS_MCP_URL}` and `Bearer {env:ATLAS_RUN_TOKEN}`, which OpenCode fills from the run's
  environment. Nothing is written to the user's OpenCode config, and a repo's own `opencode.json`
  cannot replace the `atlas` entry (ADR 0048). Install it with `--allow-scripts=opencode-ai` on npm 12.
- A queued Task runs on its owner's online runner with a free slot, else on a shared runner if its
  project allows them (below). If neither exists it waits, and the Queue says so. Org admins see
  every runner under **Admin → Runners** and can revoke any.
- What a runner receives: the files a step needs, a short-lived run token, and each repo's setup
  script with its `${variable.KEY}` placeholders filled in. The only secret values a runner ever
  holds are the ones those scripts use; other org and project secrets stay on the server, which
  masks every secret value in the output a runner sends back before it is stored or shown.
- **Machine-only variables** go in the runner's env file, `~/.atlas-runner/<name>/env`
  (`configure` creates it empty at mode 0600): `KEY=VALUE` per line, for example `JAVA_HOME`,
  `HTTPS_PROXY` or a private registry token. Every job the runner starts gets them, git pushes
  included; Atlas's own variables win over a key of the same name. The values never leave the
  machine: the server receives only the key names, and the runner masks any value of 8 or more
  characters (4 or more when the key looks like a secret) as `***` in everything it reports. The
  runner will not start while the file is readable by other users (`chmod 600` it). Values are
  literal: no `$VAR` expansion (write a `PATH` as the full list of absolute folders), and no
  `# comment` after a value. Edit the file,
  then press **Re-check** on the runner's page; no restart needed (ADR 0049).
- The runner reports the toolchains it finds (`node`, `pnpm`, `npm`, `python3`, `java`, `go`,
  `dotnet`, `docker`, `make`). To report more, start it with `ATLAS_RUNNER_TOOLS`, a
  comma-separated list of lowercase names, e.g. `ATLAS_RUNNER_TOOLS=terraform,kubectl atlas-runner run --name laptop`.
  A project can require tools; its Tasks wait for a runner that has them.
- **The runner's page** (**My runners** → its name, `/runners/<id>`; the owner and org admins) shows
  its OS and architecture, runner version, workspace, each AI CLI with its version and login state,
  the toolchains, labels and slots, the env-file key names (never values), its checkouts and recent
  runs. **Re-check** probes again after you install a tool or edit the env file. The owner edits the
  labels of a personal runner there; labels are a routing hint, not a security boundary (ADR 0049).
  Claude Code's login is checked with `claude auth status`; the other AI CLIs read **Login not checked**
  until their checks land (see the pilot checklist, P12).

### Shared runners (always-on)

A shared runner is a server or container that belongs to the org, not to a person. A queued Task, a
manual "Start now" and a scheduled project run use one when the project allows shared runners and the
owner's own runner is missing or full (the owner's runner always wins first). A Task with no owner
runs only on a shared runner. Terminals, Run-now, agent tests and the folder picker never do.

Consequences: pull requests are authored by the bot account logged in on that machine, commits carry
its git identity, and AI usage bills to the key set there. Every project you allow shares one OS user
on that machine, so their clones are reachable from each other, and so are the secrets their setup scripts use (ADR 0035, ADR 0036).

**Docker.** Build the image, then start it (the variables are all pass-through except the two required ones):

```sh
docker build -t atlas-runner deploy/runner
docker run -d --restart unless-stopped --name atlas-runner-build-01 -v atlas-runner:/home/node \
  --env-file /etc/atlas-runner/build-01.env atlas-runner
```

with `chmod 600` on that file (so tokens stay out of `docker inspect` and shell history):

```sh
ATLAS_URL=https://atlas.acme.com
ATLAS_RUNNER_NAME=build-01
ATLAS_RUNNER_WORKSPACE=/home/node/work
GH_TOKEN=...
ANTHROPIC_API_KEY=...
GIT_AUTHOR_NAME=...
GIT_AUTHOR_EMAIL=...
GIT_COMMITTER_NAME=...
GIT_COMMITTER_EMAIL=...
ATLAS_AI_ENABLED=true
```

`docker logs atlas-runner-build-01` prints the link and code. Open it as an org admin and tick
**Shared runner**. An unapproved container prints a new code every 10 minutes; if the server is
unreachable it exits with a clear message and Docker retries. Upgrade after a server upgrade with
`docker restart` (the runner package is reinstalled from the server at start). The AI CLIs (Claude Code,
Codex, Gemini CLI and OpenCode) are pinned in the image; to update them rebuild with
`docker build --build-arg AI_CLI_PACKAGES="@anthropic-ai/claude-code@<version> @openai/codex@<version> @google/gemini-cli@<version> opencode-ai@<version>" -t atlas-runner deploy/runner`.
To run Gemini agents on the container, pass `-e GEMINI_API_KEY=…` or sign in once with
`docker exec -it atlas-runner-build-01 gemini`; Gemini runs are priced at list price and count toward budgets.
To run Codex agents on the container, log it in once with
`docker exec -it atlas-runner-build-01 codex login --device-auth`; the login is kept in the volume
(`/home/node/.codex`). A Codex login on a shared runner is spent by every project that uses the runner
and is not capped by budgets (ADR 0034); tokens are visible in Analytics.
`gh` is installed unpinned from GitHub's apt repository, so a rebuild picks up its latest release.
`glab` is pinned (`GLAB_VERSION` in the Dockerfile, checksum-verified at build); change it with
`--build-arg GLAB_VERSION=<version>`. For a self-managed GitLab, pass `-e GITLAB_HOST=gitlab.example.com`
to the container.

**systemd.** Create a user `atlas`; install Node 22, git, `gh` (and `glab` for GitLab) and the AI CLIs for it (Claude Code; Codex or Gemini CLI if your agents use them), and log in as
that user (a bot account). Run the three commands above once over SSH as `atlas` and approve the code as
shared. Then copy `deploy/runner/atlas-runner@.service` to `/etc/systemd/system/` and run
`systemctl enable --now atlas-runner@build-01`. The unit's `PATH` includes `/home/atlas/.npm-global/bin`;
if your npm prefix differs, edit that line or override it with `systemctl edit atlas-runner@build-01`.
Put runner environment (`GH_TOKEN`, `GITLAB_HOST` for a self-managed GitLab, `ANTHROPIC_API_KEY`) in `/etc/atlas-runner/build-01.env`, owned by root with mode 600 (systemd reads it as root). A revoked
runner exits at once; the unit stops retrying after 5 starts in 5 minutes.

Set **labels** and **Tasks at once** (1 to 32) per runner on Admin → Runners; a workflow's required
labels must all be on the runner. Turn shared runners on per project (org admins only). Revoke a
shared runner from Admin → Runners.

### GitHub Enterprise Server

Atlas talks to one GitHub host: `github.com`, or one GitHub Enterprise Server (GHES).

- Set `ATLAS_GITHUB_HOST=github.example.com` in `deploy/.env` **before first boot**. A bare hostname
  only (a port is allowed: `github.example.com:8443`); anything else stops the server at boot with
  `ATLAS_GITHUB_HOST must be a bare hostname`. Atlas reads the API at `https://<host>/api/v3`.
- One install uses one GitHub host. A repo URL on any other host (github.com included, on a GHES
  install) is a GitLab repo when it is on `ATLAS_GITLAB_HOST`, and otherwise a push-only generic one
  (see [Other git hosts](#other-git-hosts-push-only)); a GitHub credential is refused on it. Changing the
  host later turns existing repos into generic ones and leaves PR links pointing at the old host.
- Create the service credentials (personal access token, GitHub App) on that host.
- Each runner user runs `gh auth login --hostname github.example.com`, and `gh auth status` must be
  clean for every host it lists. The runner's "gh logged in" check passes for any host `gh` knows,
  so someone logged in to github.com only finds out when their first PR fails.
- GHES needs runners: `ATLAS_EXECUTION=local` (single-machine development) supports github.com only.

### GitLab

Atlas talks to one GitLab host: `gitlab.com`, or one self-managed GitLab. A Task on a GitLab repo ends
in a merge request whose state and pipeline Atlas follows, like a GitHub PR (ADR 0042).

- Set `ATLAS_GITLAB_HOST=gitlab.example.com` in `deploy/.env` **before first boot** (default
  `gitlab.com`). A bare hostname only (a port is allowed: `gitlab.example.com:8443`), and it must
  differ from `ATLAS_GITHUB_HOST`; otherwise the server stops at boot (`ATLAS_GITLAB_HOST check
  failed`). Atlas reads the API at `https://<host>/api/v4`. GitLab installed under a sub-path
  (`https://example.com/gitlab`) is not supported.
- Create a personal, project or group access token with the scopes `api` and `write_repository`, for
  a user with at least the Developer role on the projects. Add it under **Admin → Service
  credentials** with host **GitLab** (its git username is `oauth2`). Attach it to GitLab repos only:
  a credential of another provider is refused on a GitLab repo, and the reverse.
- Add repos by their https URL, nested groups included: `https://gitlab.example.com/acme/platform/api.git`.
- With the credential on the repo, the server opens and reads merge requests itself. In runner mode
  the runner still clones and pushes with its user's own git credentials, so every runner user needs
  git push access to the GitLab projects (a credential helper or `glab auth login`); only the MR moves
  to the server. A runner without it fails at the clone, before any agent time is spent.
  Git HTTP redirects are refused for GitLab and generic hosts, so clone by the host's final URL: a
  host that redirects git traffic fails the clone. A GitLab repo
  without a server credential, in runner mode, uses each runner's own `glab`: every runner user runs
  `glab auth login --hostname <host>`. For a self-managed host also set `GITLAB_HOST=<host>` (with
  `:<port>` on a custom port) in the runner's environment: the runner refuses to point `glab` at a
  host other than the one `glab config get host` reports. A runner that is not logged in leaves the
  Task queued with "GitLab CLI not logged in".
- GitLab Issues can feed Tasks like GitHub Issues: the project's **Trackers** tab, **GitLab Issues**.
  Only labels set by Reporters and above count, and the labels `None` and `Any` are refused.

### Bitbucket

Atlas supports Bitbucket Cloud (`bitbucket.org`) and one Bitbucket Data Center. A Task on a Bitbucket repo ends in a pull request the server opens and follows (state and build status), like GitHub (ADR 0042). There is no Bitbucket CLI, so every Bitbucket repo needs a server credential.

- **Cloud:** create a repository, project or workspace **access token** with the scopes `repository:write` and `pullrequest:write`. Add it under **Admin → Service credentials** with host **Bitbucket Cloud** and attach it to the repo. App passwords were retired on 2026-06-09, and a user API token alone does not work: a workspace that cannot issue access tokens cannot connect.
- **Data Center:** set `ATLAS_BITBUCKET_DC_HOST=bitbucket.example.com` in `deploy/.env` **before first boot** (a bare host, optional port; it must differ from `ATLAS_GITHUB_HOST` and `ATLAS_GITLAB_HOST`). Create an **HTTP access token** with Repository write, and add it with host **Bitbucket Data Center**. Atlas sends it as a Bearer token over the REST API and over git HTTPS, scoped to that host; until the host is set the credential is refused. Add repos by their `/scm/` clone URL (`https://bitbucket.example.com/scm/KEY/repo.git`; a personal repo is `/scm/~user/repo.git`, user lower-case). Browse URLs are refused. Use Data Center 8.x or later.
- A credential of another provider is refused on a Bitbucket repo, and the reverse. A token containing a control character (such as a pasted newline) is refused.
- **Runner mode:** the runner still clones and pushes with its user's own git credentials for the host (a credential helper); Atlas never sends the server token to a runner. Only the PR moves to the server.
- **Upgrading** from a release where `bitbucket.org` repos were push only: those repos on a Generic credential are refused with the mismatch message (in local mode pushes and PRs both stop; in runner mode the push still lands with the runner's own git credentials and only the server-side PR fails), until you attach a Bitbucket Cloud access token on the **Repos** tab. They now also close the Task when the PR merges, no longer record "Branch pushed" links, and ignore any branch link template.

### Other git hosts (push only)

Any other https git host (Gitea, Forgejo, Azure Repos, a plain git server) works up
to a pushed branch. Atlas has no pull-request support there: a Task ends at **Branch pushed** in
review, its run receipt is posted as a comment on the Task, and the owner opens the pull request on
the host and marks the Task done.

- Add the repo by its https URL (at least `<host>/<owner>/<repo>`). `git@…` and `ssh://` remotes are
  not supported.
- Add a **Generic git** service credential: a token, or a username and password, that the host accepts
  over HTTPS. The token is sent only to the repo's own host. In runner mode the runner clones and
  pushes with its user's own git credentials, so every runner user needs git push access to the host.
- Optionally set a **Branch link** on the repo (Repos tab → Edit), so the Task links to the pushed
  branch: an https URL on the host with `{branch}`, and optionally `{owner}` and `{repo}`, for example
  `https://git.example.com/{owner}/{repo}/src/branch/{branch}`.

## 7. Upgrades

```sh
git pull            # or unpack the new release bundle
docker compose -f deploy/docker-compose.yml --env-file deploy/.env up -d --build
```

If the `atlas-data` volume predates the non-root image, fix its ownership once: `docker compose -f deploy/docker-compose.yml --env-file deploy/.env run --rm -u root atlas chown -R node:node /home/node/.atlas`.

Migrations run when the container starts. They only go forward: **take a backup first** (below);
restoring it is the rollback. `scripts/docker-drill.sh` in the repository rehearses install,
upgrade, backup/restore and restarts on a throwaway stack if you want to try a release first. After the upgrade, everyone re-runs the `npm i -g …` line from My
runners so their runner matches the server. When a release raises the runner protocol, an old runner
is refused until it is reinstalled ("Update your runner: this server speaks runner protocol …"), so
every runner, personal and shared, must be upgraded before it takes work again. The release that adds
Codex raises it to 3 (ADR 0038); the release that adds GitLab raises it to 4 (ADR 0042); the release
that adds Gemini CLI raises it to 5 (ADR 0047).

## 7a. Running two replicas

One replica is the default and is enough for most installs: a restart takes seconds and nothing is
lost. Run two or more when the server must stay up through a host or container failure.
`deploy/docker-compose.ha.yml` runs two replicas behind Caddy on one Postgres:

```sh
docker compose -f deploy/docker-compose.ha.yml --env-file deploy/.env up -d --build
docker compose -f deploy/docker-compose.ha.yml --env-file deploy/.env logs atlas-1 atlas-2 | grep "setup token"
```

Both replicas print the **same** setup token; use it once. `ATLAS_HTTP_PORT` is Caddy's port; put
your TLS ingress in front of it as before.

**Your own balancer** (instead of Caddy) must:

- health-check `GET /api/ready` (200 when the replica takes traffic, 503 while it starts, drains or
  has lost its database connection) and stop sending to a replica that fails it;
- pass WebSocket upgrades (`/api/runners/connect`, terminals);
- not buffer responses on `/api/events` (server-sent events);
- keep idle connections open for more than 60 s;
- no sticky sessions: any replica serves any request.

**Requirements for every replica:**

- the same image version;
- the same `ATLAS_MASTER_KEY` and `ATLAS_PUBLIC_URL`;
- the same `DATABASE_URL`, pointing at Postgres directly or through a **session**-mode pooler, with
  no idle-session timeouts (see [§1](#1-what-you-need));
- enough Postgres connections: each replica holds up to 19 (main pool 10, lock pool 8, bus 1) and
  about 11 more while it boots. Three replicas need up to about 90, close to Postgres's default
  `max_connections` of 100; raise it, or count your pooler's server connections the same way;
- runners upgraded to this release first. An older runner that reconnects within about 40 s of a
  replica crash is refused `already_connected` and stops for good; a current one retries;
- one volume both replicas mount read-write at `/home/node/.atlas` (`atlas-data` in the example): a
  repo cloned through one replica is read by requests that land on another;
- runner mode. `ATLAS_EXECUTION=local` refuses to start beside another replica.

**Upgrades:** back up first, as in §7. Stop every replica, then start the new version. Replicas of
different versions must not run together, and `up` alone recreates them in parallel:

```sh
docker compose -f deploy/docker-compose.ha.yml --env-file deploy/.env stop atlas-1 atlas-2
docker compose -f deploy/docker-compose.ha.yml --env-file deploy/.env up -d --build
```

**When a replica dies:**

- Pages reconnect to the other replica within seconds. Runners reconnect on their own.
- A running agent step is retried once, as after a restart. The survivor notices the dead replica
  within about 40 s.
- A Script step that was in flight parks within 10 minutes with "A step stopped reporting back".
- A terminal open through the dead replica closes and reconnects once. If that one reconnect lands
  on a replica that is shutting down, the terminal stays closed: reopen it.

A replica stopped with `docker compose stop` (SIGTERM) hands its runners and streams over first; the
balancer sees `/api/ready` turn 503 and routes around it. Design and limits: ADR 0041.

## 7b. Streaming the audit log

A **log sink** is a place Atlas sends every audit event as it happens: an HTTPS webhook, or an RFC 5424 syslog receiver over TLS (RFC 5425 framing, port 6514 by default). Org admins add up to 10 sinks in **Admin → Audit → Log streaming** (an 11th is refused with 409). Design and limits: ADR 0045. The load, soak and replica-kill proofs are pending the test phase.

**Who can use it.** Org admins only. An agent's run token cannot read or change sinks, or export the audit log. Downloading the audit log (CSV or NDJSON, with the page's filters) and exporting a Task's transcript are themselves audited (`audit.export`, `transcript.export`). Both carry user emails and IP addresses. Transcript and run-log downloads from a Task or terminal follow the access rules of the page they are downloaded from.

**Where Atlas may connect.** Atlas connects directly: there is no HTTPS proxy support, so the API host needs direct egress to the receiver. Private ranges are allowed (RFC 1918, `fc00::/7`), since an on-prem SIEM lives there. Refused: loopback, link-local (`169.254.0.0/16`, `fe80::/10`), cloud metadata addresses (`fd00:ec2::254`, `100.100.100.200`), `0.0.0.0/8`, multicast and broadcast, including those hidden inside IPv6 forms (mapped, NAT64, 6to4, Teredo). Redirects are never followed. TLS is always verified; a receiver with a private CA needs its **CA PEM** pasted into the sink (it replaces the default roots).

### Webhook

Atlas POSTs a JSON array of events (each: `id`, `created_at`, `user_id`, `user_email`, `runner_id`, `action`, `target_type`, `target_id`, `detail`, `ip`). Headers: `X-Atlas-Signature: t=<unix>,v1=<hex>` and `X-Atlas-Delivery` (a fresh UUID per attempt, for your logs). Answer 2xx. A 400, 413 or 422 counts as a rejection of that content; anything else (including 3xx, 401, 403, 404, 429, 5xx, a timeout) is retried with backoff.

The URL must be `https://` and carry **no credentials** (user:password in the URL is refused). Atlas sends no other auth header, so **Splunk HEC and Datadog cannot be targeted directly: put a small relay in front that checks the signature and adds their `Authorization` or API key.**

Verify the signature over the raw body, with the signing secret you typed when you added the sink (Atlas stores it encrypted and never shows it again; Edit can replace it):

```js
import { createHmac, timingSafeEqual } from 'node:crypto';

function verify(rawBody, header, secret) {
    const parts = Object.fromEntries(header.split(',').map((p) => p.split('=')));
    const t = Number(parts.t);
    if (!t || Math.abs(Date.now() / 1000 - t) > 300) return false; // older than 5 minutes
    const want = createHmac('sha256', secret).update(`${t}.${rawBody}`).digest();
    const got = Buffer.from(parts.v1 ?? '', 'hex');
    return got.length === want.length && timingSafeEqual(got, want);
}
```

### Syslog

One RFC 5425 frame per event: `<length> <PRI>1 <timestamp> <host> atlas - <action> [atlas@32473 id="…" user="…" target="type:id"] <event JSON>`. `32473` is the IANA documentation enterprise number; Atlas has no registered one. Null fields are left out of the structured data.

**Receivers must accept messages over 2048 octets.** RFC 5425 only requires 2048, and Atlas sends each event whole, so a large one can go over it. Raise the limit (rsyslog `$MaxMessageSize 64k`, syslog-ng `log-msg-size(65536)`), or large events may be truncated or dropped. A batch counts as delivered once every frame is flushed and the receiver then closes the connection, or 2 s pass with no error. A receiver that drops events after accepting the bytes loses them, as with any TCP syslog.

### Delivery

- **At least once.** A retry can resend an event the receiver already has: **dedupe on the event `id`** (the audit row id). Events go in `id` order per sink; a row that commits late arrives late, a retried dead letter arrives out of order, and a lost cluster lock can briefly duplicate and reorder. Order by `id` when it matters.
- **Backlog.** A sink that cannot deliver keeps its events (retry after 5 s, doubling to 1 h). At 1,000,000 queued events Atlas turns the sink off, audits it, and notifies the org admins in the app and outward (Slack, Telegram and the other channels, as budgets do): the `log_sink.disabled` alert. Re-enable or delete the sink after fixing the receiver.
- **Dead letters** (webhook only). An event the receiver rejects 5 times is set aside. The sink's panel lists them with **Retry all** (queue them again) and **Discard all**. They count toward the cap. Syslog has no per-event answer and never dead-letters. **Fix the receiver before Retry all:** retried events go back to the head of the queue, and each one the receiver still rejects holds up the live stream for about 75 s (a batch plus 4 single sends with backoff) before it is set aside again, so 1,000 of them stall new events for about 21 hours.
- **Backfill.** On create, on **Turn on**, or on **Edit** (picking a date there turns an off sink on), an optional "send events from" date queues the older audit rows. Without it the stream starts from now. A backfill needs the sink on: the API answers 400 to `backfill_from` on a sink that stays off, so send `enabled: true` with it. Turning a sink on with a backfill briefly pauses audit writes across the org (up to 2 s waiting, then a catch-up of the rows written during the backfill) so that no event is missed; if the log is busy Atlas answers 409 "busy, try again": repeat the request. A backfill on a sink that is already streaming resends older events after newer ones (out of `id` order); dedupe on the `id`.
- **Send test event** posts one synthetic `log_sink.test` event (id `test-<uuid>`) straight to the receiver. Health per sink: `ok`, `failing`, `new`, `off`, with pending and dead counts.
- **Throughput** is about 1,000 events/s per sink against a 100 ms receiver, far above audit volume.

## 8. Backups and restore

Everything Atlas keeps is in Postgres, plus `ATLAS_MASTER_KEY`. Back up both: store a copy of
`deploy/.env` (it holds the key) with the dumps, somewhere as private as the dumps themselves.

```sh
# Backup (consistent while Atlas runs)
docker compose -f deploy/docker-compose.yml --env-file deploy/.env exec -T postgres \
  pg_dump -U atlas -Fc atlas > atlas-$(date +%F).dump

# Restore into a stopped server
docker compose -f deploy/docker-compose.yml --env-file deploy/.env stop atlas
docker compose -f deploy/docker-compose.yml --env-file deploy/.env exec -T postgres \
  pg_restore -U atlas -d atlas --clean --if-exists < atlas-2026-10-28.dump
docker compose -f deploy/docker-compose.yml --env-file deploy/.env start atlas
```

**On a new host** (the old one, or its volumes, are gone): put the saved `deploy/.env` back first.
`ATLAS_MASTER_KEY` must be the one the dump was taken under, or no stored secret will decrypt;
`POSTGRES_PASSWORD` may be new. Then `docker compose … up -d`, wait for `/api/health`, and run the
restore above. The fresh server prints a setup token; ignore it, since the restored database already
has its users and `/setup` closes again. People stay signed in: their sessions are in the dump. If
the dump came from an older Atlas version, its migrations run when `atlas` starts.

The `atlas-data` volume holds only the server's own clones of repos without a remote; runners keep
their clones and worktrees on their own machines.

### Migrate with a config repo

To move a server without carrying a database dump, keep its configuration in git (ADR 0056).
Under **Admin → Config repo**, set a private repo URL, a branch and a service credential with write
access. Atlas then commits its configuration there, whenever it changes and at most once per
interval: projects, repos, workflows, agents, guard rails, tracker sources, users, teams, runners,
credentials, shared secrets and org settings. Secrets stay encrypted under `ATLAS_MASTER_KEY`.
Tasks, run history, transcripts and the audit log stay on the server, so take a `pg_dump` too if
you need them.

On the new server:

1. Start it with the **old server's `ATLAS_MASTER_KEY`**. Without that key a restore is refused.
2. Run `/setup` to create an admin, and add the same service credential under Admin → Service
   credentials.
3. In **Admin → Config repo**, enter the same repo, branch and credential, save, and click
   **Restore from repo**.

The restore writes the backup over the server's configuration and keeps anything the backup does
not have. If the setup admin's email is also in the backup, that account is renamed and deactivated:
sign in again with the account from the backup. Runners reconnect once their `ATLAS_URL` points at
the new host.

## 9. Troubleshooting

| Symptom | Cause |
|---|---|
| The container exits at start with a master key error | `ATLAS_MASTER_KEY` is missing or not base64 of 32 bytes. |
| Every save fails with "Cross-origin request rejected" | `ATLAS_PUBLIC_URL` does not match the address in the browser (scheme, host and port must match). |
| SSO returns to the login page with an error | Check the redirect URI, the allowed domains, and that the IdP sends a verified email. The server log has the reason. |
| "No seat available" at sign-in | The licence is full: deactivate someone in Admin → Users or raise the seat count. |
| Tasks stay queued and `/queue` says why (no runner online / runner busy / missing CLI / GitHub CLI not logged in / GitLab CLI not logged in) | Fix what it names on the Task owner's laptop, then restart `atlas-runner` so it re-probes its CLIs. |
| A Task waits with "no runner labelled <x>" | Add the label to a runner on Admin → Runners, or remove it from the workflow's Start step. |
| The runner says "update your runner" | Re-run the `npm i -g …` line from My runners. |
| The balancer marks a replica down, or `GET /api/ready` answers 503 | `{"status":"starting"}`: still booting (a second replica waits for the first one's migrations). `"draining"`: shutting down. `"unavailable"`: it lost its database or bus connection; check Postgres and the pooler mode. |
| A replica exits at start with "ATLAS_EXECUTION=local runs as a single API replica" | Another replica is alive. Stop it, or run every replica in runner mode. |
