# Atlas Enterprise P0 — Foundations Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Turn the single-Owner API into a session-authenticated multi-user server: new schema baseline, first-boot setup, local + OIDC login, a global principal hook, master-key crypto, audit log, web /setup + /login, and a one-origin Docker image.

**Architecture:** A global Fastify `onRequest` hook resolves exactly one principal per request (`user` from an HttpOnly session cookie, or `run` from an HMAC-signed run token in `Authorization: Bearer`) or answers 401. Writes from cookie principals must carry an `Origin` equal to `ATLAS_PUBLIC_URL`. Agents still run on the server in P0; each agent run gets a run token that the in-process MCP host and `.atlas/scripts` forward.

**Tech Stack:** Fastify 5, Kysely + Knex on Postgres 16, `node:crypto` (scrypt, HKDF, HMAC, AES-GCM), `openid-client` v6 (new), `@fastify/static` (new), React + MUI + TanStack Query, vitest.

**Spec:** `docs/superpowers/specs/2026-10-27-atlas-enterprise.md` (§3, §6, §10, §11.1), ADR `docs/adr/0032-atlas-enterprise-multi-user.md`. Owner rulings for P0 (2026-10-27): run token pulled into P0; personal prefs on `users` now; `notifications.user_id` nullable until P2; `org_settings.workspace_path` interim until P3; `team_config`/`team_managed` dropped in P0.

## Global Constraints

- No `org_id` column anywhere. The database is the tenant boundary.
- Fresh install, no migration from single-user data: squash to a new `001_baseline` (ADR 0019/0025 pattern); old `002`–`019` migrations are deleted.
- Passwords: `crypto.scrypt`, no new dependency.
- Session cookie: `HttpOnly; Secure; SameSite=Lax; Path=/`, 12 h idle timeout, 7 d max. Logout deletes the row. Only a SHA-256 hash of the token is stored (`sessions.id_hash`).
- OIDC: authorization code + PKCE via `openid-client`. JIT provisioning only for an allowed email domain. Admin group claim re-evaluated on every login.
- CSRF: `SameSite=Lax` + `Origin` check against the configured public URL on writes.
- Deleted: `ATLAS_MCP_TOKEN`, `ATLAS_MCP_TOKEN_OPEN`, `ATLAS_LAN_ACCESS`, `utils/lan-origins.ts`, the `Sec-Fetch-Site` logic, `plugins/mcp-auth.ts`, `services/request-actor.ts`.
- New env vars (each added to the settings/env schema in `@atlas/shared`): `ATLAS_MASTER_KEY` (base64 of 32 bytes), `ATLAS_PUBLIC_URL` (default `http://localhost:4000`), `ATLAS_BIND_HOST` (default `127.0.0.1`; `0.0.0.0` in the container).
- Audit log is append-only (DB trigger rejects UPDATE/DELETE). Never log secret values.
- Out of scope: licensing (P1, wizard step is a stub), project roles/filtering + `services/authz.ts` beyond `requireOrgAdmin` (P2), runner tables and `runner_id` columns (P3).
- API JSON stays snake_case; no default exports; no `any` without a WHY comment; every changed behaviour updates `.agents/` in the same commit.
- `pnpm gate` green before done.

## Review Focus

1. **Expired / idle session reused** — a cookie past 12 h idle or 7 d max must 401 and its row must be gone; tested in Task 4.
2. **Setup raced or replayed** — two concurrent `POST /api/setup` with the right token: exactly one 201, the other 409; a replay after success 409; tested in Task 7.
3. **Cross-site write with a valid cookie** — `Origin` absent or foreign on POST/PATCH/DELETE/WS-upgrade → 403 even though the session is valid; tested in Task 5.
4. **OIDC user from a non-allowed domain, unverified email matching the break-glass admin, or a deactivated user** — no row created, no takeover, redirect to `/login?error=…`; tested in Task 9.
5. **Run token after its run ended, or forged** — 401 once `agent_runs.status` is terminal, and on any signature/exp mismatch; tested in Task 6.

---

## File Structure

API (`packages/api/src/`)
- `db/migrations/001_baseline.sql|.ts` — regenerated baseline (only migration left).
- `db/types.ts` — Kysely `DB` interface, regenerated to match.
- `services/crypto.ts` — AES-GCM keyed from `ATLAS_MASTER_KEY`; `deriveSubkey(label)`.
- `services/passwords.ts` — scrypt hash/verify.
- `services/sessions.ts` — session create/resolve/delete + cookie helpers.
- `services/users.ts` — user lookup/create/JIT upsert, public-shape mapper.
- `services/audit.ts` — `writeAudit`.
- `services/principal.ts` — global hook, Origin check, `actingUserId`, `requireOrgAdmin`.
- `services/run-token.ts` — mint/verify run tokens.
- `services/setup.ts` — setup token + `completeSetup`.
- `services/oidc.ts` — discovery cache, start, callback, JIT.
- `services/org-settings.ts` — replaces `services/settings.ts` (org part); `services/user-preferences.ts` — personal part.
- `routes/auth.ts` — `/api/auth/*`, `/api/setup*`, `/api/admin/sso`.
- `routes/settings.ts` — re-pointed to org settings + preferences.
- `plugins/static-web.ts` — serves `packages/web/dist` + SPA fallback when present.
- Deleted: `plugins/mcp-auth*.ts`, `utils/lan-origins*.ts`, `services/request-actor.ts`, `services/team-config*.ts`, `routes/team-config*.ts`, `routes/settings` onboard route.
- `tests/_auth.ts` — `buildTestApp`, `TEST_ORIGIN`, `createTestUser`.

Shared (`packages/shared/src/`) — types `IUser`, `IOrgSettings`, `IUserPreferences`, `IAuditEntry`, `ISetupStatus`, `IAuthConfig`; schemas `SetupSchema`, `LoginSchema`, `SsoConfigSchema`, `UpdateOrgSettingsSchema`, `UpdatePreferencesSchema`; delete `ISettings`, `ITeamConfig`, `team_managed` fields; env schema gains the three vars and loses the deleted ones; `ApiErrorKind` gains `'forbidden'` if absent.

