import { setTimeout as sleep } from 'node:timers/promises';
import type { FastifyBaseLogger } from 'fastify';
import { db } from '../../db/kysely-client.js';
import { ApiError } from '../../utils/errors.js';
import { claimTick } from '../cluster-lock.js';
import { open } from '../user-preferences.js';
import { startTurn } from './agent.js';
import { conversationsService } from './conversations.js';
import { getAssistantSettings } from './settings.js';
import { sendTelegramText, telegramCall, type ITelegramChat } from './telegram-send.js';

// ADR 0050 — people talk to the assistant through their own notification bot.
// Long polling (getUpdates), not a webhook: an on-prem Atlas often has no
// public URL. One replica polls per window (claimTick); Telegram itself
// refuses two concurrent getUpdates on one bot.
//
// Only the chat configured in Settings → Notifications is listened to: anyone
// can message a bot, and the assistant acts with its owner's rights.

/** Long-poll length; the claim window is a little longer so a poll ends before the next replica may start one. */
const POLL_SECS = 20;
const CLAIM_GAP_MS = (POLL_SECS + 2) * 1000;
/** Messages older than this when first seen (sent while Atlas was down) are not acted on. */
const STALE_SECS = 600;

interface ITgUpdate {
    update_id: number;
    message?: { date: number; text?: string; chat: { id: number } };
    callback_query?: { id: string; data?: string; message?: { chat: { id: number } } };
}

interface IListener {
    userId: string;
    chat: ITelegramChat;
    offset: number | null;
}

let running = false;

async function listeners(): Promise<IListener[]> {
    const rows = await db
        .selectFrom('users')
        .select(['id', 'notify_token_enc', 'notify_chat_id', 'telegram_update_offset'])
        .where('notify_provider', '=', 'telegram')
        .where('status', '=', 'active')
        .where('notify_token_enc', 'is not', null)
        .where('notify_chat_id', 'is not', null)
        .execute();
    return rows.flatMap((r) => {
        const token = open(r.notify_token_enc);
        return token && r.notify_chat_id ? [{ userId: r.id, chat: { token, chatId: r.notify_chat_id }, offset: r.telegram_update_offset === null ? null : Number(r.telegram_update_offset) }] : [];
    });
}

async function onMessage(l: IListener, text: string): Promise<void> {
    if (text === '/start') {
        await sendTelegramText(l.chat, 'Hi! I am the Atlas Assistant. Tell me what to do in Atlas: create a task, start a workflow, check a run, set a reminder…');
        return;
    }
    const conversationId = await conversationsService.telegramConversation(l.userId);
    void telegramCall(l.chat.token, 'sendChatAction', { chat_id: l.chat.chatId, action: 'typing' }).catch(() => undefined);
    try {
        const { reply } = await startTurn(conversationId, l.userId, { kind: 'user', text });
        // The turn sends its own reply to Telegram.
        reply.catch(() => undefined);
    } catch (err) {
        if (!(err instanceof ApiError)) throw err;
        // Busy (409), over the daily cap (429), not set up: say so in the chat.
        await sendTelegramText(l.chat, err.status === 409 ? 'Still working on your last message; send this again in a moment.' : err.message);
    }
}

async function onCallback(l: IListener, q: NonNullable<ITgUpdate['callback_query']>): Promise<void> {
    await telegramCall(l.chat.token, 'answerCallbackQuery', { callback_query_id: q.id }).catch(() => undefined);
    const [decision, approvalId] = (q.data ?? '').split(':');
    if ((decision !== 'approve' && decision !== 'reject') || !approvalId) return;
    try {
        await conversationsService.decide(approvalId, l.userId, decision);
        await sendTelegramText(l.chat, decision === 'approve' ? 'Approved, running it…' : 'Rejected.');
    } catch (err) {
        await sendTelegramText(l.chat, (err as Error).message);
    }
}

/** One getUpdates for one person's bot; exported for tests. */
export async function pollListener(l: IListener, log: Pick<FastifyBaseLogger, 'warn'>, pollSecs = POLL_SECS): Promise<void> {
    const updates = await telegramCall<ITgUpdate[]>(
        l.chat.token,
        'getUpdates',
        { ...(l.offset === null ? {} : { offset: l.offset }), timeout: pollSecs, allowed_updates: ['message', 'callback_query'] },
        (pollSecs + 10) * 1000,
    );
    if (!updates.length) return;
    // Stored before handling: a message that crashes its handler is not retried forever.
    const next = Math.max(...updates.map((u) => u.update_id)) + 1;
    await db.updateTable('users').set({ telegram_update_offset: next }).where('id', '=', l.userId).execute();
    for (const u of updates) {
        try {
            if (u.message?.text && String(u.message.chat.id) === l.chat.chatId) {
                if (Date.now() / 1000 - u.message.date > STALE_SECS) continue;
                await onMessage(l, u.message.text.trim());
            } else if (u.callback_query && String(u.callback_query.message?.chat.id) === l.chat.chatId) {
                await onCallback(l, u.callback_query);
            }
        } catch (err) {
            log.warn({ err, userId: l.userId }, '[assistant] Telegram update failed');
        }
    }
}

/** One poll window; exported for tests, which pass a `pause` that does not wait. */
export async function pollCycle(log: Pick<FastifyBaseLogger, 'warn'>, pause: (ms: number) => Promise<unknown> = sleep, pollSecs = POLL_SECS): Promise<void> {
    if (!(await getAssistantSettings()).configured || !(await claimTick('assistant-telegram', CLAIM_GAP_MS))) {
        await pause(2000);
        return;
    }
    const all = await listeners();
    if (!all.length) {
        await pause(POLL_SECS * 1000);
        return;
    }
    await Promise.all(all.map((l) => pollListener(l, log, pollSecs).catch((err: unknown) => log.warn({ err, userId: l.userId }, '[assistant] Telegram poll failed'))));
}

export function startTelegramInbound(log: FastifyBaseLogger): void {
    if (running) return;
    running = true;
    void (async () => {
        while (running) {
            await pollCycle(log).catch(async (err: unknown) => {
                log.warn({ err }, '[assistant] Telegram loop failed');
                await sleep(5000);
            });
        }
    })();
}

export function stopTelegramInbound(): void {
    running = false;
}
