# 0061. Atlas Is Free: Licensing Removed

**Date:** 2026-12-28
**Status:** Accepted. Supersedes the licensing parts of [ADR 0032](0032-atlas-enterprise-multi-user.md).

## Context

Atlas is becoming free, open-source software. Signed licence keys, seat limits, the read-only state after expiry and the daily portal check-in only made sense for a paid product.

## Decision

- Delete the licence service, key, routes, Admin → License page, banner, `/setup` step and Get started step.
- Nobody is refused for want of a seat: Admin → Users, OIDC, SAML and SCIM create and reactivate people freely. The last-admin and self-deactivation rules stay. Budgets are now the only thing that stops new work from starting.
- Migration `002_drop_license` drops `org_settings.license` and `license_status`. `install_id` stays, because the first-boot setup token is derived from it.
- `ATLAS_LICENSE` and `ATLAS_LICENSE_PORTAL_URL` are no longer read. Leaving them set does no harm.
- The `license.update` audit action stays in the type and the filter, so old audit rows still display.

## Consequences

- An install with an expired licence starts new work again as soon as it upgrades.
- The server no longer sends usage data anywhere.
- Rolling back past `002` restores empty columns, so the older version comes up unlicensed until its key is uploaded again.
- A config repo backup made earlier still restores: columns the database no longer has are ignored.