MCP (`packages/mcp/src/`) — `config.ts`/`api-client.ts`: `mcpToken` → `bearerToken`, sent as `Authorization: Bearer` on every request; `http-handler.ts` takes the bearer from each inbound request.

Web (`packages/web/src/`) — `pages/Setup.tsx`, `pages/Login.tsx`, `components/AuthGate.tsx`, `components/UserMenu.tsx`, `hooks/useAuth.ts`; `api/api.ts` gains `auth`/`setup`/`settings` splits and a global 401 redirect; delete `pages/Onboarding*`, `pages/settings/TeamConfigTab*`, `hooks/useTeamConfig.ts`.

Root — `Dockerfile`, `.dockerignore`, `scripts/setup-env.{sh,ps1}` (generate master key, drop MCP token), `e2e/global-setup.ts` + `e2e/helpers/api.ts` (setup + login, storageState).

---

### Task 1: New schema baseline

**Files:**
- Modify: `packages/api/src/db/migrations/001_baseline.sql`, `001_baseline.ts` (header comment: squash date 2026-10-27, Enterprise P0)
- Delete: `packages/api/src/db/migrations/002_*.ts` … `019_*.ts`, `park-kind-backfill.test.ts`, `workflows-migration.test.ts`, and any `migrations.test.ts` cases that target a deleted migration
- Modify: `packages/api/src/db/types.ts`, `packages/api/tests/_pg-db.ts` (TRUNCATE list), `packages/api/src/db/hot-path-indexes.test.ts`
- Test: `packages/api/src/db/migrations.test.ts`

**Interfaces:**
- Produces (tables, exact columns):
  - `users(id text PK, email text UNIQUE NOT NULL (stored lowercased), display_name text NOT NULL, accent_color text NOT NULL DEFAULT '#2E2E2E', oidc_subject text UNIQUE NULL, password_hash text NULL, org_role text NOT NULL CHECK in ('admin','member'), status text NOT NULL DEFAULT 'active' CHECK in ('active','deactivated'), last_login_at timestamptz NULL, created_at timestamptz NOT NULL DEFAULT now(), notify_provider text NOT NULL DEFAULT 'telegram' CHECK in ('telegram','teams'), notify_token_enc text NULL, notify_chat_id text NULL, notify_webhook_enc text NULL, notify_event_toggles jsonb NOT NULL DEFAULT '{}', notify_last_test_ok integer NULL, notify_endpoint_label text NULL, quiet_hours_from text NULL, quiet_hours_to text NULL, quiet_hours_enabled integer NOT NULL DEFAULT 0, timezone text NULL, terminal_idle_notify_seconds integer NOT NULL DEFAULT 300)` — `notify_last_test_ok`/`notify_endpoint_label` carry today's settings columns of the same purpose.
  - `sessions(id_hash text PK, user_id text NOT NULL FK users ON DELETE CASCADE, created_at, last_seen_at, expires_at timestamptz NOT NULL, ip text NULL, user_agent text NULL)`, index on `user_id`.
  - `project_members(project_id FK projects ON DELETE CASCADE, user_id FK users ON DELETE CASCADE, role text CHECK in ('admin','member','viewer'), PK(project_id,user_id))`.
  - `org_settings(id smallint PK CHECK id=1, org_name text NOT NULL DEFAULT '', public_url text NULL, scheduling_timezone text NOT NULL DEFAULT 'UTC', license text NULL, license_status text NULL, install_id text NULL, oidc_issuer text NULL, oidc_client_id text NULL, oidc_client_secret_enc text NULL, oidc_allowed_domains text[] NOT NULL DEFAULT '{}', oidc_admin_group text NULL, local_login_enabled boolean NOT NULL DEFAULT true, vapid_public_key text NULL, vapid_private_key_enc text NULL, guardrails_published_at timestamptz NULL, workspace_path text NOT NULL DEFAULT '', created_at, updated_at)` + seeded singleton row. `settings` table dropped.
  - `audit_log(id bigserial PK, user_id text NULL FK users ON DELETE SET NULL, runner_id text NULL, action text NOT NULL, target_type text NULL, target_id text NULL, detail jsonb NOT NULL DEFAULT '{}', ip text NULL, created_at timestamptz NOT NULL DEFAULT now())`, index `(created_at DESC)`, plus trigger `audit_log_append_only` raising on UPDATE/DELETE.
  - Added user FKs (all `text NULL REFERENCES users(id) ON DELETE SET NULL` unless noted): `items.owner_user_id`, `items.reporter_user_id`, `comments.author_user_id`, `issue_events.actor_user_id`, `notifications.user_id` (nullable, ON DELETE CASCADE), `push_subscriptions.user_id NOT NULL ON DELETE CASCADE`, `reminders.user_id NOT NULL ON DELETE CASCADE`, `scratch_pad.user_id NOT NULL ON DELETE CASCADE`, `cli_sessions.user_id`, `workflows.run_as_user_id`, `workflow_runs.started_by_user_id`, `agent_runs.triggered_by_user_id`, `agent_prompt_versions.edited_by_user_id` (replaces `edited_by`), `jira_sources.owner_user_id`, `published_workflows.published_by_user_id`.
  - Dropped: `team_config` table, every `team_managed` column.
  - Seed rows kept: `cli_models`, `roles`, `guardrail_rules`; `org_settings` singleton.

