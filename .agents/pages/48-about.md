# About

**Route:** `/about` • **Component:** `packages/web/src/pages/About.tsx` • **Slug:** `48-about`

## Purpose
Which build this server runs, for everyone (bug reports, support). Sidenav → **About** (icon `info`, after Preferences; also in the mobile More sheet). Preferences → Help & About links here as **Release info**.

## States
- **Loading** — a skeleton in the Build card
- **Error** — `ApiErrorAlert` "Couldn't load the server build"
- **Loaded** — the facts below

## UI elements
- `PageHeader` (icon `info`, "About Atlas", one-line subtitle); standard full-width wrapper.
- **Build** card (`SettingsSection`, `FactRow` grid from `HelpAboutTab`), values in mono:
  - **Version** — `version` · **Release notes** → `https://github.com/sspartorg/atlas/releases/tag/v{version}` (new tab)
  - **Commit** — `commit`, `—` when the image was built without `ATLAS_BUILD_SHA`
  - **Built** — `build_date` in local time, `—` when absent
  - **Database schema** — newest applied migration, e.g. `010_personal_jira`
  - **Runner** — `protocol {runner_version}` (`RUNNER_PROTOCOL_VERSION`; runners on another protocol are refused)
  - **Node** — the server's Node version
- **Links** card: **Docs** (docs on GitHub), **Source** (github.com/sspartorg/atlas), **Report an issue** (GitHub Issues) — all new tab.

## Hooks used
- `useAbout` (`staleTime: Infinity` — the build changes only on a deploy)

## API endpoints touched
- `GET /api/about`

## Permissions / guards
- Any signed-in user (`AuthGate`; API rule `user`).
