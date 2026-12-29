// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { randomUUID } from 'node:crypto';
import { sql, type Selectable, type Transaction } from 'kysely';
import type {
    AuditAction,
    CreateLogSinkInput,
    ILogSink,
    ILogSinkDeadLetter,
    LogSinkHealth,
    LogSinkKind,
    UpdateLogSinkInput,
} from '@atlas/shared';
import { db } from '../db/kysely-client.js';
import type { DB, LogSinksTable } from '../db/types.js';
import { ApiError } from '../utils/errors.js';
import { iso, isoAt } from '../utils/iso.js';
import { writeAudit } from './audit.js';
import { withAdvisoryLock } from './cluster-lock.js';
import { decrypt, encrypt } from './crypto.js';
import { caCerts } from './log-sink-webhook.js';
import { assertOutboundHost } from './outbound-guard.js';

// ADR 0045 — the sinks an org admin configures. Delivery is log-sink-drain.ts.

/** Who made a change, for its audit row. Only a signed-in org admin manages sinks. */
export type Actor = { user_id: string; ip: string | null };

const MAX_SINKS = 10;
/** Rows (live + dead, F8) one sink may hold before the drain turns it off. An object so a test can lower it. */
export const OUTBOX_CAP = { max: 1_000_000 };
// One key for every create/update: the sink count and the backfill count are
// checked and acted on with no other create in between (F25).
const ADMIN_LOCK = 'atlas:logsink:admin';
/**
 * The list shows at most this many waiting / dead events per sink, plus one
 * meaning "more". It is polled every 10 s, so it must not count a 1M backlog.
 * The web page prints `10,000+` past it (AdminLogStreaming.tsx).
 */
const SHOWN_COUNT_CAP = 10_000;
/** Outbox rows a sink delete removes per statement, before the sink row goes. */
const DELETE_BATCH = 10_000;

type SinkRow = Selectable<LogSinksTable>;

const notFound = () => new ApiError('not_found', 'Log sink not found', 404);

/** What an audit row or log line may say about a webhook URL: no query, no fragment (F4). */
function urlForLog(url: string): string {
    const u = new URL(url);
    return `${u.origin}${u.pathname}`;
}

function auditDetail(s: Pick<SinkRow, 'name' | 'kind' | 'url' | 'host' | 'port' | 'enabled'>, extra: Record<string, unknown> = {}) {
    const target = s.kind === 'webhook' && s.url ? { url: urlForLog(s.url) } : { host: s.host, port: s.port };
    return { name: s.name, kind: s.kind, ...target, enabled: s.enabled, ...extra };
}

/** The URL as Atlas will dial it (WHATWG-normalised host, re-checked by the outbound guard). */
function checkedUrl(url: string): string {
    const u = new URL(url);
    assertOutboundHost(u.hostname);
    return u.href;
}

function checkedCa(pem: string | null | undefined): string | null {
    if (!pem?.trim()) return null;
    try {
        caCerts(pem);
    } catch {
        throw new ApiError('validation_error', 'The CA certificate is not a valid PEM certificate', 400);
    }
    return pem;
}

function health(s: SinkRow): LogSinkHealth {
    if (!s.enabled) return 'off';
    const err = s.last_error_at ? Date.parse(isoAt(s.last_error_at)) : null;
    const ok = s.last_delivered_at ? Date.parse(isoAt(s.last_delivered_at)) : null;
    if (err !== null && (ok === null || err > ok)) return 'failing';
    return ok === null ? 'new' : 'ok';
}

