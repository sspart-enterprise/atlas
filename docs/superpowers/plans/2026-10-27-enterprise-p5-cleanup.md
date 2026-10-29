# Atlas Enterprise P5 — Cleanup and docs (plan)

Spec: `docs/superpowers/specs/2026-10-27-atlas-enterprise.md` §11 item 6 (with §6.3, §7.1, §10). ADR 0032.
Branch `feat/enterprise-p0`. Test DB `atlas_test_p5`. Rulings in `.superpowers/sdd/2026-10-27-enterprise-p5-cleanup/progress.md`.

## T1 Delete auto-fetch (§6.3)
- API: delete `services/auto-fetch.ts`, `auto-fetch-runner.ts`, `schedule-registry.ts`, `schedules.ts`, `routes/schedules.ts` + their tests; drop the boot calls in `main.ts`, the `unregisterOne` call in `routes/projects.ts`, the route rules in `authz-routes.ts`.
- Migration `005_drop_auto_fetch.ts`: `DROP TABLE project_schedules` (down recreates it). `db/types.ts`, `tests/_pg-db.ts` TRUNCATE list, `migrations.test` in step.
- Shared (ADR 0032-approved): drop `IProjectSchedule`, `ScheduleConflictPolicy`, `ScheduleRunStatus`, `ProjectScheduleSchema`, the `autofetch_*` SSE types and `autofetchId`, the `autofetch.failed` external event key. `SchedulePreset` stays (workflow schedules).
- Web: delete `AutoFetchScheduleModal`, `useProjectSchedule`, `api.schedules`, the schedule chips/badges (ProjectReposCard, ProjectCard, ProjectsTable, Projects), the `autofetch_*` notification icons.
- MCP client: drop the four schedule methods.
- e2e: delete `modals/auto-fetch-modal.spec.ts` and the auto-fetch cases in project-repos-github, project-tabs-full, projects-tasks-states, projects-tasks-mobile, a11y dialogs.
- Test: `migrations.test` asserts `project_schedules` is gone (RED first).

## T2 Delete the server `fs` routes (§6.3, §7.4 `local.rpc`)
- Delete `routes/fs.ts` + test + rules. The runner's `GET /api/runners/:id/fs` (P4) is the only folder browser.
- `FolderPicker`: `fs` becomes optional; without it the picker is a plain path field (no browse button, no existence check). Runner-mode terminals keep passing the runner source. Local mode (dev/tests/e2e) types the path.
- Test: FolderPicker without `fs` renders no Browse button and calls no `/fs` endpoint (RED first); auth-matrix stays green.

## T3 Delete the secrets bundle (§6.3)
- Delete `services/secrets-bundle.ts`, `routes/secrets-bundle.ts` + test, the rules, `SecretsBundleDialog` + test, the ProfileTab entry, `api.secretsBundle`; settings-secrets e2e bundle case.

## T4 Runner download (§7.1)
- `services/runner-package.ts`: builds `atlas-runner-<version>.tgz` once per process from `packages/runner` + bundled copies of `@atlas/shared` and `@atlas/mcp` (`bundleDependencies`), third-party deps merged into one package.json, version = `ATLAS_VERSION`. Tarball via the system `tar` (bsdtar on Windows, GNU tar in the image).
- Route `GET /runner/atlas-runner.tgz` (spec path, outside `/api`): public — `npm i -g <url>` sends no cookie, the package holds no secrets. Rule: listed in `PUBLIC_ROUTES`; the principal/authz gate covers `/runner/` too so a future private `/runner/*` route fails closed.
- Web: My runners "Add runner" card shows `npm i -g <origin>/runner/atlas-runner.tgz` first.
- Tests: route returns a gzip tar whose `package/package.json` names `atlas-runner`, has the server version, `bin.atlas-runner`, bundles `@atlas/shared`/`@atlas/mcp` and no `workspace:` specifier; served without a session. Manual: `npm i -g` into a temp prefix, `atlas-runner` prints usage.

## T5 On-prem kit (§10)
- `deploy/docker-compose.yml` (postgres:16 + atlas image built from the root Dockerfile, named volumes, healthcheck), `deploy/.env.example`.
- `docs/guide/install.md`: install, first boot + setup token, SSO, licence, connecting runners, upgrades/backups (pg_dump runbook = rollback). Link from `docs/guide/README.md`.
- Dockerfile comment refresh (git stays: local-mode clones + server git reads).

## T6 Docs
- `.agents/` architecture, data-model, api-surface, routes-map, page docs (02, 03, 17, 19, 26, 42), coming-soon, glossary/mcp/testing/functional-checklist mentions; root `AGENTS.md` domain rules; ADR 0026 status → Superseded by 0032; ADR README rows.

## T7 e2e
- settings-profile, zz-settings-reset, project-repos-github: stop writing `org_settings.workspace_path`; drop removed-feature cases.

## T8 Verify
- typecheck (all + e2e), lint, knip; API suite on `atlas_test_p5`; runner/shared/mcp tests; touched web tests; touched e2e; docker build + compose smoke on throwaway project/ports.
