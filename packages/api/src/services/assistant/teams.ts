// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import type { Logger } from '../../http/app.js';
import { sql } from 'kysely';
import { db } from '../../db/kysely-client.js';
import { ApiError } from '../../utils/errors.js';
import { isTestRun } from '../git-providers/host-env.js';
import { guardedFetch } from '../guarded-fetch.js';
import { startTurn } from './agent.js';
import { saveAttachment } from './attachments.js';
import { conversationsService } from './conversations.js';
import { botToken, sendTeamsText, teamsCall, type ITeamsApp, type ITeamsChat } from './teams-send.js';

// ADR 0055 — what a person writes to the bot in a Teams personal chat. The
// route has already checked the Bot Framework token. A Teams user is matched
// to the active Atlas user with the same email (from the conversation's member
// record) once, then remembered with the chat the bot can answer in later.

type Log = Pick<Logger, 'warn'>;

interface ITeamsAttachment {
    contentType?: string;
    contentUrl?: string;
    name?: string;
    content?: { downloadUrl?: string; fileType?: string };
}

export interface ITeamsActivity {
    type?: string;
    serviceUrl?: string;
    text?: string;
    value?: { atlas_decision?: string; approval_id?: string };
    from?: { id?: string; aadObjectId?: string };
    conversation?: { id?: string; conversationType?: string; tenantId?: string };
    channelData?: { tenant?: { id?: string } };
    attachments?: ITeamsAttachment[];
}

const GREETING = 'Hi! I am the Atlas Assistant. Tell me what to do in Atlas: create a task, start a workflow, check a run, set a reminder…';
const FILE_INFO = 'application/vnd.microsoft.teams.file.download.info';
const MIME: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', pdf: 'application/pdf' };

/**
 * True when the activity comes from the org's own Entra tenant. The Bot
 * Framework token proves only that Teams sent it: any tenant that installs a
 * multi-tenant bot can message it, and its admins choose their people's UPNs.
 */
export function fromOrgTenant(a: ITeamsActivity, tenantId: string): boolean {
    const named = [a.channelData?.tenant?.id, a.conversation?.tenantId].filter((t): t is string => !!t);
    return named.length > 0 && named.every((t) => t.toLowerCase() === tenantId.toLowerCase());
}

// Hosts that may see the bot's token, and hosts Teams hands file links on.
const BOT_HOSTS = /(^|\.)(botframework\.com|teams\.microsoft\.com|asm\.skype\.com)$|^smba\.trafficmanager\.net$/;
const FILE_HOSTS = /(^|\.)(sharepoint\.com|sharepoint\.us|sharepoint-mil\.us|onedrive\.live\.com|1drv\.com)$/;
const TEST_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);

/** Whether Atlas downloads `link` at all, and whether the bot token goes with it; the e2e fakes are loopback on a test run. */
function fileHost(link: string): { bot: boolean } | null {
    let u: URL;
    try {
        u = new URL(link);
    } catch {
        return null;
    }
    if (isTestRun() && TEST_HOSTS.has(u.hostname)) return { bot: true };
    if (u.protocol !== 'https:') return null;
    if (BOT_HOSTS.test(u.hostname)) return { bot: true };
    return FILE_HOSTS.test(u.hostname) ? { bot: false } : null;
}

/** The Atlas user behind a Teams sender: remembered, or matched once by their user principal name. */
async function atlasUserFor(chat: ITeamsChat, from: { id: string; aadObjectId?: string | undefined }): Promise<{ id: string } | { email: string | null }> {
    const teamsId = from.aadObjectId ?? from.id;
    let user = await db.selectFrom('users').select('id').where('teams_user_id', '=', teamsId).where('status', '=', 'active').executeTakeFirst();
    if (!user) {
        // Never `email`: it is the account's `mail` attribute, which nothing verifies, so it could name any Atlas user.
        const member = await teamsCall<{ userPrincipalName?: string }>(chat, `v3/conversations/${encodeURIComponent(chat.conversationId)}/members/${encodeURIComponent(from.id)}`);
        const email = member.userPrincipalName ?? null;
        if (!email) return { email: null };
        user = await db.selectFrom('users').select('id').where(sql<string>`lower(email)`, '=', email.toLowerCase()).where('status', '=', 'active').executeTakeFirst();
        if (!user) return { email };
    }
    // The chat to answer in later; it can move (a reinstall gives a new one).
    await db.updateTable('users').set({ teams_user_id: teamsId, teams_conversation_id: chat.conversationId, teams_service_url: chat.serviceUrl }).where('id', '=', user.id).execute();
    return user;
}

