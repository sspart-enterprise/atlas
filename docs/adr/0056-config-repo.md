# 0056. Config repo

**Date:** 2026-11-29
**Status:** Accepted. Relates to 0026 (Team config sync, superseded by 0032). Amends the AGENTS.md rule "never keeps a git checkout fresh on a timer, and never exports secrets".

## Context

ADR 0026 kept project configuration in a team git repo, back when each person ran their own Atlas. ADR 0032 replaced it with one shared server, and commits `43f336c` and `54e9f4d` removed it. Since then the only way to move a server is `pg_dump` plus the same `ATLAS_MASTER_KEY` (`docs/guide/install.md` §8). That carries Tasks and history too, and it needs database access on both hosts.

Moving to cloud, back on-prem or to new hardware should only take a repo and a key. With one server today, there is no publisher/subscriber split to design: the job is backup and restore only.

Alternatives considered:
- **A config file on disk.** It doesn't survive losing the host.
- **Exporting without secrets** (0026's choice). Every token would have to be entered again after a move. Since the master key now comes from the environment rather than the machine (`services/crypto.ts`), the sealed ciphertext can move to another server as it is.
- **A per-entity file layout** like 0026's. That would mean a schema for every entity, kept in step with every migration.

## Decision

An org admin sets a repo URL, branch, service credential and interval under **Admin → Config repo**. These are stored in the `org_settings.config_repo_*` columns (migration 042).

**Format.** The repo holds `manifest.json` and one `tables/<table>.json` per configuration table. Rows are written as Postgres's `to_jsonb`, sorted by primary key.
- The tables are listed in `TABLES` in `services/config-repo.ts`, in foreign-key order, together with the columns each one leaves out: sync stamps, last-seen times and cached tokens.
- Sealed columns are copied as ciphertext.
- The manifest records the format, the Atlas and schema versions, and a fingerprint of the master key.

**Backup.** The minute tick (job `config-repo`, under `claimTick`) runs once per interval and pushes only when the export's hash differs from the last pushed one. "Back up now" pushes regardless.
- Each run fetches into a fresh temp dir and deletes it afterwards, so no checkout is kept.
- Auth goes through `buildGitAuth`, never through the URL.
- Runs take the `config-repo` advisory lock, so only one replica works at a time.

**Restore.** "Restore" fetches the branch and refuses if the key fingerprint differs or the schema is newer than this server's. Otherwise, in one transaction, it upserts every table by primary key.
- Rows that exist only on this server are kept.
- A local user who shares an email with a backed-up user is renamed and deactivated rather than deleted, because audit rows reference them.
- Schedules are re-timed afterwards.

## Consequences

- A move becomes: the same key, `/setup`, add the credential, Restore. Runners only need a new `ATLAS_URL`.
- Anyone who can read the repo holds every sealed secret. That is safe only while `ATLAS_MASTER_KEY` stays private, so the repo must be private and the key must never be stored next to it.
- Restore never deletes. Something deleted on the old server after the new one was set up stays on the new one.
- Tasks, runs, transcripts, memory and the audit log are not included; `pg_dump` remains the full backup.
- A new configuration table needs adding to `TABLES`, or it won't be backed up. A column that changes by itself needs adding to that table's `omit` list, or every interval produces a commit.
- `file://` repos are accepted only with `ATLAS_CONFIG_REPO_ALLOW_FILE_URLS=1`, for tests.
