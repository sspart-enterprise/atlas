# Admin → SSO

**Route:** `/admin/sso` • **Component:** `packages/web/src/pages/AdminSso.tsx` • **Slug:** `44-admin-sso`

## Purpose
Org admins set the OpenID Connect provider people sign in with (spec §3.2, §9). Saving calls `PUT /api/admin/sso`, which audits `sso.update` (never the secret) and resets the OIDC discovery cache.

## States
- **Member** — Not found page
- **Loading** — spinner until `GET /settings` and the signed-in user arrive
- **Loaded** — the form, prefilled from `IOrgSettings` (`oidc_*`)

## UI elements
- **Issuer URL** (required) · **Client ID** (required)
- **Client secret** (password field, write-only): always starts empty; helper says "A secret is saved. Leave blank to keep it." when `oidc_client_secret_set`, else "No secret saved yet". Blank = `client_secret` left out of the body (the API keeps the stored one)
- **Allowed domains** (required): comma-separated; sent as `allowed_domains: string[]` (trimmed, empties dropped; the API lower-cases)
- **Admin group** (required): members of this group sign in as org admins
- **Save** (contained): disabled until issuer, client id, admin group and at least one domain are set, or while saving. An API refusal (400 validation, 409) shows as an error alert; success shows "Single sign-on saved." and clears the secret field

## Why these affordances exist
- **Write-only secret** — `IOrgSettings` carries only `oidc_client_secret_set`; the secret never comes back to the browser.

## Hooks used
- `useCurrentUser()`, `useSettings()`, `useUpdateSso()` (`hooks/useSettings.ts`; writes the returned `IOrgSettings` into the `['settings']` cache)

## Permissions / guards
- Org admins only (`PUT /api/admin/sso` is `org_admin`; `GET /api/settings` is readable by everyone and carries no secret).

## Edge cases / quirks
- The local-login switch (`local_login_enabled`, also accepted by `PUT /api/admin/sso`) is not on this page.

## Connectivity
- **Pages**: [Admin → Users](40-admin-users.md), [Admin → Audit log](41-admin-audit.md), [Login](38-login.md).
- **Entities**: `org_settings` (`IOrgSettings`) — see `data-model.md`.

## Coming soon on this page
- None.
