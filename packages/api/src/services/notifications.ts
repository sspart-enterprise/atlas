// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { sql, type ExpressionBuilder } from 'kysely';
import { db } from '../db/kysely-client.js';
import type { DB } from '../db/types.js';
import { broadcastSSE } from '../routes/events.js';
import { type SseScope } from './sse-streams.js';
import { sendWebPushForNotification } from './web-push.js';
import { notificationLinkUrl } from '@atlas/shared';
import type {
    INotification,
    IssueType,
    NotificationKind,
    PushDeliveryStatus,
    NotificationDeliveryStatus,
} from '@atlas/shared';

interface CreateInput {
    event_type: string;
    message: string;
    kind?: NotificationKind;
    issue_type?: IssueType | null;
    issue_id?: string | null;
    project_id?: string | null;
    agent_id?: string | null;
    external_status?: NotificationDeliveryStatus;
    failure_reason?: string | null;
    /** Optional deep-link target — overrides the issue_type/issue_id-derived
     *  URL when set. Used by terminal idle notifications etc. */
    link_url?: string | null;
    /** Set by reminder fires — the fire log (`GET /api/reminders/:id/fires`). */
    reminder_id?: number | null;
    /** False = log-only (external-only reminder, MCP send): no feed row, no
     *  unread count, no web push. Defaults to true. */
    in_app?: boolean;
    /** The Settings toggle this event is gated by (the outward send passes the
     *  same key). Web push follows it; null = only quiet hours hold the push. */
    event_key?: string | null;
    /** The one user this is for (a reminder, an MCP send for a run's user).
     *  Unset = whoever the event concerns (`recipientsFor`): one row each. */
    user_id?: string | null;
}

interface ListFilter {
    kind?: NotificationKind | undefined;
    external_status?: NotificationDeliveryStatus | undefined;
    limit?: number | undefined;
    // Keyset cursor: rows strictly older than this notification id's row.
    before?: number | undefined;
    in_app?: boolean | undefined;
    // The Notification Log: every row with an outward send or a reason, stale
    // or not — a delivered park must not vanish from the delivery history
    // because its item moved on (that rule is for the feed and the badge).
    log?: boolean | undefined;
}

export const SKIPPED_WHILE_HELD = 'Skipped: event turned off while held';
export const INTERRUPTED_TWICE = 'Send interrupted twice (the server stopped mid-send). Press Retry to send it.';
// A cancelled send stays in the Notification Log (`none` + this reason) with
// Send now, instead of vanishing. The web keys its "Cancelled" chip off the
// leading word.
export const CANCELLED_BY_OWNER = 'Cancelled by you';
export const SKIPPED_NO_CHANNEL = 'Skipped: no channel was connected when it was due';

interface ClaimedRow {
    id: number;
    message: string;
    created_at: string;
    external_event_key: string | null;
    user_id: string | null;
}

function toClaimed(r: {
    id: number;
    message: string;
    created_at: unknown;
    external_event_key: string | null;
    user_id: string | null;
}): ClaimedRow {
    return {
        id: Number(r.id),
        message: r.message,
        user_id: r.user_id,
        // timestamptz arrives as a Date from node-postgres whatever the column type says.
        created_at: new Date(r.created_at as string | Date).toISOString(),
        external_event_key: r.external_event_key,
    };
}

// One row of the notifications-with-item-type join. Avoids the previous N+1
// where every notification triggered a follow-up `SELECT type FROM items`.
function rowToNotification(row: Record<string, unknown>): INotification {
    // notifications.id is BIGINT in PG; node-postgres returns BIGINT as a
    // string to avoid JS Number precision loss. Our id sequence never gets
    // anywhere near 2^53, so coerce to number to match INotification.id.
    return {
        id: Number(row['id']),
        event_type: row['event_type'] as string,
        message: row['message'] as string,
        issue_type: (row['item_type'] as IssueType | null) ?? null,
        issue_id: (row['item_id'] as string | null) ?? null,
        project_id: (row['project_id'] as string | null) ?? null,
        sent_external: row['sent_external'] as number,
        kind: row['kind'] as NotificationKind,
        agent_id: (row['agent_id'] as string | null) ?? null,
        external_status: row['external_status'] as NotificationDeliveryStatus,
        failure_reason: (row['failure_reason'] as string | null) ?? null,
        // push_status is NOT NULL DEFAULT 'none' in the DB (migration 008) so
        // every row always carries a value; the `?? 'none'` fallback only
        // exists because the row shape is typed as Record<string, unknown>.
        /* v8 ignore next */
        push_status: (row['push_status'] as PushDeliveryStatus | undefined) ?? 'none',
        push_failure_reason: (row['push_failure_reason'] as string | null) ?? null,
        read_at: (row['read_at'] as string | null) ?? null,
        link_url: (row['link_url'] as string | null) ?? null,
        external_deferred_at: (row['external_deferred_at'] as string | null) ?? null,
        reminder_id: row['reminder_id'] == null ? null : Number(row['reminder_id']),
        in_app: row['in_app'] !== false,
        created_at: row['created_at'] as string,
    };
}