async function readSinks(ex: Transaction<DB> | typeof db, id?: string): Promise<ILogSink[]> {
    const rows = await ex
        .selectFrom('log_sinks as s')
        .selectAll('s')
        .select([
            sql<string>`(SELECT count(*) FROM (SELECT 1 FROM log_sink_outbox o WHERE o.sink_id = s.id AND o.dead_at IS NULL LIMIT ${SHOWN_COUNT_CAP + 1}) c)`.as('pending'),
            sql<string>`(SELECT count(*) FROM (SELECT 1 FROM log_sink_outbox o WHERE o.sink_id = s.id AND o.dead_at IS NOT NULL LIMIT ${SHOWN_COUNT_CAP + 1}) c)`.as('dead'),
        ])
        .$if(id !== undefined, (q) => q.where('s.id', '=', id as string))
        .orderBy('s.created_at')
        .orderBy('s.id')
        .execute();
    return rows.map((r) => ({
        id: r.id,
        name: r.name,
        kind: r.kind,
        url: r.url,
        host: r.host,
        port: r.port,
        ca_pem: r.ca_pem,
        secret_set: r.secret_enc !== null,
        enabled: r.enabled,
        pending: Number(r.pending),
        dead: Number(r.dead),
        health: health(r),
        last_delivered_at: iso(r.last_delivered_at),
        last_error: r.last_error,
        last_error_at: iso(r.last_error_at),
        created_at: isoAt(r.created_at),
        updated_at: isoAt(r.updated_at),
    }));
}

async function readSink(ex: Transaction<DB>, id: string): Promise<ILogSink> {
    const [s] = await readSinks(ex, id);
    if (!s) throw notFound();
    return s;
}

/**
 * Queue every audit row at or after `from` (ADR 0045 decision 10), refused
 * when the sink would then hold more than the cap. Caller holds ADMIN_LOCK.
 *
 * `fenced` is for a sink the enqueue trigger cannot see yet (created, or
 * turned on, in this uncommitted transaction). An audit row whose trigger runs
 * before this commits queues nothing for it, and the backfill's snapshot misses
 * any such row that commits after the backfill starts. So, last, this takes
 * SHARE on audit_log: that waits out every writer already inserting and holds
 * new ones until commit, whose triggers then see the sink. The rows committed
 * in between were all written by transactions open at, or begun after, the
 * moment `oldest` is read, so their `created_at` (DEFAULT now(), the writer's
 * transaction start) is at or after `oldest`: the catch-up re-queues from there.
 * With no other transaction open, `oldest` is this transaction's own start
 * (it began before the read), so the catch-up spans only the backfill itself.
 */
async function backfill(trx: Transaction<DB>, sinkId: string, from: string, fenced: boolean): Promise<void> {
    const counted = await sql<{ queued: string; adding: string }>`
        SELECT (SELECT count(*) FROM log_sink_outbox WHERE sink_id = ${sinkId}) AS queued,
               (SELECT count(*) FROM audit_log a WHERE a.created_at >= ${from}::timestamptz
                  AND NOT EXISTS (SELECT 1 FROM log_sink_outbox o WHERE o.sink_id = ${sinkId} AND o.audit_id = a.id)) AS adding`.execute(trx);
    const n = Number(counted.rows[0]?.queued ?? 0) + Number(counted.rows[0]?.adding ?? 0);
    if (n > OUTBOX_CAP.max) {
        throw new ApiError(
            'validation_error',
            `That would queue ${n.toLocaleString('en-US')} events; the limit is ${OUTBOX_CAP.max.toLocaleString('en-US')}. Pick a later start.`,
            400,
        );
    }
    // Read before the backfill's snapshot. Transactions are this database's only: no other writes audit_log.
    // None open (or none visible): this transaction's start, now(), which is still before the backfill.
    const oldest = fenced
        ? (
              await sql<{ t: string }>`SELECT coalesce(min(xact_start), now())::text AS t FROM pg_stat_activity
                  WHERE datname = current_database() AND xact_start IS NOT NULL AND pid <> pg_backend_pid()`.execute(trx)
          ).rows[0]?.t
        : undefined;
    await sql`INSERT INTO log_sink_outbox (sink_id, audit_id)
              SELECT ${sinkId}, id FROM audit_log WHERE created_at >= ${from}::timestamptz
              ON CONFLICT DO NOTHING`.execute(trx);
    if (!fenced) return;
    try {
        // Audit writes wait while this is queued; a writer stuck mid-transaction must not stall them for long.
        // The timeout covers this LOCK only, then goes back to what it was, so the catch-up cannot hit it (M2).
        const prev = await sql<{ v: string }>`SELECT current_setting('lock_timeout') AS v`.execute(trx);
        await sql`SET LOCAL lock_timeout = '2s'`.execute(trx);
        await sql`LOCK TABLE audit_log IN SHARE MODE`.execute(trx);
        await sql`SELECT set_config('lock_timeout', ${prev.rows[0]?.v ?? '0'}, true)`.execute(trx);
        await sql`INSERT INTO log_sink_outbox (sink_id, audit_id)
                  SELECT ${sinkId}, id FROM audit_log WHERE created_at >= greatest(${from}::timestamptz, ${oldest ?? from}::timestamptz)
                  ON CONFLICT DO NOTHING`.execute(trx);
    } catch (err) {
        // 55P03 lock timeout, 40P01 deadlock, 57014 statement timeout: all mean "busy", none left anything behind.
        if (['55P03', '40P01', '57014'].includes((err as { code?: string }).code ?? '')) {
            throw new ApiError('conflict', 'The audit log is busy; try again in a moment', 409);
        }
        throw err;
    }
}

