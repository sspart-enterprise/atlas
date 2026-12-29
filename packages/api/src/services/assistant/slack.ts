// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { setTimeout as sleep } from 'node:timers/promises';
import type { Logger } from '../../http/app.js';
import { sql } from 'kysely';
import { db } from '../../db/kysely-client.js';
import { ApiError } from '../../utils/errors.js';
import { guardedFetch } from '../guarded-fetch.js';
import { startTurn } from './agent.js';
import { saveAttachment } from './attachments.js';
import { conversationsService } from './conversations.js';
import { getAssistantSettings } from './settings.js';
import { backfillSlackTeamId, sendSlackText, slackApiBase, slackApp, slackCall, type ISlackApp, type ISlackChat } from './slack-send.js';

// ADR 0052 — people DM the org's Slack app. Socket Mode: Atlas opens a
// WebSocket to Slack (apps.connections.open), so it needs no public URL, the
// same reason Telegram is long-polled. Slack hands each event to one of the
// app's open connections, so every replica may connect without duplicates.
//
// A Slack member is matched to the Atlas user with the same email (once,
// then remembered in users.slack_user_id); anyone else is turned away.

type Log = Pick<Logger, 'warn' | 'info'>;

interface ISlackFile {
    name?: string;
    mimetype?: string;
    size?: number;
    url_private_download?: string;
}

interface ISlackMessageEvent {
    type: string;
    channel_type?: string;
    subtype?: string;
    bot_id?: string;
    user?: string;
    /** The sender's home workspace; another one's for a Slack Connect guest. */
    user_team?: string;
    text?: string;
    files?: ISlackFile[];
}

interface ISlackAction {
    action_id?: string;
    value?: string;
}

export interface ISlackEnvelope {
    envelope_id?: string;
    type: string;
    payload?: {
        /** events_api */
        team_id?: string;
        event?: ISlackMessageEvent;
        type?: string;
        /** interactive */
        team?: { id?: string };
        user?: { id?: string; team_id?: string };
        actions?: ISlackAction[];
    };
}

/**
 * Users are matched by email alone, so an event from another workspace (an
 * app installed twice, a Slack Connect guest) could be someone else with the
 * same address. With the workspace stored, only its own members are heard.
 */
function fromOtherTeam(p: ISlackEnvelope['payload'], teamId: string): boolean {
    const team = p?.team_id ?? p?.team?.id;
    const userTeams = [p?.event?.user_team, p?.user?.team_id].filter((t) => t !== undefined);
    return team !== teamId || userTeams.some((t) => t !== teamId);
}

const GREETING = 'Hi! I am the Atlas Assistant. Tell me what to do in Atlas: create a task, start a workflow, check a run, set a reminder…';

/** The Atlas user this Slack member is: remembered, or matched once by email. */
export async function atlasUserFor(app: ISlackApp, slackUserId: string): Promise<{ id: string } | { email: string | null }> {
    const known = await db.selectFrom('users').select('id').where('slack_user_id', '=', slackUserId).where('status', '=', 'active').executeTakeFirst();
    if (known) return known;
    const info = await slackCall<{ user?: { profile?: { email?: string } } }>(app.botToken, 'users.info', { user: slackUserId });
    const email = info.user?.profile?.email ?? null;
    if (!email) return { email: null };
    const user = await db
        .selectFrom('users')
        .select('id')
        .where(sql<string>`lower(email)`, '=', email.toLowerCase())
        .where('status', '=', 'active')
        .executeTakeFirst();
    if (!user) return { email };
    await db.updateTable('users').set({ slack_user_id: slackUserId }).where('id', '=', user.id).execute();
    return user;
}

/** Slack files are behind the bot token; ones the assistant cannot take are skipped with a note. */
async function downloadFiles(app: ISlackApp, conversationId: string, files: ISlackFile[]): Promise<{ ids: string[]; skipped: string[] }> {
    const ids: string[] = [];
    const skipped: string[] = [];
    for (const f of files) {
        const name = f.name ?? 'file';
        try {
            if (!f.url_private_download) throw new Error('no download link');
            // The bot token goes only to Slack's own file host (or the API's own origin, e.g. a test stub).
            const link = new URL(f.url_private_download);
            if (link.hostname !== 'files.slack.com' && link.origin !== new URL(slackApiBase()).origin) throw new Error('its link is not on files.slack.com');
            const res = await guardedFetch(f.url_private_download, { headers: { Authorization: `Bearer ${app.botToken}` }, timeoutMs: 30_000, allowPrivate: false });
            if (!res.ok) throw new Error(`download failed (${res.status})`);
            ids.push((await saveAttachment(conversationId, name, f.mimetype ?? 'application/octet-stream', Buffer.from(await res.arrayBuffer()))).id);
        } catch (err) {
            skipped.push(`${name}: ${(err as Error).message}`);
        }
    }
    return { ids, skipped };
}

