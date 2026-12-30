# Help & About

**Route:** `/about` • **Component:** `packages/web/src/pages/About.tsx` • **Slug:** `48-about`

## Purpose
The one help page, for everyone: which build this server runs (bug reports, support), where the docs and source are, and the bug tracker. Sidenav → **Help & About** (icon `help`) is always the last row, below Admin for org admins; also last in the mobile More sheet, and the sidenav "by SSPART" footer links to sspart-enterprise.com. Preferences no longer has a Help tab (`/settings?tab=help` redirects here).

## States
- **Loading** — a skeleton in the Build card
- **Error** — `ApiErrorAlert` "Couldn't load the server build"
- **Loaded** — the facts below

## UI elements
- `PageHeader` (icon `help`, "Help & About", subtitle: what Atlas is); standard full-width wrapper.
- **Build** card (`SettingsSection`, `FactRow` grid), values in mono:
  - **Version** — `version` · **Release notes** → `https://github.com/sspart-enterprise/atlas/releases/tag/v{version}` (new tab)
  - **Commit** — `commit`; hidden when the image was built without `ATLAS_BUILD_SHA`
  - **Built** — `build_date` in local time; hidden when absent
  - **Database schema** — newest applied migration, e.g. `010_personal_jira`
  - **Runner** — `protocol {runner_version}` (`RUNNER_PROTOCOL_VERSION`; runners on another protocol are refused)
- **Help** card: **Documentation** and **Source code** links; **Licence** — `LegalNotice`: copyright, free to use, share and change (also commercially), the GNU AGPL v3 link, **additional terms** → `NOTICE`, no warranty; then **Open on GitHub**, **Open docs** and (signed in) **Show the Get started checklist**, which clears this browser's `atlas.getStarted.dismissed.<userId>` key and goes to the Dashboard.
- **Report a bug** card: **Open GitHub Issues** (new tab).
- **Credits** card: **Made by** (the "by SSPART" logo link and contact email) and **Thanks**.

## Hooks used
- `useAbout` (`staleTime: Infinity` — the build changes only on a deploy), `useCurrentUser`

## API endpoints touched
- `GET /api/about`

## Edge cases / quirks
- The Licence row and the Credits logo are Atlas's Appropriate Legal Notices (AGPL section 0), and `NOTICE` term 1(b) names this page. Keep all of it: copyright, no warranty, the right to share, the licence link, and the attribution.
- `NOTICE` term 1(c): "by SSPART" is visible on every page at every width without opening a menu. The sidebar shows it; the top bar takes over on phones and when the sidebar is collapsed (`AppShell.tsx`); `components/Attribution.tsx` draws it as "Built by SSPART" with SSPART's official artwork, unchanged: the shark icon (`/sspart-icon*.svg`) in the sidebar and top bar, the full logo (`/sspart*.svg`, 120px wide at least) on this page and in `AuthCard`; the `-dark` files are for dark mode. `AuthCard` shows it with `LegalNotice` on /login, /setup and the forced password change. `e2e/a11y/every-route.spec.ts` checks every route.

## Permissions / guards
- Any signed-in user (`AuthGate`; API rule `user`).
