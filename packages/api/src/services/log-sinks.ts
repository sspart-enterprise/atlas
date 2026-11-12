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
import { iso } from './agent-scorecard.js';
import { writeAudit } from './audit.js';
import { withAdvisoryLock } from './cluster-lock.js';
import { decrypt, encrypt } from './crypto.js';
import { caCerts } from './log-sink-webhook.js';
import { assertOutboundHost } from './outbound-guard.js';

// ADR 0045 — the sinks an org admin configures. Delivery is log-sink-drain.ts.

/** Who made a change, for its audit row. Only a signed-in org admin manages sinks. */
export type Actor = { user_id: string; ip: string | null };

const MAX_SINKS = 10;
/** Rows (live + dead, F8) one sink may hold before the drain turns it off. */
export const MAX_OUTBOX = 1_000_000;
// One key for every create/update: the sink count and the backfill count are
// checked and acted on with no other create in between (F25).
const ADMIN_LOCK = 'atlas:logsink:admin';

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
    const err = s.last_error_at ? Date.parse(iso(s.last_error_at) ?? '') : null;
    const ok = s.last_delivered_at ? Date.parse(iso(s.last_delivered_at) ?? '') : null;
    if (err !== null && (ok === null || err > ok)) return 'failing';
    return ok === null ? 'new' : 'ok';
}

async function readSinks(ex: Transaction<DB> | typeof db, id?: string): Promise<ILogSink[]> {
    const rows = await ex
        .selectFrom('log_sinks as s')
        .selectAll('s')
        .select([
            sql<string>`(SELECT count(*) FROM log_sink_outbox o WHERE o.sink_id = s.id AND o.dead_at IS NULL)`.as('pending'),
            sql<string>`(SELECT count(*) FROM log_sink_outbox o WHERE o.sink_id = s.id AND o.dead_at IS NOT NULL)`.as('dead'),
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
        created_at: iso(r.created_at) ?? '',
        updated_at: iso(r.updated_at) ?? '',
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
 */
async function backfill(trx: Transaction<DB>, sinkId: string, from: string): Promise<void> {
    const counted = await sql<{ queued: string; adding: string }>`
        SELECT (SELECT count(*) FROM log_sink_outbox WHERE sink_id = ${sinkId}) AS queued,
               (SELECT count(*) FROM audit_log a WHERE a.created_at >= ${from}::timestamptz
                  AND NOT EXISTS (SELECT 1 FROM log_sink_outbox o WHERE o.sink_id = ${sinkId} AND o.audit_id = a.id)) AS adding`.execute(trx);
    const n = Number(counted.rows[0]?.queued ?? 0) + Number(counted.rows[0]?.adding ?? 0);
    if (n > MAX_OUTBOX) {
        throw new ApiError(
            'validation_error',
            `That would queue ${n.toLocaleString('en-US')} events; the limit is ${MAX_OUTBOX.toLocaleString('en-US')}. Pick a later start.`,
            400,
        );
    }
    await sql`INSERT INTO log_sink_outbox (sink_id, audit_id)
              SELECT ${sinkId}, id FROM audit_log WHERE created_at >= ${from}::timestamptz
              ON CONFLICT DO NOTHING`.execute(trx);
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
            // A disabled sink queues nothing (decision 10); turning it on later takes the same field.
            if (input.backfill_from && input.enabled) await backfill(trx, id, input.backfill_from);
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
            const cur = await trx.selectFrom('log_sinks').selectAll().where('id', '=', id).forUpdate().executeTakeFirst();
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
            if (f.backfill_from && row.enabled) await backfill(trx, id, f.backfill_from);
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

export async function deleteLogSink(id: string, actor: Actor): Promise<void> {
    await db.transaction().execute(async (trx) => {
        // The outbox rows (live and dead) go with it (ON DELETE CASCADE).
        const row = await trx.deleteFrom('log_sinks').where('id', '=', id).returningAll().executeTakeFirst();
        if (!row) throw notFound();
        await audit(trx, actor, 'log_sink.delete', id, auditDetail(row));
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

// ponytail: at most 1,000 dead letters listed; Retry and Discard act on all of them. Page it if a sink ever holds more.
const DEAD_LETTER_LIST_MAX = 1000;

export async function listDeadLetters(id: string): Promise<ILogSinkDeadLetter[]> {
    await sinkExists(id);
    const rows = await db
        .selectFrom('log_sink_outbox as o')
        .innerJoin('audit_log as a', 'a.id', 'o.audit_id')
        .select(['o.audit_id', 'a.action', 'a.created_at', 'o.attempts', 'o.last_error', 'o.dead_at'])
        .where('o.sink_id', '=', id)
        .where('o.dead_at', 'is not', null)
        .orderBy('o.audit_id')
        .limit(DEAD_LETTER_LIST_MAX)
        .execute();
    return rows.map((r) => ({
        audit_id: String(r.audit_id),
        action: r.action as AuditAction,
        created_at: iso(r.created_at) ?? '',
        attempts: r.attempts,
        last_error: r.last_error,
        dead_at: iso(r.dead_at) ?? '',
    }));
}

/** Retry puts every dead letter back in the queue (it arrives out of order, decision 3c); discard deletes them. */
export async function actOnDeadLetters(id: string, action: 'retry' | 'discard', actor: Actor): Promise<{ count: number }> {
    return db.transaction().execute(async (trx) => {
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
    });
}
