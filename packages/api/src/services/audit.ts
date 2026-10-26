import type { Kysely, Transaction } from 'kysely';
import type { AuditAction } from '@atlas/shared';
import { db } from '../db/kysely-client.js';
import type { DB } from '../db/types.js';

/** Append one audit row (spec §3.4). `detail` must never hold a secret value. */
export async function writeAudit(
    entry: {
        user_id: string | null;
        action: AuditAction;
        target_type?: string;
        target_id?: string;
        detail?: Record<string, unknown>;
        ip?: string | null;
    },
    ex: Kysely<DB> | Transaction<DB> = db,
): Promise<void> {
    await ex
        .insertInto('audit_log')
        .values({
            user_id: entry.user_id,
            action: entry.action,
            target_type: entry.target_type ?? null,
            target_id: entry.target_id ?? null,
            detail: JSON.stringify(entry.detail ?? {}),
            ip: entry.ip ?? null,
        })
        .execute();
}
