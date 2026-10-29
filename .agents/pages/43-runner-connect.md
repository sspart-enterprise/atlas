# Connect runner

**Route:** `/runners/connect?code=XXXX-XXXX` • **Component:** `packages/web/src/pages/RunnerConnect.tsx` • **Slug:** `43-runner-connect`

## Purpose
The approval half of the device-code registration (spec §7.2): `atlas-runner configure` prints a link with a code; the signed-in user confirms that runner belongs to them. No secret is ever copied by hand.

## States
- **No / short code** — just the Code field
- **Unknown or expired code** — error alert "This code is unknown or expired. Run atlas-runner configure again."
- **Pending runner** — "Connect runner “<name>” on <hostname> to <your name>?", a warning to approve only a code you just saw, code + OS (mono), **Connect** / **Deny**
- **Denied** — info alert

## UI elements
- **Code** TextField (mono, upper-cased; prefilled from `?code=`) → `GET /api/runners/connect-requests/:code` once 8+ characters
- **Connect** → `POST /api/runners/approve {user_code, approve: true}` → navigates to `/runners`
- **Deny** → `POST /api/runners/approve {user_code, approve: false}`; the runner's poll gets `denied`

## Hooks used
- `useCurrentUser()`, `useRunnerConnectRequest(code)`, `useApproveRunner()` (`hooks/useRunners.ts`)

## Permissions / guards
- Signed-in people only (`user` rule). The runner is created under whoever approves.

## Connectivity
- **Pages**: [My runners](42-runners.md).

## Coming soon on this page
- None.
