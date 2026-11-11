# 0032. Atlas Enterprise: Multi-User Server, Licenses, SSO and Local Runners

**Date:** 2026-10-27
**Status:** Accepted (implemented in phases P0–P5). Supersedes [ADR 0026](0026-team-config-sync.md). Amended by [ADR 0035](0035-shared-runners.md) (shared runners) and [ADR 0041](0041-more-than-one-api-replica.md) (more than one API replica).

## Context

Atlas is a single-Owner app. The API runs on the Owner's laptop, spawns the agent CLIs and git there, and keeps credentials in columns encrypted with a machine-derived key. There are no users, sessions or roles. Sharing between people goes through the team-config git sync (ADR 0026). We now deploy Atlas for customers, cloud-hosted or on-prem, with licensed seats. The free single-user edition continues separately as `atlas-open`.

## Decision

The design is described in this ADR and in `.agents/` (architecture, data model, API surface).

- **One install per customer is one Org.** There is no `org_id`; the database is the tenant boundary. Fresh installs only, on a new schema baseline.
- **Identity:** OIDC SSO with JIT provisioning and group-to-admin mapping, a local break-glass admin, and server-side cookie sessions. The shared `ATLAS_MCP_TOKEN` gate and LAN-origin trust are removed. Every request has a principal: a user, a runner or a run.
- **Licensing:** named-user seats, expiry and tier in an Ed25519-signed license from a central License Portal (separate repo). Online installs check in daily; offline installs take a license file. After expiry plus grace the install becomes read-only and is never locked.
- **Authorization:** org roles `admin | member`; project roles `admin | member | viewer`. Every list query and SSE event is filtered by project membership or recipient.
- **State split:**
  - Org: library, settings, service credentials, Jira connection.
  - Project: repos, secrets, workflows, Tasks, runs.
  - Personal: preferences, notifications, reminders, scratch pad, terminals, runners.
  - Tasks get a human `owner_user_id`.
- **Runners:** execution (agent CLIs, git, scripts, PTYs) moves to `atlas-runner` on each user's machine. It registers by device code, connects outbound over WSS, and uses the user's own git, `gh` and AI-CLI logins. A queued Task runs only on its owner's runners, and the run is pinned to one runner. The server keeps the engine, parsers, Jira, notifications and GitHub REST.

## Consequences

- Team config sync, auto-fetch schedules, the secrets bundle, and the server-side folder picker and reveal are removed.
- Project secrets reach project members' runners inside job payloads. This is accepted and documented. Narrowed by [ADR 0036](0036-secret-scoping-and-idp-groups.md): only the values a checkout's setup scripts reference.
- A single API replica only; HA needs cross-replica SSE fan-out and a runner gateway. *(superseded by [ADR 0041](0041-more-than-one-api-replica.md))*
- `@atlas/shared` changes and the new `packages/runner` are approved by this ADR.