/** A backfill needs the sink on: a disabled sink queues nothing, and silently dropping the date would lose the gap (I1). */
function backfillNeedsOn(backfillFrom: string | null | undefined, enabled: boolean): void {
    if (backfillFrom && !enabled) {
        throw new ApiError('validation_error', 'A backfill ("send events from") needs the sink turned on; send enabled: true with it', 400);
    }
}

async function audit(trx: Transaction<DB>, actor: Actor, action: AuditAction, id: string, detail: Record<string, unknown>) {
    await writeAudit({ user_id: actor.user_id, action, target_type: 'log_sink', target_id: id, detail, ip: actor.ip }, trx);
}

export async function listLogSinks(): Promise<ILogSink[]> {
    return readSinks(db);
}

export async function createLogSink(input: CreateLogSinkInput, actor: Actor): Promise<ILogSink> {
    const target =
        input.kind === 'webhook'
            ? { url: checkedUrl(input.url), host: null, port: null, secret_enc: encrypt(input.secret) }
            : { url: null, host: assertOutboundHost(input.host), port: input.port, secret_enc: null };
    const ca_pem = checkedCa(input.ca_pem);
    backfillNeedsOn(input.backfill_from, input.enabled);
    return withAdvisoryLock(ADMIN_LOCK, () =>
        db.transaction().execute(async (trx) => {
            const count = await trx.selectFrom('log_sinks').select((eb) => eb.fn.countAll<string>().as('n')).executeTakeFirstOrThrow();
            if (Number(count.n) >= MAX_SINKS) throw new ApiError('conflict', `At most ${MAX_SINKS} log sinks`, 409);
            const id = randomUUID();
            const row = await trx
                .insertInto('log_sinks')
                .values({ id, name: input.name, kind: input.kind, ...target, ca_pem, enabled: input.enabled, created_by: actor.user_id })
                .returningAll()
                .executeTakeFirstOrThrow();
            if (input.backfill_from) await backfill(trx, id, input.backfill_from, true);
            // Read before the audit row: the trigger queues that row to this sink too.
            const sink = await readSink(trx, id);
            await audit(trx, actor, 'log_sink.create', id, auditDetail(row, input.backfill_from ? { backfill_from: input.backfill_from } : {}));
            return sink;
        }),
    );
}

