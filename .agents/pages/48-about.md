# Help & About

**Route:** `/about` • **Component:** `packages/web/src/pages/About.tsx` • **Slug:** `48-about`

## Purpose
The one help page, for everyone: which build this server runs (bug reports, support), where the docs and source are, and the bug tracker. Its link (icon `help`) sits with Preferences at the foot of the open sidebar, beside the collapse button; when the sidebar is collapsed, and in the phone menu, it is the last row of the list. Preferences no longer has a Help tab (`/settings?tab=help` redirects here).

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
- **Credits** card: **Made by** (SSPART and the contact email) and **Thanks**. Under the cards, `Signature`: "from", the linked SSPART logo, "Made with ♥ in 🇮🇳".

## Hooks used
- `useAbout` (`staleTime: Infinity` — the build changes only on a deploy), `useCurrentUser`

## API endpoints touched
- `GET /api/about`

## Edge cases / quirks
- The Licence row and the Credits logo are Atlas's Appropriate Legal Notices (AGPL section 0), and `NOTICE` term 1(b) names this page. Keep all of it: copyright, no warranty, the right to share, the licence link, and the attribution.
- `components/Attribution.tsx` (`Signature`) is the only SSPART credit in the app: at the end of this page, and with `LegalNotice` in `AuthCard` (/login, /setup, the forced password change). The sidebar and top bar have none. The logo is SSPART's official artwork, unchanged: `/sspart.svg` on light, `/sspart-dark.svg` on dark. `e2e/a11y/every-route.spec.ts` checks both places.

## Permissions / guards
- Any signed-in user (`AuthGate`; API rule `user`).