- [ ] **Step 1: Write failing test** in `migrations.test.ts`: `it('baseline creates the enterprise P0 tables and drops single-user ones')` asserting via `information_schema` that `users, sessions, project_members, org_settings, audit_log` exist, `settings` and `team_config` do not, no column named `team_managed` or `org_id` exists, `scratch_pad.user_id` is `is_nullable='NO'`, `notifications.user_id` is `'YES'`, and `select count(*) from org_settings` = 1. Second test `it('audit_log rejects UPDATE and DELETE')`: insert a row, expect `update audit_log set action='x'` and `delete from audit_log` to reject.
- [ ] **Step 2: Run** `pnpm -F @atlas/api exec vitest run src/db/migrations.test.ts` → FAIL (tables missing).
- [ ] **Step 3: Regenerate the baseline.** On a scratch DB in `atlas-postgres` apply current migrations, then apply a scratch SQL with the changes above, then dump with the two-pass recipe in `001_baseline.ts` (strip `\restrict`, column-0 `SET`, `set_config`). Delete `002`–`019`. Update `types.ts` by hand to match (new interfaces `Users`, `Sessions`, `ProjectMembers`, `OrgSettings`, `AuditLog`; remove `Settings`, `TeamConfig`, `team_managed`). Add `users, sessions, project_members, audit_log, org_settings` handling to `TRUNCATE_TABLES` (org_settings: re-seed singleton after truncate, the way the old settings singleton was handled — check `_pg-db.ts`).
- [ ] **Step 4: Verify** the regenerated file by running `run-migrations.ts latest` against a second clean DB and diffing both `pg_dump --schema-only` outputs (empty diff). Then the migrations test → PASS. `pnpm -F @atlas/api typecheck` will fail in services still reading `settings`/`team_config`; that is expected and resolved in Tasks 2/10 — do not commit yet if the package must typecheck per commit; otherwise commit with the next task. (Recommended: commit Tasks 1+2+10 schema-dependent code together as the first green commit.)
- [ ] **Step 5:** Update `.agents/data-model.md` (new entities, dropped settings/team_config, added columns) and `.agents/api-surface.md` (migrations index: single baseline). Commit `feat(db): enterprise P0 schema baseline`.

### Task 2: Shared types, schemas and env schema (approved by ADR 0032)

**Files:**
- Modify: `packages/shared/src/types/index.ts`, `packages/shared/src/schemas/index.ts`, `packages/shared/src/workflows/index.ts` (team_managed), the shared env/settings-schema file (find with `grep -rn ATLAS_LAN_ACCESS packages/shared/src`)
- Test: `packages/shared/src/schemas/auth.test.ts` (new)

**Interfaces:**
- Produces:
  - `type OrgRole = 'admin' | 'member'`; `type UserStatus = 'active' | 'deactivated'`
  - `interface IUser { id; email; display_name; accent_color; org_role: OrgRole; status: UserStatus; has_password: boolean; has_sso: boolean; last_login_at: string | null; created_at }`
  - `interface IOrgSettings { org_name; public_url: string | null; scheduling_timezone; workspace_path; local_login_enabled: boolean; oidc_issuer: string | null; oidc_client_id: string | null; oidc_client_secret_set: boolean; oidc_allowed_domains: string[]; oidc_admin_group: string | null; guardrails_published_at: string | null; ai_enabled: boolean }`
  - `interface IUserPreferences { notify_provider: ExternalNotificationProvider; notify_token_set: boolean; notify_chat_id: string | null; notify_webhook_set: boolean; notify_event_toggles: Record<string, boolean>; notify_last_test_ok: number | null; notify_endpoint_label: string | null; quiet_hours_from: string | null; quiet_hours_to: string | null; quiet_hours_enabled: boolean; timezone: string | null; terminal_idle_notify_seconds: number }`
  - `interface IAuditEntry { id: string; user_id: string | null; runner_id: string | null; action: AuditAction; target_type: string | null; target_id: string | null; detail: Record<string, unknown>; ip: string | null; created_at: string }`; `type AuditAction = 'auth.login' | 'auth.logout' | 'setup.complete' | 'sso.update'` (P1+ extend it)
  - `interface ISetupStatus { needs_setup: boolean }`; `interface IAuthConfig { local_login_enabled: boolean; oidc_enabled: boolean; org_name: string }`
  - `SsoConfigSchema = z.object({ issuer: z.url(), client_id: z.string().min(1), client_secret: z.string().min(1), allowed_domains: z.array(z.string().min(1)).min(1), admin_group: z.string().min(1) })`
  - `SetupSchema = z.object({ setup_token: z.string().min(1), admin: z.object({ email: z.email(), display_name: z.string().min(1).max(100), password: z.string().min(12).max(256) }), org_name: z.string().min(1).max(200), scheduling_timezone: z.string().min(1), oidc: SsoConfigSchema.optional() })`
  - `LoginSchema = z.object({ email: z.email(), password: z.string().min(1).max(256) })`
  - `UpdateOrgSettingsSchema` (partial of org_name, scheduling_timezone, workspace_path, local_login_enabled); `UpdatePreferencesSchema` (partial of the writable prefs; token/webhook as plaintext strings, `null` clears)
  - Delete `ISettings`, `ITeamConfig`, every `team_managed` field and schema key, and the onboarding schema. `ApiErrorKind` includes `'unauthorized'` and `'forbidden'`.
  - Env schema: add `ATLAS_MASTER_KEY` (secret), `ATLAS_PUBLIC_URL`, `ATLAS_BIND_HOST`; remove `ATLAS_MCP_TOKEN`, `ATLAS_MCP_TOKEN_OPEN`, `ATLAS_LAN_ACCESS`.

- [ ] **Step 1: Failing test** `auth.test.ts`: `SetupSchema` rejects an 11-char password, accepts 12; `SsoConfigSchema` rejects `allowed_domains: []`; `LoginSchema` rejects a non-email.
- [ ] **Step 2: Run** `pnpm -F @atlas/shared exec vitest run src/schemas/auth.test.ts` → FAIL.
- [ ] **Step 3: Implement** the types/schemas above; remove the deleted ones.
- [ ] **Step 4: Run** → PASS; `pnpm -F @atlas/shared typecheck` PASS.
- [ ] **Step 5:** Commit together with Task 1 (see Task 1 Step 4).

### Task 3: `ATLAS_MASTER_KEY` crypto

**Files:**
- Modify: `packages/api/src/services/crypto.ts`, `crypto.test.ts`; `packages/api/vitest.config.ts` (env `ATLAS_MASTER_KEY` = fixed test key, `ATLAS_PUBLIC_URL='http://localhost:4000'`); `packages/api/src/main.ts` (fail boot when the key is missing/invalid); `scripts/setup-env.sh`, `scripts/setup-env.ps1` (generate `ATLAS_MASTER_KEY` if absent; stop writing `ATLAS_MCP_TOKEN`); `.env.example`

