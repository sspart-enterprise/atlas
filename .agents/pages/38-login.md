# Login

**Route:** `/login` • **Component:** `packages/web/src/pages/Login.tsx` • **Slug:** `38-login`

## Purpose
Sign-in page. Offers whichever methods the install allows: the break-glass email + password form and/or OIDC single sign-on. On success the server sets the `atlas_session` cookie and the page goes to `/`.

## States
- **Loading** — `GET /auth/config` pending: card renders with title "Sign in" and no methods yet
- **Ready** — heading "Sign in to {org_name}"
- **Error** — red `Alert` for an `?error=` code or a failed password sign-in

## UI elements
- **Sign in with SSO** — contained button, `href="/api/auth/saml/start"` when `saml_enabled`, else `"/api/auth/oidc/start"` (a plain link; the API redirects to the IdP). Shown when either is enabled.
- **or** divider — only when both methods are on
- **Email** · **Password** · **Sign in** — shown only when `local_login_enabled`; Sign in disabled until both are filled and while pending. Outlined when SSO is the primary method, contained otherwise.

## Error copy
| Source | Copy |
|---|---|
| `?error=domain_not_allowed` | Your email domain isn't allowed to sign in to this Atlas. Ask your Atlas admin to add it under Admin → SSO → Allowed domains. |
| `?error=deactivated` | Your account is deactivated. Contact your Atlas admin. |
| `?error=no_seat` | No seat available. Your Atlas admin can free one in Admin → Users or add seats in Admin → Licence. (a NEW SSO user when active users ≥ licence seats) |
| `?error=sso_failed` | Single sign-on failed. Try again. If it keeps failing, your Atlas admin can sign in with the break-glass account and check Admin → SSO; the server log line starting [oidc] or [saml] has the reason. (SAML) |
| `?error=oidc_failed` | Single sign-on failed. Try again. If it keeps failing, your Atlas admin can sign in with the break-glass account and check Admin → SSO; the server log line starting [oidc] or [saml] has the reason. |
| `POST /auth/login` 401 | Invalid email or password |

## Why these affordances exist
- **Method visibility from `/auth/config`** — Admins can turn the password form off once SSO works; the page never offers a method the server will refuse.
- **SSO as a link** — The OIDC dance is browser redirects end to end; no fetch.

## Modals / drawers
None.

## Hooks used
- `useSetupStatus()` — redirects to `/setup` on a fresh install
- `useAuthConfig()` — org name and which methods to show
- `useLogin()` — `POST /auth/login`; seeds `['auth','me']` on success

## API endpoints touched
- `GET /api/setup/status`, `GET /api/auth/config` (both public)
- `POST /api/auth/login` — `{ email, password }` → `IUser` + cookie
- `GET /api/auth/oidc/start` — navigated to, not fetched; OIDC failures come back as `/login?error=…`

## Permissions / guards
- Public, outside the app shell and `AuthGate`. `AuthGate` sends here when `GET /auth/me` returns 401; any other API 401 (expired session) also lands here via `api/api.ts`.

## Edge cases / quirks
- A 401 from `/auth/login` never triggers the global redirect (the client skips `/auth/*`).
- Signing out (Sidenav `UserMenu` → Sign out) calls `POST /auth/logout`, drops every cached query and navigates here.

## Connectivity
- **Pages**: [Setup](37-setup.md) — fresh installs are sent there; [Dashboard](01-dashboard.md) — post-sign-in target.
- **Routes**: `GET /api/auth/config`, `POST /api/auth/login`, `GET /api/auth/oidc/start`.
- **Entities**: `users`, `sessions`, `audit_log` (`auth.login`).

## Coming soon on this page
None.
