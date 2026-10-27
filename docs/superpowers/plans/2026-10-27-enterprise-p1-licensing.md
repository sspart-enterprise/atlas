# Atlas Enterprise P1 — Licensing Implementation Plan

**Spec:** `docs/superpowers/specs/2026-10-27-atlas-enterprise.md` §4, §11 item 2 (also §3.1 step 3, §5.1 "license", §9 states, §10 env vars). ADR 0032.
**Ledger:** `.superpowers/sdd/2026-10-27-enterprise-p1-licensing/progress.md`. Test DB `atlas_test_p1`.

**Goal:** Ed25519-signed licences verified against a compiled-in public key; seat limit at user creation; expiry → grace → read-only; daily check-in; Admin → License; a real /setup licence step.

No migration: `org_settings.license`, `license_status`, `install_id` exist in the P0 baseline.

## Interfaces

- Token: `<base64url(payload JSON)>.<base64url(Ed25519 signature over the first part's ASCII)>`.
- `@atlas/shared`: `LicenseMode`, `LicenseState` (`unlicensed|invalid|valid|expiring|grace|read_only`), `LicenseBanner`, `ILicensePayload`, `ILicenseDetail`, `ILicenseStatus`, `ILicenseUsageReport`, `LicenseUploadSchema`, `SetupSchema.license?`, `AuditAction += license.update`.
- `services/license-key.ts`: `LICENSE_PUBLIC_KEY_PEM` (dev key; tests `vi.mock` this module).
- `services/license.ts`: `verifyLicenseToken(token, publicKeyPem, installId)`, `licenseState(payload, now)`, `initLicense()`, `loadLicense()`, `installLicense(token, actor)`, `getLicenseStatus(user, now)`, `assertSeatAvailable(ex)`, `assertLicenseWritable(now)`, `isLicenseWritable(now)`, `hasFeature(name)`, `checkInIfDue(now)`, `usageReport()`.
- Routes (`routes/license.ts`): `GET /api/license`, `PUT /api/admin/license`, `GET /api/admin/license/usage-report`.
- Env: `ATLAS_LICENSE_PORTAL_URL`, `ATLAS_LICENSE`.

## Tasks

1. Shared types + schemas (+ shared tests).
2. `license.ts` pure parts: verify (tamper, wrong key, install mismatch, malformed), state transitions with injected `now`. Tests first (`services/license.test.ts`).
3. Cache + install + boot seeding (`ATLAS_LICENSE`, install_id), seat guard in OIDC JIT (`routes/oidc.test.ts` seat cases), setup accepts a licence (`routes/setup.test.ts`).
4. Read-only guard: `startWorkflowRun` (top-level runs), dispatch pass, `resumeWorkflowRun`, comment-reply resume, `POST /api/run`, terminal create/standalone/resume. Tests per action (`routes/license-guard.test.ts`).
5. Check-in client hooked into the minute tick; success / failure / offline / no portal (`services/license-checkin.test.ts`).
6. Routes + audit (`routes/license.test.ts`: member view, admin detail, admin-only upload, audit row without token, usage report).
7. Web: api + `useLicense`, Setup licence step (paste/file, skippable), `LicenseBanner` in the shell, `/admin/license` page, UserMenu entry for admins, Login `no_seat` copy. Tests.
8. Docs: `.agents/*`, new page doc, coming-soon, `.env.example`; e2e: admin license page spec.