**Interfaces:**
- Produces: `encrypt(plain: string): string`, `decrypt(b64: string): string` (same wire format `iv|tag|ct` base64), `deriveSubkey(label: string): Buffer` (HKDF-SHA256, salt `'atlas-master-key-v1'`, info = label, 32 bytes), `assertMasterKey(): void` (throws `Error('ATLAS_MASTER_KEY must be base64 of exactly 32 bytes')`). `dataDir()` stays (Jira attachments). Machine-id code and `workspace.key` handling deleted.

- [ ] **Step 1: Failing tests**: round-trip; decrypt with a different `ATLAS_MASTER_KEY` throws; `assertMasterKey` throws for unset, for `'short'`, and for base64 of 31 bytes; `deriveSubkey('a')` ≠ `deriveSubkey('b')` and is stable.
- [ ] **Step 2: Run** `pnpm -F @atlas/api exec vitest run src/services/crypto.test.ts` → FAIL.
- [ ] **Step 3: Implement**; key read per call (tests change env), cached by the env string.
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5:** `.agents/architecture.md` (secrets keyed by deployment secret), `.agents/api-surface.md` services index. Commit `feat(api): ATLAS_MASTER_KEY replaces machine-derived key`.

### Task 4: Passwords, users, sessions, audit services

**Files:**
- Create: `services/passwords.ts`, `services/users.ts`, `services/sessions.ts`, `services/audit.ts` + one `*.test.ts` each

**Interfaces:**
- Produces:
  - `hashPassword(plain: string): Promise<string>` → `scrypt$16384$8$1$<salt b64>$<hash b64>` (16-byte salt, 64-byte key); `verifyPassword(plain: string, stored: string): Promise<boolean>` (`timingSafeEqual`, false on malformed).
  - `toPublicUser(row: Selectable<Users>): IUser`; `findUserByEmail(email)`, `findUserById(id)`, `countUsers(): Promise<number>`, `createUser(input: { email; display_name; password_hash?: string | null; oidc_subject?: string | null; org_role: OrgRole }, trx?)`.
  - `SESSION_COOKIE = 'atlas_session'`; `SESSION_IDLE_MS = 12 * 3600_000`; `SESSION_MAX_MS = 7 * 86_400_000`;
    `createSession(userId: string, meta: { ip: string | null; user_agent: string | null }): Promise<{ token: string; expires_at: Date }>` (token = 32 random bytes base64url; stores sha256 hex as `id_hash`; `expires_at = now + SESSION_MAX_MS`);
    `resolveSession(token: string): Promise<Selectable<Users> | null>` — null and row deleted when `now > expires_at` or `now - last_seen_at > SESSION_IDLE_MS`; null when user is deactivated; bumps `last_seen_at` only when older than 60 s;
    `deleteSession(token: string): Promise<void>`; `deleteUserSessions(userId: string): Promise<void>`;
    `sessionCookie(token: string, expires: Date): string` → `atlas_session=<token>; Path=/; HttpOnly; Secure; SameSite=Lax; Expires=<utc>`; `clearSessionCookie(): string`; `readCookie(header: string | undefined, name: string): string | null`.
  - `writeAudit(entry: { user_id: string | null; action: AuditAction; target_type?: string; target_id?: string; detail?: Record<string, unknown>; ip?: string | null }, trx?): Promise<void>`.

- [ ] **Step 1: Failing tests**: password round-trip, wrong password false, malformed stored false, two hashes of same password differ. Sessions: create→resolve returns the user; resolve after setting `last_seen_at = now() - 13h` returns null and the row is gone; same for `expires_at` in the past; deactivated user → null; DB never contains the raw token (`select id_hash` ≠ token). Audit: `writeAudit` row readable with detail jsonb.
- [ ] **Step 2: Run** the four test files → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5:** `.agents/api-surface.md` services index. Commit `feat(api): users, sessions, passwords and audit services`.

### Task 5: Global principal hook, Origin check, test harness

