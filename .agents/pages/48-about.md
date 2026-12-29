# Help & About

**Route:** `/about` • **Component:** `packages/web/src/pages/About.tsx` • **Slug:** `48-about`

## Purpose
The one help page, for everyone: which build this server runs (bug reports, support), where the docs and source are, and the bug tracker. Sidenav → **Help & About** (icon `help`) is always the last row, below Admin for org admins; also last in the mobile More sheet, and the sidenav "Developed by" footer links here. Preferences no longer has a Help tab (`/settings?tab=help` redirects here).

## States
- **Loading** — a skeleton in the Build card
- **Error** — `ApiErrorAlert` "Couldn't load the server build"
- **Loaded** — the facts below

## UI elements
- `PageHeader` (icon `help`, "Help & About", subtitle: what Atlas is); standard full-width wrapper.
- **Build** card (`SettingsSection`, `FactRow` grid), values in mono:
  - **Version** — `version` · **Release notes** → `https://github.com/sspart-enterprise/atlas/releases/tag/v{version}` (new tab)
  - **Commit** — `commit`, `—` when the image was built without `ATLAS_BUILD_SHA`
  - **Built** — `build_date` in local time, `—` when absent
  - **Database schema** — newest applied migration, e.g. `010_personal_jira`
  - **Runner** — `protocol {runner_version}` (`RUNNER_PROTOCOL_VERSION`; runners on another protocol are refused)
  - **Node** — the server's Node version
- **Help** card: **Documentation** and **Source** links, then **Open on GitHub**, **Open docs** and (signed in) **Show the Get started checklist**, which clears this browser's `atlas.getStarted.dismissed.<userId>` key and goes to the Dashboard.
- **Report a bug** card: **Open GitHub Issues** (new tab).
- **Credits** card: author, built with, stack, timeline, scope.

## Hooks used
- `useAbout` (`staleTime: Infinity` — the build changes only on a deploy), `useCurrentUser`

## API endpoints touched
- `GET /api/about`

## Permissions / guards
- Any signed-in user (`AuthGate`; API rule `user`).
