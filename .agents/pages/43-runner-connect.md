# Connect runner

**Route:** `/runners/connect?code=XXXX-XXXX` • **Component:** `packages/web/src/pages/RunnerConnect.tsx` • **Slug:** `43-runner-connect`

## Purpose
The approval half of the device-code registration: `atlas-runner configure` prints a link with a code; the signed-in user confirms that runner belongs to them. No secret is ever copied by hand. Run on a terminal without flags, `configure` first asks for the server, name, workspace and port and checks git, `gh` and the AI CLIs (Claude Code's login through `claude auth status`, the probe's `LOGIN_CHECKS`); it then prints the link indented on its own line with "For your own machine, approve it as yourself, not as a shared runner." After approval it asks `GET /api/runner/connections` and prints "Jira is connected as <account>." or "✗ Jira is not connected. Connect it once in Atlas: <url>/settings?tab=connections" (the plain "Connect Jira once in Atlas: …" line when the call fails), then offers to start the runner.

## States
- **No / short code** — just the Code field
- **Unknown or expired code** — error alert "This code is unknown or expired. Run atlas-runner configure again."
- **Pending runner** — step 1 gets a check and step 2 "Check the machine and connect it" opens: "Connect runner “<name>” on <hostname> to <your name>?", a fact panel (Runner, Machine, System — `darwin|win32|linux` as macOS/Windows/Linux —, Code; mono), a shield-icon warning to approve only a code you just saw, **Deny** / **Connect runner**
- **Shared runner ticked** (org admins only; members never see the box) — the question becomes "Connect runner “<name>” on <hostname> as a shared runner?", the warning explains it runs Tasks from every project that allows shared runners with this machine's logins and that its PRs are authored by the account logged in there; a **Labels** field appears; a warning "This replaces existing shared runner <name>: its old process is disconnected." when a shared runner of that name already exists (from `GET /api/admin/runners`)
- **Denied** — info alert

## UI elements
- Centered 560 px card (`Paper`, 14 px radius) under the `PageHeader`; numbered steps.
- **Code** TextField (large centered mono, letter-spaced, upper-cased, max 9; prefilled from `?code=`, focused when empty; a spinner while looking up) → `GET /api/runners/connect-requests/:code` once 8+ characters
- Before a code resolves, a three-line "how it works" list under the card (configure prints a code → enter it here → `atlas-runner run`)
- **Shared runner: no owner, runs Tasks for projects that allow shared runners** checkbox (org admins only)
- **Labels** (only when ticked; "Comma-separated, for example: linux, gpu"; validated as you type, Connect runner disables on a bad label)
- **Connect runner** → `POST /api/runners/approve {user_code, approve: true}` → navigates to `/runners`; ticked → `{user_code, approve: true, shared: true, labels}` → navigates to `/admin/runners`
- **Deny** → `POST /api/runners/approve {user_code, approve: false}`; the runner's poll gets `denied`

## Hooks used
- `useCurrentUser()`, `useRunnerConnectRequest(code)`, `useApproveRunner()`, `useRunners('all')` (only once Shared runner is ticked) (`hooks/useRunners.ts`)

## Permissions / guards
- Signed-in people only (`user` rule). A personal runner is created under whoever approves; a shared one (no owner) needs an org admin (the API answers 403 otherwise).

## Connectivity
- **Pages**: [My runners](42-runners.md).

## Coming soon on this page
- None.