**Files:**
- Create: `services/principal.ts`, `services/principal.test.ts`, `packages/api/tests/_auth.ts`, `src/routes/auth-matrix.test.ts`
- Modify: `server.ts` (replace the `requireMcpToken` hook + CORS origin list: CORS only for `ATLAS_PUBLIC_URL`'s origin), `routes/events.ts`, `routes/cli-sessions.ts` (WS: drop token/origin block; require `req.principal.kind==='user'` and `cli_sessions.user_id === principal.user.id`, else close code 4403), `routes/cli-sessions.ts` create (set `user_id`), every route using `requireMcpToken` preHandler (drop the preHandler — the global hook covers it), `routes/comments.ts` + callers of `headerAgentId` (use `principalAgentId(req)`), `routes/settings.ts` env blocklist (+`ATLAS_MASTER_KEY`, `ATLAS_PUBLIC_URL`, `DATABASE_URL`, `ATLAS_BIND_HOST`), `main.ts` (delete MCP-token minting/open-mode block), the 43 `buildApp` test files (`buildApp(` → `buildTestApp(`)
- Delete: `plugins/mcp-auth.ts`, `plugins/mcp-auth.test.ts`, `plugins/mcp-auth-coverage.test.ts`, `utils/lan-origins.ts`, `utils/lan-origins.test.ts`, `services/request-actor.ts`

**Interfaces:**
- Consumes: Task 4 `resolveSession`, `readCookie`, `SESSION_COOKIE`; Task 6 `verifyRunToken` (wire it in Task 6; Task 5 handles only `user`).
- Produces:
  - `type Principal = { kind: 'user'; user: Selectable<Users> } | { kind: 'run'; run: IRunClaims }`; Fastify augmentation `req.principal: Principal | null`.
  - `PUBLIC_ROUTES: ReadonlySet<string>` of `"METHOD /url-pattern"` keyed on `req.routeOptions.url`: `GET /api/health`, `GET /api/setup/status`, `POST /api/setup`, `GET /api/auth/config`, `POST /api/auth/login`, `GET /api/auth/oidc/start`, `GET /api/auth/oidc/callback`. Requests whose URL does not start with `/api/` are public (static web). Unmatched `/api/*` routes still need a principal (no 404 oracle).
  - `registerPrincipalHook(app: FastifyInstance): void` — 401 `{ error: 'Sign in required', kind: 'unauthorized' }`; for cookie-authenticated (or public) POST/PUT/PATCH/DELETE and for WebSocket upgrades, `Origin` must equal `publicOrigin()`, else 403 `{ error: 'Cross-origin request rejected', kind: 'forbidden' }`. Bearer (run) principals skip the Origin check.
  - `publicOrigin(): string` = `new URL(process.env.ATLAS_PUBLIC_URL ?? 'http://localhost:4000').origin`.
  - `actingUserId(req): Promise<string>` — user principal → its id; run principal → `claims.user_id` ?? id of the oldest active org admin (`// ponytail: interim recipient until P2 gives Tasks an owner_user_id`).
  - `principalAgentId(req): string | null` — run principal's `agent_id`, else null.
  - `requireOrgAdmin(req): void` — throws `ApiError(403, 'forbidden', …)` unless user principal with `org_role='admin'`.
  - `tests/_auth.ts`: `TEST_ORIGIN = 'http://localhost:4000'`; `createTestUser(opts?: { org_role?: OrgRole; email?: string }): Promise<{ user; cookie: string }>`; `buildTestApp(opts?: FastifyServerOptions & { as?: OrgRole | 'anonymous' }): Promise<FastifyInstance>` — wraps `app.inject` so each call idempotently upserts a fixed test user + session (survives `truncateAll`) and adds `cookie` + `origin: TEST_ORIGIN` unless the call sets them; `as: 'anonymous'` adds nothing.

- [ ] **Step 1: Failing tests.** `auth-matrix.test.ts` (real Postgres, `buildTestApp({ as: 'anonymous' })`): iterate `app.printRoutes`-equivalent — collect routes with an `onRoute` hook registered before `buildApp` routes (export `collectRoutes(app)` from `principal.ts` or use `app.addHook('onRoute')` via a `buildApp` option `onRoute`) — and for every `/api/*` route not in `PUBLIC_ROUTES`, inject with params replaced by `x` and assert 401. Plus: valid cookie + `POST /api/projects` without Origin → 403; with `Origin: https://evil.example` → 403; with `TEST_ORIGIN` → not 401/403. `GET /api/events` without cookie → 401. WS `/api/cli/sessions/:id/stream` with another user's session → closed 4403.
- [ ] **Step 2: Run** `pnpm -F @atlas/api exec vitest run src/routes/auth-matrix.test.ts` → FAIL.
- [ ] **Step 3: Implement** hook + harness; delete the listed files; `sed -i 's/buildApp(/buildTestApp(/'` in the 43 test files and fix their imports; tests that asserted MCP-token behaviour are deleted with the plugin.
- [ ] **Step 4: Run** `pnpm -F @atlas/api test` → all PASS.
- [ ] **Step 5:** `.agents/architecture.md` (request flow: principal hook), `.agents/api-surface.md` (auth model, 401/403 envelope, SSE/WS require session), remove G-023 notes. Commit `feat(api): global principal hook replaces MCP token gate`.

### Task 6: Run token for agent runs + MCP forwarding

**Files:**
- Create: `services/run-token.ts`, `run-token.test.ts`
- Modify: `services/principal.ts` (Bearer branch), `services/agent-runner.ts` (mint token at spawn; `--mcp-config` entry gets `headers: { Authorization: 'Bearer <token>' }`; child env `ATLAS_RUN_TOKEN`; set `agent_runs.triggered_by_user_id`), workflow start route/service (set `workflow_runs.started_by_user_id` from principal; agent runs inherit it), `plugins/mcp-host.ts`, `packages/mcp/src/config.ts`, `api-client.ts`, `http-handler.ts` (+ their tests), `db/seed.ts` guardrail scripts (`curl -H "Authorization: Bearer $ATLAS_RUN_TOKEN"` / PowerShell `-Headers`), `scripts/bootstrap.sh|ps1` (stop passing `ATLAS_MCP_TOKEN`), `packages/mcp/scripts/smoke-test.mjs`

**Interfaces:**
- Produces:
  - `interface IRunClaims { run_id: string; agent_id: string; user_id: string | null; project_id: string | null; exp: number }` (in `services/run-token.ts`; API-internal).
  - `mintRunToken(claims: Omit<IRunClaims, 'exp'>, ttlMs: number): string` → `atr_<b64url(json)>.<b64url(hmac-sha256)>`, key `deriveSubkey('run-token')`; ttl = the run's timeout + 10 min.
  - `verifyRunToken(token: string): Promise<IRunClaims | null>` — null on bad prefix/signature (`timingSafeEqual`), `exp` passed, or `agent_runs.status` for `run_id` not in the non-terminal set (import the existing terminal-status constant from shared/agent-runner).
  - MCP: `IMcpConfig.bearerToken: string` replaces `mcpToken`; `api-client` sends `Authorization: Bearer <bearerToken>` on every request when non-empty and no longer sends `x-atlas-agent-id`; `createHttpMcpHandler(config)` builds each request's config with `bearerToken` taken from the inbound `authorization` header. `startMcpHost` drops `mcpToken`.
- [ ] **Step 1: Failing tests**: mint→verify round-trip while run is `running`; tampered payload → null; `exp` past → null; run row set to a terminal status → null; principal hook: `GET /api/projects` with a live run token → 200, with forged → 401; a comment created with a run token is attributed to the token's `agent_id` even if the body claims another. MCP http-handler test: inbound `Authorization` is forwarded to the API mock.
- [ ] **Step 2: Run** api + mcp tests → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `pnpm -F @atlas/api test && pnpm -F @atlas/mcp test` → PASS.
- [ ] **Step 5:** `.agents/architecture.md` (agent → MCP → API auth), `.agents/data-model.md` IComment attribution note, `.agents/coming-soon.md` row "Terminal MCP calls need session-scoped token (P4)". Commit `feat(api,mcp): signed run tokens replace self-declared agent identity`.

### Task 7: First-boot setup token and `/api/setup`

**Files:**
- Create: `services/setup.ts`, `routes/auth.ts`, `src/routes/setup.test.ts`
- Modify: `server.ts` (register `authRoutes`), `main.ts` (call `ensureSetupToken(log)` after DB is reachable), `routes/settings.ts` (delete `POST /api/settings/onboard`)

**Interfaces:**
- Consumes: Tasks 3 (`encrypt`), 4 (`hashPassword`, `createUser`, `createSession`, `sessionCookie`, `writeAudit`).
- Produces:
  - `ensureSetupToken(log): Promise<string | null>` — when `countUsers()===0`, generate 24 random bytes base64url, keep only its sha256 in memory, log once at warn: `"[setup] No users yet. Open /setup and enter this one-time setup token: <token>"`; returns token (tests) or null.
  - `getSetupStatus(): Promise<ISetupStatus>`.
  - `completeSetup(input: z.infer<typeof SetupSchema>, meta): Promise<{ user; session: { token; expires_at } }>` — in one transaction: `select … from org_settings where id=1 for update`; if any user exists → `ApiError(409, 'conflict', 'Setup is already complete')`; compare token hash (`timingSafeEqual`) else `ApiError(401, 'unauthorized', 'Invalid setup token')`; create admin (`org_role='admin'`, password hash); update org_settings (`org_name`, `scheduling_timezone`, oidc fields with `oidc_client_secret_enc = encrypt(secret)`); `writeAudit({ action: 'setup.complete', user_id })`; clear in-memory token hash.
  - Routes: `GET /api/setup/status` → `ISetupStatus`; `POST /api/setup` → 201 `IUser` + `Set-Cookie` session.
- [ ] **Step 1: Failing tests** (`buildTestApp({ as: 'anonymous' })`, `truncateAll` first): status `needs_setup: true`; wrong token → 401; right token → 201, cookie set, `GET /api/auth/me` with it → the admin (after Task 8; until then assert via DB); replay → 409; two concurrent POSTs with the right token (`Promise.all`) → exactly one 201 and one 409; `audit_log` has one `setup.complete`; status now `needs_setup: false`; missing Origin → 403.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** → PASS.
- [ ] **Step 5:** `.agents/api-surface.md` (setup endpoints), coming-soon row "License step in /setup (P1)". Commit `feat(api): first-boot setup token and setup endpoint`.

### Task 8: Local login, logout, me, auth config, SSO admin

**Files:**
- Modify: `routes/auth.ts`; Create `src/routes/auth.test.ts`

**Interfaces:**
- Produces routes:
  - `GET /api/auth/config` → `IAuthConfig` (`oidc_enabled` = issuer+client_id+secret set).
  - `POST /api/auth/login` (`LoginSchema`) → 200 `IUser` + `Set-Cookie`; 401 `{ kind: 'unauthorized', error: 'Invalid email or password' }` for unknown email, wrong password, user without `password_hash`, deactivated user, or `local_login_enabled=false` (same message for all; verify a dummy hash on unknown email to keep timing flat). Sets `last_login_at`; audit `auth.login` `{ method: 'local' }`.
  - `POST /api/auth/logout` → 204, deletes session, `clearSessionCookie()`, audit `auth.logout`.
  - `GET /api/auth/me` → `IUser` (user principal only; run principal → 403).
  - `PUT /api/admin/sso` (`requireOrgAdmin`, `SsoConfigSchema` with `client_secret` optional to keep the stored one) → `IOrgSettings`; audit `sso.update` with detail `{ issuer, client_id, allowed_domains, admin_group }` (never the secret). Also accepts `local_login_enabled` — refuse disabling it while OIDC is unconfigured (409).
- [ ] **Step 1: Failing tests**: login success sets cookie with `HttpOnly`, `Secure`, `SameSite=Lax`; each failure case → same 401 body; logout then `GET /api/auth/me` → 401 and session row gone; member `PUT /api/admin/sso` → 403; admin → 200, secret not in response or audit detail; audit rows for login/logout/sso.update.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** → PASS.
- [ ] **Step 5:** `.agents/api-surface.md`. Commit `feat(api): local login, logout and SSO config`.

### Task 9: OIDC login (auth code + PKCE, JIT, admin group)

**Files:**
- Create: `services/oidc.ts`, `src/routes/oidc.test.ts`, `packages/api/tests/_mock-oidc.ts`
- Modify: `routes/auth.ts`; `packages/api/package.json` (`pnpm -F @atlas/api add openid-client@^6`)

**Interfaces:**
- Produces:
  - `getOidcConfig(): Promise<client.Configuration>` — `client.discovery(new URL(issuer), client_id, client_secret, undefined, { execute: isLoopback(issuer) ? [client.allowInsecureRequests] : [] })`, cached by `issuer|client_id|secret`, cache cleared on `PUT /api/admin/sso`.
  - `GET /api/auth/oidc/start` → 302 to the IdP with `code_challenge_method=S256`, `state`, `nonce`, `scope=openid email profile`, `redirect_uri=${ATLAS_PUBLIC_URL}/api/auth/oidc/callback`; sets cookie `atlas_oidc` (`HttpOnly; Secure; SameSite=Lax; Path=/api/auth/oidc; Max-Age=600`) whose value is `b64url(json{verifier,state,nonce,exp}).hmac` keyed `deriveSubkey('oidc-flow')`.
  - `GET /api/auth/oidc/callback` → `client.authorizationCodeGrant(config, currentUrl, { pkceCodeVerifier, expectedState, expectedNonce })`; claims `sub`, `email`, `email_verified`, `name`, `groups: string[]`. Then `provisionOidcUser(claims): Promise<Selectable<Users>>`:
    1. email domain (after `@`, lowercased) must be in `oidc_allowed_domains` → else redirect `/login?error=domain_not_allowed`;
    2. match by `oidc_subject`; else by email only when `email_verified === true` (link the subject); else create (`display_name = name ?? email`);
    3. deactivated → `/login?error=deactivated`;
    4. `org_role = groups.includes(oidc_admin_group) ? 'admin' : 'member'`, re-evaluated every login, except users with `password_hash` (break-glass) keep `admin`.
    Success: session cookie, clear `atlas_oidc`, audit `auth.login { method: 'oidc' }`, 302 `/`. Any protocol failure → `/login?error=oidc_failed` (logged at warn with the reason).
  - `tests/_mock-oidc.ts`: `startMockIssuer(): Promise<{ issuer: string; setNextClaims(c: Record<string, unknown>): void; close(): Promise<void> }>` — node `http` server on 127.0.0.1:0 serving discovery, `/jwks` (RS256 key from `generateKeyPairSync`), `/authorize` (not hit by tests), `/token` (checks `code_verifier` S256 against the challenge recorded for that `code`, returns an `id_token` signed with `crypto.sign` including `nonce`, `aud`, `iss`, `exp`).
- [ ] **Step 1: Failing tests** (`oidc.test.ts`, real Postgres, admin+SSO configured in `org_settings` pointing at the mock): full flow — `start` → read `Location` (assert `code_challenge_method=S256`), register a code at the mock bound to that challenge, call `callback?code=…&state=…` with the `atlas_oidc` cookie → 302 `/`, `Set-Cookie atlas_session`, user row created with `oidc_subject`; groups with admin group → `org_role='admin'`, next login without it → `'member'`; disallowed domain → 302 `/login?error=domain_not_allowed`, no row; unverified email equal to the break-glass admin's → new row is NOT linked to the admin (separate user or rejected by unique email → `oidc_failed`; assert admin's `oidc_subject` stays null); wrong state → `oidc_failed`; deactivated → `deactivated`; wrong `code_verifier` at mock → `oidc_failed`.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** → PASS.
- [ ] **Step 5:** `.agents/api-surface.md`, `.agents/architecture.md` (login flows). Commit `feat(api): OIDC login with PKCE and JIT provisioning`.

