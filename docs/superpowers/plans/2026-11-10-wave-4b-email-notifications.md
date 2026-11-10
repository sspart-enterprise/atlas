# Wave 4b — Email Notifications Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A user can pick Email as their notification channel; messages go to their sign-in address through a mail server an org admin sets once.

**Architecture:** Org SMTP settings live on the `org_settings` row (password encrypted like the OIDC client secret) behind three admin routes and one Admin page. Email is one more entry in the existing transport registry: the user's channel snapshot gains the recipient address and the decrypted SMTP settings, so the transport stays pure (`isConfigured`, `send`, `test`) and gating, quiet hours and the Send Test button work unchanged.

**Tech Stack:** TypeScript strict, Fastify + Kysely + Postgres, `nodemailer` (new, API only), React + MUI + TanStack Query, Vitest, Playwright.

**Spec:** `docs/superpowers/specs/2026-11-10-enterprise-ready-campaign.md` (Wave 4 item 4).

## Shared changes (approving this plan approves these)

`packages/shared/src/types/index.ts`
- `ExternalNotificationProvider` gains `'email'` (after Wave 1: `'telegram' | 'teams' | 'slack' | 'email'`).
- `export type SmtpSecurity = 'starttls' | 'tls' | 'none'`.
- `export interface IEmailSettings { host: string | null; port: number; security: SmtpSecurity; username: string | null; password_set: boolean; from_address: string | null; configured: boolean }` (`configured` = host and from address are set).
- `AuditAction` gains `'email.update'`.

`packages/shared/src/schemas/index.ts`
- `'email'` added to `ExternalNotificationProviderSchema` and to `UpdatePreferencesSchema.notify_provider`. Make the second reuse the first so the list exists once.
- `UpdateEmailSettingsSchema`:

```ts
z.object({
    host: z.string().trim().min(1).max(255),
    port: z.number().int().min(1).max(65535),
    security: z.enum(['starttls', 'tls', 'none']),
    username: z.string().trim().min(1).max(255).nullable(),
    password: z.string().min(1).nullable().optional(),   // omitted keeps the stored one, null clears it
    from_address: z.email(),
}).strict().refine((v) => !(v.security === 'none' && v.username), {
    path: ['security'], message: 'A username and password need STARTTLS or TLS',
})
```

No runner-protocol change. Nothing in `@atlas/web`'s bundle changes: `nodemailer` is a dependency of `@atlas/api` only.

## Decisions made here (change any)

1. **`nodemailer`, not a hand-written client.** A correct SMTP client is not a few lines: EHLO again after STARTTLS and refuse to continue if the upgrade is stripped, AUTH PLAIN/LOGIN, multi-line replies, dot-stuffing, RFC 2047 encoding of a non-ASCII subject, line-length limits, and timeouts at each stage. Getting STARTTLS wrong sends the password in clear. `nodemailer` has no runtime dependencies of its own and is the de-facto Node client.
2. **Plain-text email only.** No HTML, no template, no logo. The message is the same sentence Telegram and Teams get.
3. **Recipient is `users.email`**, the sign-in address. No separate notification address.
4. **One mail server for the org**, set by an org admin. Users cannot bring their own SMTP.
5. **Certificates are always verified.** No "skip TLS verification" switch; a private CA is trusted the standard Node way (`NODE_EXTRA_CA_CERTS`), documented in the install guide.
6. **`security: 'none'` is allowed only without a username** (an internal relay on port 25). Credentials are never sent unencrypted.
7. **The password is write-only**, like the OIDC client secret: no reveal route.
8. **The test email goes to the admin who clicks the button**, using the saved settings (Save first).
9. **No "remove mail server" button.** An admin can overwrite the settings; users on Email then fail their test and are told why. Add a clear action when someone asks.
10. **A user's Email channel shows as connected only after their own Send Test succeeded**, because the web client cannot see the org's SMTP state and does not need a new field for it.
11. **No per-message batching or digest.** One notification, one email, behind the same toggles and quiet hours as the other providers.

## Global Constraints