/** Teams files come with a short-lived download link; inline images need the bot token. */
async function takeFiles(app: ITeamsApp, conversationId: string, list: ITeamsAttachment[]): Promise<{ ids: string[]; skipped: string[] }> {
    const ids: string[] = [];
    const skipped: string[] = [];
    for (const a of list) {
        const file = a.contentType === FILE_INFO ? a.content?.downloadUrl : a.contentType?.startsWith('image/') ? a.contentUrl : undefined;
        if (!file) continue;
        const name = a.name ?? `image.${a.contentType?.split('/')[1] ?? 'png'}`;
        try {
            // The link is the activity's, and a sender's client can put any URL there.
            const host = fileHost(file);
            if (!host) throw new Error('its link is not on a Microsoft host');
            const headers: Record<string, string> = a.contentType !== FILE_INFO && host.bot ? { Authorization: `Bearer ${await botToken(app)}` } : {};
            const res = await guardedFetch(file, { headers, timeoutMs: 30_000 });
            if (!res.ok) throw new Error(`download failed (${res.status})`);
            const mime = a.contentType === FILE_INFO ? (MIME[a.content?.fileType ?? ''] ?? 'text/plain') : (a.contentType as string);
            ids.push((await saveAttachment(conversationId, name, mime, Buffer.from(await res.arrayBuffer()))).id);
        } catch (err) {
            skipped.push(`${name}: ${(err as Error).message}`);
        }
    }
    return { ids, skipped };
}

/** One message activity from Teams; never throws (failures are logged). */
export async function handleTeamsActivity(app: ITeamsApp, a: ITeamsActivity, log: Log): Promise<void> {
    try {
        // Only people's own messages in a personal chat, not channel or group chats.
        if (a.type !== 'message' || !a.serviceUrl || !a.conversation?.id || !a.from?.id) return;
        if (a.conversation.conversationType && a.conversation.conversationType !== 'personal') return;
        const chat: ITeamsChat = { app, serviceUrl: a.serviceUrl, conversationId: a.conversation.id };
        const who = await atlasUserFor(chat, { id: a.from.id, aadObjectId: a.from.aadObjectId });
        if (!('id' in who)) {
            await sendTeamsText(chat, who.email ? `${who.email} has no Atlas account. Ask your Atlas admin to invite you.` : 'Teams did not tell me your email, so I cannot tell who you are in Atlas.');
            return;
        }
        const decision = a.value?.atlas_decision;
        if (decision === 'approve' || decision === 'reject') {
            try {
                // decide() checks the presser owns the approval.
                await conversationsService.decide(String(a.value?.approval_id), who.id, decision);
                await sendTeamsText(chat, decision === 'approve' ? 'Approved, running it…' : 'Rejected.');
            } catch (err) {
                await sendTeamsText(chat, (err as Error).message);
            }
            return;
        }
        // Teams wraps text in light HTML (<p>, &nbsp;); the model wants it plain.
        const text = (a.text ?? '').replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').trim();
        if (/^(hi|hello|help|start)$/i.test(text)) {
            await sendTeamsText(chat, GREETING);
            return;
        }
        const conversationId = await conversationsService.teamsConversation(who.id);
        const files = a.attachments?.length ? await takeFiles(app, conversationId, a.attachments) : { ids: [], skipped: [] };
        if (files.skipped.length) await sendTeamsText(chat, `I could not take ${files.skipped.join('; ')}`);
        if (!text && !files.ids.length) return;
        void teamsCall(chat, `v3/conversations/${encodeURIComponent(chat.conversationId)}/activities`, { type: 'typing' }).catch(() => undefined);
        try {
            const { reply } = await startTurn(conversationId, who.id, { kind: 'user', text: text || 'See the attached file.', attachmentIds: files.ids });
            // The turn posts its own reply to Teams.
            reply.catch(() => undefined);
        } catch (err) {
            if (!(err instanceof ApiError)) throw err;
            await sendTeamsText(chat, err.status === 409 ? 'Still working on your last message; send this again in a moment.' : err.message);
        }
    } catch (err) {
        log.warn({ err }, '[assistant] Teams activity failed');
    }
}
