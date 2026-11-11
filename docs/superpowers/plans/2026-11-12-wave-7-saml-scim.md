# Wave 7 — SAML 2.0 SSO and SCIM 2.0 Provisioning Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** People sign in to Atlas with a SAML 2.0 IdP (Okta, Entra ID), mapped onto teams the way OIDC already is, and an IdP's SCIM 2.0 client creates, updates and deactivates them, so a person who leaves loses every session, runner and run token at once.

**Architecture:** SAML is one service around `@node-saml/node-saml`'s `SAML` class (no Express, no Passport), built per request from `org_settings`, with its request IDs and seen assertion IDs in two Postgres tables (its `CacheProvider` interface), plus Atlas's own checks before and after the library (one `Assertion` in the whole document, no comments/DOCTYPE/SHA-1, Recipient and Destination = our ACS). OIDC's `provision()` moves into `services/sso-provision.ts` and serves both protocols. SCIM is a fourth principal kind (`scim`, a hashed `atsc_` bearer token) that opens only `/api/scim/v2/*`; Users go through the existing `createUser` / `adminUpdateUser` (with a null actor), Groups through `teams.idp_group`.

**Tech Stack:** TypeScript strict, Fastify 5 + Kysely + Knex migrations + Postgres (`@atlas/api`), `@node-saml/node-saml` 5.2.0 and `@xmldom/xmldom` 0.8.15 (new), `xml-crypto` 6.4.0 (new, dev only), React + MUI (`@atlas/web`), Zod 4 (`@atlas/shared`), Vitest, Playwright.

**Spec:** `docs/superpowers/specs/2026-11-11-enterprise-ii-campaign.md` — "Wave 7 — Identity: SAML and SCIM", "Rules for every wave", "Not doing", "Verification". Model: `docs/superpowers/plans/2026-11-10-wave-3-trust.md` (OIDC groups → teams). Line numbers below were read on `feat/wave-5a-multi-replica` at `a6541db8` on 2026-11-12. Waves 6a/6b land first on the stacked branch and do not touch auth, but lines will have moved: re-find each by the quoted symbol before editing.

## Global Constraints

- Branch `feat/wave-7-saml-scim`, stacked on the Wave 6 branch. One commit per task. ADRs 0043 (SAML 2.0) and 0044 (SCIM 2.0).
- `packages/shared` is protected: it changes only as listed under "Shared changes". Approving this plan approves those.
- New dependencies, pinned exactly (no `^`), only these three (see "Library"): `@node-saml/node-saml` `5.2.0` and `@xmldom/xmldom` `0.8.15` in `packages/api` `dependencies`; `xml-crypto` `6.4.0` in `packages/api` `devDependencies`.
- No new environment variable (so no settings-schema change). Everything new is in `org_settings` or derived from `ATLAS_PUBLIC_URL`.
- New state follows ADR 0041: nothing another replica needs in module memory. The SAML request IDs and the replay cache are Postgres tables; the `SAML` object is rebuilt per request; pruning runs in the `claimTick('minute')` tick.
- Never log, audit or return a SAML response, an assertion, a SCIM token or its hash. Audit `detail` carries entity IDs, certificate fingerprints, attribute names, labels and user ids only.
- Never weaken a check at a trust boundary. Every check below lands with the test that fails without it.
- No `any` or `!` without a WHY comment; named exports only; no comments that say what code does.
- Migrations append-only: the next free numbers in `packages/api/src/db/migrations/` at execution time (024 and 025 on 2026-11-12, before Wave 6). Written `NNN` and `NNN+1` below. Each has a working `down`.
- `.agents/` docs change in the same commit as the behaviour they describe.
- Tests: only the changed files' tests plus the one e2e spec the task names. The full release-readiness gates run once, at the wave gate.
- API unit tests need their own DB: `DATABASE_URL=… TEST_DATABASE_URL=…/atlas_wave7_test` (`.agents/release-readiness.md`).
- e2e runs one spec at a time, serially, on its own ports (API 6001, web 6010, fake SAML IdP 6093). Ports 4100/4101 are the user's own dev servers: never use them, never kill anything by port or by name.
- Never stage `e2e-logs/`, `test-results/`, `.atlas/` or screenshots.
- End every commit message with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

1. **Entra ID's PATCH quirks.** `"op": "Replace"`, `"value": "False"`, and `Replace` on paths Atlas does not store (`title`, `preferredLanguage`, `addresses[type eq "work"].formatted`, the enterprise extension's `department` / `manager`). Each must answer 200 and change only what Atlas stores; a 400 stalls Entra's provisioning cycle for every user. (Task 8, tests c and e.)
2. **The break-glass admin.** SCIM must never see, deactivate or link an account with a local password, even when the IdP has a user with the same email. (Task 8, test g.)
3. **A deactivated person's leftover credentials.** A run token or terminal token minted before the SCIM deactivate (an agent still running on a shared runner, which is not revoked) must be refused at once. (Task 8, test d.)
4. **Certificate rotation.** With the old and new IdP certificates both configured, an assertion signed by either signs in; once the old one is removed, its signature is refused. (Task 5, test r.)
5. **Switching an install from OIDC to SAML.** People already linked by `oidc_subject` sign in by SAML, are linked by email, keep their role, teams and Tasks, and the OIDC link stays. (Task 2, test b; Task 6, test d.)

---

## Library (decided here; the spec named it)

`@node-saml/node-saml` **5.2.0** (npm, published 2026-10-26, MIT, `node-saml` org; it is the core of `passport-saml`). Checked on 2026-11-12:

- **Advisories** (GitHub advisory DB): CVE-2025-54419 and CVE-2025-54369 (signature bypass, auth bypass) affect `<= 5.0.1`, fixed in 5.1.0. Nothing open against 5.2.0.
- **Its dependencies:** `xml-crypto ^6.4.0` (advisories CVE-2025-29774/29775 and CVE-2024-32962 are fixed by 6.0.1; none open against 6.4.0) and `@xmldom/xmldom ^0.8.15` (the CVE-2026-836xx batch of 2026-09-08 is fixed in 0.8.15 for the 0.8 line). Task 3 Step 1 re-runs this check on the lockfile.
- **Defaults read from the 5.2.0 tarball, and what Atlas sets instead** (`lib/saml.js`):

| Option | Default (line) | Atlas sets | Why |
|---|---|---|---|
| `wantAssertionsSigned` | `true` (`constants.js`) | `true` | spec |
| `wantAuthnResponseSigned` | `true` (`:363`) | `false` | Entra ID signs only the assertion by default; the assertion signature is what is required |
| `acceptedClockSkewMs` | `0` (`:351`) | `180_000` | spec: 3 minutes |
| `validateInResponseTo` | `never` (`:367`) | `always`; `ifPresent` only when the IdP-initiated switch is on | spec |
| `rejectReplayedAssertions` | off (`:389`) | `true` | spec; needs `saveIfAbsentAsync` |
| `cacheProvider` | in-memory (`:370`) | `PgSamlCache` (Task 3) | ADR 0041 |
| `requestIdExpirationPeriodMs` | 8 h (`:369`) | `600_000` | spec: 10 minutes |
| `audience` | the SP `issuer` (`:356`) | the SP entity ID | explicit |
| `idpIssuer` | unset: Issuer not checked (`:1201`) | the IdP entity ID | wrong-issuer refusal |
| `identifierFormat` | `emailAddress` (`constants.js`) | `null` (no NameIDPolicy) | Okta and Entra send their configured format; asking for one makes some refuse |
| `disableRequestedAuthnContext` | `false` (`:344`) | `true` | Entra refuses a password AuthnContext for passwordless/MFA users (AADSTS75011) |

