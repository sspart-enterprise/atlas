# 0065. Database, Migrations and Crypto from `@sspart/server`

**Date:** 2026-12-29
**Status:** Accepted

## Context

Atlas had its own connection pool, password hashing and secret encryption, and used Knex only to run migrations. `@sspart/server` has all four.

## Decision

- Migrations are `.sql` files, applied by the library and recorded in `schema_migrations`. Knex is removed.
- A v3 database's Knex history is copied once, dates included, so nothing runs twice. A database with migrations this version does not know is refused, unchanged.
- There is no rollback command. Migrations only go forward; the backup is the rollback (ADR 0019).
- The pool comes from `createPg`. Time zone and JIT are set by `SET` after connecting, because session-mode poolers refuse startup options. Kysely stays as the query builder.
- New passwords and secrets use the library's formats. The old formats are still read: a password is rehashed at the next sign-in, a secret when it is next saved.

## Consequences

- Upgrading to v4 needs a backup first: an older version cannot read what v4 saved.
- Sessions now run in UTC, whatever the database's default time zone.
- An applied migration that is later edited stops the boot with a clear error.
