# Credentials

> **(2026-10-28):** this is **Admin → Service credentials** — org admins only (members get Not found, a section of the [Admin hub](47-admin-hub.md)), title "Service credentials", no breadcrumb. `/settings/credentials` redirects here; Preferences → Profile no longer links it.

**Route:** `/admin/credentials` • **Component:** `packages/web/src/pages/Credentials.tsx` • **Slug:** `proj-creds`

## Purpose
Manage encrypted git credentials. Personal Access Tokens (PAT) and GitHub App credentials are both functional. A PAT belongs to one git provider — **GitHub**, **GitLab** or **Generic git** (Wave 6a, stored in `credentials.host`); a GitHub App is GitHub only. SSH keys are not supported.

## States
- **Loading**: full-height spinner
- **Empty**: `CredentialsEmptyState`
- **Populated**: `CredentialsTable` + security alert

## UI elements
**Breadcrumb** — none (a top-level Admin page).

**Header**
- Title "Service credentials" + summary line "{N} credentials · {M} hosts · {P} expiring soon"
- **Add credential** → opens `CredentialModal` in add mode

**Security alert** — AES-256-GCM at rest copy + badge "local · aes-256-gcm". Read-only.

**`CredentialsTable`** — columns: Label (icon + name + `cred-XXXX` id), Host (`GIT_PROVIDER_LABELS[credential.host]` — GitHub, GitLab or Generic git; the GitHub icon only on GitHub rows), Kind chip (`PAT` / `GitHub App`, from `credential.kind` — was a hardcoded `PAT` literal until 2026-09-12, so every `github_app` row was mislabeled), Scope chips, Fingerprint, Status (Active / Expiring N d / Unused N d — `github_app` rows never show Expiring), Last used, Actions (Edit icon + `CredentialRowMenu`).

**Fingerprint is not a hash.** `crypto.ts::fingerprint()` returns a host prefix (`ghp_` / `gpat_` for `github_pat_` / `glpat_` for a GitLab `glpat-` token / `tok_`) + 16 mask dots + the token's last 4 characters. Until 2026-09-12 `stripSecretsForApi` nulled it on every read, so this column, the saved-view detail row and the row menu's **Copy fingerprint** action were all permanently blank. Only `token_encrypted` is stripped now.

**`CredentialRowMenu`** items
- **Edit** → opens `CredentialModal` in edit mode
- **Copy fingerprint** → clipboard write of `token_fingerprint` + toast
- **Delete credential…** → confirmation → `DELETE /api/credentials/:id`

## Why these affordances exist
- **Verify & save (form view)** — Tokens are easy to typo and silently wrong; verifying against the host before persisting prevents storing junk that later breaks a clone.
- **Edit (token blank keeps existing)** — Rotating a label or scope shouldn't require re-typing the token; matches the standard credential-manager pattern.
- **Copy fingerprint** — Multiple credentials per host need disambiguation; the SHA-256 fingerprint is the human-checkable identifier that doesn't leak the secret.
- **Delete confirmation** — Deletion breaks any project depending on the credential; the confirm modal makes the blast radius explicit.
- **3-view modal (Kind / Form / Saved)** — Kind selection sets schema; mixing kind + form fields up-front would create a wide form with mostly-irrelevant inputs.