async function onMessage(app: ISlackApp, e: ISlackMessageEvent): Promise<void> {
    // Only people's own DMs: not the app's own posts, edits or joins.
    if (e.channel_type !== 'im' || e.bot_id || !e.user || (e.subtype && e.subtype !== 'file_share')) return;
    const dm: ISlackChat = { token: app.botToken, channel: e.user };
    const who = await atlasUserFor(app, e.user);
    if (!('id' in who)) {
        await sendSlackText(dm, who.email ? `${who.email} has no Atlas account. Ask your Atlas admin to invite you.` : 'I could not see your Slack email, so I cannot tell who you are in Atlas.');
        return;
    }
    const text = (e.text ?? '').trim();
    if (!text && !e.files?.length) return;
    if (/^(hi|hello|help|start)$/i.test(text)) {
        await sendSlackText(dm, GREETING);
        return;
    }
    const conversationId = await conversationsService.slackConversation(who.id);
    const files = e.files?.length ? await downloadFiles(app, conversationId, e.files) : { ids: [], skipped: [] };
    if (files.skipped.length) await sendSlackText(dm, `I could not take ${files.skipped.join('; ')}`);
    try {
        const { reply } = await startTurn(conversationId, who.id, { kind: 'user', text: text || 'See the attached file.', attachmentIds: files.ids });
        // The turn posts its own reply to Slack.
        reply.catch(() => undefined);
    } catch (err) {
        if (!(err instanceof ApiError)) throw err;
        await sendSlackText(dm, err.status === 409 ? 'Still working on your last message; send this again in a moment.' : err.message);
    }
}

async function onAction(app: ISlackApp, slackUserId: string, action: ISlackAction): Promise<void> {
    const decision = action.action_id;
    if ((decision !== 'approve' && decision !== 'reject') || !action.value) return;
    const dm: ISlackChat = { token: app.botToken, channel: slackUserId };
    const who = await atlasUserFor(app, slackUserId);
    if (!('id' in who)) return;
    try {
        // decide() checks the presser owns the approval.
        await conversationsService.decide(action.value, who.id, decision);
        await sendSlackText(dm, decision === 'approve' ? 'Approved, running it…' : 'Rejected.');
    } catch (err) {
        await sendSlackText(dm, (err as Error).message);
    }
}

/** One Socket Mode envelope, after it is acknowledged; exported for tests. */
export async function handleEnvelope(app: ISlackApp, env: ISlackEnvelope, log: Log): Promise<void> {
    try {
        const p = env.payload;
        if ((env.type === 'events_api' || env.type === 'interactive') && app.teamId && fromOtherTeam(p, app.teamId)) {
            log.warn({ team_id: p?.team_id ?? p?.team?.id }, '[assistant] Slack event from another workspace dropped');
            return;
        }
        if (env.type === 'events_api' && p?.event?.type === 'message') await onMessage(app, p.event);
        else if (env.type === 'interactive' && p?.type === 'block_actions' && p.user?.id) {
            for (const a of p.actions ?? []) await onAction(app, p.user.id, a);
        }
    } catch (err) {
        log.warn({ err }, '[assistant] Slack event failed');
    }
}

let socket: WebSocket | null = null;
let running = false;
let generation = 0;

/** Opens one connection and resolves when it closes. */
async function connectOnce(app: ISlackApp, log: Log): Promise<void> {
    const { url } = await slackCall<{ url: string }>(app.appToken, 'apps.connections.open');
    await new Promise<void>((resolve) => {
        const ws = new WebSocket(url);
        socket = ws;
        ws.addEventListener('message', (ev) => {
            let env: ISlackEnvelope;
            try {
                env = JSON.parse(String(ev.data)) as ISlackEnvelope;
            } catch {
                return;
            }
            // Slack retries an envelope it does not hear back about within 3 seconds.
            if (env.envelope_id) ws.send(JSON.stringify({ envelope_id: env.envelope_id }));
            if (env.type === 'disconnect') ws.close();
            else void handleEnvelope(app, env, log);
        });
        ws.addEventListener('close', () => resolve());
        ws.addEventListener('error', () => ws.close());
    });
    socket = null;
}

export function startSlackInbound(log: Log): void {
    if (running) return;
    /* v8 ignore next 4 -- Node 20 only; tests run on 22+ */
    if (typeof WebSocket === 'undefined') {
        log.warn('[assistant] Slack needs Node 22 or later (global WebSocket); Slack chat is off');
        return;
    }
    running = true;
    const mine = ++generation;
    void (async () => {
        let backoff = 1000;
        while (running && mine === generation) {
            const app = (await getAssistantSettings()).configured ? await slackApp().catch(() => null) : null;
            if (!app) {
                await sleep(30_000);
                continue;
            }
            // Without its workspace no event can be checked, so none is taken until auth.test names it.
            app.teamId ??= await backfillSlackTeamId(app.botToken).catch((err: unknown) => {
                log.warn({ err }, '[assistant] Slack auth.test failed; not listening until it names the workspace');
                return null;
            });
            if (!app.teamId) {
                backoff = Math.min(backoff * 2, 60_000);
                await sleep(backoff);
                continue;
            }
            const opened = Date.now();
            await connectOnce(app, log).catch((err: unknown) => log.warn({ err }, '[assistant] Slack connection failed'));
            // A connection that lasted resets the backoff; one that failed at once waits longer each time.
            backoff = Date.now() - opened > 60_000 ? 1000 : Math.min(backoff * 2, 60_000);
            if (running && mine === generation) await sleep(backoff);
        }
    })();
}

export function stopSlackInbound(): void {
    running = false;
    generation++;
    socket?.close();
}

/** New or removed tokens take effect now rather than on the next reconnect. */
export function restartSlackInbound(log: Log): void {
    const wasRunning = running;
    stopSlackInbound();
    if (wasRunning) startSlackInbound(log);
}
