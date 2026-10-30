import { sql, type Kysely, type Transaction } from 'kysely';
import type { FastifyRequest } from 'fastify';
import type { AuditAction, IAuditEntry, IAuditPage } from '@atlas/shared';
import { db } from '../db/kysely-client.js';
import type { DB } from '../db/types.js';

/** Append one audit row. `detail` must never hold a secret value. */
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

/** Admin → Audit log: newest first, keyset-paged on (`created_at`, `id`). `next_before` is the last
 *  row's id, so the cursor keeps Postgres's microseconds and breaks ties (one transaction shares `now()`). */
export async function listAuditPage(opts: {
    limit: number;
    before?: string;
    action?: string;
    user_id?: string;
}): Promise<IAuditPage> {
    const rows = await db
        .selectFrom('audit_log')
        .selectAll()
        .$if(opts.before !== undefined, (q) =>
            q.where(sql<boolean>`(created_at, id) < (SELECT created_at, id FROM audit_log WHERE id = ${opts.before})`),
        )
        .$if(opts.action !== undefined, (q) => q.where('action', '=', opts.action as string))
        .$if(opts.user_id !== undefined, (q) => q.where('user_id', '=', opts.user_id as string))
        .orderBy('created_at', 'desc')
        .orderBy('id', 'desc')
        .limit(opts.limit + 1)
        .execute();
    const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : String(v));
    const entries: IAuditEntry[] = rows.slice(0, opts.limit).map((r) => ({
        id: String(r.id),
        user_id: r.user_id,
        runner_id: r.runner_id,
        action: r.action as AuditAction,
        target_type: r.target_type,
        target_id: r.target_id,
        detail: (typeof r.detail === 'string' ? JSON.parse(r.detail) : r.detail) as Record<string, unknown>,
        ip: r.ip,
        created_at: iso(r.created_at),
    }));
    const last = entries[entries.length - 1];
    return { entries, next_before: rows.length > opts.limit && last ? last.id : null };
}
