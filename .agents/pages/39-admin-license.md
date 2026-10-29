# Admin → License

**Route:** `/admin/license` • **Component:** `packages/web/src/pages/AdminLicense.tsx` • **Slug:** `39-admin-license`

## Purpose
Org admins see this install's licence (spec §4): state, seats used of total, expiry, check-in health, and upload or replace the licence. Offline installs export a usage report here to send to Sspart.

## States
- **Loading** — spinner until `GET /auth/me` and `GET /license` resolve
- **Member** — renders the Not found page (the sidenav Admin section is hidden from members)
- **Unlicensed** — info `Alert`: "No license installed. People who already have an account keep signing in; nobody new can join until a license is uploaded." Seats read `n of 1`
- **Invalid** — error `Alert` naming why the stored token was rejected (`detail.error`); treated like unlicensed (one seat)
- **Licensed** — detail rows only (state copy: Active · Expiring soon · Expired, in grace period · Expired: read-only)

## UI elements
- **Export usage report** — header action, `<a href="/api/admin/license/usage-report" download>`; the browser saves `atlas-usage-YYYY-MM-DD.json` (`ILicenseUsageReport`)
- **Detail rows** — Status · Seats used (`seats_used of seats`, mono) · Customer · Tier · Mode · Issued · Expires · Read-only from (expiry + 14 days) · License ID · Install ID · Last check-in (online licences only: date, "Failed: <reason>", or "Not yet"). Customer → License ID only when a licence is installed
- **Upload license** / **Replace license** heading — `LicenseKeyField` (paste the key or **Upload license file**) · **Install license** (disabled until a key is present and while pending)
- Success → green "License installed." and the rows refresh from the response; failure → red `Alert` with the API message ("License is not valid: …")

## Why these affordances exist
- **Upload works when read-only** — spec §4.2: admins can always install a renewal; the read-only guard only blocks starting new work.
- **Install ID shown** — Sspart may bind a licence to an install (`install_id` in the payload); the admin reads it off this page.
- **Usage report** — offline (air-gapped) installs never check in; this file carries the same fields the daily check-in would.

## Modals / drawers
None.

## Hooks used
- `useCurrentUser()` — admin check
- `useLicenseStatus()` (`hooks/useLicense.ts`) — `GET /license`
- `useUploadLicense()` — `PUT /admin/license`; writes the response into the `['org-license']` cache (banner updates at once)

## API endpoints touched
- `GET /api/license` → `ILicenseStatus` (with `detail` for admins)
- `PUT /api/admin/license` `{ license }` → `ILicenseStatus`
- `GET /api/admin/license/usage-report` → `ILicenseUsageReport` download

## Permissions / guards
- Org admins only (server: `requireOrgAdmin` on the admin routes; web: members get Not found and no menu entry).

## Edge cases / quirks
- Re-uploading the licence already stored is a no-op (no second audit row).
- A licence bound to another install is rejected with "license was issued for another install".

## Connectivity
- **Pages**: [Setup](37-setup.md) — the same licence field, optional at first run; [Login](38-login.md) — `?error=no_seat` when seats run out.
- **Shell**: `LicenseBanner` (every shell page) — expiring (admins), grace and read-only (everyone), with an **Upload license** link here for admins.
- **Entities**: `org_settings.license`, `license_status`, `install_id`; `audit_log` (`license.update`) — see `data-model.md`.

## Coming soon on this page
None. Seats are freed by deactivating people in [Admin → Users](40-admin-users.md).
