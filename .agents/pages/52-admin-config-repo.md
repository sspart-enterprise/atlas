# Admin → Config repo

**Route:** `/admin/config-repo` • **Component:** `packages/web/src/pages/AdminConfigRepo.tsx` • **Slug:** `52-admin-config-repo`

## Purpose
Org admins choose a git repo that Atlas commits its configuration to, with secrets sealed (ADR 0056). A new server restores from it.

Subtitle: "Atlas commits its configuration to this git repo, with secrets still encrypted. To move to a new server, start it with the same ATLAS_MASTER_KEY, point it at this repo and restore."

## States
- **Member**: the Not found page.
- **Loading**: a spinner until `GET /admin/config-repo` and the signed-in user have arrived.
- **Loaded**: the form, prefilled from `IConfigRepo`. Once a repo is saved and has synced, a status alert shows `last_message · <time>`, in green or red depending on `last_ok`.

## UI elements
- **Repository URL**: empty saves `null`, which turns backups off. The helper text says to use a private repo.
- **Service credential**: a select from `useCredentials()`. It is required when a URL is set.
- **Branch**: required, defaults to `main`.
- **Back up every (minutes)**: required, at least 5.
- **Save**: enabled only when the form has changes and is valid. Shows the toast "Config repo saved". If the API refuses, its error shows in an alert under the form.
- **Back up now**: shown once a repo is saved, and disabled while the form has unsaved changes. On success the toast shows the last message; on failure, "Backup failed: <error>".
- **Restore from repo**: shown once a repo is saved, in red. It opens a `ConfirmActionModal` (destructive) that explains the restore overwrites configuration, keeps anything not in the backup, needs the same master key, and may replace the setup admin's account. On success the toast shows the server's message, and every query is invalidated.

## Hooks used
- `useCurrentUser()`, `useCredentials()`, `useConfigRepo()`, `useUpdateConfigRepo()`, `useBackupConfigRepo()` and `useRestoreConfigRepo()` (in `hooks/useSettings.ts`), and `useToast()`.

## Endpoints
`GET` and `PUT /api/admin/config-repo`, `POST /api/admin/config-repo/backup`, and `POST /api/admin/config-repo/restore` (body `{ confirm: 'RESTORE' }`). All require an org admin. The audit actions are `config_repo.update`, `config_repo.backup` and `config_repo.restore`.

## Permissions / guards
- Org admins only; members get Not found.

## Edge cases / quirks
- Scheduled backups commit only when the configuration has changed.
- Restore is refused when the backup was sealed under a different master key, or comes from a newer schema.

## Connectivity
- **Pages**: [Admin hub](47-admin-hub.md), the Service credentials page.
- **Entities**: `org_settings` (`IConfigRepo`), and the configuration tables listed in `services/config-repo.ts`.

## Coming soon on this page
- None.
