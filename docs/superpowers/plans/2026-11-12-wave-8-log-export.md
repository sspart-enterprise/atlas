# Wave 8 — Log Export and Streaming Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** An org admin downloads the filtered audit log as CSV or NDJSON, and streams every audit event to an HTTPS webhook (HMAC-signed) and a TLS syslog receiver (RFC 5424, octet-counted) with at-least-once delivery that survives a replica dying. A Task's export zip and a terminal transcript become complete, downloadable records.

**Architecture:** An `AFTER INSERT` trigger on `audit_log` writes one `log_sink_outbox` row per enabled sink inside the writer's transaction. Every replica runs a 5-second drain loop; each sink drains under `tryWithAdvisoryLock('atlas:logsink:<id>')`, in audit-id order, 100 at a time, and rows are deleted only after the target accepts them. Transports are `node:https` and `node:tls` with a DNS-time address guard; no new dependency.

**Tech Stack:** Fastify 5, Kysely + Knex migrations on Postgres 16, `node:https` / `node:tls` / `node:net` (`BlockList`) / `node:crypto`, React 19 + MUI + TanStack Query, Vitest, Playwright.

**Spec:** `docs/superpowers/specs/2026-11-11-enterprise-ii-campaign.md`, section "Wave 8 — Log export and streaming", plus "Rules for every wave", "Not doing", "Verification". The spec is binding; where this plan adds a decision the spec leaves open, the decision is listed under "Decisions" with the reason.

Branch: `feat/wave-8-log-export`. ADR: `docs/adr/0045-audit-log-streaming.md`.

## Global Constraints

- `packages/shared` is protected: only the changes listed under "Shared changes" below. Approving this plan approves exactly those.
- No runner-protocol change; `RUNNER_PROTOCOL_VERSION` stays 3.
- ADR 0041: no module state another replica needs. The drain timer runs on every replica on purpose; per-sink exclusion is `tryWithAdvisoryLock` (`packages/api/src/services/cluster-lock.ts:65`). Its lock pool holds at most 8 sessions per replica (`cluster-lock.ts:25-36`), so a replica drains sinks **one at a time** and holds at most one sink lock.
- No new env var (so no settings-schema change). No new dependency: `node:tls`, `node:https`, `node:net`, `node:dns`, `node:crypto` only.
- Secrets: the webhook HMAC secret is stored with `encrypt()` (`services/crypto.ts:60`) in `log_sinks.secret_enc`, like `oidc_client_secret_enc` (`services/auth.ts:97`) and `smtp_password_enc` (`services/email-settings.ts:67`); it is never returned, logged or put in an audit `detail`. Responses carry `secret_set: boolean`.
- `writeAudit` is the only writer of `audit_log` (`services/audit.ts:9-31`); `detail` never holds a secret (`audit.ts:8`), so streamed events need no masking.
- Webhook: `POST`, JSON array body, `X-Atlas-Signature: t=<unix>,v1=<hex HMAC-SHA256(secret, t + "." + body)>`, `X-Atlas-Delivery: <id>`, HTTPS only.
- Syslog: RFC 5424 over TLS with RFC 5425 octet counting; SD-ID `atlas@32473`; message body is the event JSON; optional CA PEM.
- Outbox cap: a sink whose outbox reaches 1,000,000 rows is disabled and org admins are notified. Backoff capped at 1 hour. Batches of up to 100. Drain every 5 s.
- Every export (`audit.export`, `transcript.export`) is audited.
- Not doing (spec): Splunk HEC / Datadog / S3 connectors, a bulk transcript export by date, mTLS client certificates, a registered PEN.
- Tests: changed files' tests plus one e2e per item, written first. e2e runs serially (`pnpm e2e` uses its own ports 6001/6010; the user's dev servers on 4100/4101 are never touched or killed). Receiver fakes listen on port 0.
- Migration file: the next free number when Task 2 starts (`ls packages/api/src/db/migrations | tail -1`); written `NNN_log_sinks.ts` below.

## Decisions (what the spec leaves open)

