// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import type { ExternalNotificationProvider, IUserPreferences } from '@atlas/shared';
import { db } from '../db/kysely-client.js';
import { ApiError } from '../utils/errors.js';
import { decrypt, encrypt } from './crypto.js';
import { loadSmtp, type ISmtpConfig } from './email-settings.js';
import type { UserRow } from './users.js';
import { transports } from './transports/index.js';

// Personal preferences live on the user's own row. Channel
// secrets are encrypted at rest and only ever leave decrypted for the
// transports (`listNotifyRecipients`, `getNotifyChannel`) or a one-shot reveal.

/** What quiet hours and event toggles are judged against, per user. */
export interface IGatingPrefs {
    notify_event_toggles: Record<string, boolean>;
    quiet_hours_from: string | null;
    quiet_hours_to: string | null;
    quiet_hours_enabled: number;
    timezone: string | null;
}

/** A user's outbound channel with its secrets decrypted. Server-internal only. */
export interface INotifyChannel {
    provider: ExternalNotificationProvider;
    token: string | null;
    chat_id: string | null;
    webhook_url: string | null;
    /** Email: the user's sign-in address and the org mail server (null until an admin sets one). */
    email: string | null;
    smtp: ISmtpConfig | null;
}

export interface INotifyRecipient {
    user_id: string;
    channel: INotifyChannel;
    gating: IGatingPrefs;
}

export function open(v: string | null): string | null {
    return v === null ? null : decrypt(v);
}

export function seal(v: string | null | undefined): string | null {
    return v === null || v === undefined || v === '' ? null : encrypt(v);
}

function toPreferences(row: UserRow): IUserPreferences {
    return {
        notify_provider: row.notify_provider,
        notify_token_set: !!row.notify_token_enc,
        notify_chat_id: row.notify_chat_id,
        notify_webhook_set: !!row.notify_webhook_enc,
        notify_event_toggles: row.notify_event_toggles,
        notify_last_test_ok: row.notify_last_test_ok,
        notify_endpoint_label: row.notify_endpoint_label,
        quiet_hours_from: row.quiet_hours_from,
        quiet_hours_to: row.quiet_hours_to,
        quiet_hours_enabled: row.quiet_hours_enabled === 1,
        timezone: row.timezone,
        terminal_idle_notify_seconds: row.terminal_idle_notify_seconds,
    };
}

async function row(userId: string): Promise<UserRow> {
    const r = await db.selectFrom('users').selectAll().where('id', '=', userId).executeTakeFirst();
    if (!r) throw new ApiError('not_found', 'User not found', 404);
    return r;
}

function channelConfigured(c: INotifyChannel): boolean {
    return transports[c.provider].isConfigured(c);
}

function channelOf(r: UserRow, smtp: ISmtpConfig | null): INotifyChannel {
    return {
        provider: r.notify_provider,
        token: open(r.notify_token_enc),
        chat_id: r.notify_chat_id,
        webhook_url: open(r.notify_webhook_enc),
        email: r.email,
        smtp,
    };
}

export function gatingOf(r: UserRow): IGatingPrefs {
    return {
        notify_event_toggles: r.notify_event_toggles,
        quiet_hours_from: r.quiet_hours_from,
        quiet_hours_to: r.quiet_hours_to,
        quiet_hours_enabled: r.quiet_hours_enabled,
        timezone: r.timezone,
    };
}

export async function getPreferences(userId: string): Promise<IUserPreferences> {
    return toPreferences(await row(userId));
}

export interface IPreferencesPatch {
    display_name?: string | undefined;
    accent_color?: string | undefined;
    notify_provider?: ExternalNotificationProvider | undefined;
    notify_token?: string | null | undefined;
    notify_chat_id?: string | null | undefined;
    notify_webhook?: string | null | undefined;
    notify_event_toggles?: Record<string, boolean> | undefined;
    quiet_hours_from?: string | null | undefined;
    quiet_hours_to?: string | null | undefined;
    quiet_hours_enabled?: boolean | undefined;
    timezone?: string | null | undefined;
    terminal_idle_notify_seconds?: number | undefined;
}