### Task 10: Settings split, personal prefs, team-config removal

**Files:**
- Create: `services/org-settings.ts`, `services/user-preferences.ts` (+ tests)
- Delete: `services/settings.ts` (fold remaining helpers into the two above), `services/team-config*.ts`, `routes/team-config*.ts`
- Modify: `routes/settings.ts`, `server.ts`, and every reader of `'settings'` / `team_managed`: `services/agent-memory.ts`, `agent-runner.ts`, `cli-session-host.ts`, `external-notifications.ts`, `guardrails.ts`, `reminders.ts`, `web-push.ts`, `workflow-engine.ts`, `workflows.ts`, `agents.ts`, `projects.ts`, `issue-tree.ts`, `agent-schedule-registry.ts`, `jira-sync.ts`; `routes/reminders.ts`, `routes/scratchPad.ts`, `routes/push-subscriptions.ts` (insert `user_id = await actingUserId(req)`); marketplace prompt-version writer + `hasOwnerEdit` (`edited_by_user_id IS NOT NULL`)

**Interfaces:**
- Produces:
  - `getOrgSettings(): Promise<IOrgSettings>`, `updateOrgSettings(patch)`; `getWorkspacePath(): Promise<string>`; `getVapidKeys()` (decrypt `vapid_private_key_enc`).
  - `getPreferences(userId): Promise<IUserPreferences>`, `updatePreferences(userId, patch)`, `revealNotifyToken(userId)`, `revealNotifyWebhook(userId)`.
  - Routes: `GET /api/settings` → `IOrgSettings`; `PATCH /api/settings` → `requireOrgAdmin`, `UpdateOrgSettingsSchema`; `GET|PATCH /api/me/preferences` → `IUserPreferences`; existing external-notification test/reveal routes now act on the caller's own row; env-var write routes → `requireOrgAdmin`; Reset Workspace no longer touches team-config.
  - External notifications: until P2, `sendExternalNotification(event)` sends to every `users` row with `status='active'` and a configured channel, applying each user's toggles and quiet hours (`timezone`).
