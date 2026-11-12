# 0043. SAML 2.0 Single Sign-On

**Date:** 2026-11-12
**Status:** Accepted. Relates to [ADR 0036](0036-secret-scoping-and-idp-groups.md) (IdP groups and teams) and [ADR 0041](0041-more-than-one-api-replica.md) (no per-process state). Test status: built and typechecked, **not yet exercised at runtime**; the attack fixtures are in the test phase (pending).

## Context

Atlas signed people in with OIDC only. Shops whose IdP admins want SAML 2.0 (Okta and Entra ID both support it as the default enterprise protocol) had to use OIDC on the same IdP as a workaround. Wave 7 of the Enterprise II campaign adds SAML 2.0 and, in [ADR 0044](0044-scim-provisioning.md), SCIM.

## Decision

### Library

`@node-saml/node-saml` **5.2.0**, pinned exactly (versions up to 5.0.1 have signature-bypass advisories, fixed in 5.1.0), with `@xmldom/xmldom` 0.8.15 as a direct dependency for the metadata parser and the XML pre-check, and `xml-crypto` 6.4.0 as a dev dependency for test fixtures (added in the test phase, not yet in `package.json`). Atlas sets these options explicitly:

| Option | Library default | Atlas | Why |
|---|---|---|---|
| `wantAssertionsSigned` | true | true | the assertion signature is the required one |
| `wantAuthnResponseSigned` | true | false | Entra signs only the assertion by default |
| `acceptedClockSkewMs` | 0 | 180 000 | 3 minutes |
| `validateInResponseTo` | never | `always`; `ifPresent` only with the IdP-initiated switch on | |
| `rejectReplayedAssertions` | off | true | |
| `cacheProvider` | in memory | `PgSamlCache` | ADR 0041: shared across replicas |
| `requestIdExpirationPeriodMs` | 8 h | 10 min | |
| `audience` / `idpIssuer` | issuer / unchecked | SP entity ID / the stored IdP entity ID | |
| `identifierFormat` | emailAddress | none (no NameIDPolicy) | the IdP sends its configured format |
| `disableRequestedAuthnContext` | false | true | Entra refuses a password AuthnContext for MFA users |

### Gaps Atlas closes itself (`services/saml.ts`)

The library is not enough on its own. Before it runs, `assertSafeSamlXml` checks the posted XML, and after it, `assertBearerToUs` and the identity checks run.

- **Wrong Destination or Recipient** only log a debug line in node-saml 5.2.0. Atlas refuses both. The next major version of node-saml rejects them itself; Atlas's checks stay until then.
- **Extra assertions.** The library counts only direct children of `Response`. Atlas requires exactly one `Assertion` in the whole document (any namespace), a direct child of `Response`, and requires that the verified assertion's ID equals the one that is read (signature wrapping, XSW).
- **SHA-1.** xml-crypto 6.4.0 enables `rsa-sha1` and `sha1` by default. **The SHA-1 refusal is enforced by Atlas, not the library:** every `SignatureMethod` and `DigestMethod` must be in an allowlist (RSA-SHA256/512, SHA-256/512); a missing Algorithm is refused. SHA-384 (`rsa-sha384`, `sha384`) is deliberately left off: xml-crypto 6.4.0 can neither verify nor sign it, so listing it would advertise support Atlas does not have (an IdP set to SHA-384 already failed at verification). Ruled at the Enterprise II test phase, 2026-11-12.
- **Stricter XML pre-check.** DOCTYPE, comments, processing instructions (other than the leading XML declaration), CDATA, entity nodes, `EncryptedAssertion`, a non-`Response` root and any extra `Assertion` are refused. Real IdPs send none of these; the refusal is the safe failure. An unusual IdP that does fails sign-in and shows up in the pilot.
- **KeyInfo is ignored.** The signature is checked only against the certificates stored in Atlas, so a foreign key embedded in the response is worthless.

### Decisions

