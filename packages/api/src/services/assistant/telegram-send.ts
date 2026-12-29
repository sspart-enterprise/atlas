// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { db } from '../../db/kysely-client.js';
import { TELEGRAM_MAX_CHARS, telegramApiBase } from '../transports/telegram.js';
import { open } from '../user-preferences.js';

// ADR 0050 — the assistant's side of a person's Telegram bot: the same bot
// and chat their notifications use (Settings → Notifications).

export interface ITelegramChat {
    token: string;
    chatId: string;
}

/** The person's bot and chat, or null when Telegram is not their channel. */
export async function telegramChatOf(userId: string): Promise<ITelegramChat | null> {
    const u = await db
        .selectFrom('users')
        .select(['notify_provider', 'notify_token_enc', 'notify_chat_id'])
        .where('id', '=', userId)
        .executeTakeFirst();
    const token = u?.notify_provider === 'telegram' ? open(u.notify_token_enc) : null;
    return token && u?.notify_chat_id ? { token, chatId: u.notify_chat_id } : null;
}

export async function telegramCall<T>(token: string, method: string, body: unknown, timeoutMs = 15_000): Promise<T> {
    const res = await fetch(`${telegramApiBase()}/bot${token}/${method}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
    });
    const data = (await res.json().catch(() => ({}))) as { ok?: boolean; result?: T; description?: string };
    if (!res.ok || !data.ok) throw new Error(`Telegram API error ${res.status}: ${data.description ?? 'no description'}`);
    return data.result as T;
}

/** Plain text (see transports/telegram.ts on parse_mode), split to Telegram's limit. */
export async function sendTelegramText(chat: ITelegramChat, text: string): Promise<void> {
    for (let i = 0; i < text.length || i === 0; i += TELEGRAM_MAX_CHARS) {
        await telegramCall(chat.token, 'sendMessage', { chat_id: chat.chatId, text: text.slice(i, i + TELEGRAM_MAX_CHARS) || '…' });
    }
}

export async function sendTelegramApproval(chat: ITelegramChat, approvalId: string, summary: string): Promise<void> {
    await telegramCall(chat.token, 'sendMessage', {
        chat_id: chat.chatId,
        text: summary.slice(0, TELEGRAM_MAX_CHARS),
        reply_markup: {
            inline_keyboard: [
                [
                    { text: 'Approve', callback_data: `approve:${approvalId}` },
                    { text: 'Reject', callback_data: `reject:${approvalId}` },
                ],
            ],
        },
    });
}