- [ ] **Step 1: Failing tests**: member `PATCH /api/settings` → 403, admin → 200; `GET /api/me/preferences` returns only the caller's prefs; tokens never in GET bodies; reminder created via API stores the caller's `user_id`; external notifications: two users with channels, one in quiet hours → one send.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement**; delete/adjust tests of removed behaviour (team-config, onboarding). **Step 4:** `pnpm -F @atlas/api typecheck && pnpm -F @atlas/api test` → PASS.
- [ ] **Step 5:** `.agents/api-surface.md` (settings endpoints, team-config removed), `.agents/data-model.md`, `.agents/pages/*settings*.md` (Team config tab gone). Commit `feat(api): org settings + per-user preferences; drop team config`.

### Task 11: Web — auth gate, /setup, /login, user menu

**Files:**
- Create: `pages/Setup.tsx`, `pages/Login.tsx`, `components/AuthGate.tsx`, `components/UserMenu.tsx`, `hooks/useAuth.ts` + tests (`Setup.test.tsx`, `Login.test.tsx`, `AuthGate.test.tsx`, `UserMenu.test.tsx`)
- Modify: `App.tsx` (routes `/setup`, `/login` outside the shell; `AuthGate` wraps the shell, replacing the onboarding gate), `api/api.ts` (`auth`, `setup`, `settings.org`, `preferences`; on 401 from any call except `/auth/*` and `/setup/*` → `window.location.assign('/login')`), `components/Sidenav.tsx` (footer → `UserMenu`), `hooks/useSettings.ts`, `pages/Settings.tsx` + `pages/settings/*` (Profile = display name/accent via preferences + workspace path for admins; Notifications use preferences; Team config tab removed), every `owner_name` call site listed by `grep -rln owner_name packages/web/src` → `useCurrentUser()?.display_name`, team_managed UI (`ProjectTeamCard`, `NewProjectModal`, `AgentDetail`, `Credentials`, `WorkflowBuilder`), factories/fixtures
- Delete: `pages/Onboarding.tsx`, `Onboarding.test.tsx`, `pages/settings/TeamConfigTab*`, `hooks/useTeamConfig.ts`

