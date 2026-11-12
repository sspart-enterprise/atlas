# 0044. SCIM 2.0 Provisioning

**Date:** 2026-11-12
**Status:** Accepted. Relates to [ADR 0043](0043-saml-sso.md) (SAML), [ADR 0036](0036-secret-scoping-and-idp-groups.md) (IdP groups map onto teams) and [ADR 0041](0041-more-than-one-api-replica.md) (replicas, bus). Test status: built and typechecked, not yet exercised at runtime (test phase pending).

## Context

With SSO alone, a person who leaves the company keeps their Atlas sessions, runners and run tokens until an admin notices. The spec asks that the IdP's own SCIM 2.0 client (Okta, Entra ID) can create, update and deactivate people and push groups, and that deactivation ends access at once.

## Decision

### Token model

- A SCIM token is `atsc_` plus 32 random bytes (base64url). **Only its sha256 is stored** (`scim_tokens.token_hash`); the secret is **shown once**, at creation, and cannot be read again. Several may be active, so rotation is: create a new one, paste it into the IdP, revoke the old one. There is no rotate endpoint. Revocation takes effect on the next request.
- It is a new principal kind, `scim`, resolved before runner, session and run tokens. **Its scope is confined by the matched route:** every route rule other than `scim` answers 403 `A SCIM token only opens /api/scim/v2`, and every other principal on a SCIM route gets 403. Public routes (`PUBLIC_ROUTES`: health, setup status, auth config, the login and SSO flows, the runner download and device code) skip the route rules, so a SCIM token reaches them exactly as a request with no token does; they ignore the principal. It has no Origin check (it is a bearer), it can never act as a user (`actingUserId` throws), and an audit row it causes has `user_id` null and `via: 'scim', scim_token_id` in its detail.
- Admin routes `GET/POST /api/admin/scim-tokens` and `DELETE /api/admin/scim-tokens/:id` (org admin only) manage tokens; creation and revocation are audited by label.
- `last_used_at` is written only when the token passes the `scim` rule (a refused probe of another route is not a use), and at most once a minute per token (the UPDATE repeats the age check, so racing replicas write once). It is therefore accurate to about a minute, not to the request.

### Endpoints (`/api/scim/v2`, content type `application/scim+json`)

`GET /ServiceProviderConfig`, `/ResourceTypes`, `/Schemas`; Users: `GET` (list, `userName eq`, `externalId eq`, `emails.value eq`, paging), `GET/PUT/PATCH/DELETE /Users/:id`, `POST /Users`; Groups: `GET` (list; `displayName eq`, `externalId eq`; `excludedAttributes=members`), `GET/PUT/PATCH/DELETE /Groups/:id`, `POST /Groups`. Not supported: bulk, `/Me`, sorting, ETags, the enterprise extension beyond `externalId`.

### Users

- `userName` is stored as given (`users.scim_user_name`, unique on `lower()`). Atlas's email is the primary `emails` value, else the first, else `userName`, lower-cased, and must contain `@`. A JIT-created person (no `scim_user_name` yet) is found by `userName eq <email>`, so the IdP links instead of duplicating. A create whose primary email matches a person with no `scim_user_name` and no password (someone created by SSO sign-in) adopts that person instead of refusing, since Entra's default `userName` is the UPN, not the email: under the `org_settings` lock it sets `scim_user_name` and `scim_external_id`, applies the create's display name and `active`, audits `user.update { linked: 'scim' }` and answers 201 with that person. Any other clash (a linked person, a password account, or a `userName` equal to another unlinked person's email) is 409 `uniqueness`.
- **PATCH operations accepted** (names and `value` case-insensitive; this covers Okta and Entra): `replace` and `add` with a path (`active`, `userName`, `externalId`, `displayName`, `name.givenName`, `name.familyName`, `name.formatted`, `emails` and `emails[type eq "work"].value`), `replace` with **no path and an object value** (Okta: `{ "active": false }`), `active` given as the string `"False"`/`"True"` (Entra), and `remove` of `externalId`. Any other path or attribute (`title`, `preferredLanguage`, `addresses[...]`, the enterprise `department` and `manager`) is **ignored and answered 200**: Entra's cycle stalls on a 400. Anything unknown is simply not stored. A change is audited only if something changed (Okta re-PUTs on every sync).
- Role is never set by SCIM: a created person is a `member`. The admin group of the SSO settings still decides admin at sign-in.
- **Password accounts are invisible to SCIM.** A user with a `password_hash` (break-glass) is a 404 on every read and write, is not listed, cannot be linked, and a create with that email is 409.
- **Allowed domains are not checked on SCIM create (F22).** SSO sign-in enforces the allowed domains; a SCIM push is trusted as the IdP's decision, because the admin chose the token and the assignment. Anyone the IdP assigns gets an account and a licence seat, even from a domain the SSO settings refuse. They then cannot sign in by SSO until the domain is allowed. Admins who rely on domains as a fence must scope the IdP assignment too.
- Seats: a create takes a seat (and is 409 without one); reactivation applies the same rule; deactivation frees it. A SCIM-created person holds a seat before their first sign-in.
- JIT and SCIM together: JIT stays on. A SCIM-deactivated person cannot JIT back, because the row exists and `provisionSsoUser` refuses a deactivated person.