## Modals / drawers
**`CredentialModal`** — 3-view flow
- **Kind view** (add only): PAT (default, caption "GitHub · GitLab · any git host") / **GitHub App** (enabled — "Commits & PRs authored as a bot identity"). *(corrected 2026-09-22 — there is no "App password" option.)*
- **GitHub App form**: Host (locked to GitHub), Label, **App files** (choose `app-config.json` + the `.pem` from the bot info folder; the browser reads them and sends `bot_info: {app_config, pem}`, because the server's disk is not the browser's; exactly one `.json` and one `.pem` or it says so; in edit mode no files keeps the stored key. The API still accepts `bot_info_path`, a folder on the server, for MCP and scripts — exactly one of the two), Installation owner, optional Human attribution (name / email / GitHub login), Repo scope. `app_id` and `app_slug` are read from `app-config.json` and the installation id is discovered from the owner — none of the three is a form field.
- **Form view**: Host, Label, Token, **Commit identity** (PAT only — Your name / Your email), Repo scope; **Verify & save** (or **Save changes** in edit mode). **Host** is a select in add mode — `GitHub` (default; token `ghp_…`, posts username `x-access-token`), `GitLab` (token placeholder `glpat-…`, helper "A personal, project or group access token with the api and write_repository scopes."; posts no username, the schema sets `oauth2`), `Generic git` (an extra required **Username**, prefilled `x-access-token`, helper "Your account on the git host. Leave it as x-access-token for a token that ignores the username."; the token field reads **Token or password**; a blank username is refused client-side with "Enter the username for the git host."). It is disabled in edit mode (the provider is fixed once saved) and on the App branch (GitHub).
- **Token eye icon** — in edit mode on a `pat` row it fetches the plaintext from `GET /api/credentials/:id/token` and shows it read-only until clicked again; the field stays read-only while a revealed value is on screen so a stray keystroke can't turn a reveal into a silent rotation. Typing drops the revealed value and reverts to "replace the token" semantics. In add mode (or once the Owner has typed) it is a plain show/hide. Before 2026-09-12 it only flipped the input `type` over a field that is never hydrated — the token is not in any GET response — so "show" showed an empty box.
- **Saved view**: success ("Available in the New Project picker as `<Provider> · <label>`") + details box (Host = the install's `github_host` or `gitlab_host` from `GET /api/settings` — e.g. a GitHub Enterprise Server hostname — or "Generic git") + **Add another** / **Done**

**Commit identity (PAT)** — writes `human_name` / `human_email`. Set both and `buildGitAuth` emits a `[user]` block in the session's temp git config, so `git commit` inside any terminal on this credential is authored as you. Leave either blank and commits fall back to the host machine's `~/.gitconfig` — which was the only behaviour before standalone terminals shipped, and is the reason a session could push under one identity while committing under another. Note the field means something different on a github_app credential, where the same two columns produce a `Co-Authored-By` trailer behind the bot author.

**Delete dialog** — "Delete credential?", red Delete button.

## Hooks used
- `useCredentials`
- `useMutation` (delete) — invalidates `['credentials']`
- `useToast`

## API endpoints touched
- `GET /api/credentials/:id/token` (on-demand PAT reveal — signed-in, audited, `pat` only)
- `GET /api/credentials`
- `POST /api/credentials` (create — encrypts token before persisting)
- `PATCH /api/credentials/:id` (update — token blank keeps existing)
- `DELETE /api/credentials/:id`

## Permissions / guards
- Signed-in users only (`AuthGate`).

## Edge cases / quirks
- **Verify** and **Check expiries** are stubs (see coming-soon).
- "Expiring soon" and the Expiring chip share `daysUntilExpiry()` in `CredentialsTable.tsx`: expiry within 0-30 days (`EXPIRY_WARN_DAYS`). `github_app` credentials are skipped — their `expires_at` is the ~1h installation token the API re-mints on its own. Status chip rules: Active (not expiring AND used recently or <30d old); Expiring (0-30d); Unused (no use for ≥30d).
- In edit mode, blank token keeps the existing token. Revealing does NOT populate the submit payload — `revealedToken` is transient display state, `token` stays empty, so saving after a reveal preserves the stored value.
- **Repo picker listing per credential.** Project → Repos → **Add repo** lists what the picked credential can see (`GET /api/credentials/:id/repos`, project admin; ≤ 200): a GitHub App its installation's repos, a GitHub PAT `/user/repos`, GitLab its memberships, Bitbucket Cloud / Data Center the token's repos; Generic git has no list (`supported:false`, paste the URL). A host that refuses the token is 502 `credentials_invalid`, shown as the picker's error.
- A repo takes only its own provider's credential: `POST`/`PATCH` repo routes answer 400 on a mismatch, and at run time `getToken(id, gitUrl)` refuses one (see the API surface).

## Service credentials vs OAuth connections (ADR 0057)
These are the **org's** tokens: a repo's clone, push, PR and GitHub Issues sync use the credential attached to it. A person's own Atlassian and GitHub grants are separate: an org admin registers the two OAuth apps once in [Admin → OAuth apps](53-admin-oauth-apps.md), and each person clicks **Connect** in [Preferences → Connections](19-settings.md) (`user_connections`, sealed, never listed). A GitHub connection never replaces a credential: it lets the Add repo picker's **My GitHub** view browse the person's own repos (`GET /api/me/connections/github/repos`) and lets `atlas-runner configure` log `gh` in as them (`GET /api/runner/github-token`); linking still verifies with, and runs on, the dialog's service credential. An Atlassian connection is a Jira connection (ADR 0016), not a git credential.

## Connectivity
- **Pages**: [Projects](02-projects.md) — NewProjectModal picks a credential from this list; [Terminal — Standalone](26-terminal-standalone.md) — its create dialog picks a credential per session, and the commit identity above is what makes that pick affect authorship and not just the push token.
- **Routes**: `POST /api/credentials` validates token against host before persisting, then encrypts at rest; `PATCH` accepts a blank token as a no-op so label/scope edits don't require re-entering the secret.
- **Entities**: `credential` — encrypted token, host, scope, fingerprint; referenced by `project.credential_id`.

## Coming soon on this page
- Verify now, Check expiries — see [coming-soon.md](../coming-soon.md).

**Bitbucket (Wave 6b, ADR 0042 amendment).** The add-mode Host select also offers `Bitbucket Cloud` and, only while `bitbucket_dc_host` is set (hidden, not greyed), `Bitbucket Data Center`. Neither has a Username field. Cloud: token label `Access token`, placeholder `ATCTT…`, helper "A repository, project or workspace access token with the repository:write and pullrequest:write scopes. App passwords no longer work." Data Center: label `HTTP access token`, helper "An HTTP access token from <bitbucket_dc_host> (personal, project or repository) with Repository write permission." The saved view's Host row reads `bitbucket.org` / the DC host. A 6a-era `bitbucket.org` repo on a Generic credential stops pushing until a Bitbucket Cloud token is attached on the Repos tab.