**Interfaces:**
- Consumes: Task 7/8/9 endpoints, shared `IUser`, `ISetupStatus`, `IAuthConfig`, `SetupSchema`.
- Produces: `useSetupStatus()`, `useAuthConfig()`, `useCurrentUser(): IUser | undefined`, `useLogout()`.
  - `AuthGate`: setup status `needs_setup` → `<Navigate to="/setup">`; `/auth/me` 401 → `<Navigate to="/login">`; else children.
  - `Setup` steps (MUI Stepper): 1 Setup token, 2 Admin account (email, name, password ≥12), 3 License — copy `"Licensing is coming in the next release. Continue to finish setup."` with Continue only, 4 Single sign-on (optional; Skip), 5 Organisation (org name, timezone select from `Intl.supportedValuesOf('timeZone')`). Submit → `POST /api/setup` → navigate `/`.
  - `Login`: local form shown when `local_login_enabled`; "Sign in with SSO" button (`href="/api/auth/oidc/start"`) when `oidc_enabled`; `?error=` copy: `domain_not_allowed` → "Your email domain isn't allowed to sign in to this Atlas.", `deactivated` → "Your account is deactivated. Contact your Atlas admin.", `oidc_failed` → "Single sign-on failed. Try again or contact your Atlas admin."
  - `UserMenu`: avatar + display name; menu items "Preferences" (→ `/settings`) and "Sign out" (→ `useLogout`, then `/login`).
- [ ] **Step 1: Failing tests** (vitest + RTL, msw/fetch mocks as existing tests do): AuthGate redirects for `needs_setup` and for 401; Login shows SSO button only when `oidc_enabled`, renders error copy, submits credentials; Setup cannot advance step 2 with an 11-char password, step 3 shows the stub copy, final submit posts the `SetupSchema` shape; UserMenu sign-out calls logout and navigates.
- [ ] **Step 2: Run** `pnpm -F @atlas/web exec vitest run <files>` → FAIL. **Step 3: Implement**, MUI + `sx` + theme tokens only. **Step 4:** `pnpm -F @atlas/web typecheck && pnpm -F @atlas/web test` → PASS.
- [ ] **Step 5:** Create `.agents/pages/<NN>-setup.md`, `<NN>-login.md`; delete the onboarding page doc; update `.agents/README.md`, `.agents/routes-map.md` (routes + sidenav footer), settings page doc, `.agents/glossary.md` ("Owner" → users/org admin note). Update `AGENTS.md` "Single-owner, no multi-user" rule to the P0 truth (users + sessions exist; roles beyond org admin arrive in P2). Commit `feat(web): setup wizard, login, auth gate and user menu`.

### Task 12: Dockerfile — one origin

**Files:**
- Create: `Dockerfile`, `.dockerignore`, `packages/api/src/plugins/static-web.ts` + test
- Modify: `server.ts` (register static plugin last), `main.ts` (`HOST = process.env.ATLAS_BIND_HOST ?? '127.0.0.1'`), `packages/api/package.json` (`@fastify/static`)

**Interfaces:**
- Produces: `registerStaticWeb(app, distDir = resolve(<repo>/packages/web/dist)): Promise<void>` — no-op when `index.html` is absent; serves assets; `setNotFoundHandler`: non-`/api/` GET → `index.html`, else the JSON 404.
- Dockerfile: multi-stage `node:22-bookworm-slim`, corepack pnpm, `pnpm install --frozen-lockfile`, `pnpm -F @atlas/web build`; runtime env `ATLAS_BIND_HOST=0.0.0.0`, `API_PORT=8080`, `EXPOSE 8080`, `CMD ["sh","-c","pnpm -F @atlas/api db:migrate && pnpm -F @atlas/api start"]`. Required at run time: `DATABASE_URL`, `ATLAS_PUBLIC_URL`, `ATLAS_MASTER_KEY`.
- [ ] **Step 1: Failing test** `static-web.test.ts` with a temp dist dir: `GET /` → index.html, `GET /tasks/abc` → index.html, `GET /api/nope` → 401 (principal hook) not HTML.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4:** test PASS; `docker build -t atlas-enterprise:p0 .`; run against `atlas-postgres` with a scratch DB; `curl /api/health` 200, `curl /` HTML, `curl /api/setup/status` `{"needs_setup":true}`, setup token in container logs.
- [ ] **Step 5:** `.agents/architecture.md` (deployment: one origin). Commit `feat: server Dockerfile serving web and API on one origin`.

### Task 13: E2E bootstrap + final gate

**Files:**
- Modify: `e2e/global-setup.ts` (drop `ATLAS_MCP_TOKEN_OPEN`; set `ATLAS_MASTER_KEY`, `ATLAS_PUBLIC_URL=http://localhost:6010`; after API boot read the setup token from the API log, `POST /api/setup`, save `storageState` with the session cookie to `e2e-logs/auth.json`), `playwright.config.ts` (`use.storageState`), `e2e/helpers/api.ts` (send cookie + Origin), `e2e/pages/onboarding.spec.ts` → replace with `e2e/pages/setup-login.spec.ts` (break-glass login), `playwright.forensic.config.ts`, `scripts/perf-stack.sh`, `scripts/guide-stack.sh`

- [ ] **Step 1:** `pnpm typecheck` (includes `typecheck:e2e`) → PASS.
- [ ] **Step 2:** `pnpm e2e e2e/pages/setup-login.spec.ts` → PASS (full e2e suite is not part of `pnpm gate`; report its status honestly if not run).
- [ ] **Step 3:** `pnpm gate` → green. Fix coverage thresholds by adding tests, not lowering thresholds.
- [ ] **Step 4:** Commit `test(e2e): bootstrap through setup + login`.
