# Admin → SSO

**Route:** `/admin/sso` • **Component:** `packages/web/src/pages/AdminSso.tsx` • **Slug:** `44-admin-sso`

## Purpose
Org admins pick OpenID Connect or SAML 2.0 (MUI `ToggleButtonGroup`, `aria-label="Protocol"`, initial value `sso_protocol`) and set the identity provider people sign in with. One protocol is active at a time. Saving calls `PUT /api/admin/sso`, which sets `sso_protocol`, audits `sso.update` (never the secret or the metadata XML) and resets the OIDC discovery cache.

## SAML form (`pages/admin-sso/SamlForm.tsx`)
- Read-only **Entity ID (Audience)** (`saml_sp_entity_id`) and **ACS URL** (`saml_acs_url`) with copy buttons; link **Download Atlas metadata** to `/api/auth/saml/metadata`.
- **Identity provider metadata** (8 rows) and **Upload XML file** (read as text into the field). Blank on save keeps the stored IdP; the first save needs it (409 otherwise). One `saml-cert` line per stored certificate: first 11 chars of the SHA-256 and the expiry.
- **Allowed domains**, **Admin group**, optional **Email / Name / Groups attribute** (blank sends `null` = defaults), **Allow IdP-initiated sign-in** switch.
- The API refuses (409) disabling local login unless the protocol being saved is usable.

## States
- **Member** — Not found page
- **Loading** — spinner until `GET /settings` and the signed-in user arrive
- **Loaded** — the form, prefilled from `IOrgSettings` (`oidc_*`)

## UI elements
- **Issuer URL** (required) · **Client ID** (required)
- **Client secret** (password field, write-only): always starts empty; helper says "A secret is saved. Leave blank to keep it." when `oidc_client_secret_set`, else "No secret saved yet". Blank = `client_secret` left out of the body (the API keeps the stored one)
- **Allowed domains** (required): comma-separated; sent as `allowed_domains: string[]` (trimmed, empties dropped; the API lower-cases)
- **Admin group** (required): members of this group sign in as org admins
- **Groups claim** (required, `oidc_groups_claim`, default `groups`): helper "The claim that lists a person's groups. Okta and Keycloak: groups. Entra ID: groups (it sends group Object IDs)." Sent as `groups_claim` (trimmed)
- **Extra scope** (optional, `oidc_groups_scope`): helper "Requested with openid email profile. Okta needs groups. Leave blank for Entra ID and Google." Sent as `groups_scope` (trimmed; blank = no extra scope). A fresh install defaults to `groups`; an install that had SSO before migration 015 starts blank
- **Save** (contained): disabled until issuer, client id, admin group, groups claim and at least one domain are set, or while saving. An API refusal (400 validation, 409) shows as an error alert; success shows "Single sign-on saved." and clears the secret field

## Why these affordances exist
- **Write-only secret** — `IOrgSettings` carries only `oidc_client_secret_set`; the secret never comes back to the browser.

## Hooks used
- `useCurrentUser()`, `useSettings()`, `useUpdateSso()` (`hooks/useSettings.ts`; writes the returned `IOrgSettings` into the `['settings']` cache)

## Permissions / guards
- Org admins only (`PUT /api/admin/sso` is `org_admin`; `GET /api/settings` is readable by everyone and carries no secret).

## Edge cases / quirks
- Groups are read from the ID token's claim; when it is absent and an admin group is set, from the IdP's userinfo endpoint (a failing userinfo call fails the login). No list anywhere = groups unknown: the role is left as it is and a warning is logged. See `GET /api/auth/oidc/callback` in `api-surface.md`.
- The local-login switch (`local_login_enabled`, also accepted by `PUT /api/admin/sso`) is not on this page.

## Connectivity
- **Pages**: [Admin → Users](40-admin-users.md), [Admin → Audit log](41-admin-audit.md), [Login](38-login.md).
- **Entities**: `org_settings` (`IOrgSettings`) — see `data-model.md`.

## Coming soon on this page
- None.