1. **Trigger, not an insert in `writeAudit`.** The spec fixes the trigger; it also covers any future writer and a hand-run `INSERT` during an incident, and costs one indexed `INSERT … SELECT` per enabled sink per audit row. A cap of **10 sinks** bounds that fan-out.
2. **Event shape** for streaming and the NDJSON download is one type, `IAuditEvent` = `IAuditEntry` + `user_email`. The dedupe key for receivers is the event's `id` (the `audit_log.id`, unique per install). `X-Atlas-Delivery` is a fresh UUID per HTTP attempt, for the receiver's logs only.
3. **Ordering per sink:** events go out in ascending `audit_log.id`, one in-flight batch per sink across the cluster. Three documented exceptions: a retry resends events the receiver may already have (dedupe on `id`); an audit row whose transaction commits after a higher id was delivered arrives late; a retried dead letter arrives out of order.
4. **Head-of-line backoff.** The oldest live row gates the sink. On failure every row of the batch gets `attempts + 1` and `next_attempt_at = now() + min(1 h, 5 s × 2^(attempts−1))`.
5. **Poison messages.** Webhook `400`, `413`, `422` are *rejections* (the receiver refused this content); everything else (network, TLS, timeout, 3xx, 401, 403, 404, 408, 429, 5xx) is a *failure* of the sink. A rejection adds `rejections + 1` to every row in the batch; while the head row has `rejections > 0` the sink sends one event at a time, so the poison event is isolated. A single event rejected 5 times gets `dead_at = now()` and leaves the queue. Syslog has no per-message answer, so it never dead-letters. Dead letters are listed per sink with Retry (back to the queue) and Discard.
6. **SSRF guard** (webhook and syslog alike): resolved addresses are checked at connect time through a `lookup` hook (so DNS rebinding cannot slip past a save-time check), and literal IPs before connecting. Refused: unspecified (`0.0.0.0/8`, `::`), link-local incl. cloud metadata (`169.254.0.0/16`, `fe80::/10`), multicast (`224.0.0.0/4`, `ff00::/8`), broadcast, and loopback (`127.0.0.0/8`, `::1`) except on a test run (`ATLAS_E2E=1` or `NODE_ENV=test`, never `NODE_ENV=production` — the rule of `services/github-host.ts:24-37`). Private ranges (RFC 1918, `fc00::/7`) are **allowed**: an on-prem SIEM lives there and only org admins configure sinks. Redirects are never followed.
7. **CA pinning applies to both kinds.** The spec gives syslog an optional CA PEM; webhooks to an internal SIEM need the same, and it is the same column. When set, it *replaces* the default roots (Node's `ca` option), so only certificates under that CA are trusted. Validated with `new X509Certificate(pem)` on save.
8. **Syslog acceptance** = every frame written and the TLS connection closed cleanly (RFC 5425 has no application acknowledgement). A receiver that crashes after the TCP ack loses those events; stated in the ADR and install guide.
9. **Backfill.** Create and update take an optional `backfill_from` (ISO datetime). Absent = from now. Present = queue every audit row with `created_at >= backfill_from` (`ON CONFLICT DO NOTHING`), in the same transaction; refused with 400 if that would put the outbox over the cap. The same field fills the gap after a sink was disabled (a disabled sink queues nothing). `audit_log` itself is never pruned; delivered outbox rows are deleted.
10. **Throughput ceiling.** One batch of ≤ 100 in flight per sink cluster-wide: with a 100 ms receiver that is ~1,000 events/s per sink, far above audit volume (people-scale, a few per second). A replica gives each sink at most 10 s per tick so one slow sink does not starve the others on that replica.
11. **Health** shown per sink: `off` (disabled), `failing` (`last_error_at` newer than `last_delivered_at`), `ok` (delivered, no newer error), `new` (nothing delivered yet), plus `pending` and `dead` counts.
12. **Test send** posts one synthetic event (`id: "test-<uuid>"`, action `log_sink.test`) straight to the saved sink, not through the outbox, and is audited as `log_sink.test`. It does not change health.
13. **Admins notified** on the cap through `notificationsService.create({ event_type: 'log_sink.disabled', … })` with no item or project, which reaches the org admins (`services/notifications.ts:220-243`).

## Shared changes (the approval list)

`packages/shared/src/types/index.ts`:
- `AuditAction` (`:848-898`) gains `'audit.export' | 'log_sink.create' | 'log_sink.update' | 'log_sink.delete' | 'log_sink.test'`.
- New: `IAuditEvent extends IAuditEntry { user_email: string | null }`; `LogSinkKind = 'webhook' | 'syslog'`; `LogSinkHealth = 'ok' | 'failing' | 'off' | 'new'`; `ILogSink`; `ILogSinkDeadLetter`; `ILogSinkTestResult` (shapes in Task 1).

`packages/shared/src/schemas/index.ts` (after `UpdateEmailSettingsSchema`, `:496`):
- `CreateLogSinkSchema`, `UpdateLogSinkSchema`, `LogSinkDeadLetterActionSchema`, and `type CreateLogSinkInput`, `type UpdateLogSinkInput`.

Nothing else in shared. `AuditQuerySchema` stays local to `routes/users.ts:11`, as the spec places it.

## Review Focus

1. A webhook host *name* that resolves to `169.254.169.254` or `127.0.0.1` (not a literal IP) must be refused at connect time with the address in the error — test in Task 5 (`guardedLookup` with `localhost` and loopback not allowed).
2. A syslog event whose detail holds multi-byte text: the octet count must be the UTF-8 byte length, and the fake must reassemble frames split across TCP chunks — test in Task 6.
3. A webhook target that answers `302` must not be followed and counts as a failure, not a delivery — test in Task 5.
4. Picking the same day in both date fields of Admin → Audit must return that whole local day (the `to` bound is the next local midnight, exclusive) — test in Task 3.
5. A sink deleted while its drain is mid-batch must not throw or resurrect rows — test in Task 7.

---

### Task 1: ADR 0045 and the shared types and schemas

**Files:**
- Create: `docs/adr/0045-audit-log-streaming.md`
- Modify: `docs/adr/README.md` (index row 0045)
- Modify: `packages/shared/src/types/index.ts:848-898` (AuditAction), after `:923` (new types)
- Modify: `packages/shared/src/schemas/index.ts` after `:509`
- Test: `packages/shared/src/schemas/schemas.test.ts`

**Interfaces:**
- Produces:
```ts
export interface IAuditEvent extends IAuditEntry { user_email: string | null }
export type LogSinkKind = 'webhook' | 'syslog';
export type LogSinkHealth = 'ok' | 'failing' | 'off' | 'new';
export interface ILogSink {
    id: string; name: string; kind: LogSinkKind;
    url: string | null;            // webhook only
    host: string | null; port: number | null;   // syslog only
    ca_pem: string | null;         // a public certificate, not a secret
    secret_set: boolean; enabled: boolean;
    pending: number; dead: number; health: LogSinkHealth;
    last_delivered_at: string | null; last_error: string | null; last_error_at: string | null;
    created_at: string; updated_at: string;
}
export interface ILogSinkDeadLetter { audit_id: string; action: AuditAction; created_at: string; attempts: number; last_error: string | null; dead_at: string }
export interface ILogSinkTestResult { ok: boolean; error: string | null }
```
  Schemas: `CreateLogSinkSchema` = `z.discriminatedUnion('kind', [webhook, syslog])`, each `.strict()`:
  - common: `name` trimmed 1–100, `ca_pem` string ≤ 20,000 nullable optional, `enabled` boolean default true, `backfill_from` `z.string().datetime({ offset: true })` optional.
  - webhook: `url` `z.url()` refined `startsWith('https://')` (message `The webhook URL must use https`), max 2,000; `secret` string 16–200.
  - syslog: `host` trimmed 1–255, no scheme or `/` (message `Host only, without a scheme or path`); `port` int 1–65535 default 6514.
  `UpdateLogSinkSchema` = all non-`kind` fields optional, `.strict()`; `secret` omitted = keep the stored one. `LogSinkDeadLetterActionSchema = z.object({ action: z.enum(['retry', 'discard']) }).strict()`.

- [ ] **Step 1: Write the ADR.** Sections Context / Decision / Consequences / Rejected. Decision = the 13 "Decisions" above plus the spec's fixed points; Rejected: polling `audit_log` with a per-sink cursor (late commits are skipped for good: a cursor past id 11 never sees id 10 commit), `LISTEN/NOTIFY` delivery (lost while no replica listens), a library syslog client (a dependency for ~60 lines). Consequences: every audit write costs one extra insert per enabled sink; a dead receiver fills at most 1M rows; syslog delivery is only as durable as the receiver's TCP handling. Add the README row: `| 0045 | Audit Log Streaming | 2026-11-12 | Accepted — a trigger fills a per-sink outbox; every replica drains it under a per-sink advisory lock to an HMAC-signed HTTPS webhook or RFC 5424 TLS syslog, at least once, in id order |`.

- [ ] **Step 2: Write the failing schema tests** in `schemas.test.ts`, `describe('log sink schemas')`:
```ts
it('a) a webhook needs https and a 16+ character secret', () => {
    expect(CreateLogSinkSchema.safeParse({ kind: 'webhook', name: 'SIEM', url: 'http://siem.corp/in', secret: 'x'.repeat(16) }).success).toBe(false);
    expect(CreateLogSinkSchema.safeParse({ kind: 'webhook', name: 'SIEM', url: 'https://siem.corp/in', secret: 'short' }).success).toBe(false);
    expect(CreateLogSinkSchema.parse({ kind: 'webhook', name: 'SIEM', url: 'https://siem.corp/in', secret: 'x'.repeat(16) })).toMatchObject({ enabled: true });
});
it('b) syslog defaults to port 6514 and refuses a scheme in the host', () => {
    expect(CreateLogSinkSchema.parse({ kind: 'syslog', name: 'rsyslog', host: 'logs.corp' })).toMatchObject({ port: 6514 });
    expect(CreateLogSinkSchema.safeParse({ kind: 'syslog', name: 'r', host: 'tls://logs.corp' }).success).toBe(false);
});
it('c) backfill_from must be an ISO datetime with offset; unknown keys are refused', () => {
    expect(CreateLogSinkSchema.safeParse({ kind: 'syslog', name: 'r', host: 'h', backfill_from: 'yesterday' }).success).toBe(false);
    expect(CreateLogSinkSchema.safeParse({ kind: 'syslog', name: 'r', host: 'h', secret_enc: 'x' }).success).toBe(false);
});
it('d) an update cannot change the kind; an omitted secret is allowed', () => {
    expect(UpdateLogSinkSchema.safeParse({ kind: 'syslog' }).success).toBe(false);
    expect(UpdateLogSinkSchema.parse({ enabled: false })).toEqual({ enabled: false });
});
it('e) dead-letter actions are retry or discard', () => {
    expect(LogSinkDeadLetterActionSchema.safeParse({ action: 'drop' }).success).toBe(false);
});
```
- [ ] **Step 3:** Run `pnpm -F @atlas/shared exec vitest run src/schemas/schemas.test.ts -t "log sink"`. Expected: FAIL (`CreateLogSinkSchema` not exported).
- [ ] **Step 4:** Add the types and schemas above; export from the package index if the schemas file is not already re-exported wholesale.
- [ ] **Step 5:** Run the same command, then `pnpm -F @atlas/shared test` and `pnpm -r typecheck`. Expected: PASS (web's `ACTIONS` list in `AdminAudit.tsx:22-69` is a plain array, so new actions do not break it; Task 3 adds them).
- [ ] **Step 6: Commit** `feat(shared): log-sink types and schemas, audit.export and log_sink.* actions (ADR 0045)`.

---

### Task 2: Audit export — filters, NDJSON, audited

**Files:**
- Modify: `packages/api/src/services/audit.ts:59-126`
- Modify: `packages/api/src/routes/users.ts:11-17, 42-59`
- Test: `packages/api/src/services/audit.test.ts`, `packages/api/src/routes/users.test.ts`
- Docs: `.agents/api-surface.md` (`GET /api/admin/audit` query and formats)

**Interfaces:**
- Consumes: `IAuditEvent` (Task 1).
- Produces (all in `services/audit.ts`):
  - `export interface IAuditFilter { action?: string; user_id?: string; target_type?: string; from?: string; to?: string }` — `from` inclusive, `to` exclusive, on `created_at`.
  - `listAuditPage(opts: IAuditFilter & { limit: number; before?: string }): Promise<IAuditPage>`
  - `export function toAuditEntry(row: Selectable<AuditLogTable>): IAuditEntry` (the mapping now inline at `audit.ts:79-90`; the drain reuses it).
  - `export async function* auditEvents(filter: IAuditFilter): AsyncGenerator<IAuditEvent[]>` — newest first, 200 a page, emails from one `listUsers` call (`audit.ts:104`).
  - `auditCsv(filter: IAuditFilter)` (unchanged header and `csvCell` escaping, `audit.ts:95-99`) and `export async function* auditNdjson(filter: IAuditFilter): AsyncGenerator<string>` — one `JSON.stringify(event) + '\n'` per event, chunked per page. Both built on `auditEvents`, so nothing buffers more than a page.

- [ ] **Step 1: Write the failing tests.** In `services/audit.test.ts`:
```ts
it('e) from is inclusive, to exclusive, target_type narrows', async () => {
    await testDb.insertInto('audit_log').values([
        { user_id: null, action: 'repo.add', target_type: 'repo', detail: '{}', created_at: '2026-03-01T00:00:00Z' },
        { user_id: null, action: 'repo.add', target_type: 'repo', detail: '{}', created_at: '2026-03-02T00:00:00Z' },
        { user_id: null, action: 'team.create', target_type: 'team', detail: '{}', created_at: '2026-03-01T12:00:00Z' },
    ] as never).execute();
    const page = await listAuditPage({ limit: 50, from: '2026-03-01T00:00:00Z', to: '2026-03-02T00:00:00Z', target_type: 'repo' });
    expect(page.entries.map((e) => e.created_at)).toEqual(['2026-03-01T00:00:00.000Z']);
});
it('f) auditNdjson streams one IAuditEvent per line across pages, with the email', async () => {
    // 450 rows as in c); collect auditNdjson({}) → 450 lines, each JSON.parse-able,
    // line 0 has id, action, detail {k:'v'}, user_email 'a@example.com'; the last has user_email null.
});
it('g) csvCell neutralises every formula lead character, inside quotes too', () => {
    for (const lead of ['=', '+', '-', '@', '\t', '\r']) expect(csvCell(`${lead}1+1`)).toMatch(/^"?'/);
    expect(csvCell('=HYPERLINK("http://x")')).toBe(`"'=HYPERLINK(""http://x"")"`);
});
```
  In `routes/users.test.ts` (`describe('Admin → Audit log')`):
```ts
it('format=json downloads NDJSON with the same filters as the table', async () => {
    // seed as in "filters the log and its CSV…"; GET ?format=json&user_id=<other>&from=2026-01-02T00:00:00Z
    // → 200, content-type 'application/x-ndjson; charset=utf-8',
    //   content-disposition /^attachment; filename="atlas-audit-\d{4}-\d{2}-\d{2}\.ndjson"$/,
    //   lines (excluding the export's own audit row, which is newer and by the admin) = ['member.add', 'auth.login'].
});
it('an export is audited with its format and filters, never a page read', async () => {
    await app.inject({ method: 'GET', url: '/api/admin/audit?format=csv&action=auth.login&from=2026-01-01T00:00:00Z' });
    await app.inject({ method: 'GET', url: '/api/admin/audit' });
    const rows = await audits('audit.export');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ user_id: TEST_USER_ID.admin, target_type: 'audit_log' });
    expect(rows[0]?.detail).toEqual({ format: 'csv', action: 'auth.login', from: '2026-01-01T00:00:00Z' });
});
it('to before from, or a date without an offset, is a 400', async () => {
    // ?from=2026-01-02T00:00:00Z&to=2026-01-01T00:00:00Z → 400; ?from=2026-01-01 → 400
});
```
  Update the existing `'format=xml is a 400'` test to keep passing (enum is now `csv | json`).
- [ ] **Step 2:** Run `pnpm -F @atlas/api exec vitest run src/services/audit.test.ts src/routes/users.test.ts`. Expected: FAIL on e, f, and the three route tests.
- [ ] **Step 3: Implement.** `AuditQuerySchema` gains `format: z.enum(['csv', 'json']).optional()`, `from` / `to` (`z.string().datetime({ offset: true }).optional()`), `target_type: z.string().max(64).optional()`, with a `.refine` that `from < to` when both are set. The route builds one `IAuditFilter`, and for an export first calls `auditFrom(req, 'audit.export', { type: 'audit_log', id: 'export' }, { format, ...filter })`, then sends `Readable.from(auditCsv(filter) | auditNdjson(filter))` with content type `text/csv; charset=utf-8` or `application/x-ndjson; charset=utf-8` and filename `atlas-audit-<day>.csv|.ndjson`. Filters apply with `.$if` like `audit.ts:73-74`. Permission unchanged: `GET /api/admin/audit` is `org_admin` (`authz-routes.ts:330`).
- [ ] **Step 4:** Run the Step 2 command. Expected: PASS.
- [ ] **Step 5:** Update `.agents/api-surface.md`. Commit `feat(api): audit export as CSV or NDJSON with date and target filters, audited`.

---

### Task 3: Admin → Audit — date range and Download menu

**Files:**
- Modify: `packages/web/src/api/api.ts:494-506` (`audit`, replace `auditCsvUrl` with `auditExportUrl`)
- Modify: `packages/web/src/hooks/useTeam.ts:72-83` (`useAuditLog`)
- Modify: `packages/web/src/pages/AdminAudit.tsx`
- Test: `packages/web/src/pages/AdminAudit.test.tsx`
- Create: `e2e/pages/admin-audit.spec.ts`
- Docs: `.agents/pages/41-admin-audit.md`

**Interfaces:**
- Consumes: `GET /api/admin/audit?from&to&format=csv|json` (Task 2).
- Produces: `api.admin.audit(opts: { before?: string; action?: string; from?: string; to?: string })`; `api.admin.auditExportUrl(format: 'csv' | 'json', f: { action?: string; from?: string; to?: string }): string` (keep building the query from a string literal, as the comment at `api.ts:502` explains); `useAuditLog(f: { action?: string; from?: string; to?: string })` with all three in the query key; `export function dayRange(fromDay: string, toDay: string): { from?: string; to?: string }` in `AdminAudit.tsx` — `from` = local midnight of `fromDay`, `to` = local midnight of the day **after** `toDay`, both `toISOString()`, each omitted when its field is empty.

- [ ] **Step 1: Write the failing tests** in `AdminAudit.test.tsx`:
```ts
it('dayRange covers the whole local day when both ends are the same day', () => {
    const r = dayRange('2026-03-01', '2026-03-01');
    expect(new Date(r.to!).getTime() - new Date(r.from!).getTime()).toBe(24 * 3600_000); // non-null: both days given
    expect(new Date(r.from!).getHours()).toBe(0); // non-null: fromDay given
});
it('the From and To dates filter the table and both downloads', async () => {
    // render; type 2026-03-01 into "From" and 2026-03-02 into "To" (native <input type="date">)
    // → api.admin.audit called with from/to of dayRange('2026-03-01','2026-03-02');
    // open "Download" → menu items "CSV" and "JSON (NDJSON)" whose hrefs contain format=csv / format=json and the same from/to.
});
it('lists the new actions in the Action filter', async () => {
    // open Action select → options include audit.export, log_sink.create, log_sink.update, log_sink.delete, log_sink.test
});
```
- [ ] **Step 2:** Run `pnpm -F @atlas/web exec vitest run src/pages/AdminAudit.test.tsx`. Expected: FAIL.
- [ ] **Step 3: Implement.** Header actions: Action select, **From** and **To** `<TextField type="date" size="small" InputLabelProps={{ shrink: true }}>`, then a **Download** outlined button (`download` icon) opening a MUI `Menu` with `MenuItem component="a" href=… download` for **CSV** and **JSON (NDJSON)**. Replaces "Export CSV". Add the five new actions to `ACTIONS`.
- [ ] **Step 4:** Run Step 2. Expected: PASS. Run `pnpm -F @atlas/web exec vitest run src/theme/icons.test.ts` (no new icon names; expected PASS).
- [ ] **Step 5: e2e** `e2e/pages/admin-audit.spec.ts` (admin storage state, as `admin-users.spec.ts`): open `/admin/audit`; set From and To to today; Download → CSV: `page.waitForEvent('download')`, `suggestedFilename()` matches `atlas-audit-….csv`, first line is the CSV header; Download → JSON: every line `JSON.parse`s and has `user_email`; reload and the table shows an `audit.export` row. Run `pnpm e2e e2e/pages/admin-audit.spec.ts --project=chromium`. Expected: PASS.
- [ ] **Step 6:** Update `.agents/pages/41-admin-audit.md` (UI elements: From, To, Download menu; purpose lists `audit.export`). Commit `feat(web): Admin → Audit date range and CSV / NDJSON download`.

---

### Task 4: Migration — `log_sinks`, `log_sink_outbox`, the enqueue trigger

**Files:**
- Create: `packages/api/src/db/migrations/NNN_log_sinks.ts`
- Modify: `packages/api/src/db/types.ts` (tables + `DB` entries near `:1091`)
- Modify: `packages/api/tests/_pg-db.ts:59-62` (truncate list)
- Test: `packages/api/src/services/log-sinks.test.ts` (new; the trigger cases)
- Docs: `.agents/api-surface.md` (migrations index), `.agents/data-model.md` (two entities + trigger)

**Interfaces:**
- Produces tables:
```sql
CREATE TABLE log_sinks (
  id text PRIMARY KEY, name text NOT NULL,
  kind text NOT NULL CONSTRAINT log_sinks_kind_check CHECK (kind IN ('webhook','syslog')),
  url text, host text, port integer, ca_pem text, secret_enc text,
  enabled boolean NOT NULL DEFAULT true,
  last_delivered_at timestamptz, last_error text, last_error_at timestamptz,
  created_by text REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT log_sinks_target_check CHECK (
    (kind = 'webhook' AND url IS NOT NULL AND secret_enc IS NOT NULL AND host IS NULL)
 OR (kind = 'syslog' AND host IS NOT NULL AND port IS NOT NULL AND url IS NULL AND secret_enc IS NULL)));
CREATE TABLE log_sink_outbox (
  sink_id text NOT NULL REFERENCES log_sinks(id) ON DELETE CASCADE,
  audit_id bigint NOT NULL REFERENCES audit_log(id),
  attempts integer NOT NULL DEFAULT 0, rejections integer NOT NULL DEFAULT 0,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  last_error text, dead_at timestamptz,
  PRIMARY KEY (sink_id, audit_id));
CREATE INDEX idx_log_sink_outbox_dead ON log_sink_outbox (sink_id) WHERE dead_at IS NOT NULL;
CREATE FUNCTION log_sink_enqueue() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO log_sink_outbox (sink_id, audit_id) SELECT id, NEW.id FROM log_sinks WHERE enabled;
  RETURN NULL;
END $$;
CREATE TRIGGER audit_log_to_sinks AFTER INSERT ON audit_log FOR EACH ROW EXECUTE FUNCTION log_sink_enqueue();
```
  `down`: drop the trigger, function, then both tables. Kysely types `LogSinksTable`, `LogSinkOutboxTable` (`audit_id` as `ColumnType<string, string | number, never>`, as `audit_log.id` is typed). Truncate list: `'log_sink_outbox', 'log_sinks'` before `'audit_log'`.

- [ ] **Step 1: Write the failing tests** (`describe('outbox trigger')` in `log-sinks.test.ts`; insert sinks directly with `testDb`):
```ts
it('a) one outbox row per enabled sink for each audit row', async () => {
    await insertSink({ id: 's1', enabled: true }); await insertSink({ id: 's2', enabled: false }); await insertSink({ id: 's3', enabled: true });
    await writeAudit({ user_id: null, action: 'team.create' });
    const rows = await testDb.selectFrom('log_sink_outbox').select(['sink_id', 'attempts', 'dead_at']).orderBy('sink_id').execute();
    expect(rows).toEqual([{ sink_id: 's1', attempts: 0, dead_at: null }, { sink_id: 's3', attempts: 0, dead_at: null }]);
});
it('b) a rolled-back audit write leaves no outbox row; a committed one always has its rows', async () => {
    await insertSink({ id: 's1', enabled: true });
    await expect(db.transaction().execute(async (trx) => { await writeAudit({ user_id: null, action: 'team.create' }, trx); throw new Error('boom'); })).rejects.toThrow('boom');
    expect(await outboxCount('s1')).toBe(0);
});
it('c) deleting a sink removes its queue; audit_log stays append-only', async () => { /* delete s1 → outbox empty; audit row still there */ });
it('d) the target check refuses a webhook without a secret', async () => { /* insert kind webhook, url, secret_enc null → rejects /log_sinks_target_check/ */ });
```
  `insertSink` / `outboxCount` are local helpers in the test file.
- [ ] **Step 2:** Run `pnpm -F @atlas/api exec vitest run src/services/log-sinks.test.ts`. Expected: FAIL (relation `log_sinks` does not exist).
- [ ] **Step 3:** Write the migration and types. The test DB migrates in global setup (`tests/_global-setup.ts`).
- [ ] **Step 4:** Run Step 2. Expected: PASS. Then `pnpm -F @atlas/api db:migrate` against a scratch DB and `pnpm -F @atlas/api db:rollback` once, to prove `down`. Use a per-worktree DB (`DATABASE_URL` + `TEST_DATABASE_URL`), not the shared one.
- [ ] **Step 5:** Docs (migrations index row: tables, PK, FKs, CHECKs, trigger, the partial index; data-model entities). Commit `feat(api): log sink tables and the audit_log enqueue trigger`.

---

### Task 5: Outbound guard, test receivers, webhook transport

**Files:**
- Create: `packages/api/src/services/outbound-guard.ts`
- Create: `packages/api/src/services/log-sink-webhook.ts`
- Create: `packages/api/tests/_log-receivers.ts` (shared by unit, runner-e2e and Playwright tests)
- Test: `packages/api/src/services/outbound-guard.test.ts`, `packages/api/src/services/log-sink-webhook.test.ts`

**Interfaces:**
- Consumes: `IAuditEvent` (Task 1), `TRANSPORT_TIMEOUT_MS` (`services/transports/types.ts:23`).
- Produces:
  - `outbound-guard.ts`: `blockedAddress(ip: string, allowLoopback: boolean): string | null` (the reason, e.g. `link-local`, or null) built on one `net.BlockList` per rule; `outboundAllowLoopback(): boolean` (test-run rule of Decision 6); `guardedLookup: net.LookupFunction` — calls `dns.lookup` with the options it was given, handles both the single-address and `all: true` forms, and fails with `Error('<host> resolves to <ip> (<reason>), which Atlas does not send to')` if **any** resolved address is blocked; `assertOutboundHost(host: string): void` — throws `ApiError('validation_error', …, 400)` for a literal IP that `blockedAddress` refuses (IPv4-mapped IPv6 is unwrapped first).
  - `log-sink-webhook.ts`: `type DeliveryResult = { ok: true } | { ok: false; rejected: boolean; error: string }`; `signBody(secret: string, body: string, t: number): string` → `` `t=${t},v1=${hex}` ``; `postWebhook(target: { url: string; secret: string; ca_pem: string | null }, events: IAuditEvent[], o?: { deliveryId?: string; timeoutMs?: number }): Promise<DeliveryResult>` — `https.request` with `lookup: guardedLookup`, `ca` when set, `timeout: TRANSPORT_TIMEOUT_MS`, headers `content-type: application/json`, `user-agent: atlas-log-sink`, `X-Atlas-Signature`, `X-Atlas-Delivery` (`o.deliveryId`, default `randomUUID()`), timeout `o.timeoutMs ?? TRANSPORT_TIMEOUT_MS`; literal-IP hosts go through `assertOutboundHost` first; 2xx → ok; 400/413/422 → `rejected: true`; anything else → `rejected: false` with `HTTP <status>: <first 200 chars of body>` or the socket error; a 3xx says `redirects are not followed (HTTP 302)`.
  - `tests/_log-receivers.ts`: `makeTlsPair(): { key: string; cert: string }` (self-signed CA-capable cert for CN and SAN `127.0.0.1` / `localhost`, made by the `openssl` CLI from a temp config file — `-config` + `-extensions`, which LibreSSL on macOS and OpenSSL on Linux CI both accept; nothing private is committed, so secretlint stays quiet); `startFakeWebhook(o: { secret: string; tls: { key: string; cert: string }; respond?: (n: number) => number | 'hang' }): Promise<{ url: string; received: Array<{ delivery: string; events: IAuditEvent[]; signatureOk: boolean }>; release(): void; close(): Promise<void> }>` — verifies the signature exactly as `docs/guide/install.md` will document (parse `t`/`v1`, recompute over `t + "." + rawBody`, `timingSafeEqual`, reject `|now − t| > 300 s`) and answers 401 when it fails; `startFakeSyslog(o: { tls: … }): Promise<{ port: number; frames: string[]; close(): Promise<void> }>` — parses octet-counted frames by **byte** length across chunk boundaries.

- [ ] **Step 1: Write the failing guard tests:**
```ts
it('a) refuses metadata, link-local, unspecified, multicast; allows RFC 1918', () => {
    for (const ip of ['169.254.169.254', 'fe80::1', '0.0.0.0', '::', '224.0.0.1', 'ff02::1', '::ffff:169.254.169.254']) expect(blockedAddress(ip, true)).not.toBeNull();
    for (const ip of ['10.1.2.3', '192.168.1.10', '172.16.0.5', 'fd00::1']) expect(blockedAddress(ip, false)).toBeNull();
});
it('b) loopback only on a test run', () => {
    expect(blockedAddress('127.0.0.1', false)).toBe('loopback');
    expect(blockedAddress('::1', true)).toBeNull();
});
it('c) a host name that resolves to loopback is refused when loopback is not allowed', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    const err = await new Promise<Error | null>((res) => guardedLookup('localhost', {}, (e) => res(e)));
    expect(err?.message).toMatch(/localhost resolves to (127\.0\.0\.1|::1) \(loopback\)/);
});
it('d) assertOutboundHost rejects a literal metadata IP with a 400', () => {
    expect(() => assertOutboundHost('169.254.169.254')).toThrow(expect.objectContaining({ statusCode: 400 }));
});
```
- [ ] **Step 2: Write the failing webhook tests** (one `makeTlsPair()` per file in `beforeAll`; a second pair for the wrong-CA case):
```ts
it('a) posts a signed JSON array the fake verifies', async () => {
    const r = await postWebhook({ url: fake.url, secret: SECRET, ca_pem: tls.cert }, [event(1), event(2)], { deliveryId: 'd-1' });
    expect(r).toEqual({ ok: true });
    expect(fake.received[0]).toMatchObject({ delivery: 'd-1', signatureOk: true });
    expect(fake.received[0]?.events.map((e) => e.id)).toEqual(['1', '2']);
});
it('b) signBody matches an independent HMAC', () => {
    expect(signBody('k', '[]', 1700000000)).toBe(`t=1700000000,v1=${createHmac('sha256', 'k').update('1700000000.[]').digest('hex')}`);
});
it('c) a wrong secret is a failure of the sink, not a rejection', async () => {
    expect(await postWebhook({ url: fake.url, secret: 'w'.repeat(16), ca_pem: tls.cert }, [event(1)])).toMatchObject({ ok: false, rejected: false, error: expect.stringMatching(/^HTTP 401/) });
});
it('d) 400 / 413 / 422 are rejections; 500 and 429 are failures', async () => { /* respond: () => 422, then 500, then 429 */ });
it('e) a 302 is not followed', async () => {
    // fake answers 302 Location: https://127.0.0.1:<other>/ → { ok:false, rejected:false, error:/redirects are not followed/ }; the other server saw nothing
});
it('f) a pinned CA refuses a certificate it did not sign', async () => {
    expect(await postWebhook({ url: fake.url, secret: SECRET, ca_pem: otherTls.cert }, [event(1)])).toMatchObject({ ok: false, rejected: false });
});
it('g) a hang ends at the timeout as a failure', async () => { /* respond 'hang'; postWebhook(…, { timeoutMs: 300 }) → { ok:false, rejected:false, error:/timed out/ } */ });
```
  `event(n)` builds an `IAuditEvent` with `id: String(n)`.
- [ ] **Step 3:** Run `pnpm -F @atlas/api exec vitest run src/services/outbound-guard.test.ts src/services/log-sink-webhook.test.ts`. Expected: FAIL (modules missing).
- [ ] **Step 4:** Implement the three files.
- [ ] **Step 5:** Run Step 3. Expected: PASS.
- [ ] **Step 6:** Commit `feat(api): outbound address guard and signed HTTPS webhook transport, with TLS test receivers`.

---

### Task 6: Syslog transport (RFC 5424 over TLS, RFC 5425 framing)

**Files:**
- Create: `packages/api/src/services/log-sink-syslog.ts`
- Test: `packages/api/src/services/log-sink-syslog.test.ts`

**Interfaces:**
- Consumes: `DeliveryResult` (Task 5, `log-sink-webhook.ts`), `guardedLookup`, `assertOutboundHost` (Task 5), `startFakeSyslog`, `makeTlsPair`.
- Produces: `syslogMessage(e: IAuditEvent, hostname: string): string` and `syslogFrame(e: IAuditEvent, hostname: string): string` (= `` `${Buffer.byteLength(msg)} ${msg}` ``); `sendSyslog(target: { host: string; port: number; ca_pem: string | null }, events: IAuditEvent[]): Promise<DeliveryResult>` — `tls.connect({ host, port, ca, servername: net.isIP(host) ? undefined : host, lookup: guardedLookup, timeout: TRANSPORT_TIMEOUT_MS })`, write every frame, `end()`, resolve ok on `close` without error; never `rejected`.
- Message, exactly: `<110>1 <created_at> <hostname> atlas - <action> [atlas@32473 id="<id>" user="<user_id or ->" target="<target_type>:<target_id>"] <JSON of the event>` — PRI 110 = facility 13 (log audit) × 8 + severity 6; `hostname` = `os.hostname()` cut to 255 printable ASCII, `-` if empty; SD-PARAM values escape `\`, `"` and `]` with a backslash (RFC 5424 §6.3.3); no BOM.

- [ ] **Step 1: Write the failing tests:**
```ts
it('a) the message is RFC 5424 with the atlas@32473 SD element and the event as JSON', () => {
    const m = syslogMessage({ ...event(7), action: 'team.create', user_id: 'u1', target_type: 'team', target_id: 't"]1' }, 'atlas-1');
    expect(m).toMatch(/^<110>1 2026-03-01T00:00:00\.000Z atlas-1 atlas - team\.create \[atlas@32473 id="7" user="u1" target="team:t\\"\\]1"\] \{/);
    expect(JSON.parse(m.slice(m.indexOf('] {') + 2))).toMatchObject({ id: '7', action: 'team.create' });
});
it('b) the octet count is the UTF-8 byte length', () => {
    const f = syslogFrame({ ...event(1), detail: { name: '語語語' } }, 'h');
    const [len, ...rest] = f.split(' ');
    expect(Number(len)).toBe(Buffer.byteLength(rest.join(' ')));
});
it('c) delivers a batch over TLS that the fake reassembles frame by frame', async () => {
    const r = await sendSyslog({ host: '127.0.0.1', port: fake.port, ca_pem: tls.cert }, [event(1), { ...event(2), detail: { s: '語'.repeat(5000) } }, event(3)]);
    expect(r).toEqual({ ok: true });
    await until(() => fake.frames.length === 3);
    expect(fake.frames.map((f) => /id="(\d+)"/.exec(f)?.[1])).toEqual(['1', '2', '3']);
});
it('d) a CA that did not sign the server is a failure', async () => { /* ca_pem: otherTls.cert → { ok:false, rejected:false, error: /certificate|self.signed|unable to verify/ } */ });
it('e) a closed port is a failure with the socket error', async () => { /* port of a closed server → ok:false, /ECONNREFUSED/ */ });
```
- [ ] **Step 2:** Run `pnpm -F @atlas/api exec vitest run src/services/log-sink-syslog.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run Step 2. Expected: PASS.
- [ ] **Step 5:** Commit `feat(api): RFC 5424 syslog over TLS with octet counting`.

---

### Task 7: Sinks service, routes, drain loop, dead letters, test send

**Files:**
- Create: `packages/api/src/services/log-sinks.ts` (CRUD, backfill, health, dead letters)
- Create: `packages/api/src/services/log-sink-drain.ts` (deliver, drain, timer, test send)
- Create: `packages/api/src/routes/log-sinks.ts`
- Modify: `packages/api/src/server.ts` (register `logSinksRoutes` beside `usersRoutes`)
- Modify: `packages/api/src/services/authz-routes.ts` (after `:330`)
- Modify: `packages/api/src/main.ts:180` (start after `startAgentSchedulerPoller()`), `:243` area in `shutdown` (stop beside `stopAgentSchedulerPoller()`)
- Test: `packages/api/src/services/log-sinks.test.ts` (extend), `packages/api/src/services/log-sink-drain.test.ts`, `packages/api/src/routes/log-sinks.test.ts`
- Docs: `.agents/api-surface.md` (7 endpoints, 5 services, the drain timer), `.agents/architecture.md` (replicas: the drain timer and its lock), `.agents/data-model.md` (field semantics)

**Interfaces:**
- Consumes: Task 1 types and schemas; `toAuditEntry`, `writeAudit` (Task 2, `audit.ts`); `postWebhook`, `sendSyslog`, `assertOutboundHost` (Tasks 5–6); `tryWithAdvisoryLock` (`cluster-lock.ts:65`); `encrypt`/`decrypt` (`crypto.ts:60,69`); `notificationsService.create` (`notifications.ts:288`).
- Produces:
  - `log-sinks.ts`: `type Actor = { user_id: string; ip: string | null }`; `listLogSinks(): Promise<ILogSink[]>`; `createLogSink(input: CreateLogSinkInput, actor: Actor, o?: { maxOutbox?: number }): Promise<ILogSink>`; `updateLogSink(id: string, input: UpdateLogSinkInput, actor: Actor, o?: { maxOutbox?: number }): Promise<ILogSink>`; `deleteLogSink(id: string, actor: Actor): Promise<void>`; `interface ILogSinkTarget { id: string; name: string; kind: LogSinkKind; url: string | null; host: string | null; port: number | null; ca_pem: string | null; secret: string | null; enabled: boolean }`; `loadSinkTarget(id: string): Promise<ILogSinkTarget | null>` (decrypts); `listDeadLetters(id: string): Promise<ILogSinkDeadLetter[]>`; `actOnDeadLetters(id: string, action: 'retry' | 'discard', actor: Actor): Promise<{ count: number }>`; `const MAX_SINKS = 10`; `const MAX_OUTBOX = 1_000_000`.
  - `log-sink-drain.ts`: `const DRAIN_INTERVAL_MS = 5_000`, `BATCH_SIZE = 100`, `DEAD_AFTER = 5`, `SINK_BUDGET_MS = 10_000`; `backoffMs(attempts: number): number` (= `min(3_600_000, 5_000 × 2^(attempts−1))`); `deliver(t: ILogSinkTarget, events: IAuditEvent[]): Promise<DeliveryResult>`; `drainSink(id: string, o?: { maxOutbox?: number; budgetMs?: number }): Promise<void>` (caller holds the lock); `drainAllSinks(): Promise<void>`; `startLogSinkDrain(): void`; `stopLogSinkDrain(): void`; `sendTestEvent(id: string, actor: Actor): Promise<ILogSinkTestResult>`.
  - Routes (`routes/log-sinks.ts`, export `logSinksRoutes`) and their rules:

| Route | Rule | Returns |
|---|---|---|
| `GET /api/admin/log-sinks` | `'org_admin'` | `ILogSink[]` |
| `POST /api/admin/log-sinks` | `orgAdminUser(noRunWrite)` | 201 `ILogSink` |
| `PATCH /api/admin/log-sinks/:id` | `orgAdminUser(noRunWrite)` | `ILogSink` |
| `DELETE /api/admin/log-sinks/:id` | `orgAdminUser(noRunWrite)` | 204 |
| `POST /api/admin/log-sinks/:id/test` | `orgAdminUser(noRunWrite)` | `ILogSinkTestResult` |
| `GET /api/admin/log-sinks/:id/dead-letters` | `'org_admin'` | `ILogSinkDeadLetter[]` |
| `POST /api/admin/log-sinks/:id/dead-letters` | `orgAdminUser(noRunWrite)` | `{ count: number }` |

**Behaviour the tests pin:**
- Create/update: `assertOutboundHost` on the URL's host or the syslog host; `ca_pem` must parse as `X509Certificate` (400 `The CA certificate is not a valid PEM certificate`); an 11th sink is 409 `At most 10 log sinks`; `backfill_from` queues `INSERT … SELECT … WHERE created_at >= $1 ON CONFLICT DO NOTHING` in the same transaction after a count check (400 `That would queue <n> events; the limit is 1,000,000. Pick a later start.`). Audits `log_sink.create` / `.update` / `.delete` with detail `{ name, kind, url | host+port, enabled, backfill_from?, secret_changed? }` — never the secret.
- Drain (per sink): read the head (`dead_at IS NULL ORDER BY audit_id LIMIT 1`); stop if none or `next_attempt_at > now()`; read `head.rejections > 0 ? 1 : 100` live rows joined to `audit_log` and `users` (email); `deliver`; on ok `DELETE` exactly those `(sink_id, audit_id)` pairs and set `last_delivered_at = now()`; on failure update the batch (`attempts + 1`, `next_attempt_at`, `last_error`, and `rejections + 1` if rejected; `dead_at = now()` when the batch was one row, rejected, and `rejections + 1 >= DEAD_AFTER`), set the sink's `last_error`/`last_error_at`, then the cap check: `count(*) >= maxOutbox` → `enabled = false`, `last_error = 'Turned off: 1,000,000 events were waiting. Fix the receiver, then turn the sink back on.'`, `writeAudit({ user_id: null, action: 'log_sink.update', target_type: 'log_sink', target_id, detail: { enabled: false, reason: 'outbox_full' } })`, and notify. Loop while within `budgetMs`.
- `drainAllSinks`: enabled sinks with a due live head, in `created_at` order, each `await tryWithAdvisoryLock(\`atlas:logsink:${id}\`, () => drainSink(id))`, errors logged per sink (`app-log` / stderr like `cluster-lock.ts:38`), never thrown.
- Timer: `setInterval` + a `running` guard + `.unref()`, the pattern at `main.ts:197-208`. Per-replica on purpose (ADR 0041, decision 10's harmless class: a duplicate tick only loses the lock race).

- [ ] **Step 1: Write the failing service tests** (`log-sinks.test.ts`, `describe('sinks')`):
```ts
it('e) the secret is stored encrypted and only secret_set comes back', async () => {
    const s = await createLogSink({ kind: 'webhook', name: 'SIEM', url: 'https://siem.example/in', secret: 's'.repeat(20), enabled: true }, ACTOR);
    expect(s).toMatchObject({ secret_set: true, health: 'new', pending: 0 });
    expect(JSON.stringify(s)).not.toContain('s'.repeat(20));
    const row = await testDb.selectFrom('log_sinks').select('secret_enc').where('id', '=', s.id).executeTakeFirstOrThrow();
    expect(decrypt(row.secret_enc ?? '')).toBe('s'.repeat(20));
    expect(JSON.stringify((await audits('log_sink.create'))[0]?.detail)).not.toContain('sss');
});
it('f) backfill from a timestamp queues older events; without it only new ones', async () => { /* 3 rows at Mar 1/2/3; create with backfill_from Mar 2 → pending 2 (+ the create's own audit row = 3) */ });
it('g) a backfill over the cap is refused', async () => { /* 3 rows; createLogSink({ …, backfill_from: '2026-01-01T00:00:00Z' }, ACTOR, { maxOutbox: 2 }) → 400 /would queue 3 events/; no sink row */ });
it('h) a literal metadata IP and a bad CA PEM are 400s; the 11th sink is a 409', async () => {});
it('i) updating without secret keeps it; disable stops new rows, keeps queued ones', async () => {});
```
  `createLogSink` and `updateLogSink` take an optional third argument `o?: { maxOutbox?: number }` (default `MAX_OUTBOX`), the same seam `drainSink` has.
- [ ] **Step 2: Write the failing drain tests** (`log-sink-drain.test.ts`, real fakes from `_log-receivers.ts`; `drainSink` called directly; `vi.useFakeTimers({ toFake: ['Date'] })` is not used — `next_attempt_at` is compared on the DB clock, so tests set it with SQL):
```ts
it('a) delivers in audit-id order in batches of 100 and deletes only what was accepted', async () => {
    // 250 audit rows; drainSink → fake.received has 3 requests of 100/100/50, ids strictly ascending across them; outbox empty; health ok
});
it('b) a failed batch stays queued with attempts and backoff; the next drain after it is due resends the same ids', async () => {
    // fake respond: n === 0 ? 503 : 200 → after first drain: 1 request, outbox 5 rows attempts 1, next_attempt_at ≈ now()+5s, health failing, last_error /^HTTP 503/
    // UPDATE next_attempt_at = now() → drainSink → second request carries the same ids → outbox empty, health ok
});
it('c) backoff doubles from 5 s and caps at 1 h', () => {
    expect([1, 2, 3, 11, 12, 40].map(backoffMs)).toEqual([5_000, 10_000, 20_000, 3_600_000, 3_600_000, 3_600_000]);
});
it('d) a poison event is isolated and dead-lettered; its neighbours are delivered', async () => {
    // events 1..5; fake answers 422 whenever the body contains id "3", else 200
    // loop drainSink + set next_attempt_at = now() until outbox has no live rows
    // → delivered ids (over all accepted requests) = 1,2,4,5 in order; outbox has only id 3 with dead_at set, rejections 5
    // listDeadLetters → [{ audit_id: '3', attempts: 5, last_error: /^HTTP 422/ }]; actOnDeadLetters('retry') → count 1, row live again with rejections 0
});
it('e) at least once: after a 503 the resend carries byte-identical events (same ids), so a receiver that did store the first copy can dedupe', async () => {});
it('f) at the cap the sink is turned off, audited and org admins are notified', async () => {
    // fake 503; 3 queued; drainSink(id, { maxOutbox: 3 }) → enabled false, last_error starts 'Turned off', audit row log_sink.update {enabled:false, reason:'outbox_full'} user null,
    // notifications row for the org admin with event_type 'log_sink.disabled' and link_url '/admin/audit'; a new writeAudit adds no row for this sink
});
it('g) drainAllSinks: a sink whose lock another session holds is skipped, not waited for', async () => {
    // hold the lock with withAdvisoryLock('atlas:logsink:<id>', () => gate) in the background; drainAllSinks resolves while gate is pending; fake saw nothing
});
it('h) a sink deleted mid-batch does not throw and leaves no rows', async () => {
    // fake respond 'hang' → start drainSink; once fake has the request, deleteLogSink; release → drainSink resolves; outbox count 0; no log_sinks row
});
it('i) syslog sinks drain through sendSyslog in order', async () => {});
it('j) sendTestEvent sends one signed synthetic event and audits log_sink.test, without touching health', async () => {
    // → { ok: true, error: null }; fake event id /^test-/ action 'log_sink.test'; sink last_delivered_at still null
});
```
- [ ] **Step 3: Write the failing route tests** (`routes/log-sinks.test.ts`, pattern of `routes/users.test.ts:1-38`): a member gets 403 on every route; a run token gets 403 on POST/PATCH/DELETE/test (`runAs`, `tests/_auth.ts:88`); create → 201 without `secret` in the body; GET lists `pending`/`dead`; PATCH unknown id → 404; dead-letters POST `{ action: 'drop' }` → 400; `authz-routes.test.ts` still passes (every route classified).
- [ ] **Step 4:** Run `pnpm -F @atlas/api exec vitest run src/services/log-sinks.test.ts src/services/log-sink-drain.test.ts src/routes/log-sinks.test.ts src/services/authz-routes.test.ts`. Expected: FAIL.
- [ ] **Step 5:** Implement the three files, the authz rows, server registration and main.ts wiring.
- [ ] **Step 6:** Run Step 4. Expected: PASS.
- [ ] **Step 7:** Docs. Commit `feat(api): log sinks — admin routes, ordered at-least-once drain under a per-sink lock, dead letters, test send`.

---

### Task 8: Admin → Audit — "Log streaming" section

**Files:**
- Modify: `packages/web/src/api/api.ts` (`api.admin.logSinks`)
- Create: `packages/web/src/hooks/useLogSinks.ts`
- Create: `packages/web/src/pages/AdminLogStreaming.tsx` (the section, its add/edit dialog, its dead-letter dialog)
- Modify: `packages/web/src/pages/AdminAudit.tsx` (render `<AdminLogStreaming />` between the header and the table)
- Test: `packages/web/src/pages/AdminLogStreaming.test.tsx`
- Create: `e2e/flows/log-streaming.spec.ts`
- Docs: `.agents/pages/41-admin-audit.md`, `.agents/routes-map.md` (the page's endpoints)

**Interfaces:**
- Consumes: the Task 7 routes; Task 1 types; `CreateLogSinkInput`, `UpdateLogSinkInput`.
- Produces: `api.admin.logSinks = { list(), create(d: CreateLogSinkInput), update(id, d: UpdateLogSinkInput), remove(id), test(id): Promise<ILogSinkTestResult>, deadLetters(id), actOnDeadLetters(id, action: 'retry' | 'discard') }`; hooks `useLogSinks()` (query key `['admin','log-sinks']`, `refetchInterval: 10_000` while the page is open so health moves without SSE), `useCreateLogSink()`, `useUpdateLogSink()`, `useDeleteLogSink()`, `useTestLogSink()`, `useLogSinkDeadLetters(id | null)`, `useActOnDeadLetters()`; each mutation invalidates `['admin','log-sinks']`.

**UI (copy fixed here):**
- Section title `Log streaming` (`variant="h4"`), caption `Send every audit event to your SIEM as it happens: an HTTPS webhook or syslog over TLS.`; primary green button `Add sink`.
- Empty: `No sinks yet. Events are kept in the audit log either way.`
- Table columns: Name · Target (mono: the URL, or `host:port`) · Status chip (`ok` → `Delivering`, `failing` → `Failing`, `off` → `Off`, `new` → `No events yet`) · Last delivered (mono, relative) · Waiting (mono `pending`, plus `· <dead> dead` linking to the dead-letter dialog) · actions: `Send test event` (`send` icon), Edit, Turn off / Turn on, Delete (confirm). A failing row shows `last_error` under the chip in caption text.
- Dialog fields: Name; Kind (Webhook / Syslog, create only); Webhook: URL, Signing secret (write-only, `password` type, helper `Leave empty to keep the saved secret` on edit, `At least 16 characters` on create); Syslog: Host, Port (6514); both: CA certificate (PEM, multiline, optional, helper `Only certificates signed by this CA are trusted`); Start from: radio `Now` / `A date and time` with `<TextField type="datetime-local">` → `backfill_from` as ISO.
- Test result: toast `Test event delivered` or `Test failed: <error>`.
- Dead letters dialog: table (id, action, when, attempts, last error), buttons `Retry all` and `Discard all`.

- [ ] **Step 1: Write the failing tests:**
```ts
it('lists sinks with their health, target and waiting counts', async () => { /* mock list → 2 sinks (ok webhook, failing syslog with last_error 'ECONNREFUSED' and dead 2) → texts 'Delivering', 'Failing', 'ECONNREFUSED', 'logs.corp:6514', '· 2 dead' */ });
it('adds a webhook sink from now, never echoing the secret', async () => { /* fill, Save → create called with {kind:'webhook', name, url, secret, enabled:true} and no backfill_from */ });
it('adds a syslog sink from a date and time', async () => { /* choose A date and time, 2026-03-01T09:30 → backfill_from === new Date('2026-03-01T09:30').toISOString(), port 6514 */ });
it('editing without typing a secret leaves it out of the PATCH', async () => {});
it('Send test event toasts the result', async () => { /* test → {ok:false,error:'HTTP 401: bad signature'} → 'Test failed: HTTP 401: bad signature' */ });
it('dead letters can be retried', async () => {});
it('shows the API error inline when save is refused', async () => { /* create rejects 400 'example.com resolves to …' → Alert in dialog */ });
```
- [ ] **Step 2:** Run `pnpm -F @atlas/web exec vitest run src/pages/AdminLogStreaming.test.tsx src/pages/AdminAudit.test.tsx`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run Step 2. Expected: PASS. Run `pnpm -F @atlas/web build` and the bundle budget check (`AdminAudit` is lazy; the section adds to its route chunk only).
- [ ] **Step 5: e2e** `e2e/flows/log-streaming.spec.ts` (serial; fakes from `../../packages/api/tests/_log-receivers.js` on port 0; the e2e API already has `ATLAS_E2E=1`, so loopback targets are allowed, `e2e/global-setup.ts:308`): in a browser as admin, Add sink → webhook to the fake's `https://127.0.0.1:<port>/hook` with the CA pasted, from Now → row `No events yet`; Send test event → toast `Test event delivered`, fake has one signed `test-…` event. Create a team through `apiPost(request, '/api/admin/teams', { name: 'W8 stream probe' })` → within 15 s the fake has an event with `action: 'team.create'`, `signatureOk: true`, and its `id` equals the newest `team.create` row in `audit_log` (`sql(...)`, `e2e/helpers/db.ts`); the row shows `Delivering`. Add a syslog sink to the TLS fake with the CA → the next audited action arrives as one octet-counted frame with `atlas@32473`. Stop the webhook fake → the next event leaves the row `Failing` with an error; restart it on the same port → the event arrives (at least once). Cleanup: delete both sinks and the team. Run `pnpm e2e e2e/flows/log-streaming.spec.ts --project=chromium`. Expected: PASS.
- [ ] **Step 6:** Docs. Commit `feat(web): Log streaming on Admin → Audit — sinks, health, test send, dead letters`.

---

### Task 9: Transcript and run-log export gaps

**Files:**
- Modify: `packages/api/src/services/workflow-run-events.ts` (add a reader)
- Modify: `packages/api/src/services/transcript-search.ts:137-179` (`taskTranscriptZip` / `buildTaskZip`)
- Modify: `packages/api/src/routes/tasks.ts:42-57` (the 404 copy)
- Modify: `packages/api/src/routes/cli-sessions.ts:1359-1389` (`?download=1`)
- Modify: `packages/web/src/api/api.ts:1363` area (`api.cli.sessions.transcriptDownloadUrl`)
- Modify: `packages/web/src/pages/TerminalHistory.tsx` (Download button)
- Test: `packages/api/src/routes/tasks.test.ts:414-470`, `packages/api/src/routes/cli-sessions.test.ts` (or the file that already covers the transcript route — `grep -l "sessions/.*transcript" packages/api/src/routes/*.test.ts`), `packages/web/src/pages/TerminalHistory.test.tsx`
- Create: `e2e/flows/transcript-export.spec.ts`
- Docs: `.agents/pages/07-task-detail.md` (zip contents), `.agents/pages/25-terminal-history.md` (Download), `.agents/api-surface.md`

**Interfaces:**
- Consumes: `listGateResultsForRun(runId)` (`services/run-gate-results.ts:86`), `safeFileName` (`transcript-search.ts:123`), `auditFrom`.
- Produces: `listRunEvents(runId: string): Promise<Array<{ id: string; kind: 'parked' | 'resumed'; item_id: string | null; node_id: string | null; reason: string | null; park_kind: WorkflowParkKind | null; created_at: string }>>` (oldest first) in `workflow-run-events.ts`. The zip gains, for every `workflow_runs` row whose `item_id` is the Task or one of its Sub-tasks (oldest first), `run-<safe id>-events.json` and `run-<safe id>-checks.json` (pretty JSON arrays), and `manifest.json` gains `workflow_runs: [{ run_id, item_id, status, events_file, checks_file }]`. `'empty'` now means no transcripts **and** no workflow runs; their bytes count toward the 50 MB cap. The route's 404 copy becomes `Nothing stored for this Task yet`. Terminal: `GET /api/cli/sessions/:id/transcript?download=1` → `application/x-ndjson; charset=utf-8`, `attachment; filename="terminal-<safe id>.jsonl"`, body = the stored JSONL, audited `transcript.export` `{ type: 'cli_session', id }` with `{ bytes }`; without `download` the response is unchanged. Access stays `ownCliSession` (`authz-routes.ts:209-215, 401`).

- [ ] **Step 1: Write the failing tests.** In `tasks.test.ts` (same describe; seed a `workflows` row, `workflow_runs` rows for ATL-1 and ATL-2, one `workflow_run_events` park row and one `run_gate_results` row on the ATL-1 run):
```ts
it('g) the zip carries each workflow run’s events and checks, named in the manifest', async () => {
    const zip = await JSZip.loadAsync((await get(view, '/api/tasks/ATL-1/transcripts')).rawPayload);
    expect(Object.keys(zip.files)).toEqual(expect.arrayContaining(['run-wr-1-events.json', 'run-wr-1-checks.json', 'run-wr-2-events.json', 'run-wr-2-checks.json']));
    const events = JSON.parse(await zip.file('run-wr-1-events.json')!.async('string')); // non-null: asserted in the list above
    expect(events).toEqual([expect.objectContaining({ kind: 'parked', park_kind: 'question' })]);
    const checks = JSON.parse(await zip.file('run-wr-1-checks.json')!.async('string')); // non-null: asserted above
    expect(checks[0]).toMatchObject({ verdict: 'pass', script_id: 's1' });
    const manifest = JSON.parse(await zip.file('manifest.json')!.async('string')); // non-null: always written
    expect(manifest.workflow_runs.map((r: { run_id: string }) => r.run_id)).toEqual(['wr-1', 'wr-2']);
});
it('h) a Task with a workflow run but no transcript still exports', async () => { /* ATL-4 + a workflow run → 200, files are the two run-… json plus manifest */ });
```
  Update `f)` to the new copy. Terminal route: `?download=1` returns the JSONL as an attachment and writes one `transcript.export` row; plain GET writes none; another user's session is 404 with `download=1` too. Web: `TerminalHistory` shows a `Download` link (`href` ends `/cli/sessions/<id>/transcript?download=1`, `download` attribute) once the transcript has content, and none while loading or when empty.
- [ ] **Step 2:** Run `pnpm -F @atlas/api exec vitest run src/routes/tasks.test.ts <terminal route test file>` and `pnpm -F @atlas/web exec vitest run src/pages/TerminalHistory.test.tsx`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run Step 2. Expected: PASS.
- [ ] **Step 5: e2e** `e2e/flows/transcript-export.spec.ts`: (a) open `/terminal/${SEEDED_CLOSED_SESSION_ID}/history` (`e2e/fixtures/seed-ids.ts`), click Download → file `terminal-e2e-seed-session-closed.jsonl` containing `There is one file: README.md.`; (b) create a workflow (`chainGraph` of one agent step, AI off) and a Task, start it, wait for `completed`, then `request.get('/api/tasks/<id>/transcripts')` → 200 and the zip bytes contain the file names `run-<runId>-events.json` and `run-<runId>-checks.json` (zip local headers store names uncompressed, so `buffer.includes(name)` needs no unzip dependency). Clean up the Task and workflow. Run `pnpm e2e e2e/flows/transcript-export.spec.ts --project=chromium`. Expected: PASS.
- [ ] **Step 6:** Docs. Commit `feat: Task export carries run events and checks; terminal transcripts download`.

---

### Task 10: Survives a replica kill

**Files:**
- Modify: `packages/api/tests/runner-e2e/two-replicas.e2e.ts` (new last case)
- Docs: `.agents/release-readiness.md` (E3 text)

**Interfaces:**
- Consumes: `startB` (`two-replicas.e2e.ts`, local), `startLogSinkDrain` / `stopLogSinkDrain` (Task 7), `startFakeWebhook`, `makeTlsPair` (Task 5), `createLogSink` via A's HTTP API.

- [ ] **Step 1: Write the case** (A, this process, does **not** start the drain until B is dead; B is a real `main.ts`, which does):
```ts
it('f) an audit event reaches the webhook once the replica delivering it is killed', async () => {
    const b2 = await startB(await freePort(), frontUrl);          // a fresh B: case e killed the first
    let first = true;
    const hook = await startFakeWebhook({ secret: SECRET, tls, respond: () => (first ? ((first = false), 'hang') : 200) });
    await fetch(`${aUrl}/api/admin/log-sinks`, post({ kind: 'webhook', name: 'kill-test', url: hook.url, secret: SECRET, ca_pem: tls.cert }, adminCookie));
    await fetch(`${aUrl}/api/admin/teams`, post({ name: 'survives a replica' }, adminCookie));
    const id = await auditIdOf('team.create', 'survives a replica');
    await until(() => hook.received.length === 1, 30_000);      // B holds the sink lock and the request hangs
    b2.kill(); await b2.exited;
    startLogSinkDrain();                                         // A takes the freed lock on its next tick
    await until(() => hook.received.some((r, i) => i > 0 && r.signatureOk && r.events.some((e) => e.id === id)), 30_000);
    expect(await outboxCount()).toBe(0);
    stopLogSinkDrain();
});
```
  `auditIdOf` / `outboxCount` are small `testDb` helpers in the file; `post`/`adminCookie`/`frontUrl` are the file's existing ones (use whatever names it already has).
- [ ] **Step 2:** Run `pnpm -F @atlas/api exec vitest run -c vitest.runner-e2e.config.ts tests/runner-e2e/two-replicas.e2e.ts`. Expected: FAIL before Task 7's `main.ts` wiring is present, PASS after. A failure after Task 7 is a bug in Task 7's files; fix it there with a unit test, not here.
- [ ] **Step 3:** Update E3 in `.agents/release-readiness.md` (`…and an audit event reaches its webhook after the replica delivering it is killed`). Commit `test(api): an audit event survives the replica delivering it being killed`.

---

### Task 11: Guide, checklists, gates

**Files:**
- Modify: `docs/guide/install.md` (new `## 7b. Streaming the audit log` after `7a`, `:291`)
- Modify: `docs/guide/pilot-checklist.md` (new `## P9 Your SIEM` before the closing paragraph; "P1–P8" → "P1–P9")
- Modify: `.agents/functional-checklist.md` (golden-path row), `.agents/release-readiness.md` (section 6 rows, Last run)
- Modify: `.agents/coming-soon.md` only if a "log streaming" stub row exists (`grep -n -i "stream\|siem" .agents/coming-soon.md`; remove it if so)

- [ ] **Step 1: `install.md` §7b**: what a sink is; webhook headers and body; the receiver check as a ~15-line Node snippet (the same algorithm `startFakeWebhook` uses: split `t=`/`v1=`, `createHmac('sha256', secret).update(`${t}.${rawBody}`)`, `timingSafeEqual`, refuse if older than 5 minutes) and one line each for Splunk HEC / Datadog HTTP intake via the webhook; dedupe on event `id`, order by `id`; syslog: port 6514, RFC 5425 framing, the exact message layout from Task 6, PEN `32473` is the documentation PEN; CA pinning; which addresses Atlas refuses and that private ranges are allowed; backfill; the 1M cap and the admin notification; syslog's TLS-close delivery guarantee; throughput ceiling (Decision 10).
- [ ] **Step 2: Checklists.** Functional checklist: the next free `G` number, row `An audit event reaches a webhook and a TLS syslog receiver, signed, and survives a replica kill` | admin | `the webhook receives a valid X-Atlas-Signature and the event id equals the audit row id; syslog receives one RFC 5425 frame with atlas@32473; killing the delivering replica still delivers` | `e2e/flows/log-streaming.spec.ts`, `two-replicas.e2e.ts` case f, `log-sink-drain.test.ts`, `log-sink-webhook.test.ts`, `log-sink-syslog.test.ts`. Release readiness section 6, three rows: **Audit export (CSV / NDJSON, filters)** — `audit.test.ts`, `users.test.ts`, `AdminAudit.test.tsx`, `e2e/pages/admin-audit.spec.ts` | open the CSV in Excel: a cell `=1+1` shows as text. **Log streaming (ADR 0045)** — the G-row tests | point a sink at the customer's real SIEM (P9). **Transcript export gaps** — `tasks.test.ts` g–h, `TerminalHistory.test.tsx`, `e2e/flows/transcript-export.spec.ts` | export a Task that parked once: its zip has the park in `run-…-events.json`. Pilot P9: send to the customer's SIEM over both kinds, with their CA; pass when the events are searchable there and a receiver outage of 10 minutes loses nothing.
- [ ] **Step 3: Gates.** Run every gate in `.agents/release-readiness.md` once: S1–S3 (`pnpm -r typecheck`, `pnpm lint`, `pnpm knip`), U1–U5 with coverage floors, B1–B2, E1 `pnpm e2e` (serially, its own ports; never touch 4100/4101), E3 `pnpm -F @atlas/api test:runner-e2e`, E4 `scripts/docker-drill.sh` (the upgrade step applies migration NNN). Expected: all green. Record them in "Last run" with the branch and commit.
- [ ] **Step 4:** Commit `docs: Wave 8 — install guide §7b, pilot P9, golden-path row, release-readiness rows and last run`.

---

## Self-review notes

- Spec coverage: item 1 → Tasks 2–3; item 2 → Tasks 4, 7, 10; item 3 → Tasks 5, 11 (receiver docs); item 4 → Task 6; item 5 → Task 8; item 6 → Task 9; shared → Task 1; ADR 0045 → Task 1; golden-path row and pilot rows → Task 11.
- Names used across tasks: `IAuditEvent`, `IAuditFilter`, `toAuditEntry`, `DeliveryResult`, `ILogSinkTarget`, `postWebhook`, `sendSyslog`, `drainSink`, `drainAllSinks`, `startLogSinkDrain`, `stopLogSinkDrain`, `sendTestEvent`, `startFakeWebhook`, `startFakeSyslog`, `makeTlsPair`, `listRunEvents`.
