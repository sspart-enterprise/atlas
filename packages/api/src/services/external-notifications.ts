// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { db } from '../db/kysely-client.js';
import { notificationsService, SKIPPED_NO_CHANNEL, SKIPPED_WHILE_HELD } from './notifications.js';
import { transports } from './transports/index.js';
import { HELD_PREFIX } from './transports/types.js';
import { flushDeferredPush } from './web-push.js';
import {
    getNotifyChannel,
    listNotifyRecipients,
    recordNotifyTest,
    type IGatingPrefs,
    type INotifyRecipient,
} from './user-preferences.js';
import { EXTERNAL_NOTIFICATION_EVENT_LABELS } from '@atlas/shared';
import type { ExternalNotificationEventKey } from '@atlas/shared';

// Orchestrator for the channel-agnostic external-notification surface. Owns
// the gating (quiet hours + per-event toggles) and dispatches each recipient's
// copy to that user's transport (Telegram, Teams, Slack or Email).
//
// Recipients (Atlas Enterprise P0, owner ruling 2026-10-27): until P2 picks
// recipients per event, every active user with a working channel gets every
// external notification, each gated by their OWN toggles and quiet hours.
// A notification row still carries one delivery state, so a quiet-hours hold
// is aggregate: users outside quiet hours get it at once; the row is held for
// the users who were inside quiet hours when it was raised, and the flush
// sends it to exactly those users once every one of them is out — nobody gets
// it twice. P2 replaces this with one row per recipient.

