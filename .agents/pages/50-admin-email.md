# Admin → Email

**Route:** `/admin/email` • **Component:** `packages/web/src/pages/AdminEmail.tsx` • **Slug:** `50-admin-email`

## Purpose
Org admins set the one SMTP server Atlas uses for notification emails. Each user then picks Email under Preferences → Notifications; messages go to their sign-in address.

Subtitle: "The mail server Atlas uses to send notification emails. Each user chooses Email under Preferences → Notifications."

## States
- **Member** — Not found page
- **Loading** — spinner until `GET /admin/email` and the signed-in user arrive
- **Loaded** — the form, prefilled from `IEmailSettings`

## UI elements
- **SMTP host** (required) · **Port** (required, 1–65535)
- **Security** (select): `STARTTLS (usually port 587)`, `TLS (usually port 465)`, `None (unencrypted relay, usually port 25)`. Changing it sets Port to 587 / 465 / 25 only when Port still holds one of those three defaults; a custom port (2525) is left alone. **None** with a username shows "A username and password need STARTTLS or TLS" under Security and disables Save
- **Username** (optional; helper "Leave empty if the server needs no sign-in."; empty is sent as `null`)
- **Password** (write-only): always starts empty; placeholder "Stored. Type to replace." when `password_set`. Untouched = `password` key left out (the API keeps the stored one); typed = sent; Username emptied while a password is stored = `password: null` (cleared)
- **From address** (required; helper "Notifications are sent from this address.")
- **Save**: disabled until the form is dirty and valid, or while saving. Toast "Mail server saved"; a refusal shows the API's `error` once, in an alert under the form
- **Send test email**: shown only when `configured`; disabled while the form is dirty (helper "Save first to test these settings."). Success toast "Test email sent to <your address>"; failure toast "Test failed: <error>" (the 400 `{ ok: false, error }` surfaces through the mutation's `onError`)

## Hooks used
- `useCurrentUser()`, `useEmailSettings()`, `useUpdateEmailSettings()` (writes the returned settings into the `['admin','email']` cache), `useSendTestEmail()`, `useToast()`

## Endpoints
`GET /api/admin/email`, `PUT /api/admin/email` (audits `email.update`, never the password), `POST /api/admin/email/test` (sends to the caller's address using the saved settings). All `org_admin`.

## Permissions / guards
- Org admins only; members get Not found.

## Edge cases / quirks
- No "remove mail server" action: overwrite the settings instead. Certificates are always verified.

## Connectivity
- **Pages**: [Admin hub](47-admin-hub.md), [Admin → SSO](44-admin-sso.md).
- **Entities**: `org_settings` (`IEmailSettings`).

## Coming soon on this page
- None.
