// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import type { IAuditEvent, ILogSinkTestResult } from '@atlas/shared';
import { db } from '../db/kysely-client.js';
import { ApiError } from '../utils/errors.js';
import { appLog } from './app-log.js';
import { toAuditEntry, toAuditEvent, writeAudit } from './audit.js';
import { tryWithAdvisoryLock } from './cluster-lock.js';
import { sendExternalForEach } from './external-notifications.js';
import { postWebhook, type DeliveryResult } from './log-sink-webhook.js';
import { sendSyslog } from './log-sink-syslog.js';
import { loadSinkTarget, OUTBOX_CAP, type Actor, type ILogSinkTarget } from './log-sinks.js';
import { notificationsService } from './notifications.js';

// ADR 0045 decisions 3-5 and 11 — the outbox drain. Every replica runs the
// timer; each sink drains under its own advisory lock, so one batch per sink
// is in flight across the cluster (bar the accepted lock-loss case, F9). Rows
// are deleted only after the receiver accepted them, so a replica dying
// mid-batch loses nothing: the next holder resends (at least once).

const DRAIN_INTERVAL_MS = 5_000;
const BATCH_SIZE = 100;
/** Rejections of a lone event before it is dead-lettered. */
const DEAD_AFTER = 5;
/** Time one sink may hold this replica's drain per tick, so one busy sink cannot starve the others. */
const SINK_BUDGET_MS = 10_000;
const TURNED_OFF = 'Turned off: 1,000,000 events were waiting. Fix the receiver, then turn the sink back on.';

/** Head-of-line backoff after the `attempts`-th failure: 5 s doubling, capped at 1 h. */
export function backoffMs(attempts: number): number {
    return Math.min(3_600_000, 5_000 * 2 ** (attempts - 1));
}

async function deliver(t: ILogSinkTarget, events: IAuditEvent[]): Promise<DeliveryResult> {
    if (t.kind === 'webhook') {
        if (!t.url || !t.secret) return { ok: false, rejected: false, error: 'the webhook has no URL or secret' };
        return postWebhook({ url: t.url, secret: t.secret, ca_pem: t.ca_pem }, events);
    }
    if (!t.host || !t.port) return { ok: false, rejected: false, error: 'the syslog sink has no host or port' };
    return sendSyslog({ host: t.host, port: t.port, ca_pem: t.ca_pem }, events);
}

/** At the cap: turn the sink off once (the conditional UPDATE), audit it as the system, tell the org admins. */
async function turnOffIfFull(id: string): Promise<void> {
    // Is the cap-th row there? Stops at the cap rather than counting past it. Dead letters count too (F8);
    // checked only after a failure, so at 1 h backoff it can overshoot (accepted).
    const full = await sql`SELECT 1 FROM log_sink_outbox WHERE sink_id = ${id} OFFSET ${OUTBOX_CAP.max - 1} LIMIT 1`.execute(db);
    if (full.rows.length === 0) return;
    const off = await db.transaction().execute(async (trx) => {
        const row = await trx
            .updateTable('log_sinks')
            .set({ enabled: false, last_error: TURNED_OFF, last_error_at: sql<string>`now()`, updated_at: sql<string>`now()` })
            .where('id', '=', id)
            .where('enabled', '=', true)
            .returning('name')
            .executeTakeFirst();
        if (row) {
            await writeAudit(
                { user_id: null, action: 'log_sink.update', target_type: 'log_sink', target_id: id, detail: { enabled: false, reason: 'outbox_full' } },
                trx,
            );
        }
        return row;
    });
    if (off) await notifyTurnedOff(id, off.name);
}

const NOTIFY_TRIES = 3;

/**
 * In app and out (event_key, like budgets): the stream to the SIEM has stopped.
 * The disable has committed and will not fire again, so a failed create is
 * retried here and, failing that, logged as an error with the sink id. A failed
 * outward send is already on the row (Notification Log → Retry).
 */
async function notifyTurnedOff(id: string, name: string): Promise<void> {
    const message = `Log sink "${name}" was turned off: 1,000,000 events were waiting. Fix the receiver, then turn it back on.`;
    for (let attempt = 1; ; attempt++) {
        try {
            const rows = await notificationsService.create({
                event_type: 'log_sink.disabled',
                event_key: 'log_sink.disabled',
                kind: 'system',
                message,
                link_url: '/admin/audit',
            });
            await sendExternalForEach(rows, 'log_sink.disabled').catch((err: unknown) =>
                appLog().warn({ err, sink_id: id }, '[log-sinks] outward notice of a turned-off sink failed; Retry is on the Notification Log'),
            );
            return;
        } catch (err) {
            if (attempt >= NOTIFY_TRIES) {
                appLog().error({ err, sink_id: id }, '[log-sinks] sink turned off, but the org admins could not be notified');
                return;
            }
            await new Promise((r) => setTimeout(r, 1_000 * attempt));
        }
    }
}