- Branch: `feat/wave-4-email`. One commit per task.
- `packages/shared/` changes are exactly the list above.
- Migrations append-only: next free number in `packages/api/src/db/migrations/` (`NNN`).
- `nodemailer` goes in `packages/api` `dependencies`, `@types/nodemailer` in its `devDependencies`. No other new package. Do not touch `pnpm-workspace.yaml`.
- The SMTP password never appears in a response, a log line, an audit detail or an error message.
- Every send uses `TRANSPORT_TIMEOUT_MS` (15 s, `transports/types.ts`) for connect, greeting and socket.
- New `/api` routes get rules in `services/authz-routes.ts` (`org_admin`). Admin controls are hidden from members, never greyed out.
- No `any` or `!` without a WHY comment; named exports only; MUI + theme tokens only.
- `.agents/` docs change in the same commit as the behaviour.
- Tests: changed files' tests plus the one e2e spec named. API tests use `TEST_DATABASE_URL=…/atlas_wave4b_email_test`. e2e one at a time; never kill by port or name.
- End every commit message with `Co-Authored-By: Claude <noreply@anthropic.com>`.

## Review Focus

1. A notification whose first line is long or contains a line break: the subject is one line, at most 127 characters, and the break cannot add a header (Task 2, test c).
2. The mail server is down or slow: the send fails within 15 s and does not hold up the notifications queued behind it (Task 2, test e).
3. A user picks Email before the admin has set a server: they are not listed as a recipient, and their Send Test says what to do (Task 2, tests f and g).
4. An admin saves the form without retyping the password: the stored one is kept (Task 1, test c).
5. The server offers no STARTTLS but `starttls` is selected: the send fails; it does not fall back to plain text (Task 2, test d).

---

### Task 1: Org mail-server settings (store, read, save)