export async function updateLogSink(id: string, input: UpdateLogSinkInput, actor: Actor): Promise<ILogSink> {
    const f = input as UpdateLogSinkInput & { url?: string; secret?: string; host?: string; port?: number };
    return withAdvisoryLock(ADMIN_LOCK, () =>
        db.transaction().execute(async (trx) => {
            // No row lock: ADMIN_LOCK already serialises edits, and FOR UPDATE would block every audit
            // write's FK check (FOR KEY SHARE) on this sink for the whole transaction. The UPDATE below
            // changes no key, so it takes FOR NO KEY UPDATE, which does not conflict with it.
            const cur = await trx.selectFrom('log_sinks').selectAll().where('id', '=', id).executeTakeFirst();
            if (!cur) throw notFound();
            // The schema refuses a body mixing kinds; this refuses one of the other kind (F19). The CHECK is the backstop.
            if (cur.kind === 'webhook' && (f.host !== undefined || f.port !== undefined)) {
                throw new ApiError('validation_error', 'A webhook sink has no host or port', 400);
            }
            if (cur.kind === 'syslog' && (f.url !== undefined || f.secret !== undefined)) {
                throw new ApiError('validation_error', 'A syslog sink has no URL or secret', 400);
            }
            const row = await trx
                .updateTable('log_sinks')
                .set({
                    ...(f.name !== undefined ? { name: f.name } : {}),
                    ...(f.enabled !== undefined ? { enabled: f.enabled } : {}),
                    ...(f.ca_pem !== undefined ? { ca_pem: checkedCa(f.ca_pem) } : {}),
                    ...(f.url !== undefined ? { url: checkedUrl(f.url) } : {}),
                    // Omitted keeps the stored secret.
                    ...(f.secret !== undefined ? { secret_enc: encrypt(f.secret) } : {}),
                    ...(f.host !== undefined ? { host: assertOutboundHost(f.host) } : {}),
                    ...(f.port !== undefined ? { port: f.port } : {}),
                    updated_at: sql<string>`now()`,
                })
                .where('id', '=', id)
                .returningAll()
                .executeTakeFirstOrThrow();
            backfillNeedsOn(f.backfill_from, row.enabled);
            // Fenced only when this turns the sink on: an enabled sink's trigger already queues every new row.
            if (f.backfill_from) await backfill(trx, id, f.backfill_from, !cur.enabled);
            const sink = await readSink(trx, id);
            await audit(
                trx,
                actor,
                'log_sink.update',
                id,
                auditDetail(row, {
                    ...(f.backfill_from ? { backfill_from: f.backfill_from } : {}),
                    ...(f.secret !== undefined ? { secret_changed: true } : {}),
                }),
            );
            return sink;
        }),
    );
}

/**
 * Off first, in its own commit, so new audit writes stop queueing to it; then
 * the backlog in batches; then the row. Deleting a busy row straight away would
 * hold FOR UPDATE through a cascade over up to 1M rows, and every audit write
 * that read the sink as enabled would wait on it and then fail its FK check.
 * What is left is the F24 race: a trigger that read `enabled` just before the
 * off commit and checks its FK just after the final DELETE commits.
 */
export async function deleteLogSink(id: string, actor: Actor): Promise<void> {
    await withAdvisoryLock(ADMIN_LOCK, async () => {
        const before = await db.selectFrom('log_sinks').selectAll().where('id', '=', id).executeTakeFirst();
        if (!before) throw notFound();
        // Audited with the off commit: if the purge below is interrupted, the log still says why the stream stopped (M5).
        await db.transaction().execute(async (trx) => {
            await trx.updateTable('log_sinks').set({ enabled: false, updated_at: sql<string>`now()` }).where('id', '=', id).execute();
            await audit(trx, actor, 'log_sink.update', id, auditDetail({ ...before, enabled: false }, { reason: 'deleting' }));
        });
        for (;;) {
            const res = await sql`DELETE FROM log_sink_outbox WHERE ctid = ANY(ARRAY(
                                      SELECT ctid FROM log_sink_outbox WHERE sink_id = ${id} LIMIT ${DELETE_BATCH}))`.execute(db);
            if (Number(res.numAffectedRows ?? 0) === 0) break;
        }
        await db.transaction().execute(async (trx) => {
            // Rows queued by writers that read `enabled` before it went off go with it (ON DELETE CASCADE).
            const row = await trx.deleteFrom('log_sinks').where('id', '=', id).returningAll().executeTakeFirst();
            if (!row) throw notFound();
            await audit(trx, actor, 'log_sink.delete', id, auditDetail(before));
        });
    });
}