/** One batch. False when there is nothing due (or the sink is gone or off). */
async function drainBatch(id: string): Promise<boolean> {
    const t = await loadSinkTarget(id);
    if (!t?.enabled) return false;
    // Re-read the head every batch: rows another holder (lock loss, F9) already delivered are gone.
    const head = await db
        .selectFrom('log_sink_outbox')
        .select(['audit_id', 'attempts', 'rejections', sql<boolean>`next_attempt_at <= now()`.as('due')])
        .where('sink_id', '=', id)
        .where('dead_at', 'is', null)
        .orderBy('audit_id')
        .limit(1)
        .executeTakeFirst();
    if (!head?.due) return false;
    const rows = await db
        .selectFrom('log_sink_outbox as o')
        .innerJoin('audit_log as a', 'a.id', 'o.audit_id')
        .leftJoin('users as u', 'u.id', 'a.user_id')
        .selectAll('a')
        .select('u.email as user_email')
        .where('o.sink_id', '=', id)
        .where('o.dead_at', 'is', null)
        .orderBy('o.audit_id')
        // While the head has been rejected, send one at a time to find the poison event.
        .limit(head.rejections > 0 ? 1 : BATCH_SIZE)
        .execute();
    if (rows.length === 0) return false;
    const ids = rows.map((r) => String(r.id));
    const result = await deliver(
        t,
        rows.map((r) => toAuditEvent(toAuditEntry(r), r.user_email)),
    );

    if (result.ok) {
        // Exactly the pairs sent: rows queued meanwhile, or a sink deleted mid-batch, are untouched.
        await db.deleteFrom('log_sink_outbox').where('sink_id', '=', id).where('audit_id', 'in', ids).execute();
        await db.updateTable('log_sinks').set({ last_delivered_at: sql<string>`now()` }).where('id', '=', id).execute();
        return true;
    }

    const lone = rows.length === 1;
    const dies = result.rejected && lone && head.rejections + 1 >= DEAD_AFTER;
    await db
        .updateTable('log_sink_outbox')
        .set((eb) => ({
            attempts: eb('attempts', '+', 1),
            // Only the head's time is ever checked, so the batch shares the head's backoff.
            next_attempt_at: sql<string>`now() + make_interval(secs => ${backoffMs(head.attempts + 1) / 1000})`,
            last_error: result.error,
            ...(result.rejected ? { rejections: eb('rejections', '+', 1) } : {}),
            ...(dies ? { dead_at: sql<string>`now()` } : {}),
        }))
        .where('sink_id', '=', id)
        .where('audit_id', 'in', ids)
        .where('dead_at', 'is', null)
        .execute();
    await db.updateTable('log_sinks').set({ last_error: result.error, last_error_at: sql<string>`now()` }).where('id', '=', id).execute();
    await turnOffIfFull(id);
    // A dead-lettered event leaves the queue: its neighbours may go straight away.
    return dies;
}

/** Drain one sink until it has nothing due or its budget is spent. The caller holds `atlas:logsink:<id>`. */
export async function drainSink(id: string): Promise<void> {
    const until = Date.now() + SINK_BUDGET_MS;
    while (!stopped && Date.now() < until && (await drainBatch(id)));
}

/** Every enabled sink with a due head, oldest sink first, one at a time; a sink another session holds is skipped. Never throws. */
export async function drainAllSinks(): Promise<void> {
    let ids: string[];
    try {
        const rows = await db
            .selectFrom('log_sinks as s')
            .select('s.id')
            .where('s.enabled', '=', true)
            .where(
                sql<boolean>`(SELECT o.next_attempt_at FROM log_sink_outbox o
                              WHERE o.sink_id = s.id AND o.dead_at IS NULL ORDER BY o.audit_id LIMIT 1) <= now()`,
            )
            .orderBy('s.created_at')
            .orderBy('s.id')
            .execute();
        ids = rows.map((r) => r.id);
    } catch (err) {
        appLog().warn({ err }, '[log-sinks] could not list sinks to drain');
        return;
    }
    for (const id of ids) {
        if (stopped) return;
        try {
            await tryWithAdvisoryLock(`atlas:logsink:${id}`, () => drainSink(id));
        } catch (err) {
            appLog().warn({ err, sink_id: id }, '[log-sinks] drain failed');
        }
    }
}

// Per replica on purpose (ADR 0041 decision 10's harmless class): a second
// replica's tick only loses each sink's lock race.
let timer: NodeJS.Timeout | null = null;
let running = false;
// Read by the tick in flight, so shutdown stops it between batches, not only between ticks.
let stopped = false;

export function startLogSinkDrain(): void {
    stopLogSinkDrain();
    stopped = false;
    timer = setInterval(() => {
        if (running) return;
        running = true;
        void drainAllSinks().finally(() => {
            running = false;
        });
    }, DRAIN_INTERVAL_MS);
    timer.unref();
}

/** Stops new ticks and new batches. An in-flight batch is not awaited: its rows stay queued until accepted (F10). */
export function stopLogSinkDrain(): void {
    stopped = true;
    if (timer) clearInterval(timer);
    timer = null;
}

/** One synthetic `log_sink.test` event straight to the receiver, not through the outbox; health is left alone (decision 12). */
export async function sendTestEvent(id: string, actor: Actor): Promise<ILogSinkTestResult> {
    const t = await loadSinkTarget(id);
    if (!t) throw new ApiError('not_found', 'Log sink not found', 404);
    const user = await db.selectFrom('users').select('email').where('id', '=', actor.user_id).executeTakeFirst();
    const event: IAuditEvent = {
        id: `test-${randomUUID()}`,
        user_id: actor.user_id,
        runner_id: null,
        action: 'log_sink.test',
        target_type: 'log_sink',
        target_id: id,
        detail: { test: true },
        ip: actor.ip,
        created_at: new Date().toISOString(),
        user_email: user?.email ?? null,
    };
    const result = await deliver(t, [event]);
    // The receiver's error text is shown to the admin, not audited: it is the receiver's words, not ours.
    await writeAudit({ user_id: actor.user_id, action: 'log_sink.test', target_type: 'log_sink', target_id: id, detail: { name: t.name, ok: result.ok }, ip: actor.ip });
    return result.ok ? { ok: true, error: null } : { ok: false, error: result.error };
}
