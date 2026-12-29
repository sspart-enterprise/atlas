// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { db } from '../../db/kysely-client.js';
import { notificationsService } from '../notifications.js';
import { conversationsService } from './conversations.js';
import { getAssistantSettings, assertWithinDailyTokens } from './settings.js';
import { slackChatOf } from './slack-send.js';
import { teamsChatOf } from './teams-send.js';
import { telegramChatOf } from './telegram-send.js';

// ADR 0052 — the assistant speaking first: a recurring request or the morning
// digest runs a turn for the person and the reply goes where they chat with
// it. Telegram, Slack and Teams get it in their thread; everyone else gets a new web
// chat and a notification that opens it.

/** The conversation a scheduled request answers in. */
async function deliveryConversation(userId: string, title: string): Promise<{ id: string; web: boolean }> {
    if (await telegramChatOf(userId)) return { id: await conversationsService.telegramConversation(userId), web: false };
    if (await slackChatOf(userId)) return { id: await conversationsService.slackConversation(userId), web: false };
    if (await teamsChatOf(userId)) return { id: await conversationsService.teamsConversation(userId), web: false };
    const conv = await db.insertInto('chat_conversations').values({ user_id: userId, title }).returning('id').executeTakeFirstOrThrow();
    return { id: conv.id, web: true };
}

const notify = (userId: string, message: string, linkUrl: string) =>
    notificationsService.create({ event_type: 'reminder', message, kind: 'system', issue_id: null, project_id: null, link_url: linkUrl, user_id: userId });

/**
 * Runs `text` as the person's message and delivers the reply. Never throws: a
 * scheduled request that cannot run (assistant off, allowance used) tells the
 * person why instead.
 */
export async function assistantDeliver(userId: string, text: string, title: string): Promise<void> {
    try {
        if (!(await getAssistantSettings()).configured) throw new Error('the AI Assistant is not set up');
        await assertWithinDailyTokens(userId);
        const conv = await deliveryConversation(userId, title);
        await conversationsService.runTurnWhenFree(conv.id, userId, { kind: 'user', text: `[Scheduled: ${title}] ${text}` });
        if (conv.web) await notify(userId, `${title}: the assistant answered`, `/chat?c=${conv.id}`);
    } catch (err) {
        await notify(userId, `${title}: the assistant could not run (${(err as Error).message})`, '/reminders').catch(() => undefined);
    }
}