/** A sink as the drain dials it, with the webhook secret decrypted. Never returned by a route. */
export interface ILogSinkTarget {
    id: string;
    name: string;
    kind: LogSinkKind;
    url: string | null;
    host: string | null;
    port: number | null;
    ca_pem: string | null;
    secret: string | null;
    enabled: boolean;
}

export async function loadSinkTarget(id: string): Promise<ILogSinkTarget | null> {
    const r = await db.selectFrom('log_sinks').selectAll().where('id', '=', id).executeTakeFirst();
    if (!r) return null;
    return {
        id: r.id,
        name: r.name,
        kind: r.kind,
        url: r.url,
        host: r.host,
        port: r.port,
        ca_pem: r.ca_pem,
        secret: r.secret_enc ? decrypt(r.secret_enc) : null,
        enabled: r.enabled,
    };
}

async function sinkExists(id: string): Promise<void> {
    const r = await db.selectFrom('log_sinks').select('id').where('id', '=', id).executeTakeFirst();
    if (!r) throw notFound();
}

/** Dead letters one page lists; the next page starts `after` the last audit id. Retry and Discard act on all of them. */
export const DEAD_LETTER_PAGE = 1000;

export async function listDeadLetters(id: string, after?: string): Promise<ILogSinkDeadLetter[]> {
    await sinkExists(id);
    let q = db
        .selectFrom('log_sink_outbox as o')
        .innerJoin('audit_log as a', 'a.id', 'o.audit_id')
        .select(['o.audit_id', 'a.action', 'a.created_at', 'o.attempts', 'o.last_error', 'o.dead_at'])
        .where('o.sink_id', '=', id)
        .where('o.dead_at', 'is not', null);
    if (after !== undefined) q = q.where('o.audit_id', '>', after);
    const rows = await q.orderBy('o.audit_id').limit(DEAD_LETTER_PAGE).execute();
    return rows.map((r) => ({
        audit_id: String(r.audit_id),
        action: r.action as AuditAction,
        created_at: isoAt(r.created_at),
        attempts: r.attempts,
        last_error: r.last_error,
        dead_at: isoAt(r.dead_at),
    }));
}

/** Retry puts every dead letter back in the queue (it arrives out of order, decision 3c); discard deletes them. */
export async function actOnDeadLetters(id: string, action: 'retry' | 'discard', actor: Actor): Promise<{ count: number }> {
    // Under ADMIN_LOCK: a fenced backfill's catch-up may wait on these rows while this audit row waits on its SHARE lock (40P01).
    return withAdvisoryLock(ADMIN_LOCK, () => db.transaction().execute(async (trx) => {
        const sink = await trx.selectFrom('log_sinks').select('name').where('id', '=', id).executeTakeFirst();
        if (!sink) throw notFound();
        const res =
            action === 'retry'
                ? await trx
                      .updateTable('log_sink_outbox')
                      .set({ dead_at: null, rejections: 0, attempts: 0, next_attempt_at: sql<string>`now()` })
                      .where('sink_id', '=', id)
                      .where('dead_at', 'is not', null)
                      .executeTakeFirst()
                : await trx.deleteFrom('log_sink_outbox').where('sink_id', '=', id).where('dead_at', 'is not', null).executeTakeFirst();
        const count = Number('numUpdatedRows' in res ? res.numUpdatedRows : res.numDeletedRows);
        await audit(trx, actor, 'log_sink.update', id, { name: sink.name, dead_letters: action, count });
        return { count };
    }));
}
