// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { randomUUID } from 'node:crypto';
import type { Kysely } from 'kysely';
import { db } from '../db/kysely-client.js';
import { encrypt, decrypt } from './crypto.js';

// 2026-06-10 (Phase 5 of the secrets refactor) — disk-write of
// `{project.git_path}/.env` is GONE. The new flow stores values
// encrypted in `project_env_vars`, merges them with `environment_secrets`
// at setup time, and lets the user-authored `.sh` / `.ps1` materialise
// whatever config their stack needs. Any pre-existing `.env` files on
// disk are user territory and are not touched by this code.
//
// What remains here: DB-only CRUD. The `read` / `write` disk helpers
// (and the `assertInsideGitPath` guard) were removed.

interface ProjectEnvVarMetadata {
    key: string;
    updated_at: string;
    has_value: true;
}

/** A row to save: a new value, or `keep` = an existing key whose stored value it keeps. */
export type EnvSaveRow = { key: string; value: string } | { key: string; keep: string };

export class UnknownEnvKeyError extends Error {
    constructor(readonly key: string) {
        super(`Cannot keep "${key}": no such stored secret`);
        this.name = 'UnknownEnvKeyError';
    }
}

// `project_env_vars` (owner `project_id`) and `repo_env_vars` (owner
// `repo_id`, migration 049) are one shape under different names. Kysely
// cannot narrow a table picked at runtime, so the store sees both through
// this neutral view; the real table and column names are what go into SQL.
type EnvVarsView = Kysely<{
    env_vars: { id: string; owner: string; key: string; value_encrypted: string; updated_at: string };
}>;

function envVarStore(tableName: 'project_env_vars' | 'repo_env_vars', ownerColumn: 'project_id' | 'repo_id') {
    const table = tableName as unknown as 'env_vars';
    const owner = ownerColumn as unknown as 'owner';
    const view = (): EnvVarsView => db as unknown as EnvVarsView;
    return {
        async dbList(ownerId: string): Promise<Array<{ key: string; value: string }>> {
            // Kept for INTERNAL callers (setup runner). Never expose on an
            // HTTP route — see the enterprise-secrets read model in
            // environment-secrets.ts.
            const rows = await view()
                .selectFrom(table)
                .select(['key', 'value_encrypted'])
                .where(owner, '=', ownerId)
                .orderBy('key', 'asc')
                .execute();
            return rows.map((r) => ({ key: r.key, value: decrypt(r.value_encrypted) }));
        },

        /** Metadata-only listing for the Env Secrets UI. */
        async dbListMetadata(ownerId: string): Promise<ProjectEnvVarMetadata[]> {
            const rows = await view()
                .selectFrom(table)
                .select(['key', 'updated_at'])
                .where(owner, '=', ownerId)
                .orderBy('key', 'asc')
                .execute();
            return rows.map((r) => ({
                key: r.key,
                updated_at: r.updated_at,
                has_value: true as const,
            }));
        },

        /** Decrypt a single value on demand. Returns null if unknown. */
        async dbRevealOne(ownerId: string, key: string): Promise<string | null> {
            const row = await view()
                .selectFrom(table)
                .select('value_encrypted')
                .where(owner, '=', ownerId)
                .where('key', '=', key)
                .executeTakeFirst();
            return row ? decrypt(row.value_encrypted) : null;
        },

        /**
         * Replace the owner's set of keys with `next`. A row with `keep` holds
         * on to the stored value of that existing key (under `key`, so a rename
         * keeps its value) without the caller ever reading it; such a row that
         * is neither renamed nor changed is left untouched, `updated_at` included.
         */
        async dbUpsert(ownerId: string, next: EnvSaveRow[]): Promise<void> {
            const now = new Date().toISOString();
            const desiredKeys = new Set(next.map((u) => u.key));

            await view().transaction().execute(async (trx) => {
                // Read existing keys INSIDE the transaction so a concurrent
                // insert between the read and the tx-open can't survive the
                // upsert — see environment-secrets.ts:replaceAll for the same
                // fix rationale.
                const existingRows = await trx
                    .selectFrom(table)
                    .select(['key', 'value_encrypted'])
                    .where(owner, '=', ownerId)
                    .execute();
                const stored = new Map(existingRows.map((r) => [r.key, r.value_encrypted]));
                for (const v of next) {
                    if ('keep' in v && !stored.has(v.keep)) throw new UnknownEnvKeyError(v.keep);
                }
                const removed = [...stored.keys()].filter((k) => !desiredKeys.has(k));
                if (removed.length > 0) {
                    await trx.deleteFrom(table).where(owner, '=', ownerId).where('key', 'in', removed).execute();
                }
                for (const v of next) {
                    if ('keep' in v && v.keep === v.key) continue;
                    await trx
                        .insertInto(table)
                        .values({
                            id: randomUUID(),
                            [owner]: ownerId,
                            key: v.key,
                            // The keep loop above refused any key not in `stored`.
                            value_encrypted: 'keep' in v ? stored.get(v.keep)! : encrypt(v.value),
                            updated_at: now,
                        })
                        .onConflict((oc) =>
                            oc.columns([owner, 'key']).doUpdateSet((eb) => ({
                                value_encrypted: eb.ref('excluded.value_encrypted'),
                                updated_at: eb.ref('excluded.updated_at'),
                            })),
                        )
                        .execute();
                }
            });
        },
    };
}

export const projectEnvFileService = envVarStore('project_env_vars', 'project_id');

/** Per-repo secrets (ADR 0036 amendment): they win over project and org values in that repo's setup script. */
export const repoEnvFileService = {
    ...envVarStore('repo_env_vars', 'repo_id'),

    /** Every repo secret of every repo in the project, for masking: two repos may hold the same key with different values. */
    async dbListForProject(projectId: string): Promise<Array<{ key: string; value: string }>> {
        const rows = await db
            .selectFrom('repo_env_vars')
            .innerJoin('project_repos', 'project_repos.id', 'repo_env_vars.repo_id')
            .select(['repo_env_vars.key', 'repo_env_vars.value_encrypted'])
            .where('project_repos.project_id', '=', projectId)
            .execute();
        return rows.map((r) => ({ key: r.key, value: decrypt(r.value_encrypted) }));
    },
};