/**
 * One UPDATE for every provided field. Any change to the channel (provider,
 * token, chat id, webhook) clears the connectivity result in the same write,
 * so the UI never shows "connected" for a channel that was never tested and
 * a provider switch can't leave the old provider's secret paired with it.
 */
export async function updatePreferences(userId: string, patch: IPreferencesPatch): Promise<IUserPreferences> {
    const set: Record<string, unknown> = {};
    if (patch.display_name !== undefined) set['display_name'] = patch.display_name;
    if (patch.accent_color !== undefined) set['accent_color'] = patch.accent_color;
    if (patch.notify_provider !== undefined) set['notify_provider'] = patch.notify_provider;
    if (patch.notify_token !== undefined) set['notify_token_enc'] = seal(patch.notify_token);
    if (patch.notify_chat_id !== undefined) set['notify_chat_id'] = patch.notify_chat_id;
    if (patch.notify_webhook !== undefined) set['notify_webhook_enc'] = seal(patch.notify_webhook);
    if (patch.notify_event_toggles !== undefined) set['notify_event_toggles'] = JSON.stringify(patch.notify_event_toggles);
    if (patch.quiet_hours_from !== undefined) set['quiet_hours_from'] = patch.quiet_hours_from;
    if (patch.quiet_hours_to !== undefined) set['quiet_hours_to'] = patch.quiet_hours_to;
    if (patch.quiet_hours_enabled !== undefined) set['quiet_hours_enabled'] = patch.quiet_hours_enabled ? 1 : 0;
    if (patch.timezone !== undefined) set['timezone'] = patch.timezone;
    if (patch.terminal_idle_notify_seconds !== undefined) {
        set['terminal_idle_notify_seconds'] = patch.terminal_idle_notify_seconds;
    }
    const channelTouched = ['notify_provider', 'notify_token', 'notify_chat_id', 'notify_webhook'].some(
        (k) => patch[k as keyof IPreferencesPatch] !== undefined,
    );
    if (channelTouched) {
        set['notify_last_test_ok'] = null;
        set['notify_endpoint_label'] = null;
    }
    if (Object.keys(set).length > 0) {
        // `set` is assembled from the typed patch above; Kysely can't follow
        // the string keys.
        await db.updateTable('users').set(set as never).where('id', '=', userId).execute();
    }
    return getPreferences(userId);
}

export async function recordNotifyTest(userId: string, ok: boolean, endpointLabel: string | null): Promise<void> {
    await db
        .updateTable('users')
        .set({ notify_last_test_ok: ok ? 1 : 0, notify_endpoint_label: ok ? endpointLabel : null })
        .where('id', '=', userId)
        .execute();
}

export async function getNotifyChannel(userId: string): Promise<INotifyChannel> {
    const r = await row(userId);
    // Only Email needs (and decrypts) the org mail server: a bad SMTP secret
    // must not break every other provider.
    return channelOf(r, r.notify_provider === 'email' ? await loadSmtp() : null);
}

export async function revealNotifyToken(userId: string): Promise<string | null> {
    return open((await row(userId)).notify_token_enc);
}

export async function revealNotifyWebhook(userId: string): Promise<string | null> {
    return open((await row(userId)).notify_webhook_enc);
}

/**
 * Who external notifications go to until P2 picks recipients per event:
 * every active user with a working channel (owner ruling 2026-10-27).
 */
export async function listNotifyRecipients(): Promise<INotifyRecipient[]> {
    const rows = await db.selectFrom('users').selectAll().where('status', '=', 'active').orderBy('created_at').execute();
    const smtp = rows.some((r) => r.notify_provider === 'email') ? await loadSmtp() : null;
    return rows
        .map((r) => ({ user_id: r.id, channel: channelOf(r, smtp), gating: gatingOf(r) }))
        .filter((r) => channelConfigured(r.channel));
}

/** Gating prefs of every active user, keyed by id (web push looks subscribers up here). */
export async function gatingByUser(): Promise<Map<string, IGatingPrefs>> {
    const rows = await db.selectFrom('users').selectAll().where('status', '=', 'active').execute();
    return new Map(rows.map((r) => [r.id, gatingOf(r)]));
}
