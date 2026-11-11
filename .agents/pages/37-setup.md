# Setup

**Route:** `/setup` • **Component:** `packages/web/src/pages/Setup.tsx` • **Slug:** `37-setup`

## Purpose
First-run wizard for a fresh install. Proves the operator holds the setup token the server printed, creates the first org admin (a break-glass password account), optionally installs the licence, optionally connects OIDC single sign-on, and names the org. On success the server sets the session cookie and the page goes to `/`.

## States
- **Steps 1–5** — MUI `Stepper` (alternative labels): Setup token · Admin account · License · Single sign-on · Organisation
- **Submitting** — Finish setup disabled while `POST /setup` is in flight
- **Keyboard** — the steps are one form: Enter does what the step's primary button (Next / Finish setup) does, and nothing while that button is disabled. The license key field is multiline, so Enter there adds a line. Email is focused when the Admin account step opens.
- **Error** — red `Alert` under the form on the last step

## UI elements
**1 · Setup token**
- **Setup token** TextField — prefilled from the URL fragment `#token=` (the trial link the server logs when `ATLAS_TRIAL=true`); the fragment is then removed from the address bar with `history.replaceState`. A `?token=` query is ignored. Helper "Printed in the server log the first time Atlas starts." The token is derived from `ATLAS_MASTER_KEY` and the install id, so it is the same on every replica and across restarts until setup completes.
- **Next** — disabled until a token is typed

**2 · Admin account**
- **Email**, **Your name**, **Password** (helper: at least 12 characters, the break-glass account if SSO is down)
- **Back** · **Next** — Next disabled until email and name are filled and the password has ≥ 12 characters (an 11-character password cannot advance)

**3 · License** (optional)
- Copy: "Upload the license file from Sspart, or paste its key. Without a license only your admin account can sign in; you can add one later in Admin → License."
- `LicenseKeyField`: **License key** multiline TextField (mono) + **Upload license file** button (hidden `<input type="file">`, `.lic/.txt/.key`; the file's text, trimmed, fills the key)
- **Back** · **Skip** (clears the key; no `license` in the payload) · **Next** (disabled until a key is present; sends `license`)

**4 · Single sign-on** (optional)
- **Issuer URL**, **Client ID**, **Client secret**, **Allowed domains** (comma-separated → `allowed_domains: string[]`), **Admin group** (IdP group whose members become org admins)
- **Back** · **Skip** (no `oidc` in the payload) · **Next** (disabled until all five are filled; sends `oidc`)

**5 · Organisation**
- **Organisation name** TextField
- **Timezone** `Autocomplete` over `Intl.supportedValuesOf('timeZone')`, defaulting to the browser's zone — becomes `scheduling_timezone`
- **Back** · **Finish setup** (submit)

## Why these affordances exist
- **Setup token** — The setup route is public; only someone who can read the server log can claim the install.
- **Password ≥ 12** — Mirrors `SetupSchema`; the admin account is the way back in when OIDC is broken.
- **License optional** — An unlicensed install works but has one seat (P1 ruling), so the admin can finish setup before the licence file arrives and upload it later in Admin → License.
- **No pre-check of the key** — The key is verified by `POST /setup` itself (one public route, no oracle); a bad key fails the whole setup with 400 and nothing is created.
- **Skip on SSO** — Small installs run on the break-glass account alone; SSO can be added later.

## Modals / drawers
None.

## Hooks used
- `useCompleteSetup()` (`hooks/useAuth.ts`) — `POST /setup`; on success seeds `['setup','status']` = `{needs_setup:false}` and `['auth','me']` with the returned user

## API endpoints touched
- `POST /api/setup` — `{ setup_token, admin: { email, display_name, password }, org_name, scheduling_timezone, oidc?, license? }` (`SetupSchema`) → `201 IUser` + session cookie

## Permissions / guards
- Public, outside the app shell and `AuthGate`. `AuthGate` and `/login` send every visitor here while `GET /setup/status` reports `needs_setup`.

## Edge cases / quirks
- `401` → "That setup token is not valid"
- `409` → "Setup is already complete — sign in instead." with a **Sign in** action linking to `/login`
- `400` for a bad licence → the API message ("License is not valid: …"); Back returns to step 3 to fix it
- Any other error shows the API message.
- A 401 here never triggers the global redirect-to-login (`api/api.ts` skips `/setup*`).
- **Trial mode** (`ATLAS_TRIAL=true`): after the admin is created, the server seeds demo data (`seedTrial`, `services/trial-seed.ts`): project "Trial project" (`TRY`) on a local sample repo, the Quick change workflow (Tests runs `node --test`, no push or PR) and three Ready Tasks owned by the new admin. `TRY-1` is queued at once, so a simulated run is already going when the page lands on `/`; the other two are for the prospect to queue. A seed failure is logged and setup still succeeds, with an empty install.

## Connectivity
- **Pages**: [Login](38-login.md) — where a completed install sends visitors; [Dashboard](01-dashboard.md) — post-setup target; [Settings](19-settings.md) — org name/timezone/workspace path later.
- **Routes**: `POST /api/setup`.
- **Pages**: [Admin → License](39-admin-license.md) — upload or replace the licence later.
- **Entities**: `users`, `org_settings` (`license`), `sessions`, `audit_log` (`setup.complete`, `license.update`) — see `data-model.md`.

## Coming soon on this page
None.
