// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { sql, type Kysely, type Selectable, type Transaction } from 'kysely';
import type { Req } from '../http/app.js';
import type { AuditAction, IAuditEntry, IAuditEvent, IAuditPage } from '@atlas/shared';
import { db } from '../db/kysely-client.js';
import { listUsers } from './users.js';
import type { AuditLogTable, DB } from '../db/types.js';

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
    req: Req,
    action: AuditAction,
    target: { type: string; id: string },
    detail: Record<string, unknown> = {},
): Promise<void> {
    const p = req.principal;
    const userId = p?.kind === 'user' ? p.user.id : p?.kind === 'run' ? p.run.user_id : null;
    // Decision 20: a SCIM change is the system's (user_id null), marked with the token that made it.
    // ADR 0050: the Atlas Assistant acts as its person; the row says it was the assistant, in which conversation.
    const full =
        p?.kind === 'scim'
            ? { ...detail, via: 'scim', scim_token_id: p.token.id }
            : p?.kind === 'run' && p.run.via === 'assistant'
              ? { ...detail, via: 'assistant', conversation_id: p.run.run_id }
              : detail;
    await writeAudit({ user_id: userId, action, target_type: target.type, target_id: target.id, detail: full, ip: req.ip });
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

export interface IAuditFilter {
    action?: string;
    user_id?: string;
    target_type?: string;
    /** Inclusive, on `created_at`. */
    from?: string;
    /** Exclusive, on `created_at`. */
    to?: string;
}

/** Admin → Audit log: newest first, keyset-paged on (`created_at`, `id`). `next_before` is the last
 *  row's id, so the cursor keeps Postgres's microseconds and breaks ties (one transaction shares `now()`). */
export async function listAuditPage(opts: IAuditFilter & { limit: number; before?: string }): Promise<IAuditPage> {
    const rows = await db
        .selectFrom('audit_log')
        .selectAll()
        .$if(opts.before !== undefined, (q) =>
            q.where(sql<boolean>`(created_at, id) < (SELECT created_at, id FROM audit_log WHERE id = ${opts.before})`),
        )
        .$if(opts.action !== undefined, (q) => q.where('action', '=', opts.action as string))
        .$if(opts.user_id !== undefined, (q) => q.where('user_id', '=', opts.user_id as string))
        .$if(opts.target_type !== undefined, (q) => q.where('target_type', '=', opts.target_type as string))
        .$if(opts.from !== undefined, (q) => q.where(sql<boolean>`created_at >= ${opts.from}::timestamptz`))
        .$if(opts.to !== undefined, (q) => q.where(sql<boolean>`created_at < ${opts.to}::timestamptz`))
        .orderBy('created_at', 'desc')
        .orderBy('id', 'desc')
        .limit(opts.limit + 1)
        .execute();
    const entries = rows.slice(0, opts.limit).map(toAuditEntry);
    const last = entries[entries.length - 1];
    return { entries, next_before: rows.length > opts.limit && last ? last.id : null };
}

export function toAuditEntry(r: Selectable<AuditLogTable>): IAuditEntry {
    const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : String(v));
    return {
        id: String(r.id),
        user_id: r.user_id,
        runner_id: r.runner_id,
        action: r.action as AuditAction,
        target_type: r.target_type,
        target_id: r.target_id,
        detail: (typeof r.detail === 'string' ? JSON.parse(r.detail) : r.detail) as Record<string, unknown>,
        ip: r.ip,
        created_at: iso(r.created_at),
    };
}

/** The one builder of an `IAuditEvent`, shared by the export and the log-sink drain (F20). */
export function toAuditEvent(e: IAuditEntry, email: string | null): IAuditEvent {
    return { ...e, user_email: email };
}

/** The whole filtered log, newest first, a page of 200 at a time (keyset), emails from one `listUsers` call. */
async function* auditEvents(filter: IAuditFilter): AsyncGenerator<IAuditEvent[]> {
    const emails = new Map((await listUsers({ activeOnly: false })).map((u) => [u.id, u.email]));
    let before: string | undefined;
    do {
        const page = await listAuditPage({ limit: 200, ...(before ? { before } : {}), ...filter });
        yield page.entries.map((e) => toAuditEvent(e, e.user_id ? (emails.get(e.user_id) ?? null) : null));
        before = page.next_before ?? undefined;
    } while (before);
}

export function csvCell(v: string | null): string {
    if (v === null) return '';
    const safe = /^[=+\-@\t\r]/.test(v) ? `'${v}` : v;
    return /["\r\n,]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

/** Admin → Audit log export: the whole filtered log, newest first, one chunk per page. */
export async function* auditCsv(filter: IAuditFilter): AsyncGenerator<string> {
    yield 'created_at,user_id,user_email,action,target_type,target_id,detail,ip\r\n';
    for await (const events of auditEvents(filter)) {
        yield events
            .map(
                (e) =>
                    [e.created_at, e.user_id, e.user_email, e.action, e.target_type, e.target_id, JSON.stringify(e.detail), e.ip]
                        .map(csvCell)
                        .join(',') + '\r\n',
            )
            .join('');
    }
}

/** Same log as NDJSON: one `IAuditEvent` per line. */
export async function* auditNdjson(filter: IAuditFilter): AsyncGenerator<string> {
    for await (const events of auditEvents(filter)) yield events.map((e) => JSON.stringify(e) + '\n').join('');
}
