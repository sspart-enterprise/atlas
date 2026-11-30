# 0057. OAuth connections

**Date:** 2026-11-30
**Status:** Accepted, unverified against real Atlassian and GitHub apps. Extends 0016 (Jira bridge): an Atlassian connection is a Jira connection.

## Context

Connecting Jira meant pasting a site URL, an email and an API token from id.atlassian.com. The repo picker and the runner wizard will also want a GitHub identity for the person, not the org's service credential. Non-technical users should click **Connect**, not handle tokens.

## Decision

1. **Per-person OAuth grants.** Migration `043_user_connections` adds `user_connections(user_id, provider 'atlassian'|'github', access_token_enc, refresh_token_enc, expires_at, account_id, account_name, scopes, meta jsonb, created_at)`, primary key `(user_id, provider)`, cascading with the user. Tokens are sealed with `services/crypto.ts` like every other `*_enc` column and never leave the server through a list or get route.
2. **The org registers the apps once.** `org_settings.oauth_atlassian_client_id`, `oauth_atlassian_secret_enc`, `oauth_github_client_id`, `oauth_github_secret_enc`, edited in **Admin → OAuth apps** (`/api/admin/oauth-apps`). Secrets are write-only; a null client id forgets the app and its secret. The page shows the callback URL to register: `<ATLAS_PUBLIC_URL>/api/me/connections/<provider>/callback`.
3. **Authorization code + PKCE, no server state.** As in `services/oidc.ts`: `GET /api/me/connections/:provider/start` puts the PKCE verifier, state, provider, user id and an optional Atlassian site in a signed, HttpOnly, 10-minute `atlas_oauth` cookie (`Path=/api/me/connections`, HMAC under `deriveSubkey('oauth-connect-flow')`) and redirects to the provider. The callback refuses a missing, tampered or expired cookie, one for another provider or another signed-in user, and a state mismatch, before it calls the provider. Both legs redirect back to `/settings?tab=connections` with `connected=<provider>` or `error=not_configured|oauth_failed`; the reason goes to the log, never the URL.
4. **Scopes.** Atlassian 3LO: `read:jira-work write:jira-work read:jira-user offline_access` with `audience=api.atlassian.com` and `prompt=consent`. GitHub OAuth App: `repo read:user`.
5. **Atlassian sites.** The callback reads `https://api.atlassian.com/oauth/token/accessible-resources`, keeps every site in `meta.sites`, and picks the one named by `?site=<cloud id>` at start, else the first (`meta.cloud_id`, `meta.site_url`). Switching sites is a reconnect with `?site=`. The account comes from `/ex/jira/<cloud id>/rest/api/3/myself`; GitHub's from `/user`.
6. **Refresh with rotation.** `accessToken(userId, provider)` returns the stored token while it has more than a minute left. Otherwise it refreshes under `withAdvisoryLock('atlas:oauth:<user>:<provider>')`, re-reading the row inside the lock: Atlassian rotates the refresh token on every refresh, so two replicas refreshing at once would leave one holding a dead token. The new refresh token replaces the old one (kept only when none comes back). A refused refresh is `credentials_invalid` "Reconnect in Settings → Connections". GitHub OAuth App tokens do not expire.
7. **Jira prefers OAuth.** `services/jira-sync.ts` `Creds` is `{ api_base, site_url, auth, label }`. With an Atlassian connection, REST calls go to `https://api.atlassian.com/ex/jira/<cloud id>` with `Bearer`; otherwise to the site with `Basic email:token` as before. Browse links keep using `site_url`, and an attachment URL on the site is rewritten onto the gateway. Every "is connected" check (creating a source, the tick, Sync now, the web's Add source / Test / Sync buttons) counts an Atlassian connection. The API-token reveal still reveals only the API token.
8. **The runner owner's GitHub token.** `GET /api/runner/github-token` (rule `runner`) returns `{ token }` from the runner owner's own GitHub connection, logged as a `secret_reveal`; a shared runner (no owner) or no connection is 404. It is for `atlas-runner configure` to hand to `gh auth login --with-token` after the person approves.

## Consequences

- A person's Jira sync and comments use their own Atlassian identity with no token to paste. The API-token path stays for sites where an org can't register a 3LO app.
- Disconnect deletes the row. GitHub's grant is also revoked there (amendment below); Atlassian's stays listed under the person's Atlassian account → Connected apps until they remove it.
- Atlassian's PKCE support is assumed: if it rejects `code_verifier`, drop it from the Atlassian leg only.
- The callback must be reached with the session cookie (`SameSite=Lax` is sent on the provider's top-level redirect), so it is a `user` route, not a public one.

## Amendments, 2026-11-30

- **Revoke on disconnect.** `DELETE /api/me/connections/github` first calls `DELETE https://api.github.com/applications/<client id>/grant` (Basic client id:secret, the stored token in the body, 10 s), so Atlas leaves the person's Authorized OAuth Apps. 204 or 404 counts as revoked; a failure is ignored and the row goes anyway. Atlassian has no revoke endpoint for 3LO apps: the toast tells the person to remove Atlas under their Atlassian account → Connected apps.
- **Audit.** `oauth_app.update` (target `org_settings`, the field names sent, never a secret), `connection.add` and `connection.remove` (target `user_connection` `<user id>:<provider>`; `provider`, and `revoked` on remove). They are in the Admin → Audit log filter.
- **Runner checks.** `GET /api/runner/github-token` also returns `login` (the connection's account name), which `atlas-runner configure` prints after `gh auth login`. `GET /api/runner/connections` (rule `runner`) returns `{ atlassian, github }`, each `{ connected, account_name }`, no tokens; the wizard uses it to say whether Jira is connected before it offers to start the runner.
- **My GitHub in Add repo.** `GET /api/me/connections/github/repos?q=` (rule `user`) lists the repos the caller's own grant sees, in the same `IRepoListResult` as `/api/credentials/:id/repos`. The Add repo picker shows a **This credential / My GitHub** toggle when GitHub is connected. Browsing only: the repo is still verified, linked and pushed with the dialog's org credential, so a repo that credential cannot read is refused.
- **ORDER BY in personal Jira queries.** `personalJql` lifts a trailing `ORDER BY` out of both the source scope and the member's query and appends one at the end (the member's wins), since JQL allows it only last. See the 0016 amendment.