- **Gaps Atlas closes itself** (all in Task 5's `assertSafeSamlXml` / `assertBearerToUs`):
  - A wrong `Destination` and a wrong `Recipient` only produce a debug log in 5.2.0 (`:98-107`, `:112-118`, "the next major version rejects"). Atlas rejects both.
  - The "multiple assertions" check counts only direct children of `Response` (`:901-905`). Atlas counts `Assertion` elements in the whole document (XSW variants hide one in `Extensions`, `Object` or another assertion).
  - `xml-crypto` 6.4.0 enables `rsa-sha1` and `sha1` by default (`lib/signed-xml.js:122,131`). Atlas refuses any SHA-1 algorithm URI before verification.
  - `xml-crypto` ignores `KeyInfo` by default (`getCertFromKeyInfo` = `noop`, `lib/signed-xml.js:158`), and node-saml verifies only against `idpCert`. Atlas keeps it that way and proves it (test h).
  - Atlas refuses XML comments, processing instructions and a DOCTYPE anywhere in the response (comment injection into `NameID`, XXE). Real IdPs send none.
- **Why `@xmldom/xmldom` is a direct dependency:** Atlas parses IdP metadata and runs the pre-checks above on a DOM. It is already in the tree through node-saml at the same version, so no new code is downloaded; pnpm's strict layout needs it declared to import it.
- **Why `xml-crypto` as a dev dependency:** the tests sign fixtures (spec). Same version node-saml resolves.
- **Test certificates** are made at test time with `openssl req -x509` (precedent: `e2e/global-setup.ts:192`), never checked in (secretlint would flag a private key, and `node:crypto` cannot issue an X.509 certificate).

## Shared changes (approving this plan approves these)

`packages/shared/src/types/index.ts`
- `export type SsoProtocol = 'oidc' | 'saml';`
- `export interface ISamlCertInfo { sha256: string; subject: string; not_after: string }` — `sha256` is the colon-separated upper-case fingerprint.
- `IUser.has_sso` (`:786`): comment becomes `Linked to an OIDC or SAML subject.` (no type change).
- `IOrgSettings` (`:792`) gains:
  ```ts
  sso_protocol: SsoProtocol;
  saml_idp_entity_id: string | null;
  saml_idp_sso_url: string | null;
  saml_idp_certs: ISamlCertInfo[];
  /** null = the Okta and Entra ID defaults. */
  saml_email_attribute: string | null;
  saml_name_attribute: string | null;
  saml_groups_attribute: string | null;
  saml_idp_initiated: boolean;
  // Derived from ATLAS_PUBLIC_URL at read time; never persisted.
  saml_sp_entity_id: string;
  saml_acs_url: string;
  scim_base_url: string;
  ```
- `IAuthConfig` (`:982`) gains `saml_enabled: boolean`. `oidc_enabled` becomes "OIDC is the active protocol and configured".
- `AuditAction` (`:848`) gains `'scim_token.create' | 'scim_token.revoke'`. Everything else reuses `auth.login` (`detail.method: 'saml'`), `sso.update`, `user.create`, `user.update`, `team.*` with `detail.via: 'scim'`.
- `export interface IScimToken { id: string; label: string; created_by: string | null; created_at: string; last_used_at: string | null }` and `export interface IScimTokenCreated { token: IScimToken; secret: string }`.

`packages/shared/src/schemas/index.ts`
- `UpdateSsoSchema` (`:490`) becomes `z.union([UpdateOidcSsoSchema, UpdateSamlSsoSchema])`:
  - `UpdateOidcSsoSchema` = today's `UpdateSsoSchema` plus `protocol: z.literal('oidc').optional()` (an old client sending no `protocol` still means OIDC).
  - `UpdateSamlSsoSchema = z.object({ protocol: z.literal('saml'), idp_metadata_xml: z.string().trim().min(1).max(200_000).optional(), allowed_domains: z.array(z.string().trim().min(1)).min(1), admin_group: z.string().min(1), email_attribute: SamlAttrName.nullable().optional(), name_attribute: SamlAttrName.nullable().optional(), groups_attribute: SamlAttrName.nullable().optional(), idp_initiated: z.boolean().optional(), local_login_enabled: z.boolean().optional() }).strict()` with `const SamlAttrName = z.string().trim().min(1).max(300)`. `idp_metadata_xml` omitted = keep the stored IdP.
- `CreateScimTokenSchema = z.object({ label: z.string().trim().min(1).max(100) }).strict()`.
- `export * from './scim.js';`

`packages/shared/src/schemas/scim.ts` (new; SCIM wire input, unknown attributes stripped, never refused):
- `ScimBoolSchema = z.union([z.boolean(), z.string().regex(/^(true|false)$/i).transform((s) => s.toLowerCase() === 'true')])` — Entra sends `"False"`.
- `ScimUserSchema = z.object({ userName: z.string().trim().min(1).max(320), externalId: z.string().max(200).nullish(), displayName: z.string().trim().max(200).nullish(), name: z.object({ formatted: z.string().max(200).nullish(), givenName: z.string().max(100).nullish(), familyName: z.string().max(100).nullish() }).partial().nullish(), emails: z.array(z.object({ value: z.string().max(320), type: z.string().max(50).nullish(), primary: ScimBoolSchema.nullish() })).max(20).nullish(), active: ScimBoolSchema.optional() })`.
- `ScimGroupSchema = z.object({ displayName: z.string().trim().min(1).max(200), externalId: z.string().trim().min(1).max(200).nullish(), members: z.array(z.object({ value: z.string().min(1).max(100) })).max(10_000).nullish() })`.
- `ScimPatchSchema = z.object({ Operations: z.array(z.object({ op: z.string().transform((s) => s.toLowerCase()).pipe(z.enum(['add', 'remove', 'replace'])), path: z.string().max(500).optional(), value: z.unknown().optional() })).min(1).max(1000) })` and `export type ScimPatchOp = z.infer<typeof ScimPatchSchema>['Operations'][number]`.

No runner-protocol change: `RUNNER_PROTOCOL_VERSION` is not bumped.

## Decisions made here (change any)

1. **The SP's identity.** Entity ID (= Audience) `${publicOrigin()}/api/auth/saml/metadata`; ACS `${publicOrigin()}/api/auth/saml/acs`. Neither is configurable; both show read-only on Admin → SSO with a copy button.
2. **SP metadata is a template, not the library's `generateServiceProviderMetadata`.** That method needs a `SAML` object, which needs an IdP certificate, and an admin needs our metadata *before* the IdP exists. The template has `EntityDescriptor entityID`, `SPSSODescriptor AuthnRequestsSigned="false" WantAssertionsSigned="true" protocolSupportEnumeration="urn:oasis:names:tc:SAML:2.0:protocol"`, one `AssertionConsumerService` (HTTP-POST, index 0). Values are XML-escaped.
3. **RelayState is never a redirect target.** `/start` sends no RelayState; the ACS ignores any it receives and always answers 303 to `/` (as the OIDC callback does, `routes/auth.ts:104`). No open redirect exists to validate.
4. **Request IDs and replay are Postgres rows.** `saml_requests(id, value, created_at)` backs the library's `saveAsync` / `getAsync` / `removeAsync` / `consumeAsync` (a 10-minute window); `saml_assertion_ids(key, expires_at)` backs `saveIfAbsentAsync` with one `INSERT … ON CONFLICT DO UPDATE … WHERE expires_at < now() RETURNING`. The `consumeAsync` is a `DELETE … RETURNING`, so of two concurrent copies of a response on two replicas only one signs in.
5. **IdP-initiated login** is `org_settings.saml_idp_initiated`, default off. Off: `validateInResponseTo: 'always'`, so a response with no `InResponseTo` fails. On: `'ifPresent'`; the replay cache still applies.
6. **SAML subject** = `<IdP entity ID> <NameID>` (one space; an entity ID is a URI and has none) in `users.saml_subject`, unique. A `transient` NameID is refused (it changes every login and would orphan the link). The NameID format is otherwise not checked.
7. **Attributes.** Each of email, name and groups is one configured attribute name, or (null) the first present of the defaults:
   - email: `email`, `http://schemas.xmlsoap.org/ws/2005/05/identity/claims/emailaddress`, `mail`, `urn:oid:0.9.2342.19200300.100.1.3`; then the NameID if its format is `…:nameid-format:emailAddress`; else the login fails.
   - name: `displayName`, `http://schemas.microsoft.com/identity/claims/displayname`, `name`; else the email.
   - groups: `groups`, `http://schemas.microsoft.com/ws/2008/06/identity/claims/groups`. Absent = unknown (`null`, teams untouched, as OIDC decision 6). A string = one group. Anything not strings = unknown. Entra's overage attribute `http://schemas.microsoft.com/claims/groups.link` = unknown.
   - Read from `profile.attributes` (`saml.js:1406`), never top-level `profile[name]`, so an attribute called `issuer` or `nameID` cannot shadow the library's fields.
8. **No `email_verified` in SAML.** The admin-configured IdP vouches for the email; the allowed-domain rule (`oidc.ts:180-182`) still applies (ADR 0043 records it).
9. **One protocol at a time.** `org_settings.sso_protocol` (`oidc` default). OIDC fields and SAML fields are both kept when switching. `/api/auth/oidc/*` refuses while SAML is active and `/api/auth/saml/*` while OIDC is, with `/login?error=sso_failed`. The login button stays "Sign in with SSO"; only its `href` changes.
10. **Allowed domains and the admin group are shared** by both protocols (`oidc_allowed_domains`, `oidc_admin_group`; not renamed — the names are historical).
11. **Login failures.** `OidcLoginError` becomes `SsoLoginError` (same codes plus `sso_failed`). OIDC keeps `oidc_failed`; SAML uses `sso_failed`, with the same copy on the login page. The reason goes to the server log as `[saml] login failed: <library or Atlas message>`; the URL carries the code only. A failed SAML login writes `auth.login_failed` `{ method: 'saml' }` (no reason, no assertion content).
12. **SCIM token.** `atsc_` + 32 random bytes base64url; stored as sha256 hex in `scim_tokens.token_hash`; shown once. Several may be active: **rotation is create-new, paste into the IdP, revoke-old**; there is no rotate endpoint. `last_used_at` is written at most once a minute per token.
13. **SCIM never sees a break-glass account.** Users with a `password_hash` are absent from every SCIM read and refused by every SCIM write (404); a SCIM create with that email is 409 `uniqueness`.
14. **SCIM `userName`.** Stored as given in `users.scim_user_name` (unique on `lower()`); Atlas's `email` = the primary (else first, else `type: "work"`) `emails` value, else `userName`, lower-cased; it must contain `@` (else 400 `invalidValue`). A JIT-created person is found by `userName eq` through `email` while `scim_user_name` is null, so Okta and Entra link instead of duplicating.
15. **Unknown SCIM attributes and PATCH paths are ignored, not refused** (Review Focus 1). Not stored: enterprise extension, `title`, `phoneNumbers`, `addresses`, `preferredLanguage`, `locale`, `nickName`, `roles`.
16. **SCIM Group key** = `externalId ?? displayName` → `teams.idp_group`. Entra sends the group's Object ID as `externalId` — the same value its group claims carry; Okta sends no `externalId`, and its group claims carry the name. Group `id` = team id; `displayName` = team name. A rename moves `idp_group` too only when `idp_group` equalled the old name (a name-keyed group).
17. **SCIM membership never changes a role.** Add = `INSERT … ON CONFLICT DO NOTHING` as `member`; remove = delete. A member id that is not a SCIM-visible user is skipped with a warn log (Entra retries a 400 forever).
18. **Deprovision = deactivate**, by `active: false` (PATCH or PUT) or `DELETE`, through `adminUpdateUser` with a null actor: sessions deleted, runners revoked over the replica bus, SSE scopes refreshed (open streams close), seat freed. Run and terminal tokens of that person are already refused by `loadSubject` (`authz.ts:38-39`, "The run's user is not active") — Task 8 proves it; no code change. The last active org admin cannot be deactivated (SCIM 409), as on Admin → Users.
19. **JIT and SCIM together.** JIT stays on: a person the IdP lets sign in, in an allowed domain, gets a seat. A SCIM-deactivated person cannot JIT back: the row still exists, is matched by subject or email, and `provisionSsoUser` refuses `deactivated`. A SCIM-created person holds a seat before their first sign-in.
20. **Audit.** `auditFrom` (`audit.ts:34`) adds `via: 'scim', scim_token_id` to `detail` for a `scim` principal, and its `user_id` is null (shown as System). So SCIM user and team changes reuse `user.create`, `user.update`, `team.create`, `team.update`, `team.member.add`, `team.member.remove`.
21. **Rate limits: none new.** SCIM needs a 256-bit token, checked by an indexed hash lookup, and bodies are capped at Fastify's 1 MB. The ACS body is capped at 256 KB and writes nothing before the signature verifies (the library reads `saml_requests` first and consumes after). `/start` writes one `saml_requests` row per call, pruned after 10 minutes — no worse than the audit row a failed password login writes. `ponytail:` a per-IP `/start` throttle, if a flood ever shows in `saml_requests`.

## Not in this plan (spec "Not doing")

Encrypted assertions (an `EncryptedAssertion` is refused), single logout, signed AuthnRequests, metadata URL fetch, SCIM bulk, `/Me`, enterprise-extension attributes beyond `externalId`, SCIM sorting and ETags, a "SCIM users only" sign-in switch.

---

### Task 1: The shared contract

**Files:**
- Modify: `packages/shared/src/types/index.ts`, `packages/shared/src/schemas/index.ts`
- Create: `packages/shared/src/schemas/scim.ts`
- Test: `packages/shared/src/schemas/auth.test.ts`, `packages/shared/src/schemas/scim.test.ts` (new)
- Modify (compile only): `packages/web/src/test-utils/factories.ts` (org settings and auth config factories gain the new fields with SAML off), `packages/web/src/api/api.ts:279` (`UpdateSsoInput` becomes `IUpdateOidcSso | IUpdateSamlSso`, hand-written as today; web has no zod)

**Interfaces:**
- Produces: everything under "Shared changes", exactly.

- [ ] **Step 1: Write the failing tests.**

`auth.test.ts`:

```ts
it('UpdateSsoSchema: no protocol still means OIDC', () => {
    expect(UpdateSsoSchema.safeParse(oidcValid).success).toBe(true);
    expect(UpdateSsoSchema.safeParse({ ...oidcValid, protocol: 'oidc' }).success).toBe(true);
});
it('UpdateSsoSchema: a SAML body needs domains and an admin group; metadata is optional', () => {
    const saml = { protocol: 'saml', allowed_domains: ['example.com'], admin_group: 'atlas-admins' };
    expect(UpdateSsoSchema.safeParse(saml).success).toBe(true);
    expect(UpdateSsoSchema.safeParse({ ...saml, idp_metadata_xml: '<x/>', email_attribute: null, idp_initiated: true }).success).toBe(true);
    expect(UpdateSsoSchema.safeParse({ ...saml, allowed_domains: [] }).success).toBe(false);
    expect(UpdateSsoSchema.safeParse({ ...saml, issuer: 'https://x' }).success).toBe(false);      // strict
    expect(UpdateSsoSchema.safeParse({ ...saml, idp_metadata_xml: 'x'.repeat(200_001) }).success).toBe(false);
    expect(UpdateSsoSchema.safeParse({ ...saml, email_attribute: '' }).success).toBe(false);
});
it('CreateScimTokenSchema trims and bounds the label', () => {
    expect(CreateScimTokenSchema.parse({ label: ' Okta ' })).toEqual({ label: 'Okta' });
    expect(CreateScimTokenSchema.safeParse({ label: '' }).success).toBe(false);
});
```

`scim.test.ts`:

```ts
it('ScimBoolSchema reads Entra’s "False" and "True"', () => {
    expect(ScimBoolSchema.parse('False')).toBe(false);
    expect(ScimBoolSchema.parse('true')).toBe(true);
    expect(ScimBoolSchema.parse(false)).toBe(false);
    expect(ScimBoolSchema.safeParse('no').success).toBe(false);
});
it('ScimUserSchema keeps what Atlas stores and drops the rest', () => {
    const u = ScimUserSchema.parse({
        schemas: ['urn:ietf:params:scim:schemas:core:2.0:User', 'urn:ietf:params:scim:schemas:extension:enterprise:2.0:User'],
        externalId: 'ada', userName: 'ada@example.com', active: true, displayName: 'Ada Lovelace', title: 'Engineer',
        emails: [{ primary: true, type: 'work', value: 'ada@example.com' }],
        name: { formatted: 'Ada Lovelace', familyName: 'Lovelace', givenName: 'Ada' },
        'urn:ietf:params:scim:schemas:extension:enterprise:2.0:User': { department: 'R&D' },
    });
    expect(u).toEqual({ userName: 'ada@example.com', externalId: 'ada', active: true, displayName: 'Ada Lovelace',
        name: { givenName: 'Ada', familyName: 'Lovelace', formatted: 'Ada Lovelace' },
        emails: [{ value: 'ada@example.com', type: 'work', primary: true }] });
});
it('ScimPatchSchema lower-cases op and refuses an unknown one', () => {
    expect(ScimPatchSchema.parse({ Operations: [{ op: 'Replace', path: 'active', value: 'False' }] }).Operations[0]?.op).toBe('replace');
    expect(ScimPatchSchema.safeParse({ Operations: [{ op: 'move' }] }).success).toBe(false);
    expect(ScimPatchSchema.safeParse({ Operations: [] }).success).toBe(false);
});
```

- [ ] **Step 2:** Run `pnpm -F @atlas/shared exec vitest run src/schemas/auth.test.ts src/schemas/scim.test.ts`. Expected: FAIL (exports missing).
- [ ] **Step 3:** Implement the shared changes; update the two web files so `pnpm -F @atlas/web typecheck` passes (the factory sets `sso_protocol: 'oidc'`, `saml_enabled: false`, SAML fields null/empty, the three derived URLs on `http://localhost:4000`).
- [ ] **Step 4:** Run Step 2's command, then `pnpm -F @atlas/shared exec vitest run && pnpm -F @atlas/shared typecheck && pnpm -F @atlas/web typecheck`. Expected: PASS. `pnpm -F @atlas/api typecheck` will fail where `IOrgSettings` / `IAuthConfig` are built; that is Tasks 2 and 6 — leave it.
- [ ] **Step 5:** Commit: `feat(shared): SAML settings, SCIM tokens and SCIM wire schemas`.

---

### Task 2: SAML columns and one provisioning path for both protocols

**Files:**
- Create: `packages/api/src/db/migrations/NNN_saml.ts`, `packages/api/src/services/sso-provision.ts`, `packages/api/src/services/sso-provision.test.ts`
- Modify: `packages/api/src/db/types.ts` (`UsersTable`, `OrgSettingsTable`, two new tables), `packages/api/src/services/oidc.ts` (`OidcLoginError` at `:23`, `provision` at `:172-231`, `finishOidcLogin` at `:233`), `packages/api/src/routes/auth.ts:11,83-87` (the error class), `packages/api/src/services/users.ts:51-73` (`createUser` takes `saml_subject`), `:32` (`has_sso`), `packages/api/src/services/org-settings.ts:9-28` (the new `IOrgSettings` fields), `packages/api/tests/_pg-db.ts:59,247-257` (truncate the two tables; reset the new `org_settings` columns to `DEFAULT`/NULL)
- Test: `packages/api/src/routes/oidc.test.ts` (unchanged, must pass), `packages/api/src/db/migrations.test.ts`

**Interfaces:**
- Migration `NNN_saml` `up`:
  ```sql
  ALTER TABLE org_settings
    ADD COLUMN sso_protocol text NOT NULL DEFAULT 'oidc' CHECK (sso_protocol IN ('oidc', 'saml')),
    ADD COLUMN saml_idp_entity_id text,
    ADD COLUMN saml_idp_sso_url text,
    ADD COLUMN saml_idp_certs text[] NOT NULL DEFAULT '{}',
    ADD COLUMN saml_email_attribute text,
    ADD COLUMN saml_name_attribute text,
    ADD COLUMN saml_groups_attribute text,
    ADD COLUMN saml_idp_initiated boolean NOT NULL DEFAULT false;
  ALTER TABLE users ADD COLUMN saml_subject text UNIQUE;
  CREATE TABLE saml_requests (id text PRIMARY KEY, value text NOT NULL, created_at timestamptz NOT NULL DEFAULT now());
  CREATE TABLE saml_assertion_ids (key text PRIMARY KEY, expires_at timestamptz NOT NULL);
  CREATE INDEX idx_saml_assertion_ids_expires ON saml_assertion_ids (expires_at);
  ```
  `down` drops the two tables and the nine columns.
- `sso-provision.ts`:
  - `export class SsoLoginError extends Error { constructor(public readonly code: 'domain_not_allowed' | 'deactivated' | 'no_seat' | 'oidc_failed' | 'sso_failed', reason: string) }`
  - `export interface ISsoIdentity { protocol: 'oidc' | 'saml'; subject: string; email: string; name: string | null; groups: string[] | null }`
  - `export async function provisionSsoUser(id: ISsoIdentity, policy: { adminGroup: string | null; allowedDomains: string[] }): Promise<{ user: UserRow; teamsChanged: boolean }>` — today's `provision` body unchanged in behaviour, with `oidc_subject` replaced by the protocol's column (`oidc_subject` | `saml_subject`), and the "linked to another identity" check reading that same column. The `email_verified` check stays in `oidc.ts` before the call (`:186`), since SAML has none (decision 8). Failure code for "linked to another identity": `oidc_failed` for OIDC, `sso_failed` for SAML.
- `oidc.ts` keeps `finishOidcLogin`'s signature; it maps claims to `ISsoIdentity` and calls `provisionSsoUser`. `OidcLoginError` is deleted; every import uses `SsoLoginError`.
- `getOrgSettings()` fills the new fields: certificates through `samlCertInfo(pem)` (Task 4 produces it; until then return `[]` — Task 4 replaces it), the derived URLs from `publicOrigin()`: `saml_sp_entity_id`, `saml_acs_url`, `scim_base_url = ${publicOrigin()}/api/scim/v2`.

- [ ] **Step 1: Check first.** `grep -rn "OidcLoginError\|oidc_subject" packages/api/src --include='*.ts' | grep -v test`. Every hit must be in the Files list above. Stop and report any other reader of `oidc_subject` (it would miss SAML-linked people).
- [ ] **Step 2: Write the failing tests** in `sso-provision.test.ts` (seed licence as `oidc.test.ts` does; policy `{ adminGroup: 'atlas-admins', allowedDomains: ['example.com'] }`; `saml = { protocol: 'saml', subject: 'https://idp.test/saml ada-1', email: 'ada@example.com', name: 'Ada', groups: ['engineering'] }`):

```ts
it('a) a new SAML person is created with saml_subject, takes a seat, joins mapped teams', async () => {
    const { user, teamsChanged } = await provisionSsoUser(saml, policy);
    expect(user).toMatchObject({ email: 'ada@example.com', saml_subject: 'https://idp.test/saml ada-1', oidc_subject: null, org_role: 'member' });
    expect(teamsChanged).toBe(true);                      // team eng has idp_group 'engineering'
});
it('b) an OIDC-linked person signing in by SAML is linked by email and keeps role, teams and OIDC link', async () => {
    const ada = await createUser({ email: 'ada@example.com', display_name: 'Ada', org_role: 'admin', oidc_subject: 'oidc-sub' });
    await addTeamMember(manual.id, ada.id, 'viewer');
    const { user } = await provisionSsoUser({ ...saml, groups: null }, { ...policy, adminGroup: null });
    expect(user).toMatchObject({ id: ada.id, oidc_subject: 'oidc-sub', saml_subject: saml.subject, org_role: 'admin' });
    expect(await teamsOf(ada.id)).toEqual({ manual: 'viewer' });
});
it('c) an email already linked to another SAML subject is refused', async () => {
    await createUser({ email: 'ada@example.com', display_name: 'Ada', org_role: 'member', saml_subject: 'https://idp.test/saml other' });
    await expect(provisionSsoUser(saml, policy)).rejects.toMatchObject({ code: 'sso_failed' });
});
it('d) domain, deactivated and seat rules hold for SAML', async () => {
    await expect(provisionSsoUser({ ...saml, email: 'x@evil.io' }, policy)).rejects.toMatchObject({ code: 'domain_not_allowed' });
    // deactivate a pre-created ada → 'deactivated'; fill every seat → 'no_seat'
});
it('e) groups null leaves teams alone', async () => { /* as OIDC group → team test d */ });
```

`migrations.test.ts`: `org_settings.sso_protocol` is `'oidc'` on a fresh DB and `UPDATE org_settings SET sso_protocol='ldap'` fails the CHECK.

- [ ] **Step 3:** Run `pnpm -F @atlas/api exec vitest run src/services/sso-provision.test.ts src/db/migrations.test.ts`. Expected: FAIL.
- [ ] **Step 4:** Migration, `db/types.ts`, `_pg-db.ts`, `createUser`, `has_sso` (`oidc_subject !== null || saml_subject !== null`), `org-settings.ts`, then `sso-provision.ts` and the `oidc.ts` / `routes/auth.ts` switch.
- [ ] **Step 5:** Run Step 3's command plus `pnpm -F @atlas/api exec vitest run src/routes/oidc.test.ts src/routes/auth.test.ts src/routes/settings.test.ts` and `pnpm -F @atlas/api typecheck`. Expected: PASS (every pre-existing OIDC test unchanged). `getAuthConfig` still lacks `saml_enabled` — set it to `false` here; Task 6 fills it.
- [ ] **Step 6:** Docs: `.agents/data-model.md` (`users.saml_subject`, the `org_settings` columns, `saml_requests`, `saml_assertion_ids`), `.agents/api-surface.md` (migrations index; services index row for `sso-provision.ts`; the `oidc.ts` row now points at it).
- [ ] **Step 7:** Commit: `refactor(api): one SSO provisioning path for OIDC and SAML`.

---

### Task 3: SAML request IDs and replay cache in Postgres

**Files:**
- Modify: `packages/api/package.json` (the three pinned dependencies), `pnpm-lock.yaml`
- Create: `packages/api/src/services/saml-cache.ts`, `packages/api/src/services/saml-cache.test.ts`
- Modify: `packages/api/src/services/agent-schedule-registry.ts:44` (`tickAgentScheduler`: one `runJob('saml-cache', …)`)
- Docs: `.agents/api-surface.md` (services index; the one-minute poller's job list)

**Interfaces:**
- `export class PgSamlCache implements CacheProvider` (type from `@node-saml/node-saml`):
  - `saveAsync(key, value): Promise<CacheItem>` — insert into `saml_requests`, return `{ value, createdAt: Date.now() }`.
  - `getAsync(key): Promise<string | null>` — `value` where `created_at > now() - interval '10 minutes'`.
  - `removeAsync(key: string | null): Promise<string | null>` and `consumeAsync(key): Promise<string | null>` — one `DELETE … WHERE id = $1 AND created_at > now() - interval '10 minutes' RETURNING value`.
  - `saveIfAbsentAsync(key, value, expiresAtMs): Promise<boolean>` — `INSERT INTO saml_assertion_ids (key, expires_at) VALUES ($1, to_timestamp($2 / 1000.0)) ON CONFLICT (key) DO UPDATE SET expires_at = EXCLUDED.expires_at WHERE saml_assertion_ids.expires_at < now() RETURNING key`; true when a row came back.
- `export async function pruneSamlCache(): Promise<number>` — deletes `saml_requests` older than 10 minutes and expired `saml_assertion_ids`; returns rows deleted.
- `export const SAML_REQUEST_TTL_MS = 600_000`.

- [ ] **Step 1: Check first.** `pnpm -F @atlas/api add @node-saml/node-saml@5.2.0 @xmldom/xmldom@0.8.15 --save-exact` and `pnpm -F @atlas/api add -D xml-crypto@6.4.0 --save-exact`. Then `pnpm why -r xml-crypto @xmldom/xmldom` must show one version of each (6.4.0, 0.8.15), and `pnpm audit --prod --filter @atlas/api` must list no advisory for `@node-saml/node-saml`, `xml-crypto`, `@xmldom/xmldom`, `xml2js`, `xpath` or `xml-encryption`. Stop and report if either fails; do not pick another version on your own.
- [ ] **Step 2: Write the failing tests:**

```ts
it('a) a request id is consumed once', async () => {
    const c = new PgSamlCache();
    await c.saveAsync('_req1', '2026-11-12T00:00:00Z');
    expect(await c.getAsync('_req1')).toBe('2026-11-12T00:00:00Z');
    expect(await c.consumeAsync('_req1')).toBe('2026-11-12T00:00:00Z');
    expect(await c.consumeAsync('_req1')).toBeNull();
});
it('b) a request id older than 10 minutes is gone', async () => {
    await new PgSamlCache().saveAsync('_old', 'v');
    await sql`UPDATE saml_requests SET created_at = now() - interval '11 minutes'`.execute(testDb);
    expect(await new PgSamlCache().getAsync('_old')).toBeNull();
    expect(await new PgSamlCache().consumeAsync('_old')).toBeNull();
});
it('c) of ten concurrent saves of one assertion key, on two cache objects (two replicas), exactly one wins', async () => {
    const [a, b] = [new PgSamlCache(), new PgSamlCache()];
    const until = Date.now() + 60_000;
    const wins = await Promise.all(Array.from({ length: 10 }, (_, i) => (i % 2 ? a : b).saveIfAbsentAsync('k', 'v', until)));
    expect(wins.filter(Boolean)).toHaveLength(1);
});
it('d) an expired key can be saved again', async () => {
    const c = new PgSamlCache();
    expect(await c.saveIfAbsentAsync('k', 'v', Date.now() - 1)).toBe(true);
    expect(await c.saveIfAbsentAsync('k', 'v', Date.now() + 60_000)).toBe(true);
    expect(await c.saveIfAbsentAsync('k', 'v', Date.now() + 60_000)).toBe(false);
});
it('e) pruneSamlCache removes only what is past its window', async () => {
    // one fresh + one 11-minute-old request; one live + one expired assertion key
    expect(await pruneSamlCache()).toBe(2);
});
```

- [ ] **Step 3:** Run `pnpm -F @atlas/api exec vitest run src/services/saml-cache.test.ts`. Expected: FAIL.
- [ ] **Step 4:** Implement; add the tick job (`ifAny(n, \`pruned ${n} SAML cache row(s)\`)`).
- [ ] **Step 5:** Run Step 3's command and `pnpm -F @atlas/api exec vitest run src/services/agent-schedule-registry.test.ts`. Expected: PASS.
- [ ] **Step 6:** Docs. Commit: `feat(api): SAML request IDs and replay cache in Postgres`.

---

### Task 4: IdP metadata import and SP metadata

**Files:**
- Create: `packages/api/src/services/saml-metadata.ts`, `packages/api/src/services/saml-metadata.test.ts`, `packages/api/tests/_mock-saml.ts` (the IdP key pair and metadata builders; Task 5 adds signing)
- Modify: `packages/api/src/services/org-settings.ts` (certificate info through `samlCertInfo`)

**Interfaces:**
- `export function parseIdpMetadata(xml: string): { entity_id: string; sso_url: string; certs: string[] }` — `certs` are PEM. Parses with `@xmldom/xmldom` `DOMParser` (an error handler that throws); refuses a DOCTYPE. Reads the one `EntityDescriptor` (in the SAML metadata namespace) that has an `IDPSSODescriptor`; its `entityID`; the `SingleSignOnService` whose `Binding` is `urn:oasis:names:tc:SAML:2.0:bindings:HTTP-Redirect`; every `KeyDescriptor` with `use="signing"` or no `use`, its `X509Certificate` text (whitespace removed, each must parse with `new X509Certificate`). Errors are `ApiError('validation_error', <copy below>, 400)`.
- `export function samlCertInfo(pem: string): ISamlCertInfo` — `X509Certificate` `fingerprint256`, `subject`, `validTo` as ISO.
- `export function spMetadataXml(): string` — decision 2.
- `export function spEntityId(): string`, `export function acsUrl(): string`.
- `_mock-saml.ts`: `export async function makeSamlIdp(opts?: { entityId?: string; ssoUrl?: string }): Promise<ISamlIdp>` with `entityId` (default `https://idp.test/saml`), `ssoUrl` (default `https://idp.test/sso`), `keyPem`, `certPem` (from `openssl req -x509 -newkey rsa:2048 -nodes -days 2 -subj /CN=atlas-test-idp`, into a temp dir removed after), `oktaMetadata(): string`, `entraMetadata(extraCertPem?: string): string`. Both metadata builders list a POST `SingleSignOnService` at `${ssoUrl}/post` first and the Redirect one at `${ssoUrl}/redirect`; Entra's adds a `RoleDescriptor xsi:type="fed:SecurityTokenServiceType"`, a `ds:Signature` on the `EntityDescriptor`, and a `KeyDescriptor use="encryption"` with a third certificate.

Copy (exact):
- `The metadata is not valid XML.`
- `The metadata has no identity provider (IDPSSODescriptor).`
- `The metadata has no HTTP-Redirect SingleSignOnService.`
- `The SingleSignOnService URL must be https.` (http allowed only for `localhost` / `127.0.0.1` / `[::1]`, as `oidc.ts:40-43`)
- `The metadata has no signing certificate.`
- `A certificate in the metadata could not be read.`
- `The metadata must not contain a DOCTYPE.`

- [ ] **Step 1: Write the failing tests:**

```ts
it('a) Okta metadata: entity, Redirect URL (not the POST one), one certificate', async () => {
    const idp = await makeSamlIdp();
    expect(parseIdpMetadata(idp.oktaMetadata())).toEqual({ entity_id: idp.entityId, sso_url: `${idp.ssoUrl}/redirect`, certs: [idp.certPem] });
});
it('b) Entra metadata: RoleDescriptors skipped, two signing certificates, the encryption one left out', async () => {
    const idp = await makeSamlIdp({ entityId: 'https://sts.windows.net/tenant-id/' });
    const next = await makeSamlIdp();
    expect(parseIdpMetadata(idp.entraMetadata(next.certPem)).certs).toEqual([idp.certPem, next.certPem]);
});
it.each([
    ['not xml', 'The metadata is not valid XML.'],
    ['<!DOCTYPE x [<!ENTITY e SYSTEM "file:///etc/passwd">]><x>&e;</x>', 'The metadata must not contain a DOCTYPE.'],
    [postOnlyMetadata, 'The metadata has no HTTP-Redirect SingleSignOnService.'],
    [httpSsoMetadata, 'The SingleSignOnService URL must be https.'],
    [noCertMetadata, 'The metadata has no signing certificate.'],
])('c) refuses %#', (xml, message) => {
    expect(() => parseIdpMetadata(xml)).toThrow(message);
});
it('d) SP metadata names our entity ID and ACS and asks for signed assertions', () => {
    const xml = spMetadataXml();
    expect(xml).toContain('entityID="http://localhost:4000/api/auth/saml/metadata"');
    expect(xml).toContain('Location="http://localhost:4000/api/auth/saml/acs"');
    expect(xml).toContain('WantAssertionsSigned="true"');
    expect(xml).toContain('AuthnRequestsSigned="false"');
});
it('e) samlCertInfo gives the fingerprint, subject and expiry', async () => {
    expect(samlCertInfo((await makeSamlIdp()).certPem)).toMatchObject({ sha256: expect.stringMatching(/^([0-9A-F]{2}:){31}[0-9A-F]{2}$/), subject: 'CN=atlas-test-idp' });
});
```

- [ ] **Step 2:** Run `pnpm -F @atlas/api exec vitest run src/services/saml-metadata.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Implement; wire `samlCertInfo` into `getOrgSettings`.
- [ ] **Step 4:** Run Step 2's command and `src/routes/settings.test.ts`. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(api): read IdP SAML metadata and publish ours`.

---

### Task 5: SAML endpoints and assertion validation, with the attack fixtures

**Files:**
- Create: `packages/api/src/services/saml.ts`, `packages/api/src/routes/saml.ts`, `packages/api/src/routes/saml.test.ts`
- Modify: `packages/api/tests/_mock-saml.ts` (signing and attack builders), `packages/api/src/server.ts:401` (register `samlRoutes` after `authRoutes`), `packages/api/src/services/principal.ts:30-44` (three `PUBLIC_ROUTES`), `:47` (`POST /api/auth/saml/acs` in `ORIGINLESS_ROUTES`), `packages/api/src/services/oidc.ts:112` (refuse while SAML is active, decision 9)
- Test: `packages/api/src/routes/auth-matrix.test.ts` (the three routes are public; ACS needs no Origin)
- Docs: `.agents/api-surface.md` (`routes/saml.ts` section: three routes, decisions 3–5; services `saml.ts`), `.agents/architecture.md` (the request flow's public routes; an ACS POST has a foreign Origin)

**Interfaces:**
- `saml.ts`:
  - `async function samlFor(o: SamlOrg): Promise<SAML>` (not exported) — `new SAML({ callbackUrl: acsUrl(), entryPoint: o.saml_idp_sso_url, issuer: spEntityId(), audience: spEntityId(), idpIssuer: o.saml_idp_entity_id, idpCert: o.saml_idp_certs, wantAssertionsSigned: true, wantAuthnResponseSigned: false, acceptedClockSkewMs: 180_000, validateInResponseTo: o.saml_idp_initiated ? ValidateInResponseTo.ifPresent : ValidateInResponseTo.always, rejectReplayedAssertions: true, requestIdExpirationPeriodMs: SAML_REQUEST_TTL_MS, cacheProvider: new PgSamlCache(), identifierFormat: null, disableRequestedAuthnContext: true })`. Built per call; never cached in module memory.
  - `export async function startSamlLogin(): Promise<string>` — `saml.getAuthorizeUrlAsync('', {})` (no RelayState); `SsoLoginError('sso_failed', …)` when SAML is not the active, configured protocol.
  - `export function assertSafeSamlXml(xml: string): void` — runs before the library, on the base64-decoded `SAMLResponse`. Throws `SsoLoginError('sso_failed', <reason>)` when: not well-formed; any DOCTYPE, comment or processing instruction node anywhere (the XML declaration is not a PI node in xmldom); the root is not a protocol `Response`; the count of `getElementsByTagNameNS('urn:oasis:names:tc:SAML:2.0:assertion', 'Assertion')` over the whole document is not 1; any `EncryptedAssertion`; any `Algorithm` attribute on a `SignatureMethod` or `DigestMethod` equal to `http://www.w3.org/2000/09/xmldsig#rsa-sha1`, `…#sha1`, `…#dsa-sha1` or `…#hmac-sha1`; a `Destination` on the root that is present and not `acsUrl()`.
  - `export function assertBearerToUs(assertionXml: string): void` — on `profile.getAssertionXml()` (the verified assertion): at least one `SubjectConfirmation` with `Method="urn:oasis:names:tc:SAML:2.0:cm:bearer"` whose `SubjectConfirmationData` has `Recipient === acsUrl()`.
  - `export function identityFrom(profile: Profile, o: SamlOrg): ISsoIdentity` — decisions 6 and 7. Identity comes only from `profile` and `profile.getAssertionXml()`, which the library builds from the verified references; nothing re-reads the posted document for identity (the pre-check reads it only to refuse).
  - `export async function finishSamlLogin(body: Record<string, string>, meta: { ip: string | null; user_agent: string | null }): Promise<{ user: UserRow; session: { token: string; expires_at: Date } }>` — `assertSafeSamlXml` → `validatePostResponseAsync({ SAMLResponse })` (a library error becomes `SsoLoginError('sso_failed', err.message)`; a `profile: null` too) → `assertBearerToUs` → `identityFrom` → `provisionSsoUser` → `refreshStreamScopes` when `teamsChanged` → audit `auth.login { method: 'saml' }` → `createSession`. Any `SsoLoginError` also writes `auth.login_failed { method: 'saml' }`.
- `routes/saml.ts` (`export async function samlRoutes(app: FastifyInstance)`): an `application/x-www-form-urlencoded` parser scoped to this plugin (`parseAs: 'string'`, `Object.fromEntries(new URLSearchParams(body))`); `GET /api/auth/saml/start` → 302 to the IdP or `/login?error=<code>`; `POST /api/auth/saml/acs` (`bodyLimit: 262_144`) → 303 `/` with the session cookie, or 303 `/login?error=<code>`; `GET /api/auth/saml/metadata` → 200 `application/samlmetadata+xml`. Failures log `req.log.warn({ reason, code }, '[saml] login failed')`.
- `_mock-saml.ts` adds:
  - `idp.response(o?: IResponseOpts): string` — a base64 `SAMLResponse`. `IResponseOpts`: `inResponseTo?: string | null` (default null), `nameId?` (default `ada-1`), `nameIdFormat?` (default persistent), `attributes?: Record<string, string | string[]>` (default `{ email: 'ada@example.com', displayName: 'Ada Lovelace', groups: ['engineering'] }`, values with `xsi:type="xs:string"`), `audience?`, `recipient?`, `destination?: string | null`, `issuer?`, `notBefore?: Date`, `notOnOrAfter?: Date`, `signAssertion?` (default true), `signResponse?` (default false), `digest?: 'sha256' | 'sha1'`, `key?: { keyPem: string; certPem: string }` (default the IdP's), `keyInfo?` (default true), `afterSign?: (xml: string) => string`.
  - `export function xsw(variant: 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8, signed: string, evilEmail: string): string` — the eight classic wrappings (Somorovsky et al.) of a signed response, with an evil assertion naming `evilEmail`: 1 and 2 wrap the signed Response inside / beside the signature of an evil Response; 3 puts an evil Assertion before the signed one; 4 puts the signed Assertion inside an evil one; 5 moves the signature to an evil Assertion and appends the original; 6 places the original inside the evil Assertion's `Signature`; 7 hides the original in `Extensions` before an evil Assertion; 8 puts the original in an `Object` inside the evil Assertion's `Signature`. `signResponse: true` for 1 and 2.
  - `export function readAuthnRequest(location: string): { id: string; acs: string; destination: string }` — inflates `SAMLRequest` from a redirect URL.

**Test setup** (`saml.test.ts`): `org_settings` set directly — `sso_protocol 'saml'`, the IdP's entity ID, SSO URL and `[certPem]`, `oidc_allowed_domains ['example.com']`, `oidc_admin_group 'atlas-admins'`; team `eng` with `idp_group 'engineering'`. Helpers: `start()` returns the request ID from `/start`'s `Location`; `acs(samlResponse, relayState?)` posts the form with `origin: 'https://idp.test'`; `signedIn(res)` asserts 303 `/` with `atlas_session`; `refused(res)` asserts 303 `/login?error=sso_failed`, no `set-cookie` session, and no user `evil@example.com`.

- [ ] **Step 1: Write the failing tests:**

```ts
it('a) SP-initiated: signs in, creates Ada with her SAML subject, joins eng, audits', async () => {
    const id = await start();
    signedIn(await acs(idp.response({ inResponseTo: id })));
    expect(await userByEmail('ada@example.com')).toMatchObject({ saml_subject: `${idp.entityId} ada-1`, display_name: 'Ada Lovelace' });
    expect(await teamsOf('ada@example.com')).toEqual({ eng: 'member' });
    expect(await auditRows('auth.login')).toEqual([expect.objectContaining({ detail: { method: 'saml' } })]);
});
it('b) Entra’s claim URIs and Okta’s names both work with no attribute configured', ...);
//    Entra: { 'http://schemas.xmlsoap.org/ws/2005/05/identity/claims/emailaddress': …, 'http://schemas.microsoft.com/identity/claims/displayname': …, 'http://schemas.microsoft.com/ws/2008/06/identity/claims/groups': ['0f5c…'] }
//    and a configured saml_groups_attribute 'memberOf' reads only that one
it('c) an unsigned assertion inside a signed response is refused', async () => {
    refused(await acs(idp.response({ inResponseTo: await start(), signAssertion: false, signResponse: true })));
});
it.each([1, 2, 3, 4, 5, 6, 7, 8] as const)('d) XSW%i is refused', async (v) => {
    const signed = idp.response({ inResponseTo: await start(), signResponse: v <= 2 });
    refused(await acs(xsw(v, signed, 'evil@example.com')));
});
it('e) a comment in the NameID or the email attribute is refused', async () => {
    const id = await start();
    refused(await acs(idp.response({ inResponseTo: id, afterSign: (x) => x.replace('ada@example.com', 'ada@example.com<!---->.evil.io') })));
    // and the variant where the IdP signed 'ada@example.com.evil.io' and the comment is inserted before signing:
    refused(await acs(idp.response({ inResponseTo: await start(), attributes: { email: 'ada@example.com<!---->.evil.io' } })));
    expect(await userByEmail('ada@example.com')).toBeUndefined();
});
it('f) a signature whose Reference points at another element is refused', ...);   // afterSign rewrites Reference URI to the Response ID
it('g) two assertions are refused', ...);                                          // afterSign appends a copy of the signed assertion
it('h) the certificate is pinned: another key with its own cert in KeyInfo is refused; our key with KeyInfo stripped signs in', async () => {
    const attacker = await makeSamlIdp();
    refused(await acs(idp.response({ inResponseTo: await start(), key: attacker })));
    signedIn(await acs(idp.response({ inResponseTo: await start(), keyInfo: false })));
});
it('i) time: 3 minutes of skew either way, no more', async () => {
    const min = 60_000, now = Date.now();
    signedIn(await acs(idp.response({ inResponseTo: await start(), notOnOrAfter: new Date(now - 2 * min) })));
    refused(await acs(idp.response({ inResponseTo: await start(), notOnOrAfter: new Date(now - 4 * min) })));
    refused(await acs(idp.response({ inResponseTo: await start(), notBefore: new Date(now + 4 * min) })));
});
it('j) a wrong audience is refused', ...);                // audience: 'https://other.example/sp'
it('k) a replay is refused, also across two app instances and when posted twice at once', async () => {
    const res = idp.response({ inResponseTo: await start() });
    signedIn(await acs(res));
    refused(await acs(res));
    const other = await buildApp({ logger: false });                        // a second "replica" on the same DB
    const twice = idp.response({ inResponseTo: await start() });
    const outcomes = await Promise.all([acs(twice), acsOn(other, twice)]);
    expect(outcomes.filter((r) => r.headers['location'] === '/')).toHaveLength(1);
});
it('l) a SHA-1 signature or digest is refused even when it verifies', ...);   // digest: 'sha1'
it('m) a wrong issuer is refused', ...);                  // issuer: 'https://evil.example/idp', signed with the real key
it('n) a wrong Destination or Recipient is refused', async () => {
    refused(await acs(idp.response({ inResponseTo: await start(), destination: 'https://other.example/acs' })));
    refused(await acs(idp.response({ inResponseTo: await start(), recipient: 'https://other.example/acs' })));
});
it('o) an InResponseTo Atlas did not issue, already used, or older than 10 minutes is refused', ...);
it('p) IdP-initiated: off refuses; on signs in, ignores a foreign RelayState, and still refuses a replay', async () => {
    refused(await acs(idp.response()));
    await setIdpInitiated(true);
    const res = idp.response();
    const ok = await acs(res, 'https://evil.example/steal');
    expect(ok.statusCode).toBe(303);
    expect(ok.headers['location']).toBe('/');
    refused(await acs(res));
});
it('q) a transient NameID and a DOCTYPE are refused', ...);
it('r) rotation: with two certificates either signs in; with the old one removed it is refused', ...);
it('s) an EncryptedAssertion is refused', ...);
it('t) a failed login writes auth.login_failed { method: "saml" } and logs the reason, never the response', ...);
it('u) /start redirects to the IdP Redirect URL with a SAMLRequest whose ID is in saml_requests and whose ACS is ours', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/auth/saml/start' });
    const req = readAuthnRequest(String(res.headers['location']));
    expect(req.acs).toBe('http://localhost:4000/api/auth/saml/acs');
    expect(await samlRequestExists(req.id)).toBe(true);
});
it('v) /start while OIDC is active → /login?error=sso_failed; /api/auth/oidc/start while SAML is active → the same', ...);
it('w) GET /api/auth/saml/metadata is public and serves the SP metadata', ...);
```

In `auth-matrix.test.ts`: the three routes answer without a session; `POST /api/auth/saml/acs` with `origin: https://idp.test` is not "Cross-origin request rejected".

- [ ] **Step 2:** Run `pnpm -F @atlas/api exec vitest run src/routes/saml.test.ts src/routes/auth-matrix.test.ts`. Expected: FAIL.
- [ ] **Step 3:** `_mock-saml.ts` signing: build the assertion XML as a string, sign with `xml-crypto` `SignedXml({ privateKey, publicCert, signatureAlgorithm: …rsa-sha256 (or rsa-sha1), canonicalizationAlgorithm: 'http://www.w3.org/2001/10/xml-exc-c14n#' })`, `addReference({ xpath: "//*[local-name(.)='Assertion']", digestAlgorithm, transforms: [enveloped, exc-c14n] })`, signature placed after `Issuer` (`location: { reference: "//*[local-name(.)='Issuer']", action: 'after' }`); the same for the Response when asked. `keyInfo: false` → `getKeyInfoContent: () => null`.
- [ ] **Step 4:** Implement `saml.ts`, `routes/saml.ts`, the principal lists and the OIDC refusal.
- [ ] **Step 5:** Run Step 2's command and `src/routes/oidc.test.ts`. Expected: PASS. If a case passes only because of Atlas's own pre-check, that is fine: say which in a one-line WHY comment on that test (the library's own check is then a second wall).
- [ ] **Step 6:** Docs. Commit: `feat(api): SAML 2.0 sign-in with signature, replay and wrapping checks`.

---

### Task 6: Admin → SSO picks OIDC or SAML; the login page follows

**Files:**
- Modify: `packages/api/src/services/auth.ts:41-53` (`getAuthConfig`), `:81-124` (`updateSso`), `packages/api/src/routes/auth.ts:73-79`
- Modify (web): `packages/web/src/pages/AdminSso.tsx`, `packages/web/src/pages/Login.tsx:12-17,46-50`, `packages/web/src/api/api.ts`, `packages/web/src/hooks/useSettings.ts`
- Create (web): `packages/web/src/pages/admin-sso/SamlForm.tsx`
- Test: `packages/api/src/routes/auth.test.ts`, `packages/web/src/pages/AdminSso.test.tsx`, `packages/web/src/pages/Login.test.tsx`, `e2e/pages/admin-sso.spec.ts` (afterEach also resets the SAML columns and `sso_protocol`), new `e2e/flows/saml-login.spec.ts`
- Create (e2e): `e2e/helpers/fake-saml-idp.ts`; modify `e2e/helpers/api.ts` (`export const FAKE_SAML_IDP_PORT = 6093;`) and the port list comment in `e2e/global-setup.ts:43-46`
- Docs: `.agents/pages/44-admin-sso.md`, `.agents/pages/38-login.md`, `.agents/api-surface.md` (`PUT /api/admin/sso` both bodies; `GET /api/auth/config`; `GET /api/settings` fields), `.agents/routes-map.md:46` (endpoints)

**Interfaces:**
- `getAuthConfig()`: `oidc_enabled = sso_protocol === 'oidc' && issuer && client_id && secret`; `saml_enabled = sso_protocol === 'saml' && saml_idp_entity_id && saml_idp_sso_url && saml_idp_certs.length > 0`.
- `updateSso(input: z.infer<typeof UpdateSsoSchema>, actor)` branches on `input.protocol === 'saml'`:
  - SAML: `idp_metadata_xml` present → `parseIdpMetadata` and store entity, URL, certs; absent with no stored IdP → `ApiError('conflict', "Paste your identity provider's metadata XML", 409)`. Writes `sso_protocol 'saml'`, domains, admin group, the three attribute names (`undefined` = unchanged, `null` = defaults), `saml_idp_initiated`, `local_login_enabled`. The lockout rule (`auth.ts:88`) for SAML: `local_login_enabled === false` needs a stored or pasted IdP.
  - OIDC: today's body plus `sso_protocol: 'oidc'`.
  - Audit `sso.update` `detail`: `protocol`, and for SAML `idp_entity_id`, `sso_url`, `cert_sha256: string[]`, `metadata_changed: boolean`, the attribute names, `idp_initiated`, `allowed_domains`, `admin_group`, `local_login_enabled` when sent. Never the XML.
- Web `api.ts`: `IUpdateOidcSso` (today's `UpdateSsoInput` plus `protocol?: 'oidc'`) and `IUpdateSamlSso` (mirrors `UpdateSamlSsoSchema`); `UpdateSsoInput = IUpdateOidcSso | IUpdateSamlSso`.
- `e2e/helpers/fake-saml-idp.ts`: `export async function startFakeSamlIdp(user: { nameId: string; email: string; name: string; groups: string[] }): Promise<{ metadataXml: string; close(): Promise<void> }>` — an HTTP server on `127.0.0.1:${FAKE_SAML_IDP_PORT}` built on `makeSamlIdp({ entityId: 'http://127.0.0.1:6093/saml', ssoUrl: 'http://127.0.0.1:6093/sso' })`; `GET /sso/redirect?SAMLRequest=…` reads the request (`readAuthnRequest`) and answers an HTML page whose form auto-posts `SAMLResponse` (signed for that request ID, audience/recipient/destination from the request's ACS and `E2E_ORIGIN`) to the ACS.

Admin → SSO copy (exact):
- Protocol control (MUI `ToggleButtonGroup`, `aria-label="Protocol"`): **OpenID Connect** · **SAML 2.0**. Subtitle: `The identity provider people sign in with. One protocol is active at a time. Changes are audited.`
- SAML form, read-only fields with a copy button: **Entity ID (Audience)** = `saml_sp_entity_id`; **ACS URL** = `saml_acs_url`; link **Download Atlas metadata** → `/api/auth/saml/metadata`.
- **Identity provider metadata** (multiline, 8 rows) + button **Upload XML file** (`<input type="file" accept=".xml,application/xml,text/xml">`, read as text into the field). Helper: when `saml_idp_entity_id` is set `Saved: <entity id>. Paste new metadata to replace it.`, else `Paste the federation metadata XML from Okta or Entra ID.`
- Under the field when saved: one line per certificate `Certificate <first 11 chars of sha256>… expires <date>` (`data-testid="saml-cert"`).
- **Allowed domains**, **Admin group** (shared with OIDC, same helpers).
- **Email attribute**, **Name attribute**, **Groups attribute**, each optional; helper `Leave blank for the Okta and Entra ID defaults.` (Groups adds: `Entra ID sends group Object IDs; map those on Admin → Teams.`)
- Switch **Allow IdP-initiated sign-in**, helper `Lets people start from the Okta or Microsoft app tile. Off: sign-in must start at Atlas.`
- Save → `Single sign-on saved.`
- Login page: `ERROR_COPY.sso_failed = 'Single sign-on failed. Try again or contact your Atlas admin.'`; the button `href` is `/api/auth/saml/start` when `saml_enabled`, `/api/auth/oidc/start` when `oidc_enabled`; shown when either. Break-glass form unchanged (still shown when `local_login_enabled`).

- [ ] **Step 1: Write the failing tests.**

`auth.test.ts`:

```ts
it('a) saving SAML from metadata switches the protocol and is audited without the XML', async () => {
    const res = await put('/api/admin/sso', { protocol: 'saml', idp_metadata_xml: idp.oktaMetadata(), allowed_domains: ['example.com'], admin_group: 'atlas-admins' });
    expect(res.json()).toMatchObject({ sso_protocol: 'saml', saml_idp_entity_id: idp.entityId, saml_idp_certs: [expect.objectContaining({ subject: 'CN=atlas-test-idp' })], saml_acs_url: 'http://localhost:4000/api/auth/saml/acs' });
    const row = (await auditRows('sso.update'))[0];
    expect(row?.detail).toMatchObject({ protocol: 'saml', idp_entity_id: idp.entityId, metadata_changed: true });
    expect(JSON.stringify(row)).not.toContain('X509Certificate');
    expect((await get('/api/auth/config')).json()).toMatchObject({ saml_enabled: true, oidc_enabled: false });
});
it('b) a first SAML save without metadata is 409; a later one keeps the stored IdP', ...);
it('c) bad metadata is 400 with the parser’s sentence', ...);
it('d) switching back to OIDC keeps the SAML fields and turns SAML off', ...);
it('e) local login cannot be turned off before an IdP is stored (SAML)', ...);
it('f) a run token cannot change SAML settings (noRunWrite)', ...);
```

`Login.test.tsx`: `saml_enabled` → link "Sign in with SSO" has `href="/api/auth/saml/start"`; `?error=sso_failed` shows the copy.
`AdminSso.test.tsx`: choosing **SAML 2.0** shows the ACS URL read-only; pasting metadata and saving calls `updateSso` with `{ protocol: 'saml', idp_metadata_xml: '<md…>', allowed_domains: ['example.com'], admin_group: 'atlas-admins', email_attribute: null, name_attribute: null, groups_attribute: null, idp_initiated: false }`; an uploaded file's text lands in the field; a saved certificate line shows its expiry; switching back to **OpenID Connect** shows the OIDC form.

- [ ] **Step 2:** Run `pnpm -F @atlas/api exec vitest run src/routes/auth.test.ts` and `pnpm -F @atlas/web exec vitest run src/pages/AdminSso.test.tsx src/pages/Login.test.tsx`. Expected: new tests FAIL.
- [ ] **Step 3:** API: `getAuthConfig`, `updateSso`, route.
- [ ] **Step 4:** Web: `SamlForm.tsx`, the protocol toggle in `AdminSso.tsx` (initial value from `org.sso_protocol`; the OIDC form stays as it is), Login, `api.ts`.
- [ ] **Step 5:** Run Step 2's commands, then `pnpm -F @atlas/api typecheck && pnpm -F @atlas/web typecheck`. Expected: PASS.
- [ ] **Step 6: e2e `e2e/flows/saml-login.spec.ts`** (serially; `test.use({ storageState: … })` only for the signed-out context):
  1. As the e2e admin: create team `Platform` with IdP group `engineering` (API); start the fake IdP for `{ nameId: 'grace-1', email: 'grace@e2e.atlas', name: 'Grace Hopper', groups: ['engineering'] }`; open **Admin → SSO**, choose **SAML 2.0**, paste its `metadataXml`, Allowed domains `e2e.atlas`, Admin group `atlas-admins`, Save; expect `Single sign-on saved.` and one `saml-cert` line.
  2. In a new, signed-out browser context: open `/login`; expect the **Sign in with SSO** link to point at `/api/auth/saml/start`; click it; expect to land on `/` signed in (the shell renders; `GET /api/auth/me` from that context returns `grace@e2e.atlas`).
  3. `one("SELECT t.name FROM team_members m JOIN teams t ON t.id = m.team_id JOIN users u ON u.id = m.user_id WHERE u.email = 'grace@e2e.atlas'")` = `Platform`; an `auth.login` audit row with `{"method":"saml"}`.
  4. afterAll: close the IdP; reset `sso_protocol` and the SAML columns; delete the team and Grace.
  Run `pnpm exec playwright test e2e/flows/saml-login.spec.ts e2e/pages/admin-sso.spec.ts --project=chromium`. Expected: PASS.
- [ ] **Step 7:** Docs. Commit: `feat: choose OIDC or SAML on Admin → SSO; SAML sign-in from the login page`.

---

### Task 7: SCIM tokens — a principal that opens only `/api/scim/v2`

**Files:**
- Create: `packages/api/src/db/migrations/NNN+1_scim.ts`, `packages/api/src/services/scim-tokens.ts`, `packages/api/src/routes/scim.ts` (discovery endpoints only in this task), `packages/api/src/routes/scim.test.ts`, `packages/web/src/pages/admin-sso/ScimTokens.tsx`, `packages/web/src/hooks/useScimTokens.ts`
- Modify: `packages/api/src/db/types.ts`, `packages/api/tests/_pg-db.ts` (truncate `scim_tokens`), `packages/api/src/services/principal.ts:21,80-95,117`, `packages/api/src/services/authz.ts:26-43,193-196,223`, `packages/api/src/services/authz-routes.ts` (rule kind `'scim'`, the admin token rules, every SCIM route), `packages/api/src/services/audit.ts:34-43` (`auditFrom`, decision 20), `packages/api/src/routes/auth.ts` (three admin token routes), `packages/api/src/server.ts` (register `scimRoutes`), `packages/web/src/pages/AdminSso.tsx` (the SCIM card under either form), `packages/web/src/api/api.ts`
- Test: `scim.test.ts`, `packages/api/src/routes/auth-matrix.test.ts`, `packages/web/src/pages/AdminSso.test.tsx`
- Docs: `.agents/api-surface.md` (new `routes/scim.ts` section; admin token routes; principal kinds), `.agents/architecture.md` (principal kinds: user, run, runner, scim), `.agents/data-model.md` (`scim_tokens`, the two `users` columns), `.agents/glossary.md` ("SCIM token"), `.agents/pages/44-admin-sso.md`, `packages/api/AGENTS.md` ("What NOT to Do": a SCIM token opens `/api/scim/v2` and nothing else, like a runner token)

**Interfaces:**
- Migration `NNN+1_scim` `up`:
  ```sql
  CREATE TABLE scim_tokens (
    id text PRIMARY KEY, label text NOT NULL, token_hash text NOT NULL UNIQUE,
    created_by text REFERENCES users(id) ON DELETE SET NULL,
    created_at timestamptz NOT NULL DEFAULT now(), last_used_at timestamptz, revoked_at timestamptz);
  ALTER TABLE users ADD COLUMN scim_user_name text, ADD COLUMN scim_external_id text;
  CREATE UNIQUE INDEX users_scim_user_name_key ON users (lower(scim_user_name));
  ```
- `scim-tokens.ts`: `isScimToken(token: string): boolean` (`atsc_` prefix); `scimTokenByToken(token: string): Promise<ScimTokenRow | null>` (sha256 hex lookup, `revoked_at IS NULL`; touches `last_used_at` when null or older than 60 s); `createScimToken(req, label): Promise<IScimTokenCreated>`; `listScimTokens(): Promise<IScimToken[]>` (active, newest first); `revokeScimToken(req, id): Promise<void>` (404 when absent or already revoked). Audits `scim_token.create` / `scim_token.revoke` with `{ label }`.
- Principal: `| { kind: 'scim'; token: ScimTokenRow }`; resolved before the session/run token branches; counted as `bearer` (no Origin check). `loadSubject` throws `ApiError('forbidden', 'A SCIM token only opens /api/scim/v2', 403)` for it.
- `RouteRule` gains `'scim'`; `applyRule` mirrors the runner rule: `(rule === 'scim') !== (kind === 'scim')` → 403, message `A SCIM token is required` when the rule is `'scim'`, else `A SCIM token only opens /api/scim/v2`. Every `/api/scim/v2/*` route is `'scim'`.
- Admin routes: `GET /api/admin/scim-tokens` → `IScimToken[]` (`org_admin`); `POST /api/admin/scim-tokens` (`CreateScimTokenSchema`) → 201 `IScimTokenCreated` (`orgAdminUser(noRunWrite)`); `DELETE /api/admin/scim-tokens/:id` → 204 (`orgAdminUser(noRunWrite)`).
- `routes/scim.ts` (`export async function scimRoutes(app)`): `app.addContentTypeParser('application/scim+json', { parseAs: 'string' }, app.getDefaultJsonParser('error', 'error'))`; an error handler for this plugin that answers SCIM errors: `{ schemas: ['urn:ietf:params:scim:api:messages:2.0:Error'], status: '<code as string>', scimType?, detail }` (`ZodError` → 400 `invalidValue`; `ApiError` → its status, 409 with `scimType: 'uniqueness'`); every response `content-type: application/scim+json`. This task adds the static `GET /api/scim/v2/ServiceProviderConfig` (patch true, bulk false, filter true with `maxResults` 200, changePassword false, sort false, etag false, one `oauthbearertoken` scheme), `GET /api/scim/v2/ResourceTypes` (User, Group) and `GET /api/scim/v2/Schemas` (the core User and Group schemas, attributes Atlas stores only).
- Web: `useScimTokens()`, `useCreateScimToken()`, `useRevokeScimToken()`; `api.admin.scimTokens.{list,create,revoke}`.

SCIM card copy (exact): title **SCIM provisioning**; body `Your identity provider creates, updates and deactivates people through SCIM 2.0. Deactivating someone there signs them out of Atlas and revokes their runners at once.`; read-only **SCIM base URL** = `scim_base_url` with copy; table of tokens (Label, Created, Last used — `Never` when null — and a **Revoke** button with confirm `Revoke <label>? Your identity provider stops provisioning until it has a new token.`); button **New token** → dialog **Label** → **Create**; then the dialog shows the secret in a read-only field with copy and `Copy this token into your identity provider now. You won't see it again. To rotate, create a new token, update your identity provider, then revoke the old one.` and **Done**.

- [ ] **Step 1: Write the failing tests** (`scim.test.ts`, describe `SCIM tokens`):

```ts
it('a) an admin creates a token: shown once, stored hashed, audited by label', async () => {
    const res = await post('/api/admin/scim-tokens', { label: 'Okta' }, asAdmin);
    expect(res.statusCode).toBe(201);
    const { token, secret } = res.json();
    expect(secret).toMatch(/^atsc_[A-Za-z0-9_-]{43}$/);
    const row = await testDb.selectFrom('scim_tokens').selectAll().where('id', '=', token.id).executeTakeFirstOrThrow();
    expect(row.token_hash).toBe(createHash('sha256').update(secret).digest('hex'));
    expect(JSON.stringify((await get('/api/admin/scim-tokens', asAdmin)).json())).not.toContain(secret);
    expect(await auditRows('scim_token.create')).toEqual([expect.objectContaining({ detail: { label: 'Okta' } })]);
});
it('b) the token opens ServiceProviderConfig; a revoked one is 401', ...);
it('c) rotation: two tokens both work; after revoking the first, only the second does', ...);
it('d) a SCIM token is refused everywhere else, including the runner gateway', async () => {
    for (const url of ['/api/projects', '/api/admin/users', '/api/auth/me']) {
        const r = await app.inject({ method: 'GET', url, headers: { authorization: `Bearer ${secret}` } });
        expect(r.statusCode).toBe(403);
        expect(r.json().error).toBe('A SCIM token only opens /api/scim/v2');
    }
});
it('e) a session, run token or runner token on /api/scim/v2 is 403 "A SCIM token is required"', ...);
it('f) a member, and an admin’s run token, cannot create or revoke tokens', ...);
it('g) last_used_at is written on use, at most once a minute', ...);
it('h) a SCIM write needs no Origin header (bearer)', ...);
it('i) errors are SCIM-shaped: 404 on an unknown path under /api/scim/v2 has schemas [Error] and status "404"', ...);
```

`auth-matrix.test.ts`: the enumeration test passes with the new rule kind; extend the runner-token case's table with the SCIM token.
`AdminSso.test.tsx`: New token → Label `Okta` → Create shows the secret once; Done hides it and the table lists `Okta` with `Never`; Revoke asks and calls `revoke(id)`.

- [ ] **Step 2:** Run `pnpm -F @atlas/api exec vitest run src/routes/scim.test.ts src/routes/auth-matrix.test.ts` and `pnpm -F @atlas/web exec vitest run src/pages/AdminSso.test.tsx`. Expected: new tests FAIL.
- [ ] **Step 3:** Migration, types, token service, principal and authz changes. Run `grep -rn "principal?.kind\|principal.kind\|p.kind ===" packages/api/src --include='*.ts' | grep -v test` and give every site an answer for `'scim'` (typecheck will flag the exhaustive ones; `auditFrom` and `authz.ts:223` are not exhaustive — both get `null`).
- [ ] **Step 4:** Routes; the web card.
- [ ] **Step 5:** Run Step 2's commands and `pnpm -F @atlas/api typecheck && pnpm -F @atlas/web typecheck`. Expected: PASS.
- [ ] **Step 6:** Docs. Commit: `feat: SCIM tokens and the SCIM discovery endpoints`.

---

### Task 8: SCIM Users, and deprovisioning that ends access at once

**Files:**
- Create: `packages/api/src/services/scim.ts`, `packages/api/tests/_scim-requests.ts`
- Modify: `packages/api/src/routes/scim.ts`, `packages/api/src/services/authz-routes.ts`, `packages/api/src/services/users.ts:144-193` (`adminUpdateUser` takes `actor: UserRow | null`), `packages/api/src/routes/users.ts` (unchanged call, compile only)
- Test: `packages/api/src/routes/scim.test.ts`, `packages/api/src/services/scim.test.ts` (PATCH parsing, pure)
- Docs: `.agents/api-surface.md` (Users routes), `.agents/data-model.md` (`users.scim_user_name`, `scim_external_id`; deactivation side effects), `.agents/pages/40-admin-users.md` (a SCIM-deactivated person shows Deactivated; reactivating by hand is allowed and the IdP may undo it)

**Interfaces:**
- Routes (all `'scim'`): `GET /api/scim/v2/Users` (`filter`, `startIndex` default 1, `count` default 100, max 200), `GET /api/scim/v2/Users/:id`, `POST /api/scim/v2/Users` → 201, `PUT /api/scim/v2/Users/:id`, `PATCH /api/scim/v2/Users/:id`, `DELETE /api/scim/v2/Users/:id` → 204.
- `scim.ts`:
  - `export function parseUserFilter(filter: string): { attr: 'userName' | 'externalId' | 'email'; value: string }` — `/^\s*(userName|externalId|emails(?:\.value)?|emails\[type eq "work"\]\.value)\s+eq\s+"((?:[^"\\]|\\.)*)"\s*$/i`, `\"` and `\\` unescaped; anything else → `ApiError('validation_error', 'Unsupported filter', 400)` answered with `scimType: 'invalidFilter'`. `userName` matches `lower(scim_user_name) = lower($1)` or (`scim_user_name IS NULL AND email = lower($1)`) — decision 14.
  - `export interface IScimUserChange { userName?: string; externalId?: string | null; displayName?: string; givenName?: string; familyName?: string; formatted?: string; email?: string; active?: boolean }`
  - `export function userChangeFromPatch(ops: ScimPatchOp[]): IScimUserChange` — no-path `add`/`replace` with an object value merges its known keys (`active`, `userName`, `externalId`, `displayName`, `name.*` nested or dotted, `emails`); path forms `active`, `userName`, `externalId`, `displayName`, `name.formatted`, `name.givenName`, `name.familyName`, `emails[type eq "work"].value`, `emails` (case-insensitive); `remove` of `externalId` → null; every other path ignored (decision 15). `active` values go through `ScimBoolSchema`.
  - `export function userChangeFromResource(body: z.infer<typeof ScimUserSchema>): IScimUserChange`
  - `export function toScimUser(row: UserRow): Record<string, unknown>` — `schemas: ['urn:ietf:params:scim:schemas:core:2.0:User']`, `id`, `userName: scim_user_name ?? email`, `externalId` when set, `displayName`, `name: { formatted: display_name }`, `emails: [{ value: email, type: 'work', primary: true }]`, `active: status === 'active'`, `meta: { resourceType: 'User', created, location: ${scim_base_url}/Users/${id} }`.
  - `export async function createScimUser(req, change): Promise<UserRow>` — under `SELECT … FOR UPDATE` on `org_settings` and `seatAvailable` (as `users.ts:95-104`; no seat → `ApiError('conflict', 'No seat available: deactivate someone or add seats to the licence', 409)`), `createUser({ email, display_name, org_role: 'member' })` plus the two SCIM columns; an existing email → 409 `uniqueness` (also for a break-glass account, decision 13); audits `user.create` `{ email, org_role: 'member', local: false }` (+ `via`, from `auditFrom`).
  - `export async function updateScimUser(req, id, change, mode: 'put' | 'patch'): Promise<UserRow>` — 404 for an unknown id or a break-glass account; writes email, display name (decision: `displayName ?? formatted ?? "given family" ?? existing`), `scim_user_name`, `scim_external_id`; a status change goes through `adminUpdateUser(req, null, id, { status })` so every deactivation side effect and the seat rule run.
  - `export async function deactivateScimUser(req, id): Promise<void>` — `DELETE`; same path.
- `adminUpdateUser(req, actor: UserRow | null, …)`: the self-deactivation check (`:161-163`) runs only with an actor; `revokeRunnersOf(id, actor?.id ?? null)`.
- `_scim-requests.ts`: `export const OKTA` and `export const ENTRA`, each with builders that return the exact request shapes those clients send — `createUser(email, given, family, externalId?)`, `findUser(userName)` (the query string), `deactivate()` (PATCH body), `reactivate()`, `replaceUser(...)` (Okta PUT), `addMembers(ids)`, `removeMember(id)`, `renameGroup(name)`, `createGroup(name, externalId?)`. Bodies (verbatim shapes, values parameterised):
  - Okta deactivate: `{ schemas: ['urn:ietf:params:scim:api:messages:2.0:PatchOp'], Operations: [{ op: 'replace', value: { active: false } }] }`
  - Okta profile update: `PUT /Users/:id` with the full User resource (`userName`, `name.givenName/familyName`, `emails[{primary:true,value,type:'work'}]`, `displayName`, `active: true`, `groups: []`, `password` absent)
  - Okta group rename: `{ op: 'replace', value: { id, displayName } }`
  - Okta members: `{ op: 'add', path: 'members', value: [{ value: id, display: email }] }` and `{ op: 'remove', path: 'members[value eq "<id>"]' }`
  - Entra deactivate: `{ schemas: [PatchOp], Operations: [{ op: 'Replace', path: 'active', value: 'False' }] }`
  - Entra update: `Operations: [{ op: 'Replace', path: 'displayName', value }, { op: 'Add', path: 'emails[type eq "work"].value', value }, { op: 'Replace', path: 'name.givenName', value }, { op: 'Replace', path: 'name.familyName', value }, { op: 'Replace', path: 'title', value: 'Engineer' }, { op: 'Add', path: 'urn:ietf:params:scim:schemas:extension:enterprise:2.0:User:department', value: 'R&D' }, { op: 'Replace', path: 'preferredLanguage', value: 'en-GB' }, { op: 'Add', path: 'addresses[type eq "work"].formatted', value: 'x' }]`
  - Entra create: `{ schemas: ['urn:ietf:params:scim:schemas:core:2.0:User', 'urn:ietf:params:scim:schemas:extension:enterprise:2.0:User'], externalId: '<mailNickname>', userName, active: true, displayName, emails: [{ primary: true, type: 'work', value }], name: { formatted, familyName, givenName }, title, 'urn:…:enterprise:2.0:User': { department } }`
  - Entra members: `{ op: 'Add', path: 'members', value: [{ value: id }] }`, `{ op: 'Remove', path: 'members', value: [{ value: id }] }`; rename `{ op: 'Replace', path: 'displayName', value }`
  - Entra filters: `userName eq "<upn>"` (users), `displayName eq "<name>"` with `excludedAttributes=members` (groups).

- [ ] **Step 1: Write the failing tests.** `scim.test.ts` (pure):

```ts
it('a) Okta’s no-path replace and Entra’s "False" both deactivate', () => {
    expect(userChangeFromPatch(ScimPatchSchema.parse(OKTA.deactivate()).Operations)).toEqual({ active: false });
    expect(userChangeFromPatch(ScimPatchSchema.parse(ENTRA.deactivate()).Operations)).toEqual({ active: false });
});
it('b) Entra’s attribute update keeps what Atlas stores and ignores the rest', () => {
    expect(userChangeFromPatch(ScimPatchSchema.parse(ENTRA.updateUser({ display: 'Ada L', email: 'ada@example.com', given: 'Ada', family: 'L' })).Operations))
        .toEqual({ displayName: 'Ada L', email: 'ada@example.com', givenName: 'Ada', familyName: 'L' });
});
it.each([
    ['userName eq "ada@example.com"', { attr: 'userName', value: 'ada@example.com' }],
    ['externalId eq "ada"', { attr: 'externalId', value: 'ada' }],
    ['emails[type eq "work"].value eq "a@b.c"', { attr: 'email', value: 'a@b.c' }],
    ['userName Eq "x\\"y"', { attr: 'userName', value: 'x"y' }],
])('c) filter %s', (f, out) => expect(parseUserFilter(f)).toEqual(out));
it('d) filter: anything but eq on a supported attribute is invalidFilter', () => {
    for (const f of ['userName sw "a"', 'title eq "x"', 'userName eq "a" or userName eq "b"']) expect(() => parseUserFilter(f)).toThrow('Unsupported filter');
});
```

`routes/scim.test.ts` (describe `SCIM Users`; `scim(method, url, body?)` sends `Bearer <secret>` and `content-type: application/scim+json`):

```ts
it('a) Okta’s first contact: an empty filtered list, then create, then find', async () => {
    expect((await scim('GET', `/api/scim/v2/Users?${OKTA.findUser('ada@example.com')}`)).json())
        .toEqual({ schemas: ['urn:ietf:params:scim:api:messages:2.0:ListResponse'], totalResults: 0, startIndex: 1, itemsPerPage: 0, Resources: [] });
    const created = await scim('POST', '/api/scim/v2/Users', OKTA.createUser('ada@example.com', 'Ada', 'Lovelace'));
    expect(created.statusCode).toBe(201);
    expect(created.json()).toMatchObject({ userName: 'ada@example.com', active: true, displayName: 'Ada Lovelace' });
    expect((await scim('GET', `/api/scim/v2/Users?${OKTA.findUser('ADA@example.com')}`)).json().totalResults).toBe(1);
    expect(await auditRows('user.create')).toEqual([expect.objectContaining({ user_id: null, detail: expect.objectContaining({ via: 'scim' }) })]);
});
it('b) a person who signed in by SSO first is found by userName and linked, not duplicated', ...);
it('c) Entra’s whole sequence answers 200/201 and stores only what Atlas keeps', ...);   // create (with enterprise ext), update PATCH, PUT
it('d) deactivate (Entra PATCH "False") ends sessions, revokes runners, and refuses run and terminal tokens at once', async () => {
    const { id } = (await scim('POST', '/api/scim/v2/Users', ENTRA.createUser('ada@example.com', 'Ada', 'Lovelace', 'ada'))).json();
    const cookie = await sessionFor(id);
    const runnerId = await insertRunner({ user_id: id });
    const runToken = await liveRunTokenFor(id);              // an agent_runs row in a live status, mintRunToken
    const termToken = await activeTerminalTokenFor(id);       // a cli_sessions row 'active', mintSessionToken
    const seatsBefore = await seatsUsed();
    expect((await scim('PATCH', `/api/scim/v2/Users/${id}`, ENTRA.deactivate())).json().active).toBe(false);
    expect((await app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie } })).statusCode).toBe(401);
    expect(await runnerRevokedAt(runnerId)).not.toBeNull();
    for (const t of [runToken, termToken]) {
        const r = await app.inject({ method: 'GET', url: '/api/projects', headers: { authorization: `Bearer ${t}` } });
        expect(r.statusCode).toBe(403);
        expect(r.json().error).toBe("The run's user is not active");
    }
    expect(await seatsUsed()).toBe(seatsBefore - 1);
    expect(await auditRows('user.update')).toEqual([expect.objectContaining({ user_id: null, detail: expect.objectContaining({ status: { from: 'active', to: 'deactivated' }, via: 'scim' }) })]);
    expect(await auditRows('runner.revoke')).toHaveLength(1);
});
it('e) Okta deactivate (no-path replace) and DELETE do the same; DELETE keeps the row and the person’s Tasks', ...);
it('f) a deactivated person cannot sign in by SAML again (deactivated), and SCIM reactivation needs a seat (409 when none)', ...);
it('g) the break-glass admin is invisible: filter finds nothing, GET/PATCH/DELETE by id is 404, create with that email is 409 uniqueness', ...);
it('h) the last active org admin cannot be deactivated by SCIM (409)', ...);
it('i) paging: startIndex/count over 3 users; count above 200 is capped at 200', ...);
it('j) bad input: userName without "@" and no emails is 400 invalidValue; an unknown id is 404 with SCIM schemas', ...);
it('k) a SCIM-created person who then signs in by SAML is linked by email: same id, saml_subject set, no second seat', ...);
```

- [ ] **Step 2:** Run `pnpm -F @atlas/api exec vitest run src/services/scim.test.ts src/routes/scim.test.ts src/routes/users.test.ts`. Expected: new tests FAIL.
- [ ] **Step 3:** `adminUpdateUser` null actor; `scim.ts`; the six routes and their rules.
- [ ] **Step 4:** Run Step 2's command and `src/routes/auth-matrix.test.ts`. Expected: PASS.
- [ ] **Step 5:** Docs. Commit: `feat(api): SCIM Users; deprovisioning ends sessions, runners and run tokens`.

---

### Task 9: SCIM Groups map onto teams

**Files:**
- Modify: `packages/api/src/services/scim.ts`, `packages/api/src/routes/scim.ts`, `packages/api/src/services/teams.ts` (two functions), `packages/api/src/services/authz-routes.ts`
- Test: `packages/api/src/routes/scim.test.ts` (describe `SCIM Groups`), `packages/api/src/services/scim.test.ts`
- Docs: `.agents/api-surface.md` (Groups routes; `teams.ts` service row), `.agents/pages/46-admin-teams.md` (a SCIM-pushed group appears as a team with `Synced from IdP group <key>`; the existing dialog copy still holds)

**Interfaces:**
- Routes (all `'scim'`): `GET /api/scim/v2/Groups` (`filter`: `displayName eq` → mapped team with that `name`; `externalId eq` → mapped team with that `idp_group`; `excludedAttributes=members` omits `members`), `GET /Groups/:id`, `POST /Groups` → 201, `PUT /Groups/:id`, `PATCH /Groups/:id`, `DELETE /Groups/:id` → 204. Only teams with `idp_group IS NOT NULL` are visible (404 otherwise).
- `teamsService.addIdpMembers(req: FastifyRequest, teamId: string, userIds: readonly string[]): Promise<void>` — one `INSERT … SELECT id, 'member' FROM users WHERE id = ANY($ids) AND password_hash IS NULL ON CONFLICT DO NOTHING RETURNING user_id`; for each returned row `auditFrom(req, 'team.member.add', …, { user_id, role: 'member', group })` and `refreshStreamScopes`; ids not inserted and not already members are logged once at warn (decision 17).
- `teamsService.removeIdpMembers(req: FastifyRequest, teamId: string, userIds: readonly string[]): Promise<void>` — `DELETE … RETURNING user_id, role`; audit `team.member.remove` and refresh for each.
- `scim.ts`:
  - `export function groupChangeFromPatch(ops: ScimPatchOp[]): { displayName?: string; externalId?: string; add: string[]; remove: string[]; replaceMembers?: string[] }` — `add` path `members`; `remove` path `members` with a value list (Entra) or `members[value eq "<id>"]` (Okta); `replace` path `members` → `replaceMembers`; no-path `replace` with `{ displayName }` (Okta; `id` in the value ignored); path `displayName` / `externalId`.
  - `createScimGroup(req, body)`: key = `externalId ?? displayName`. A team with `idp_group = key` → return it (201, linked). Else a team named `displayName` with `idp_group` null → set `idp_group = key` (via `teamsService.update`). Else a team named `displayName` with another `idp_group` → 409 `uniqueness`. Else `teamsService.create(req, { name: displayName, idp_group: key })`. Then members (if given) by `addIdpMembers`.
  - Rename: `teamsService.update(req, id, { name, idp_group })`, where `idp_group` moves to the new name only when it equalled the old name (decision 16).
  - `DELETE`: `teamsService.update(req, id, { name: team.name, idp_group: null })`; members stay.
  - `toScimGroup(team, members | null)`: `schemas: ['urn:ietf:params:scim:schemas:core:2.0:Group']`, `id`, `displayName: name`, `externalId` when `idp_group !== name`, `members: [{ value: user_id, display: email }]` unless excluded, `meta`.

- [ ] **Step 1: Write the failing tests:**

```ts
it('a) Okta push: create (no externalId) maps by name; members add and remove; roles never change', async () => {
    const g = (await scim('POST', '/api/scim/v2/Groups', OKTA.createGroup('Engineering'))).json();
    expect(await team(g.id)).toMatchObject({ name: 'Engineering', idp_group: 'Engineering' });
    await scim('PATCH', `/api/scim/v2/Groups/${g.id}`, OKTA.addMembers([ada.id, bob.id]));
    await setTeamRole(g.id, ada.id, 'admin');
    await scim('PATCH', `/api/scim/v2/Groups/${g.id}`, OKTA.addMembers([ada.id]));
    expect(await membersOf(g.id)).toEqual({ [ada.id]: 'admin', [bob.id]: 'member' });
    await scim('PATCH', `/api/scim/v2/Groups/${g.id}`, OKTA.removeMember(bob.id));
    expect(await membersOf(g.id)).toEqual({ [ada.id]: 'admin' });
    expect(await auditRows('team.member.add')).toEqual(expect.arrayContaining([expect.objectContaining({ user_id: null, detail: expect.objectContaining({ via: 'scim' }) })]));
});
it('b) Entra push: externalId (the Object ID) becomes idp_group, so its SAML group claims hit the same team', ...);
it('c) create links an existing mapped team, maps an unmapped one by name, and 409s on a name mapped elsewhere', ...);
it('d) rename: Okta moves a name-keyed idp_group with the name; Entra’s Object ID stays', ...);
it('e) DELETE unmaps (idp_group null) and keeps the team, its projects and its people', ...);
it('f) filter displayName eq with excludedAttributes=members (Entra) answers without members; an unmapped team is invisible', ...);
it('g) PUT with a members list replaces membership exactly; unknown and break-glass ids are skipped, not 400', ...);
it('h) a SAML sign-in with groups [] after SCIM added the person to a mapped team removes them (one source of truth: the IdP)', ...);
```

- [ ] **Step 2:** Run `pnpm -F @atlas/api exec vitest run src/routes/scim.test.ts src/services/scim.test.ts src/routes/teams.test.ts`. Expected: new tests FAIL.
- [ ] **Step 3:** Implement the two team functions, the group logic and routes.
- [ ] **Step 4:** Run Step 2's command and `src/routes/oidc.test.ts src/routes/saml.test.ts src/routes/auth-matrix.test.ts`. Expected: PASS.
- [ ] **Step 5:** Docs. Commit: `feat(api): SCIM Groups map onto teams by IdP group`.

---

### Task 10: Proof end to end, ADRs, guides and the checklists

**Files:**
- Create: `e2e/flows/scim-deprovision.spec.ts`, `e2e/helpers/scim-client.ts`, `docs/adr/0043-saml-sso.md`, `docs/adr/0044-scim-provisioning.md`
- Modify: `docs/adr/README.md`, `docs/guide/install.md` (§4 gains "SAML 2.0" and "SCIM provisioning" subsections), `docs/guide/pilot-checklist.md` (P1), `AGENTS.md` ("Org, users and runners": sign-in line), `.agents/functional-checklist.md` (G16; Routes; X9 names SCIM), `.agents/release-readiness.md` (sections 5, 6 and "The last 5%")

**Interfaces:**
- `e2e/helpers/scim-client.ts`: `export function scimClient(request: APIRequestContext, token: string, dialect: 'okta' | 'entra')` returning `findUser(userName)`, `createUser(email, given, family)`, `deactivate(id)`, `pushGroup(name, memberIds, externalId?)` — each sends the `_scim-requests.ts` shape for that dialect to `${API}/api/scim/v2` with `content-type: application/scim+json`, and asserts the status the real client expects (200/201/204).

- [ ] **Step 1: e2e `e2e/flows/scim-deprovision.spec.ts`** (serial):
  1. As the e2e admin, **Admin → SSO** → **New token** → Label `Entra` → Create; read the secret from the dialog; **Done**. Configure SAML against the fake IdP as in Task 6 (API call is fine here).
  2. `scimClient(…, 'entra')`: `findUser('linus@e2e.atlas')` → 0; `createUser` → 201; `pushGroup('Platform Eng', [id], '0f5c…-objectid')` → team visible on **Admin → Teams** with `Synced from IdP group 0f5c…-objectid`.
  3. Fake IdP signs Linus in (groups `['0f5c…-objectid']`) in a separate context; he lands on `/`. Insert a runner row for him (`sql`).
  4. `deactivate(id)` with Entra's `"False"`; in Linus's context `page.reload()` lands on `/login`; the runner row has `revoked_at`; **Admin → Users** shows him **Deactivated**; **Admin → Audit log** has `user.update` with `via: scim`.
  5. Same steps 2 and 4 with `scimClient(…, 'okta')` for `margaret@e2e.atlas` (no sign-in), proving Okta's no-path replace.
  6. afterAll: revoke the token, reset SSO columns, delete the team and both users.
  Run `pnpm exec playwright test e2e/flows/scim-deprovision.spec.ts --project=chromium`. Expected: PASS. Then once more with `e2e/flows/saml-login.spec.ts` in the same run (serial) to prove they do not disturb each other.
- [ ] **Step 2: ADR 0043 — SAML 2.0.** Context: spec Wave 7 items 1–5; OIDC on the same IdP was the workaround. Decision: the library and version with the defaults table and the gaps Atlas closes (from "Library"); decisions 1–11; the flow (`/start` → IdP → ACS → 303 `/`); `saml_requests` instead of a flow cookie because a `SameSite=Lax` cookie (`oidc.ts:103`) is not sent on the IdP's cross-site POST; no `email_verified` in SAML and why the configured IdP vouches; the not-doing list. Consequences: one protocol at a time; a transient-NameID IdP must be reconfigured; `ponytail:` per-IP `/start` throttle (decision 21); the next major node-saml rejects Destination/Recipient itself — Atlas's checks stay until then.
- [ ] **Step 3: ADR 0044 — SCIM 2.0.** Decisions 12–20; the endpoint list; the PATCH ops accepted, verbatim from `_scim-requests.ts` (Okta and Entra); what "deprovision" does and how fast (same request: sessions rows deleted, runners revoked over the bus, run/terminal tokens refused by `loadSubject` on their next call, SSE streams closed by the scope refresh); JIT and SCIM together (decision 19); seats; break-glass invisible; no new rate limit (decision 21). Add both rows to `docs/adr/README.md`.
- [ ] **Step 4: `install.md` §4.** "SAML 2.0": what to give the IdP (Entity ID, ACS URL, or the Atlas metadata URL); Okta (new SAML 2.0 app; Single sign-on URL = ACS, Audience URI = Entity ID; Name ID format Persistent or EmailAddress — not Transient; attribute statements `email`, `displayName`, group attribute statement `groups` with a filter; copy the IdP metadata from Sign On → "Metadata URL" into a file and paste it); Entra ID (Enterprise application → Single sign-on → SAML; Identifier = Entity ID, Reply URL = ACS; download **Federation Metadata XML** and paste; groups claim → "Groups assigned to the application"; values are Object IDs; Unique User Identifier = `user.objectid` recommended); certificate rotation (add the new certificate in the IdP, paste the new metadata — both certificates are kept until the next paste); IdP-initiated switch. "SCIM provisioning": base URL; create a token; Okta (Provisioning → Integration, SCIM 2.0, "HTTP Header" auth, enable Create/Update/Deactivate Users and Push Groups; unique identifier `userName`); Entra (Provisioning → Automatic; Tenant URL = base URL; Secret Token; mappings left at defaults work); rotation; what deactivation does; seats.
- [ ] **Step 5: Checklists.**
  - `.agents/functional-checklist.md` golden path, new row: `| G16 | SAML login with team mapping; a SCIM deactivate ends the person's sessions and runners at once | admin | the SSO button signs a person in through the IdP and they join the team mapped to their group; an Entra- or Okta-shaped SCIM deactivate signs them out at once, revokes their runners, refuses their run tokens, and frees their seat | e2e/flows/saml-login.spec.ts, e2e/flows/scim-deprovision.spec.ts, routes/saml.test.ts (attack fixtures), routes/scim.test.ts. Real Okta / Entra untested — see Not testable in-house |`. Routes section: the three SAML and SCIM routes. X9: add "SCIM tokens, and SCIM user and team changes (`via: 'scim'`)".
  - `.agents/release-readiness.md`: section 5 heading `G1–G16`; section 6 rows:
    - `| SAML 2.0 SSO (ADR 0043) | routes/saml.test.ts (XSW1–8, comment injection, unsigned assertion, two assertions, foreign key and stripped KeyInfo, expiry and skew, audience, issuer, Destination and Recipient, replay across two app instances, SHA-1, InResponseTo, IdP-initiated with a foreign RelayState, rotation), services/saml-cache.test.ts, services/saml-metadata.test.ts, AdminSso.test.tsx, e2e/flows/saml-login.spec.ts | with a real Okta and a real Entra ID tenant: configure from their metadata, sign in from Atlas and from the app tile (switch on), confirm the team mapping, rotate the certificate |`
    - `| SCIM 2.0 (ADR 0044) | routes/scim.test.ts (Okta and Entra request shapes), services/scim.test.ts, e2e/flows/scim-deprovision.spec.ts | Okta "Test API credentials" and Entra "Test connection" pass; assign, update, unassign a person and push a group from each; unassigning signs them out within one request |`
  - "The last 5%": `- A real SAML IdP and SCIM client (Okta, Entra ID) — mocked by _mock-saml.ts and _scim-requests.ts.`
  - `pilot-checklist.md` P1: two rows — SAML (configure from metadata; sign in; app tile with the switch on; group → team; a person outside the allowed domains refused) and SCIM (Test connection; assign → user appears; unassign → signed out and runners revoked at once; push a group → team). "If it fails, send us": IdP product, the `[saml]` and SCIM lines from the server log (they carry no assertion or token), the IdP's provisioning log entry.
  - `AGENTS.md`: "Users sign in: a break-glass email + password account, or single sign-on (OIDC or SAML 2.0, one at a time). An IdP's SCIM 2.0 client may create, update and deactivate people (ADR 0044)."
- [ ] **Step 6:** Commit: `docs: SAML and SCIM ADRs, install guide, golden path G16`.

---

## Wave gate

After Task 10, on the branch: `pnpm -r typecheck && pnpm -w run typecheck:e2e && pnpm -r lint && pnpm lint:knip`, then every gate in `.agents/release-readiness.md` once (static, unit with coverage floors on a `TEST_DATABASE_URL=…/atlas_wave7_test` DB, build and bundle budget — the Admin SSO chunk must stay within its route budget, `pnpm e2e` serially, runner e2e, `scripts/docker-drill.sh`), with the "Last run" table updated in the wave's PR.