// A user's wall-clock HH:MM. A zone the formatter rejects (a hand-edited
// row, an engine without that zone) falls back to server-local time: a bad
// zone must never make every send throw.
function localHHMM(now: Date, tz: string | null): string {
    if (tz) {
        try {
            return new Intl.DateTimeFormat('en-GB', {
                hour: '2-digit',
                minute: '2-digit',
                // hourCycle, not hour12: some ICU builds render midnight as
                // "24:00" under hour12:false, which breaks the string compare.
                hourCycle: 'h23',
                timeZone: tz,
            }).format(now);
        } catch {
            /* fall through to server-local */
        }
    }
    return `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
}

// True iff `now` falls within the user's quiet-hours window AND the feature is
// enabled. With the toggle off, the window is ignored even if from/to are
// still populated. `from == to` is an empty window (off), not "all day".
export function isInQuietHours(
    g: Pick<IGatingPrefs, 'quiet_hours_enabled' | 'quiet_hours_from' | 'quiet_hours_to' | 'timezone'>,
    now: Date = new Date(),
): boolean {
    if (g.quiet_hours_enabled !== 1) return false;
    const { quiet_hours_from: from, quiet_hours_to: to } = g;
    if (!from || !to || from === to) return false;
    const local = localHHMM(now, g.timezone);
    // Wrap-around windows (22:00 → 08:00) are the common overnight case.
    if (from < to) return local >= from && local < to;
    return local >= from || local < to;
}

// Events that default to OFF (must be explicitly toggled on). Most events
// default to ON; opt-out events like the high-volume Terminal idle pings stay
// quiet until requested.
const DEFAULT_OFF_EVENT_KEYS = new Set<ExternalNotificationEventKey>(['terminal.waiting_for_input']);

function isEventEnabled(eventKey: string, g: Pick<IGatingPrefs, 'notify_event_toggles'>): boolean {
    const toggles = g.notify_event_toggles ?? {};
    if (toggles[eventKey] === false) return false;
    if (toggles[eventKey] !== true && DEFAULT_OFF_EVENT_KEYS.has(eventKey as ExternalNotificationEventKey)) return false;
    return true;
}

function skippedTurnedOff(eventKey: string): string {
    const label = (EXTERNAL_NOTIFICATION_EVENT_LABELS as Record<string, { title: string } | undefined>)[eventKey]?.title;
    return `Skipped: ${label ? `"${label}"` : eventKey} is turned off in Settings`;
}

/** One rule for every channel a user is pinged on: off, held, or send now. */
export function outwardGate(eventKey: string | null, g: IGatingPrefs, now: Date = new Date()): 'off' | 'hold' | 'send' {
    if (eventKey && !isEventEnabled(eventKey, g)) return 'off';
    return isInQuietHours(g, now) ? 'hold' : 'send';
}

export function shouldSendForEvent(
    eventKey: ExternalNotificationEventKey,
    g: IGatingPrefs,
    now: Date = new Date(),
): boolean {
    // Quiet hours are the global mute — checked first so neither toggle
    // override nor missing toggle can punch through it.
    if (isInQuietHours(g, now)) return false;
    return isEventEnabled(eventKey, g);
}

/**
 * Who a held row is waiting for: recipients enabled for its event who were in
 * quiet hours when it was held. Judged with today's prefs, so if someone
 * since turned quiet hours off nobody matches; then everyone enabled and not
 * in quiet hours now gets it, rather than the row being dropped.
 */
// ponytail: prefs edited while a row is held can re-send to a user who got it
// immediately; P2's one-row-per-recipient removes the guesswork.
function heldFor(recipients: INotifyRecipient[], eventKey: string | null, heldAt: Date, now: Date): INotifyRecipient[] {
    const held = recipients.filter((r) => outwardGate(eventKey, r.gating, heldAt) === 'hold');
    return held.length > 0 ? held : recipients.filter((r) => outwardGate(eventKey, r.gating, now) === 'send');
}

const errText = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/**
 * Send to every recipient at once, so one slow channel (a dead mail server
 * shared by every Email user) can't delay the rest by its timeout. True if a
 * copy went out; every recipient is tried before a failure is raised.
 */
async function sendTo(recipients: INotifyRecipient[], message: string): Promise<boolean> {
    const results = await Promise.allSettled(recipients.map((r) => transports[r.channel.provider].send(message, r.channel)));
    const errors = results.flatMap((x) => (x.status === 'rejected' ? [errText(x.reason)] : []));
    if (errors.length > 0) throw new Error(errors.join('; '));
    return recipients.length > 0;
}

/** Recipients for one row: its addressee only, or (system events) everyone with a channel. */
function addressed(recipients: INotifyRecipient[], userId: string | null): INotifyRecipient[] {
    return userId ? recipients.filter((r) => r.user_id === userId) : recipients;
}

async function rowUserId(notificationId: number): Promise<string | null> {
    const row = await db.selectFrom('notifications').select('user_id').where('id', '=', notificationId).executeTakeFirst();
    return row?.user_id ?? null;
}

/** One user's channel as a recipient list ([] when they have none) — Resend and Send Test act for the caller. */
export async function userRecipients(userId: string): Promise<INotifyRecipient[]> {
    return addressed(await listNotifyRecipients(), userId);
}

/**
 * Deliver a notification row to the given recipients now, ignoring quiet
 * hours — Resend/Retry (a user pressed it) and the deferred flush.
 * pending → sent | none | failed.
 */
export async function deliverExternalNow(
    notificationId: number,
    message: string,
    // Why the row ends at `none` when no channel is connected. A held row
    // keeps a reason so the log shows it Skipped (with Send now) instead of
    // the hold silently vanishing.
    noChannelReason: string | null = null,
    recipients?: INotifyRecipient[],
): Promise<void> {
    await notificationsService.updateExternalStatus(notificationId, 'pending');
    try {
        // An unconfigured skip is not a delivery — revert to 'none' so the
        // Notification Log never claims "Sent" with no channel connected.
        const delivered = await sendTo(recipients ?? addressed(await listNotifyRecipients(), await rowUserId(notificationId)), message);
        await notificationsService.updateExternalStatus(
            notificationId,
            delivered ? 'sent' : 'none',
            delivered ? null : noChannelReason,
        );
    } catch (err) {
        await notificationsService.updateExternalStatus(
            notificationId,
            'failed',
            err instanceof Error ? err.message : String(err),
        );
        throw err;
    }
}

/**
 * The outward send for a notification row. A user with the event toggled off
 * is skipped; users inside quiet hours are held (the row becomes `pending` +
 * `external_deferred_at`, see `flushDeferredExternal`); everyone else gets it
 * now. Nothing is dropped.
 */
export async function sendExternalForNotification(
    notificationId: number,
    message: string,
    // A free-form key from an MCP caller (e.g. 'agent.daily-digest') gates on
    // its own toggle the same way.
    eventKey?: ExternalNotificationEventKey | string,
    now: Date = new Date(),
): Promise<void> {
    const recipients = addressed(await listNotifyRecipients(), await rowUserId(notificationId));
    const key = eventKey ?? null;
    const sendNow = recipients.filter((r) => outwardGate(key, r.gating, now) === 'send');
    const held = recipients.filter((r) => outwardGate(key, r.gating, now) === 'hold');
    if (key && recipients.length > 0 && sendNow.length === 0 && held.length === 0) {
        // Everyone turned it off. Leave a reason so the Notification Log shows
        // it Skipped (with Send now) — a bare `none` hides the row.
        await notificationsService.updateExternalStatus(notificationId, 'none', skippedTurnedOff(key));
        return;
    }
    let partialFailure: string | null = null;
    if (sendNow.length > 0 || held.length === 0) {
        try {
            await deliverExternalNow(notificationId, message, null, sendNow);
        } catch (err) {
            if (held.length === 0) throw err;
            partialFailure = `Partly failed: ${err instanceof Error ? err.message : String(err)}`;
        }
    }
    if (held.length > 0) await notificationsService.holdExternal(notificationId, now, key, partialFailure);
}

/** `sendExternalForNotification` for each recipient's row of one event; every row is tried before a failure is raised. */
export async function sendExternalForEach(
    rows: ReadonlyArray<{ id: number; message: string }>,
    eventKey?: ExternalNotificationEventKey | string,
): Promise<void> {
    // Concurrently: one recipient's slow channel must not hold up the others.
    const results = await Promise.allSettled(rows.map((n) => sendExternalForNotification(n.id, n.message, eventKey)));
    const failed = results.find((r): r is PromiseRejectedResult => r.status === 'rejected');
    if (failed) throw failed.reason;
}

/** A claim older than this is a send whose process died mid-flight. */
export const STUCK_SEND_MS = 10 * 60_000;

/**
 * Minute tick:
 * - a held row goes out once every user it was held for is out of quiet
 *   hours, to exactly those users, prefixed with when it was raised (in each
 *   user's zone); users who turned the event off meanwhile are skipped;
 * - a send stuck in flight for 10 minutes (the process died mid-send) is
 *   retried once more; stuck again, it is marked failed.
 * Returns how many rows were claimed. A failed send marks its row `failed`
 * (Retry is on the log) and the sweep carries on.
 */
export async function flushDeferredExternal(now: Date = new Date()): Promise<number> {
    await flushDeferredPush(now);
    const recipients = await listNotifyRecipients();
    const deferred = await notificationsService.listDeferred();
    const heldAt = new Map(deferred.map((d) => [d.id, new Date(d.held_at)]));
    const owner = new Map(deferred.map((d) => [d.id, d.user_id]));
    const ready = deferred.filter((row) =>
        heldFor(addressed(recipients, row.user_id), row.external_event_key, new Date(row.held_at), now).every(
            (r) => !isInQuietHours(r.gating, now),
        ),
    );
    const held = await notificationsService.claimDeferred(
        now,
        ready.map((r) => r.id),
    );
    // A stuck send was an immediate one; retry it once someone can receive it.
    const allQuiet = recipients.length > 0 && recipients.every((r) => isInQuietHours(r.gating, now));
    const stuck = allQuiet ? [] : await notificationsService.reclaimStuck(new Date(now.getTime() - STUCK_SEND_MS), now);
    let claimed = held.length;
    const flushRow = async (row: (typeof held)[number]): Promise<void> => {
        const targets = heldFor(
            addressed(recipients, owner.get(row.id) ?? row.user_id),
            row.external_event_key,
            heldAt.get(row.id) ?? new Date(row.created_at),
            now,
        );
        if (targets.length === 0) {
            await notificationsService.updateExternalStatus(
                row.id,
                'none',
                row.external_event_key ? SKIPPED_WHILE_HELD : SKIPPED_NO_CHANNEL,
            );
            return;
        }
        try {
            await notificationsService.updateExternalStatus(row.id, 'pending');
            const results = await Promise.allSettled(
                targets.map((r) => {
                    const text = `${HELD_PREFIX}${localHHMM(heldAt.get(row.id) ?? new Date(row.created_at), r.gating.timezone)}\n${row.message}`;
                    return transports[r.channel.provider].send(text, r.channel);
                }),
            );
            const errors = results.flatMap((x) => (x.status === 'rejected' ? [errText(x.reason)] : []));
            if (errors.length > 0) throw new Error(errors.join('; '));
            await notificationsService.updateExternalStatus(row.id, 'sent', null);
        } catch (err) {
            await notificationsService.updateExternalStatus(row.id, 'failed', errText(err));
        }
    };
    // Each user's held rows go out in order; users go concurrently, so a dead
    // mail server delays only its Email users, not the tick for everyone.
    const byUser = new Map<string | null, typeof held>();
    for (const row of held) {
        const key = owner.get(row.id) ?? row.user_id;
        byUser.set(key, [...(byUser.get(key) ?? []), row]);
    }
    await Promise.all(
        [...byUser.values()].map(async (rows) => {
            for (const row of rows) await flushRow(row);
        }),
    );
    for (const row of stuck) {
        claimed += 1;
        try {
            // Re-gate: a retry must not reach someone who turned the event off.
            const eligible = addressed(recipients, row.user_id).filter(
                (r) => outwardGate(row.external_event_key, r.gating, now) !== 'off',
            );
            await deliverExternalNow(row.id, row.message, SKIPPED_NO_CHANNEL, eligible);
        } catch {
            /* row is marked failed; keep flushing the rest */
        }
    }
    return claimed;
}

/**
 * An outward message Claude sends on a user's behalf (MCP
 * `send_external_notification`). It gets a log-only row (`in_app: false`) so it
 * is held through quiet hours, gated by its event toggle and tracked in the
 * Notification Log like every other send — but never lands in the feed.
 */
export async function sendOwnerExternalMessage(
    message: string,
    eventKey: string | undefined,
    // Only the user the caller acts for: a run's user, or the signed-in one.
    userId: string,
): Promise<{ notification_id: number; external_status: string; held: boolean }> {
    const [n] = await notificationsService.create({
        event_type: 'mcp_external',
        user_id: userId,
        message,
        kind: 'system',
        agent_id: null,
        link_url: '/notifications?tab=external',
        in_app: false,
    });
    /* v8 ignore next -- an addressed create always returns its one row */
    if (!n) throw new Error('notification row was not created');
    try {
        await sendExternalForNotification(n.id, message, eventKey);
    } catch {
        /* the row is marked failed with the reason; the caller reads it below */
    }
    const row = await notificationsService.get(n.id);
    /* v8 ignore next */
    const status = row?.external_status ?? 'none';
    return { notification_id: n.id, external_status: status, held: status === 'pending' && row?.external_deferred_at != null };
}

/** The Send Test button: tests the caller's own channel and records the result on their row. */
export async function testExternalNotification(userId: string): Promise<{
    ok: boolean;
    error?: string;
    endpoint_label?: string | null;
}> {
    const channel = await getNotifyChannel(userId);
    const result = await transports[channel.provider].test(channel);
    await recordNotifyTest(userId, result.ok, result.endpoint_label ?? null);
    return result;
}
