# Admin hub

**Route:** `/admin` (and every `/admin/*` page) • **Component:** `packages/web/src/pages/AdminLayout.tsx` • **Slug:** `47-admin-hub`

## Purpose
One sidenav entry, **Admin** (icon `policy`, org admins only), instead of a ten-row Admin group. The hub is a layout route: an **Admin** page header, a tab row of the admin sections, then an `<Outlet/>` that renders the existing Admin page for the URL, unchanged. `/admin` itself redirects to `/admin/org`.

## UI elements
- **Section list** (`Tabs`, `aria-label="Admin sections"`): one tab per section — icon + label, a real link (`<a href>`), selected by pathname:
  Org settings `/admin/org` · Users `/admin/users` · Teams `/admin/teams` · SSO `/admin/sso` · Email `/admin/email` · OAuth apps `/admin/oauth-apps` · Config repo `/admin/config-repo` · Runners `/admin/runners` · Budgets `/admin/budgets` · Service credentials `/admin/credentials` · Shared secrets `/admin/secrets` · Model registry `/admin/models` · Audit log `/admin/audit`
- **Focus**: `App.tsx` gives every `/admin/*` route one page-boundary key, so changing section keeps the tab row mounted and the keyboard focus on it.
- **Every width**: laid out like Preferences: the `PageHeader` ("Admin"), then a horizontal, scrollable tab row (`PAGE_TABS_SX`, shared with Preferences), then the section. The layout provides `SectionHeaderContext`, so each section's own `PageHeader` renders one size down as an `h2`. Section bodies sit in the same white `SettingsSection` card as Preferences (Org, SSO, Email forms; the Users and Budgets tables).
- The page area has its own `Suspense`, so the list stays on screen while a section's chunk loads.
- Sidenav **Admin** is lit on every `/admin/*` page; the phone's menu drawer has the same single **Admin** row for org admins.

## Permissions / guards
- The hub sits inside `AdminOnly` (`App.tsx`): a member gets Not found on `/admin` and every section, before anything mounts, and never sees the sidenav / More-sheet entry.
- Redirects that stay outside the hub: `/admin/jira` → `/settings?tab=jira` (everyone), `/settings/credentials` → `/admin/credentials`.

## API endpoints touched
- None of its own; each section page fetches its own data (see its doc).

## Section docs
[45-admin-org-settings](45-admin-org-settings.md) (Org settings, Shared secrets, Model registry) · [40-admin-users](40-admin-users.md) · [46-admin-teams](46-admin-teams.md) · [44-admin-sso](44-admin-sso.md) · [50-admin-email](50-admin-email.md) · [42-runners](42-runners.md) · [49-admin-budgets](49-admin-budgets.md) · [20-credentials](20-credentials.md) · [41-admin-audit](41-admin-audit.md)
