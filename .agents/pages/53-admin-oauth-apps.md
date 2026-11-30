# Admin → OAuth apps

**Route:** `/admin/oauth-apps` • **Component:** `packages/web/src/pages/AdminOAuthApps.tsx` • **Slug:** `53-admin-oauth-apps`

## Purpose
Org admins register the Atlassian (3LO), GitHub, Azure DevOps (Entra ID), Linear and Asana OAuth apps behind everyone's **Connect** buttons in Preferences → Connections (ADR 0057).

Subtitle: "Register these once, and everyone connects their own Atlassian and GitHub account in Preferences → Connections, without pasting tokens."

## States
- **Member**: the Not found page.
- **Loading**: a spinner until `GET /admin/oauth-apps` and the signed-in user have arrived.
- **Loaded**: one section per provider.

## UI elements
Per provider (**Atlassian (Jira)**, **GitHub**, **Azure DevOps (Microsoft Entra ID)**, **Linear**, **Asana**), a `SettingsSection` whose subtitle says where to create the app (Atlassian: developer.atlassian.com, scopes `read:jira-work`, `write:jira-work`, `read:jira-user`; GitHub: Settings → Developer settings → OAuth Apps; Azure: an Entra app registration, Web platform, Azure DevOps `user_impersonation`; Linear: Settings → API → OAuth applications; Asana: developer console, scopes `users:read`, `workspaces:read`, `projects:read`, `tasks:read`):
- **Callback URL**: read-only, selects itself on focus, from `IOAuthApps.<provider>_callback_url` (`<ATLAS_PUBLIC_URL>/api/me/connections/<provider>/callback`).
- **Client ID**: empty saves `null`, which forgets the app and its secret.
- **Client secret**: a password field, write-only; placeholder "Stored. Type to replace." once one is set. Empty keeps the stored one.
- **Tenant (optional)** (Azure DevOps only): an Entra tenant id or domain; empty saves `null`, which signs in any work or school account (`organizations`).
- **Save**: enabled when something changed and, for a new client id, a secret is entered or stored. Toast "<title> app saved"; an API refusal shows in an alert.

## Hooks used
- `useCurrentUser()`, `useOAuthApps()`, `useUpdateOAuthApps()` (`hooks/useConnections.ts`; a save also invalidates `['me', 'connections']`), `useToast()`.

## Endpoints
`GET` and `PUT /api/admin/oauth-apps` (`UpdateOAuthAppsSchema`). Org admins only (`PUT`: signed in, not a run token). A save audits `oauth_app.update` with the field names sent, never a secret. The GitHub app's client id and secret are also what Disconnect uses to revoke a person's GitHub grant.

## Permissions / guards
- Org admins only; members get Not found.

## Connectivity
- **Pages**: [Admin hub](47-admin-hub.md), [Settings → Connections](19-settings.md), [Service credentials](20-credentials.md) (the org's tokens; these apps are for people's own grants).
- **Entities**: `org_settings.oauth_*` (`IOAuthApps`), `user_connections`.
