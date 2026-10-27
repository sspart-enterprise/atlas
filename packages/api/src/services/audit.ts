import type { Kysely, Transaction } from 'kysely';
import type { FastifyRequest } from 'fastify';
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

/** Audit an action taken by the request's principal (a run acts for its user). */
export async function auditFrom(
    req: FastifyRequest,
    action: AuditAction,
    target: { type: string; id: string },
    detail: Record<string, unknown> = {},
): Promise<void> {
    const p = req.principal;
    const userId = p?.kind === 'user' ? p.user.id : p?.kind === 'run' ? p.run.user_id : null;
    await writeAudit({ user_id: userId, action, target_type: target.type, target_id: target.id, detail, ip: req.ip ?? null });
}

/** Which keys a replace-all secret write adds, changes and removes — never the values. */
export function keyDiff(
    before: Array<{ key: string; value: string }>,
    after: Array<{ key: string; value: string }>,
): { added: string[]; changed: string[]; removed: string[] } {
    const old = new Map(before.map((v) => [v.key, v.value]));
    const next = new Map(after.map((v) => [v.key, v.value]));
    return {
        added: [...next.keys()].filter((k) => !old.has(k)).sort(),
        changed: [...next.keys()].filter((k) => old.has(k) && old.get(k) !== next.get(k)).sort(),
        removed: [...old.keys()].filter((k) => !next.has(k)).sort(),
    };
}