### Deactivation (`active: false`, PATCH or PUT, or `DELETE`)

One path (`adminUpdateUser`, also used by Admin -> Users), all in the same request; the status commits first under the `org_settings` lock and every replica reads it from Postgres:

1. **Sessions** rows are deleted: the next request on any replica is 401.
2. **Terminals are PAUSED, not stopped.** The PTY is killed, sockets closed, the row set to `paused`, the worktree kept. Stop would commit, push and open a PR as the departing person, with their credentials; paused keeps the checkout so a reactivated person can resume. Runner-pinned PTYs get the pause job over the bus; other replicas get `terminal.end` and check the rows (an unauthenticated bus message cannot end an active person's terminal).
3. **Runners** are revoked (`revoked_at`) and disconnected over the bus; the runner CLI exits on `refused`.
4. **SSE streams** close (scope refresh on every replica).
5. **Run and terminal tokens** are refused on their next call to any non-public route: authz loads the run's user (`loadSubject`, 403 "The run's user is not active") before applying any route rule, not only for the rules that need a subject. A terminal token also dies with its paused session.
6. The seat is freed.
7. **In-flight agent runs finish.** Cancelling mid-write risks half-applied changes, and runs are org work. Their token can no longer reach Atlas.

The side effects (1–4 and the audit) run after the status commits and each runs even when another throws; the first error is then returned (a 500), so the IdP retries. A deactivation of a person who is already deactivated runs them all again (each is idempotent), so that retry, or a second click on Admin → Users, heals whatever failed.

### Groups

- Key = `externalId ?? displayName`, stored in `teams.idp_group`. Entra's `externalId` is the group's Object ID, the same value its SAML group claims carry; Okta sends none and its claims carry the name. Group `id` is the team id. A rename moves `idp_group` too only if it equalled the old name.
- **POST adds members only**, never removes. PUT replaces membership; PATCH adds and removes; `remove` of `members` with no value removes all. **Members that are unknown, or password accounts, are skipped** (with a warning count), not refused: an IdP pushes groups with people not yet provisioned, and a 400 would fail the whole sync. Membership never changes a role; roles stay as they were, existing members keep theirs.
- **Names are case-insensitive** for `displayName eq` and for the create clash check. A POST whose name matches an existing team that is not already mapped to that group is 409 `uniqueness` (no capture by name).
- **DELETE unmaps** (`idp_group` becomes null); the team, its projects and its people stay.
- Each group write is one transaction with the team row locked; audits and the SSE refresh run after commit.

## Consequences and known limits

- **A re-push after DELETE gets a 409.** After DELETE unmaps a group, the team keeps its name, so the IdP's next push of the same group hits the clash rule (409 `uniqueness`) until an admin re-maps the team under **Admin -> Teams** (set **IdP group**).
- **An offline runner's PTY** keeps running on that machine until the runner next connects (its `hello` pauses it). Nobody can attach to it meanwhile (it needs the deleted session cookie), and a revoked personal runner cannot reconnect at all.
- **A bus outage** at the moment of deactivation loses `terminal.end` and `sse.scope` on other replicas. Their SSE streams are closed on bus reconnect, and attaching needs a session, but an in-process PTY on another replica lives until that replica restarts or idles.
- **Reactivation before `terminal.end`.** If the IdP reactivates the person before another replica handles `terminal.end`, that replica sees `active` and skips; its PTY keeps running while the row says `paused`. Rare, and only the owner's own terminal.
- **A revoked runner's child processes.** The runner CLI exits on `refused` without aborting running jobs; whether a job's child CLI outlives it depends on how it was spawned (unverified).
- **In-flight agent runs on shared runners or in the server keep running**; runs cannot be cancelled across replicas. Upgrade path: cancel the person's queued and in-progress runs at deactivation.
- **No auth-failure throttle.** A wrong token is a hash lookup miss. The only limiter in the code base is in memory, which ADR 0041 forbids; the token has 256 bits of entropy, so brute force is negligible. Same reasoning as SAML (ADR 0043, decision 12).
- **The 401 for a missing or revoked token is the plain `{ error, kind }` shape**, not a SCIM error, because the principal hook answers before routing. IdPs read only the status. Other SCIM errors are SCIM-shaped.
- **SCIM create skips allowed domains (F22)**, above.
- **`last_used_at`** is written at most once a minute.
- A request being handled when the status commits finishes (true of every revoke in Atlas).
