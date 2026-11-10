# Connect runner

**Route:** `/runners/connect?code=XXXX-XXXX` • **Component:** `packages/web/src/pages/RunnerConnect.tsx` • **Slug:** `43-runner-connect`

## Purpose
The approval half of the device-code registration: `atlas-runner configure` prints a link with a code; the signed-in user confirms that runner belongs to them. No secret is ever copied by hand.

## States
- **No / short code** — just the Code field
- **Unknown or expired code** — error alert "This code is unknown or expired. Run atlas-runner configure again."
- **Pending runner** — "Connect runner “<name>” on <hostname> to <your name>?", a warning to approve only a code you just saw, code + OS (mono), **Connect** / **Deny**
- **Shared runner ticked** (org admins only; members never see the box) — the question becomes "Connect runner “<name>” on <hostname> as a shared runner?", the warning explains it runs Tasks from every project that allows shared runners with this machine's logins and that its PRs are authored by the account logged in there; a **Labels** field appears; a warning "This replaces existing shared runner <name>: its old process is disconnected." when a shared runner of that name already exists (from `GET /api/admin/runners`)
- **Denied** — info alert

## UI elements
- **Code** TextField (mono, upper-cased; prefilled from `?code=`) → `GET /api/runners/connect-requests/:code` once 8+ characters
- **Shared runner: no owner, runs Tasks for projects that allow shared runners** checkbox (org admins only)
- **Labels** (only when ticked; "Comma-separated, for example: linux, gpu"; validated as you type, Connect disables on a bad label)
- **Connect** → `POST /api/runners/approve {user_code, approve: true}` → navigates to `/runners`; ticked → `{user_code, approve: true, shared: true, labels}` → navigates to `/admin/runners`
- **Deny** → `POST /api/runners/approve {user_code, approve: false}`; the runner's poll gets `denied`

## Hooks used
- `useCurrentUser()`, `useRunnerConnectRequest(code)`, `useApproveRunner()`, `useRunners('all')` (only once Shared runner is ticked) (`hooks/useRunners.ts`)

## Permissions / guards
- Signed-in people only (`user` rule). A personal runner is created under whoever approves; a shared one (no owner) needs an org admin (the API answers 403 otherwise).

## Connectivity
- **Pages**: [My runners](42-runners.md).

## Coming soon on this page
- None.