**Files:**
- Create: `packages/api/src/db/migrations/NNN_email_notifications.ts`, `packages/api/src/services/email-settings.ts`, `packages/api/src/services/email-settings.test.ts`
- Modify: `packages/shared/src/types/index.ts`, `packages/shared/src/schemas/index.ts`, `packages/api/src/db/types.ts`, `packages/api/src/routes/settings.ts` (or the file that holds `PUT /api/admin/sso`'s sibling admin routes; keep admin routes together), `packages/api/src/services/authz-routes.ts` (~280)
- Test: `packages/shared/src/schemas/schemas.test.ts`, the route test file beside the route file chosen
- Docs: `.agents/api-surface.md` (routes, service row, migrations index), `.agents/data-model.md` (`org_settings` columns; `users.notify_provider` values; audit actions)

**Interfaces:**
- Produces:
  - Migration: `org_settings` gains `smtp_host text`, `smtp_port integer NOT NULL DEFAULT 587`, `smtp_security text NOT NULL DEFAULT 'starttls' CONSTRAINT org_settings_smtp_security_check CHECK (smtp_security IN ('starttls','tls','none'))`, `smtp_username text`, `smtp_password_enc text`, `smtp_from text`; and `users_notify_provider_check` is dropped and re-created with every provider it allows today plus `'email'`.
  - `email-settings.ts`:

```ts
export interface ISmtpConfig { host: string; port: number; security: SmtpSecurity; username: string | null; password: string | null; from: string }
export async function getEmailSettings(): Promise<IEmailSettings>;
export async function updateEmailSettings(input: z.infer<typeof UpdateEmailSettingsSchema>, actor: { user_id: string; ip: string | null }): Promise<IEmailSettings>;
/** Decrypted, for sending. Null until host and from address are set. */
export async function loadSmtp(): Promise<ISmtpConfig | null>;
```

  - Routes, all `org_admin`: `GET /api/admin/email` → `IEmailSettings`; `PUT /api/admin/email` (body `UpdateEmailSettingsSchema`) → `IEmailSettings`.
  - Audit on save: action `email.update`, `target_type: 'org_settings'`, detail `{ host, port, security, username, from_address, password_changed: boolean }`.

- [ ] **Step 1: Check first.** Read the newest migration that touches `users_notify_provider_check` (Wave 1's Slack migration) and copy its provider list; the new CHECK is that list plus `'email'`. If no migration after the baseline touches it and `'slack'` is missing from the shared enum, Wave 1's Slack item has not landed: stop and report.
- [ ] **Step 2: Write the failing tests.**

```ts
// schemas.test.ts
it('UpdateEmailSettingsSchema refuses a username without encryption', () => {
    const base = { host: 'smtp.acme.test', port: 25, from_address: 'atlas@acme.test' };
    expect(UpdateEmailSettingsSchema.safeParse({ ...base, security: 'none', username: null }).success).toBe(true);
    expect(UpdateEmailSettingsSchema.safeParse({ ...base, security: 'none', username: 'bot' }).success).toBe(false);
    expect(UpdateEmailSettingsSchema.safeParse({ ...base, security: 'starttls', username: 'bot', password: 'p' }).success).toBe(true);
    expect(UpdateEmailSettingsSchema.safeParse({ ...base, security: 'tls', username: null, from_address: 'not-an-address' }).success).toBe(false);
});
// email-settings.test.ts
it('a) a fresh install is not configured', async () => {
    expect(await getEmailSettings()).toEqual({ host: null, port: 587, security: 'starttls', username: null, password_set: false, from_address: null, configured: false });
    expect(await loadSmtp()).toBeNull();
});
it('b) save stores the password encrypted and loadSmtp returns it decrypted', async () => {
    // after updateEmailSettings({... password: 's3cret' })
    expect(row.smtp_password_enc).not.toContain('s3cret');
    expect(await loadSmtp()).toMatchObject({ host: 'smtp.acme.test', port: 587, security: 'starttls', username: 'bot', password: 's3cret', from: 'atlas@acme.test' });
});
it('c) saving without a password keeps it; password: null clears it', ...);
it('d) the audit row says password_changed and never holds the password', async () => {
    expect(JSON.stringify(audit.detail)).not.toContain('s3cret');
    expect(audit).toMatchObject({ action: 'email.update', detail: { password_changed: true } });
});
// route test
it('e) GET and PUT /api/admin/email are 403 for a member, and no response contains the password', ...);
```

- [ ] **Step 3:** Run `pnpm -F @atlas/shared exec vitest run src/schemas/schemas.test.ts -t "UpdateEmailSettingsSchema"` and `pnpm -F @atlas/api exec vitest run src/services/email-settings.test.ts`. Expected: FAIL.
- [ ] **Step 4:** Implement, following `updateSso` (`services/auth.ts:80-119`) for the encrypted-secret and audit pattern (`encrypt`/`decrypt` from `services/crypto.ts`).
- [ ] **Step 5:** Run the same commands plus the route test and `pnpm -r typecheck`. Expected: PASS. Typecheck will flag any exhaustive map over `ExternalNotificationProvider` (the transport registry, web label maps): leave those failing files for Tasks 2 and 4 only if the build still passes; otherwise add the minimal entry now and finish it in the owning task.
- [ ] **Step 6:** Update docs. Commit: `feat(api): org mail-server settings`.

---

### Task 2: The email transport and the test send

**Files:**
- Create: `packages/api/src/services/transports/email.ts`, `packages/api/src/services/transports/email.test.ts`
- Modify: `packages/api/package.json` (`nodemailer`, `@types/nodemailer`), `packages/api/src/services/user-preferences.ts` (`INotifyChannel` :21, `channelOf` :69, `getNotifyChannel` :152, `listNotifyRecipients` :168), `packages/api/src/services/external-notifications.ts` (registry :30), the admin route file from Task 1, `packages/api/src/services/authz-routes.ts`
- Test: `packages/api/src/services/external-notifications.test.ts`, `packages/api/src/services/user-preferences` test file, the route test from Task 1
- Docs: `.agents/api-surface.md` (transports row; new route), `.agents/architecture.md` (the external-notification paragraph: providers list), `packages/api/AGENTS.md` (`transports/*.ts` line), `docs/guide/install.md` (short "Email notifications" paragraph: what to enter, `NODE_EXTRA_CA_CERTS` for a private CA)

**Interfaces:**
- Consumes: `ISmtpConfig`, `loadSmtp` (Task 1); `ExternalNotificationTransport`, `TRANSPORT_TIMEOUT_MS`.
- Produces:
  - `INotifyChannel` gains `email: string | null` and `smtp: ISmtpConfig | null`. `channelOf(r, smtp)` fills `email` from `users.email` and `smtp` from its argument; `getNotifyChannel` and `listNotifyRecipients` each call `loadSmtp()` once and pass it. The channel therefore still "arrives with its secrets already decrypted" (`transports/types.ts`).
  - `transports/email.ts`:

```ts
export function subjectOf(message: string): string;   // 'Atlas: ' + first line, whitespace collapsed, cut to 120 chars
export async function sendMail(smtp: ISmtpConfig, to: string, subject: string, text: string): Promise<void>;
export const emailTransport: ExternalNotificationTransport;
```

  - `sendMail` options: `{ host, port, secure: security === 'tls', requireTLS: security === 'starttls', ignoreTLS: security === 'none', auth: username ? { user: username, pass: password ?? '' } : undefined, connectionTimeout, greetingTimeout, socketTimeout: TRANSPORT_TIMEOUT_MS }`; mail `{ from: { name: 'Atlas', address: smtp.from }, to, subject, text }`. No `html`.
  - `emailTransport.isConfigured = (c) => !!c.email && !!c.smtp`.
  - `send(message, c)`: subject `subjectOf(message)`, text `message + '\n\n--\nSent by Atlas. Change what you receive under Preferences → Notifications.'`.
  - `test(c)`: no `c.smtp` → `{ ok: false, error: 'Email is not set up yet. Ask an admin to add the mail server under Admin → Email.' }`; else send subject `Atlas: test notification`, text `Atlas test notification — external channel is connected.`; success → `{ ok: true, endpoint_label: 'Email (<address>)' }`; failure → `{ ok: false, error: <nodemailer message> }`.
  - `POST /api/admin/email/test` (`org_admin`, no body) → `{ ok: boolean; error?: string }`: sends the test text to the caller's own `users.email` with `loadSmtp()`; not configured → 409 `Save the mail server first`.

- [ ] **Step 1: Check first.** Open `user-preferences.ts` and confirm Wave 1 made `channelConfigured` call `transports[provider].isConfigured`. If it still has its own per-provider `if`, make that one change here (it is what lets a new provider be one registry line) and say so in the commit body.
- [ ] **Step 2:** Add the dependency: `pnpm -F @atlas/api add nodemailer && pnpm -F @atlas/api add -D @types/nodemailer`. Confirm with `pnpm why nodemailer` that it has no transitive runtime dependencies; if it does, stop and report.
- [ ] **Step 3: Write the failing tests** in `email.test.ts` with `vi.mock('nodemailer')` (a `createTransport` spy returning `{ sendMail }`):

```ts
it('a) maps starttls / tls / none to requireTLS / secure / ignoreTLS', ...);
//    starttls → { secure: false, requireTLS: true };  tls → { secure: true };  none → { secure: false, ignoreTLS: true, auth: undefined }
it('b) sends plain text from "Atlas" to the user address, with the footer and no html', async () => {
    expect(sendMail).toHaveBeenCalledWith({
        from: { name: 'Atlas', address: 'atlas@acme.test' },
        to: 'pat@acme.test',
        subject: 'Atlas: Delivery finished ATL-2. PR: https://github.com/acme/core/pull/7',
        text: 'Delivery finished ATL-2. PR: https://github.com/acme/core/pull/7\n\n--\nSent by Atlas. Change what you receive under Preferences → Notifications.',
    });
});
it('c) the subject is the first line only, whitespace collapsed, at most 127 characters', () => {
    expect(subjectOf('Needs you\r\nBcc: x@evil.test\nmore')).toBe('Atlas: Needs you');
    expect(subjectOf('a'.repeat(300))).toHaveLength(127);
});
it('d) every timeout is TRANSPORT_TIMEOUT_MS and starttls sets requireTLS (no plain fallback)', ...);
it('e) a rejected sendMail rejects send(), and resolves test() with ok: false and the error text', ...);
it('f) isConfigured needs both an address and a mail server', () => {
    expect(emailTransport.isConfigured({ ...channel, smtp: null })).toBe(false);
    expect(emailTransport.isConfigured({ ...channel, email: null })).toBe(false);
});
it('g) test() without a mail server returns the "Ask an admin" sentence and sends nothing', ...);
```

`external-notifications.test.ts`:

```ts
it('a user on email with no org mail server is not a recipient; with one, they are', ...);
it('an email send failure marks the notification failed and the other recipients still get theirs', ...);
```

Route test: `POST /api/admin/email/test` → 409 unconfigured; 200 `{ ok: true }` and `to` equals the caller's email; 403 for a member.

- [ ] **Step 4:** Run `pnpm -F @atlas/api exec vitest run src/services/transports/email.test.ts src/services/external-notifications.test.ts`. Expected: FAIL.
- [ ] **Step 5:** Implement. Add `email: emailTransport` to the registry. Existing tests that build an `INotifyChannel` literal add `email: null, smtp: null`.
- [ ] **Step 6:** Run the same command plus the route test, the `transports/*.test.ts` files and `pnpm -F @atlas/api typecheck && pnpm lint:knip`. Expected: PASS.
- [ ] **Step 7:** Update docs. Commit: `feat(api): email notification transport (nodemailer) and admin test send`.

---

### Task 3: Admin → Email page

**Files:**
- Create: `packages/web/src/pages/AdminEmail.tsx`, `packages/web/src/pages/AdminEmail.test.tsx`, `.agents/pages/49-admin-email.md`
- Modify: `packages/web/src/App.tsx` (lazy route `/admin/email`, beside `/admin/sso` ~615), `packages/web/src/pages/AdminLayout.tsx:11-22` (nav item after SSO: `{ key: 'admin-email', icon: 'mail', label: 'Email', path: '/admin/email' }`), `packages/web/src/hooks/useSettings.ts`, `packages/web/src/api/api.ts`
- Docs: `.agents/README.md` (page index), `.agents/routes-map.md` (route row; Admin list), `.agents/pages/47-admin-hub.md` (new entry), `AGENTS.md` (the Admin hub list in "Org, users and runners": add "email")

**Interfaces:**
- Consumes: `GET/PUT /api/admin/email`, `POST /api/admin/email/test`; `IEmailSettings`; `AdminSso.tsx` as the layout pattern.
- Produces: `useEmailSettings()`, `useUpdateEmailSettings()`, `useSendTestEmail()` in `useSettings.ts`; `api.admin.email.{get, update, test}`.

Copy:
- Title `Email`; subtitle `The mail server Atlas uses to send notification emails. Each user chooses Email under Preferences → Notifications.`
- Fields: `SMTP host`, `Port`, `Security` (select: `STARTTLS (usually port 587)`, `TLS (usually port 465)`, `None (unencrypted relay, usually port 25)`), `Username` (helper `Leave empty if the server needs no sign-in.`), `Password` (type password; placeholder `Stored. Type to replace.` when `password_set`, else empty), `From address` (helper `Notifications are sent from this address.`).
- Changing **Security** sets **Port** to 587 / 465 / 25 only when Port still holds one of those three defaults.
- **None** with a username: error under Security `A username and password need STARTTLS or TLS`, Save disabled.
- Buttons: `Save` (disabled until the form is dirty and valid), `Send test email` (shown only when `configured`; disabled while the form is dirty, with helper `Save first to test these settings.`).
- Toasts: `Mail server saved`; `Test email sent to <your address>`; failure `Test failed: <error>`; save failure shows the API's `error`.
- A clean Password field is never sent (so the stored password is kept).

- [ ] **Step 1: Check first.** Open the Admin hub page: if it renders its cards from `ADMIN_NAV_ITEMS`, the nav item is enough; if it keeps its own list, add the Email card there too, in the same commit.
- [ ] **Step 2: Write the failing tests** in `AdminEmail.test.tsx`:

```ts
it('a) loads the saved settings and never shows a password', ...);
it('b) Save sends the form without a password key when the field is untouched, and with it when typed', ...);
it('c) picking TLS moves the port from 587 to 465, but leaves a custom port (2525) alone', ...);
it('d) None with a username disables Save and shows "A username and password need STARTTLS or TLS"', ...);
it('e) Send test email is absent until configured, disabled while dirty, and toasts "Test email sent to admin@acme.test"', ...);
it('f) a failed test toasts "Test failed: Connection timeout"', ...);
```

- [ ] **Step 3:** Run `pnpm -F @atlas/web exec vitest run src/pages/AdminEmail.test.tsx`. Expected: FAIL.
- [ ] **Step 4:** Implement the page, hooks, api calls, route and nav item.
- [ ] **Step 5:** Run again, then `pnpm -F @atlas/web typecheck && pnpm -F @atlas/web lint`. Expected: PASS.
- [ ] **Step 6:** Write the page doc (purpose, guards, fields, buttons, endpoints, the copy above) and update the other docs. Commit: `feat(web): Admin → Email (mail server and test send)`.

---

### Task 4: Email in the user's provider picker

**Files:**
- Modify: `packages/web/src/pages/settings/NotificationsTab.tsx` (picker ~343-344, provider fields below it, `providerLabel` :836), `packages/web/src/hooks/usePreferences.ts:13-18` (`isExternalChannelConnected`), `packages/web/src/components/NotificationStatusPopover.tsx` (`PROVIDER_LABEL`)
- Test: `packages/web/src/pages/settings/NotificationsTab.test.tsx`, the test file of `usePreferences` / `NotificationStatusPopover`, `e2e/flows/settings-notifications.spec.ts`
- Docs: `.agents/pages/19-settings.md` (Tab 2 — Notifications), `.agents/pages/17-notifications.md` only if it names the providers, `.agents/functional-checklist.md:152` (Preferences row: add "Email: Send Test delivers to the sign-in address")

**Interfaces:**
- Consumes: `'email'` in `ExternalNotificationProvider`; `useMeQuery` (`hooks/useAuth.ts`) for the address; the existing Send Test button (`POST /api/me/preferences/notify-test`).
- `isExternalChannelConnected(prefs)`: for `email`, `prefs.notify_last_test_ok === 1`.

Copy:
- Picker option `Email`; `providerLabel('email')` and `PROVIDER_LABEL.email` = `Email`.
- With Email picked, in place of the token/webhook fields, one read-only row `Sent to` showing the user's address in mono, and the helper `Uses the mail server your admin set under Admin → Email. Send a test to confirm it works.`
- No reveal buttons for Email (there is nothing to reveal).
- Toast on switching: `Provider set to Email` (the existing sentence).

- [ ] **Step 1: Write the failing tests.**

```ts
// NotificationsTab.test.tsx
it('a) offers Email, and picking it saves { notify_provider: "email" }', ...);
it('b) with Email picked shows "Sent to pat@acme.test" and no token, chat id or webhook field', ...);
it('c) a failed Send Test shows the server sentence "Email is not set up yet. Ask an admin to add the mail server under Admin → Email."', ...);
// usePreferences test
it('email counts as connected only after a successful test', () => {
    expect(isExternalChannelConnected({ ...prefs, notify_provider: 'email', notify_last_test_ok: null })).toBe(false);
    expect(isExternalChannelConnected({ ...prefs, notify_provider: 'email', notify_last_test_ok: 1 })).toBe(true);
});
```

- [ ] **Step 2:** Run `pnpm -F @atlas/web exec vitest run src/pages/settings/NotificationsTab.test.tsx src/hooks/usePreferences.test.ts`. Expected: FAIL (use the real path of the `usePreferences` test if it differs).
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run again, then `pnpm -F @atlas/web typecheck && pnpm -F @atlas/web lint`. Expected: PASS.
- [ ] **Step 5: e2e.** Add one test to `e2e/flows/settings-notifications.spec.ts`. It starts a fake SMTP server in the spec with `node:net` (answers `220`, `250` to EHLO/MAIL/RCPT, `354` to DATA, `250` after the lone `.`, `221` to QUIT; records the DATA text), in the style of the fake Jira in `e2e/flows/jira-bridge.spec.ts`. Flow: as admin, Admin → Email → host `127.0.0.1`, the fake's port, Security **None**, From `atlas@e2e.test` → Save → **Send test email** → the fake received a message whose text contains `Atlas test notification`. Then Preferences → Notifications → pick **Email** → **Send Test** → the fake received a second message addressed to the signed-in user's address. Restore the previous provider at the end. Run `pnpm exec playwright test e2e/flows/settings-notifications.spec.ts --project=chromium`. Expected: PASS.
- [ ] **Step 6:** Update docs. Commit: `feat(web): Email as a notification provider`.

---

## Wave gate

On the branch: `pnpm -r typecheck && pnpm -r lint && pnpm lint:knip`, and `pnpm -F @atlas/web build` to confirm the bundle budgets are unchanged (no web dependency was added). The full release-readiness gates run once for Wave 4, with the "Last run" table updated in that PR.
