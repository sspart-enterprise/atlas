# Setup

**Route:** `/setup` • **Component:** `packages/web/src/pages/Setup.tsx` • **Slug:** `37-setup`

## Purpose
First-run wizard for a fresh install. Proves the operator holds the setup token the server printed, creates the first org admin (a break-glass password account), optionally connects OIDC single sign-on, and names the org. On success the server sets the session cookie and the page goes to `/`.

## States
- **Steps 1–5** — MUI `Stepper` (alternative labels): Setup token · Admin account · License · Single sign-on · Organisation
- **Submitting** — Finish setup disabled while `POST /setup` is in flight
- **Error** — red `Alert` under the form on the last step

## UI elements
**1 · Setup token**
- **Setup token** TextField — helper "Printed in the server log the first time Atlas starts."
- **Next** — disabled until a token is typed

**2 · Admin account**
- **Email**, **Your name**, **Password** (helper: at least 12 characters, the break-glass account if SSO is down)
- **Back** · **Next** — Next disabled until email and name are filled and the password has ≥ 12 characters (an 11-character password cannot advance)

**3 · License** (stub)
- Copy: "Licensing is coming in the next release. Continue to finish setup."
- **Continue** only — no Back, no Skip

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
- **License stub** — Holds the step's place so P1 can drop licensing in without reshaping the wizard.
- **Skip on SSO** — Small installs run on the break-glass account alone; SSO can be added later.

## Modals / drawers
None.

## Hooks used
- `useCompleteSetup()` (`hooks/useAuth.ts`) — `POST /setup`; on success seeds `['setup','status']` = `{needs_setup:false}` and `['auth','me']` with the returned user

## API endpoints touched
- `POST /api/setup` — `{ setup_token, admin: { email, display_name, password }, org_name, scheduling_timezone, oidc? }` (`SetupSchema`) → `201 IUser` + session cookie

## Permissions / guards
- Public, outside the app shell and `AuthGate`. `AuthGate` and `/login` send every visitor here while `GET /setup/status` reports `needs_setup`.

## Edge cases / quirks
- `401` → "That setup token is not valid"
- `409` → "Setup is already complete — sign in instead." with a **Sign in** action linking to `/login`
- Any other error shows the API message.
- A 401 here never triggers the global redirect-to-login (`api/api.ts` skips `/setup*`).

## Connectivity
- **Pages**: [Login](38-login.md) — where a completed install sends visitors; [Dashboard](01-dashboard.md) — post-setup target; [Settings](19-settings.md) — org name/timezone/workspace path later.
- **Routes**: `POST /api/setup`.
- **Entities**: `users`, `org_settings`, `sessions`, `audit_log` (`setup.complete`) — see `data-model.md`.

## Coming soon on this page
- License step — stub copy only, arrives in P1. Tracked in [`coming-soon.md`](../coming-soon.md).