// A completion `needs_you` is a snapshot of "item is waiting on you"; once
// the item moves on it is stale and must drop out of the feed + badge. A
// newer one on the same item supersedes it too: otherwise an answered
// question resurfaced the moment the item reached in_review for its PR.
// Scoped to agent_completed and workflow_run — the two producers whose
// needs_you means "this item is parked on you / its PR is ready" (a workflow
// run's were never scoped, so they outlived the item). agent_error /
// terminal-idle prompts are not derived from item status and must survive
// whatever state the item is in.
/**
 * One plain line for a notification. Agents write their reasons in markdown;
 * the feed row, badge tooltip and external channel all showed it raw
 * ("## Brainstorm — …`todo count`…"). The comment thread keeps the markdown.
 */
export function plainNotice(text: string, max = 240): string {
    const line = text
        .replace(/`{1,3}/g, '')
        .replace(/^\s{0,3}(#{1,6}|[-*+]|\d+\.|>)\s+/gm, '')
        .replace(/(\*\*|__)(.+?)\1/g, '$2')
        .replace(/#{1,6}\s+/g, '')
        .replace(/\s+/g, ' ')
        .trim();
    return line.length > max ? `${line.slice(0, max - 1).trimEnd()}…` : line;
}

const ITEM_STATE_EVENTS = ['agent_completed', 'workflow_run'];

function notStaleNeedsYou(
    eb: ExpressionBuilder<DB & { n: DB['notifications']; i: DB['items'] }, 'n' | 'i'>,
) {
    return eb.or([
        eb('n.kind', '!=', 'needs_you'),
        eb('n.event_type', 'not in', ITEM_STATE_EVENTS),
        eb('i.id', 'is', null),
        eb.and([
            eb('i.status', 'in', ['waiting_for_info', 'in_review']),
            eb.not(
                eb.exists(
                    eb
                        .selectFrom('notifications as newer')
                        .select('newer.id')
                        .whereRef('newer.item_id', '=', 'n.item_id')
                        .where('newer.kind', '=', 'needs_you')
                        .where('newer.event_type', 'in', ITEM_STATE_EVENTS)
                        .whereRef('newer.id', '>', 'n.id'),
                ),
            ),
        ]),
    ]);
}

function selectNotificationsWithItemType() {
    return db
        .selectFrom('notifications as n')
        .leftJoin('items as i', 'i.id', 'n.item_id')
        .select([
            'n.id as id',
            'n.event_type as event_type',
            'n.message as message',
            'n.item_id as item_id',
            'n.project_id as project_id',
            'n.sent_external as sent_external',
            'n.kind as kind',
            'n.agent_id as agent_id',
            'n.external_status as external_status',
            'n.failure_reason as failure_reason',
            'n.push_status as push_status',
            'n.push_failure_reason as push_failure_reason',
            'n.read_at as read_at',
            'n.link_url as link_url',
            'n.external_deferred_at as external_deferred_at',
            'n.reminder_id as reminder_id',
            'n.in_app as in_app',
            'n.created_at as created_at',
            'i.type as item_type',
        ]);
}

/** `ids` is never empty: the one caller passes a Task owner. */
async function activeAmong(ids: string[]): Promise<string[]> {
    const rows = await db.selectFrom('users').select('id').where('id', 'in', ids).where('status', '=', 'active').execute();
    return rows.map((r) => r.id);
}

async function taskOwner(itemId: string): Promise<{ owner: string | null; project_id: string } | undefined> {
    const row = await db
        .selectFrom('items as i')
        .leftJoin('items as p', 'p.id', 'i.parent_id')
        .select(['i.owner_user_id as own', 'p.owner_user_id as parent_owner', 'i.project_id as project_id'])
        .where('i.id', '=', itemId)
        .executeTakeFirst();
    return row ? { owner: row.own ?? row.parent_owner ?? null, project_id: row.project_id } : undefined;
}

/**
 * Who a system event is for. The Task owner when the
 * event is about an item (sub-tasks inherit the Task's owner); else the
 * project's admins; else the org admins. Deactivated people get nothing.
 */
async function recipientsFor(issueId: string | null, projectId: string | null): Promise<string[]> {
    let pid = projectId;
    if (issueId) {
        const t = await taskOwner(issueId);
        if (t?.owner) {
            const [owner] = await activeAmong([t.owner]);
            if (owner) return [owner];
        }
        pid = pid ?? t?.project_id ?? null;
    }
    if (pid) {
        const admins = await db
            .selectFrom('project_access as m')
            .innerJoin('users as u', 'u.id', 'm.user_id')
            .select('u.id')
            .where('m.project_id', '=', pid)
            .where('m.role', '=', 'admin')
            .where('u.status', '=', 'active')
            .execute();
        if (admins.length > 0) return admins.map((a) => a.id);
    }
    const org = await db.selectFrom('users').select('id').where('org_role', '=', 'admin').where('status', '=', 'active').execute();
    return org.map((u) => u.id);
}

async function rowScope(id: number): Promise<SseScope> {
    try {
        const row = await db.selectFrom('notifications').select('user_id').where('id', '=', id).executeTakeFirst();
        return row ? { userId: row.user_id } : 'admins';
    } catch {
        return 'admins';
    }
}

export const notificationsService = {
    async list(userId: string, filter: ListFilter = {}): Promise<INotification[]> {
        let q = filter.log
            ? selectNotificationsWithItemType().where((eb) =>
                  eb.or([eb('n.external_status', '!=', 'none'), eb('n.failure_reason', 'is not', null)]),
              )
            : selectNotificationsWithItemType().where(notStaleNeedsYou);
        q = q.where('n.user_id', '=', userId);
        if (filter.kind) q = q.where('n.kind', '=', filter.kind);
        if (filter.external_status) q = q.where('n.external_status', '=', filter.external_status);
        if (filter.in_app !== undefined) q = q.where('n.in_app', '=', filter.in_app);
        if (filter.before !== undefined) {
            q = q.where(
                sql<boolean>`(n.created_at, n.id) < (SELECT c.created_at, c.id FROM notifications c WHERE c.id = ${filter.before})`,
            );
        }
        const rows = await q
            .orderBy('n.created_at', 'desc')
            .orderBy('n.id', 'desc')
            .limit(filter.limit ?? 50)
            .execute();
        return rows.map((r) => rowToNotification(r as Record<string, unknown>));
    },

    /** `userId` narrows to that recipient's rows (routes); unset = any row (internal senders). */
    async get(id: number, userId?: string): Promise<INotification | null> {
        const row = await selectNotificationsWithItemType()
            .where('n.id', '=', id)
            .$if(userId !== undefined, (q) => q.where('n.user_id', '=', userId as string))
            .executeTakeFirst();
        return row ? rowToNotification(row as Record<string, unknown>) : null;
    },

    /** One row per recipient; [] when nobody is left to tell. */
    async create(data: CreateInput): Promise<INotification[]> {
        // Stamp the click target now, while the producer's context is known, so
        // the feed, push and log never have to guess it later.
        let issueType = data.issue_type ?? null;
        if (!data.link_url && data.issue_id && !issueType) {
            const item = await db.selectFrom('items').select('type').where('id', '=', data.issue_id).executeTakeFirst();
            issueType = (item?.type as IssueType | undefined) ?? null;
        }
        const linkUrl = notificationLinkUrl({
            link_url: data.link_url ?? null,
            issue_type: issueType,
            issue_id: data.issue_id ?? null,
            project_id: data.project_id ?? null,
            event_type: data.event_type,
        });
        const recipients = data.user_id
            ? [data.user_id]
            : await recipientsFor(data.issue_id ?? null, data.project_id ?? null);
        const created: INotification[] = [];
        for (const userId of recipients) {
            const inserted = await db
                .insertInto('notifications')
                .values({
                    event_type: data.event_type,
                    message: data.message,
                    item_id: data.issue_id ?? null,
                    project_id: data.project_id ?? null,
                    sent_external: 0,
                    kind: data.kind ?? 'update',
                    agent_id: data.agent_id ?? null,
                    external_status: data.external_status ?? 'none',
                    failure_reason: data.failure_reason ?? null,
                    link_url: linkUrl,
                    reminder_id: data.reminder_id ?? null,
                    in_app: data.in_app ?? true,
                    external_event_key: data.event_key ?? null,
                    user_id: userId,
                })
                .returning('id')
                .executeTakeFirstOrThrow();
            // Re-select via the join so the response carries item_type without
            // requiring a second per-row lookup in callers.
            const row = await selectNotificationsWithItemType()
                .where('n.id', '=', inserted.id as number)
                .executeTakeFirstOrThrow();
            const one = rowToNotification(row as Record<string, unknown>);
            created.push(one);
            broadcastSSE({ type: 'notification_created', notificationId: one.id, notificationKind: one.kind }, { userId });
            // A log-only row changes no badge and has nothing to push to the browser.
            if (!one.in_app) continue;
            broadcastSSE({ type: 'counts_changed' }, { userId });
            // Web push runs after the row + SSE broadcast so an outbound
            // delivery hiccup can never wedge the in-app feed. The push service
            // catches its own errors and updates `push_status` accordingly.
            void sendWebPushForNotification(one.id, data.event_key ?? null).catch(() => {});
        }
        return created;
    },

    async updateExternalStatus(
        id: number,
        status: NotificationDeliveryStatus,
        failureReason: string | null = null,
    ): Promise<void> {
        const sentFlag = status === 'sent' ? 1 : 0;
        // `pending` here means "in flight": stamp the claim the stuck-send
        // sweep reads. Any settled status clears it.
        const claim =
            status === 'pending'
                ? { external_claimed_at: new Date().toISOString() }
                : { external_claimed_at: null, external_reclaimed: false };
        await db
            .updateTable('notifications')
            .set({
                external_status: status,
                failure_reason: failureReason,
                sent_external: sentFlag,
                external_deferred_at: null,
                ...claim,
            })
            .where('id', '=', id)
            .execute();
        broadcastSSE({ type: 'notification_updated', notificationId: id }, rowScope(id));
    },

    /** Quiet hours: hold the outward send until `flushDeferredExternal`. The
     *  event key is kept so the flush can re-check its toggle. */
    async holdExternal(id: number, at: Date, eventKey: string | null = null, failureReason: string | null = null): Promise<void> {
        await db
            .updateTable('notifications')
            .set({
                external_status: 'pending',
                // Kept when part of the send already failed, so the log says so
                // while the rest waits out quiet hours.
                failure_reason: failureReason,
                sent_external: 0,
                external_deferred_at: at.toISOString(),
                external_event_key: eventKey,
                external_claimed_at: null,
                external_reclaimed: false,
            })
            .where('id', '=', id)
            .execute();
        broadcastSSE({ type: 'notification_updated', notificationId: id }, rowScope(id));
    },

    /**
     * Claim every held send (CAS: only rows still held and pending), oldest
     * first. The claim clears `external_deferred_at` and stamps
     * `external_claimed_at`, so a concurrent tick or a Cancel that lands first
     * wins, the row is never sent twice, and a process that dies before
     * reaching it leaves a claim the stuck-send sweep can see.
     */
    /** Rows held for quiet hours, oldest first (not claimed). */
    async listDeferred(): Promise<
        Array<{ id: number; held_at: string; external_event_key: string | null; user_id: string | null }>
    > {
        const rows = await db
            .selectFrom('notifications')
            .select(['id', 'external_deferred_at', 'external_event_key', 'user_id'])
            .where('external_deferred_at', 'is not', null)
            .where('external_status', '=', 'pending')
            .orderBy('created_at')
            .orderBy('id')
            .execute();
        return rows.map((r) => ({
            id: Number(r.id),
            held_at: new Date(r.external_deferred_at as string).toISOString(),
            external_event_key: r.external_event_key,
            user_id: r.user_id,
        }));
    },

    async claimDeferred(now: Date = new Date(), ids?: number[]): Promise<ClaimedRow[]> {
        if (ids?.length === 0) return [];
        let q = db
            .updateTable('notifications')
            .set({ external_deferred_at: null, external_claimed_at: now.toISOString() })
            .where('external_deferred_at', 'is not', null)
            .where('external_status', '=', 'pending');
        if (ids) q = q.where('id', 'in', ids);
        const rows = await q
            .returning(['id', 'message', 'created_at', 'external_event_key', 'user_id'])
            .execute();
        return rows
            .map(toClaimed)
            .sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id - b.id);
    },

    /**
     * Sends stuck in flight (claimed before `cutoff`, still `pending`): the
     * process died mid-send. A row already re-claimed once is marked failed;
     * the rest are re-claimed (CAS on the old claim) and returned to retry.
     */
    async reclaimStuck(cutoff: Date, now: Date = new Date()): Promise<ClaimedRow[]> {
        const stuck = (eb: ExpressionBuilder<DB, 'notifications'>) =>
            eb.and([
                eb('external_status', '=', 'pending'),
                eb('external_deferred_at', 'is', null),
                eb('external_claimed_at', '<', cutoff.toISOString()),
            ]);
        const failed = await db
            .updateTable('notifications')
            .set({
                external_status: 'failed',
                failure_reason: INTERRUPTED_TWICE,
                sent_external: 0,
                external_claimed_at: null,
                external_reclaimed: false,
            })
            .where(stuck)
            .where('external_reclaimed', '=', true)
            .returning('id')
            .execute();
        for (const r of failed) broadcastSSE({ type: 'notification_updated', notificationId: Number(r.id) }, rowScope(Number(r.id)));
        const rows = await db
            .updateTable('notifications')
            .set({ external_claimed_at: now.toISOString(), external_reclaimed: true })
            .where(stuck)
            .where('external_reclaimed', '=', false)
            .returning(['id', 'message', 'created_at', 'external_event_key', 'user_id'])
            .execute();
        return rows.map(toClaimed).sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id - b.id);
    },

    async updatePushStatus(
        id: number,
        status: PushDeliveryStatus,
        failureReason: string | null = null,
    ): Promise<void> {
        await db
            .updateTable('notifications')
            .set({
                push_status: status,
                push_failure_reason: failureReason,
            })
            .where('id', '=', id)
            .execute();
        broadcastSSE({ type: 'notification_updated', notificationId: id }, rowScope(id));
    },

    async markSent(id: number): Promise<void> {
        await this.updateExternalStatus(id, 'sent', null);
    },

    /** CAS on `pending`, so a flush that claimed the row first is never undone. */
    async cancel(id: number): Promise<boolean> {
        const r = await db
            .updateTable('notifications')
            .set({
                external_status: 'none',
                failure_reason: CANCELLED_BY_OWNER,
                sent_external: 0,
                external_deferred_at: null,
                external_claimed_at: null,
                external_reclaimed: false,
            })
            .where('id', '=', id)
            .where('external_status', '=', 'pending')
            .executeTakeFirst();
        /* v8 ignore next */
        if (Number(r.numUpdatedRows ?? 0) === 0) return false;
        broadcastSSE({ type: 'notification_updated', notificationId: id }, rowScope(id));
        return true;
    },

    /** Clears every unread row, stale needs_you included, but returns the
     *  count the feed and badge showed (countUnread), not the rows updated. */
    async markAllRead(userId: string): Promise<number> {
        const shown = await this.countUnread(userId);
        const r = await db
            .updateTable('notifications')
            .set({ read_at: new Date().toISOString() })
            .where('user_id', '=', userId)
            .where('read_at', 'is', null)
            .where('in_app', '=', true)
            .executeTakeFirst();
        // Kysely's UpdateResult always carries numUpdatedRows (0n when no
        // rows matched, never undefined) — defensive fallback for the type.
        /* v8 ignore next */
        const changes = Number(r.numUpdatedRows ?? 0);
        if (changes > 0) {
            broadcastSSE({ type: 'notification_updated' }, { userId });
            broadcastSSE({ type: 'counts_changed' }, { userId });
        }
        return shown;
    },

    async markRead(id: number, userId: string): Promise<boolean> {
        const r = await db
            .updateTable('notifications')
            .set({ read_at: new Date().toISOString() })
            .where('id', '=', id)
            .where('user_id', '=', userId)
            .where('read_at', 'is', null)
            .executeTakeFirst();
        // Same defensive fallback as markAllRead above — numUpdatedRows is
        // always present on Kysely's UpdateResult.
        /* v8 ignore next */
        const ok = Number(r.numUpdatedRows ?? 0) > 0;
        if (ok) {
            broadcastSSE({ type: 'notification_updated', notificationId: id }, { userId });
            broadcastSSE({ type: 'counts_changed' }, { userId });
        }
        return ok;
    },

    async countUnread(userId: string): Promise<number> {
        const r = await db
            .selectFrom('notifications as n')
            .leftJoin('items as i', 'i.id', 'n.item_id')
            .select(({ fn }) => fn.countAll<string>().as('n'))
            .where('n.user_id', '=', userId)
            .where('n.read_at', 'is', null)
            .where('n.in_app', '=', true)
            .where(notStaleNeedsYou)
            .executeTakeFirst();
        // countAll() + executeTakeFirst() always returns exactly one row.
        /* v8 ignore next */
        return Number(r?.n ?? 0);
    },
};
