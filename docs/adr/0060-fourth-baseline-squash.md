# 0060. Fourth Baseline Squash

**Date:** 2026-12-10
**Status:** Accepted. Supersedes the baseline squash in [ADR 0032](0032-atlas-enterprise-multi-user.md).

## Context

Six weeks after the 2026-10-27 Enterprise baseline (ADR 0032), the migrations directory held the baseline plus 64 deltas (002–065): runners, shared runners, SSO and SCIM, the git providers, Asana and Azure DevOps, log sinks, the For-each steps and more. Atlas has no customer installs, so no database needs a path from an old history. The Owner wants the product to start again as a fresh version: one baseline, with the dev and prod databases rebuilt from it.

## Decision

- Regenerate `001_baseline.{ts,sql}` from 001–065 applied to a clean database, using the recipe in `001_baseline.ts` and `.agents/api-surface.md` §"Regenerating the baseline". Delete `002_*.ts` through `065_*.ts`. The next schema change is `002_*.ts`.
- Delete the tests that walk deleted migrations up and down: `migration-033.test.ts`, `migrations-w8-w10.test.ts` and the per-delta upgrade blocks in `migrations.test.ts` (015, 017, 019, 024–028). Their end states are now baseline schema, which the live-schema specs still cover.
- Drop and recreate both the dev and prod databases (containers `atlas-postgres` and `atlas-postgres-prod`, volumes `atlas-pg` and `atlas-pg-prod`). Do not rewrite `_knex_migrations` in place.

## Consequences

- The baseline carries 52 reference rows: 27 `cli_models`, 14 `guardrail_rules`, 10 `roles`, 1 `org_settings`. A clean DB with every migration applied had no other non-empty table. Verified by running the new baseline through `run-migrations.ts latest` on a second clean DB and diffing the full schema and data dump against the 65-migration DB: identical.
- `/api/about` reports `schema_version` `001_baseline` until the next delta lands.
- The fleet intervention window (`agent-scorecard.ts`) already anchors on `001_baseline.ts`, so on a rebuilt DB it starts at install time.
- Comments and docs that cite "migration NNN" for a feature now point at history; the per-delta notes are in git history before 2026-12-10.
- Any database built before 2026-12-10 fails with "migration directory is corrupt" and must be reset (`pnpm db:reset`, or `pnpm db:down:prod:purge` for prod).