1. **SP identity.** Entity ID (= Audience) is `<public URL>/api/auth/saml/metadata`, the ACS is `<public URL>/api/auth/saml/acs`. Neither is configurable. SP metadata is served from a template, because an admin needs it before the IdP exists.
2. **IdP metadata is pasted, never fetched.** No server-side URL fetch (no SSRF surface). The parser refuses DOCTYPE, comments and anything over 200 KB, caps the entity ID at 1024 characters, accepts an `https` SSO URL (loopback `http` allowed), and normalises certificates. **Comments are refused in metadata** too; Okta and Entra metadata has none, and an admin who has some strips them before pasting.
3. **RelayState is never a redirect target.** `/start` sends none, the ACS ignores any it receives and always answers 303 to `/`. There is no open redirect to validate.
4. **Request IDs and replay in Postgres.** `saml_requests` (10 minute window, consumed by `DELETE ... RETURNING`) and `saml_assertion_ids` (replay, kept until `NotOnOrAfter` + skew) replace the library's in-memory cache. A one-time flow cookie (`SameSite=None`, bound to the request ID) additionally ties a response to the browser that started it. It is not `Lax` like the OIDC one (`oidc.ts`), because a `Lax` cookie is not sent on the IdP's cross-site POST to the ACS; this is why the flow state lives in rows and a `None` cookie, not in a `Lax` flow cookie.
5. **IdP-initiated login** is a switch (`saml_idp_initiated`), off by default. Off, a response with no `InResponseTo` fails. On, `InResponseTo` is checked only when present; the replay cache still applies.
6. **Subject** is `<IdP entity ID> <NameID>` in `users.saml_subject` (unique). A **transient** NameID is refused (it changes at every login). Other formats are accepted; Persistent or EmailAddress is recommended.
7. **Attributes.** Email, name and groups each read one configured attribute, or the first present of the usual defaults (`email`, the `emailaddress` claim, `mail`, the OID; the NameID if it is an email; `displayName`; `groups` and the Entra groups claim). Absent or non-string groups mean "unknown": teams are left alone, as with OIDC. Entra's overage attribute counts as unknown. Attributes are read from `profile.attributes`, so one named `issuer` cannot shadow a library field.
8. **No `email_verified` in SAML.** The configured IdP vouches for the address. The allowed-domain rule still applies, and the admin group and allowed domains are shared with OIDC.
9. **One protocol at a time** (`sso_protocol`). OIDC and SAML settings are both kept when switching. The inactive protocol's routes answer `/login?error=sso_failed`. People linked by OIDC are linked by email on their first SAML sign-in and keep their role, teams and Tasks.
10. **Local-password accounts.** A SAML sign-in never links to, or signs in, an account that has a password (`sso_failed`): break-glass accounts stay separate. OIDC behaves as before.
11. **Failures.** The URL carries only the code `sso_failed`; the reason goes to the server log as `[saml] login failed: ...` (no assertion), and `auth.login_failed { method: 'saml' }` is audited for every failure, including an unexpected error or a first-login race (retry signs in), but not while SAML is not the active, configured protocol (decision 12).
12. **Rate limits: none new (decision 21).** There is no limit on `/api/auth/saml/*`. The ACS body is capped at 256 KB. While SAML is not the active, configured protocol it writes nothing (that check runs first); once it is, every failed POST appends one `auth.login_failed` row, before or after the signature check, as local login does; `/start` writes one `saml_requests` row per call, pruned after 10 minutes. Under a flood, an unauthenticated caller can cause `saml_requests` writes and one RSA verification per POST. The only limiter in the code base is in memory, which ADR 0041 forbids for new code. `ponytail:` a per-IP `/start` throttle if a flood ever shows.

### The flow

`GET /api/auth/saml/start` (sets the flow cookie, redirects to the IdP) -> IdP -> `POST /api/auth/saml/acs` (validation pipeline, below) -> session cookie, 303 `/`. Failures go to `/login?error=sso_failed`. `GET /api/auth/saml/metadata` serves the SP metadata. All three are public routes.

### Validation pipeline (ACS)

1. SAML must be the active protocol and configured, checked before the library runs.
2. IdP-initiated responses are refused unless the switch is on; a response with `InResponseTo` must match the flow cookie.
3. XML pre-check (above), algorithm allowlist, Destination (if present) equals the ACS.
4. Library: assertion signature against the stored certificates only (several during a rotation), Audience, Issuer, `NotBefore`/`NotOnOrAfter` with 3 minutes of skew, `InResponseTo` consumed once, assertion ID not replayed.
5. Atlas: bearer `SubjectConfirmation` with Recipient equal to the ACS, timely, with the same `InResponseTo`; Issuer equals the stored IdP entity ID; NameID present and not transient.
6. `provisionSsoUser` (shared with OIDC): link or create, allowed domains, seat, deactivated people refused, group to role and team sync. Then the `auth.login { method: 'saml' }` audit and the session.

### Not doing

Encrypted assertions (refused), signed AuthnRequests, single logout, metadata URL fetch, a "SCIM users only" switch.

## Consequences and known limits

- **IdP-initiated login CSRF.** With the switch on, an unsolicited response has no request to bind it to, so a response posted from a foreign page signs the browser in as whoever the response names (login CSRF). It needs a valid signed response for that person, so it is not forgeable, but it can be replayed once within its window by a party that holds one. **Off is safer.** It is off by default and only needed for the Okta or Microsoft app tile. The guide says so, and so does the Admin switch's helper text (`... Off: sign-in must start at Atlas. Off is safer.`).
- **A NameID change orphans the account link.** If the IdP changes a person's persistent NameID, sign-in fails with `sso_failed` until an admin clears their link. Unique Identifier `user.objectid` on Entra (not a mutable UPN) avoids it.
- **Recipient and Destination must equal the ACS exactly**, as strings: scheme, host, port, no trailing slash. The IdP's Reply URL must match `ATLAS_PUBLIC_URL`. **Destination is checked only when present;** an unsigned Response's Destination is attacker controlled anyway, so the Recipient inside the signed assertion is the real check.
- **The ACS skips the Origin check.** It is a cross-site form POST from the IdP, so an Origin test would refuse every real login. It is safe because the response must carry a valid signature from a stored certificate, a request ID consumed once and bound to the browser by the `SameSite=None` flow cookie, and nothing in it is a redirect target.
- **Comments, CDATA, PIs and entities are refused** in responses and metadata, even where they are legal XML.
- **One protocol at a time**, and a transient-NameID IdP must be reconfigured to Persistent or EmailAddress.
- **Not exercised at runtime yet.** The attack fixtures (XSW, comment injection, unsigned assertion, foreign key, SHA-1, replay across instances) are written in the test phase and must pass before any merge, demo or pilot.
