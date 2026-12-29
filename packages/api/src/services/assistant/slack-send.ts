// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import type { ISlackAppSettings } from '@atlas/shared';
import { db } from '../../db/kysely-client.js';
import { ApiError } from '../../utils/errors.js';
import { testApiBase } from '../git-providers/host-env.js';
import { open, seal } from '../user-preferences.js';

// ADR 0052 — the org's Slack app for the assistant. The bot token posts and
// reads; the app-level token opens the Socket Mode connection (slack.ts), so
// Atlas needs no public URL. Both are sealed and write-only.

/** Slack section text tops out at 3000 characters. */
const SLACK_MAX_CHARS = 3000;

export function slackApiBase(): string {
    return testApiBase('ATLAS_SLACK_API_URL', 'http://127.0.0.1:6086/api') ?? 'https://slack.com/api';
}

export interface ISlackApp {
    botToken: string;
    appToken: string;
    /** The bot token's workspace; null for an app saved before migration 056. */
    teamId: string | null;
}

export async function slackApp(): Promise<ISlackApp | null> {
    const r = await db.selectFrom('org_settings').select(['slack_bot_token_enc', 'slack_app_token_enc', 'slack_team_id']).where('id', '=', 1).executeTakeFirstOrThrow();
    const botToken = open(r.slack_bot_token_enc);
    const appToken = open(r.slack_app_token_enc);
    return botToken && appToken ? { botToken, appToken, teamId: r.slack_team_id } : null;
}

export async function getSlackAppSettings(): Promise<ISlackAppSettings> {
    const r = await db.selectFrom('org_settings').select(['slack_bot_token_enc', 'slack_team_name']).where('id', '=', 1).executeTakeFirstOrThrow();
    return { configured: !!r.slack_bot_token_enc, team_name: r.slack_team_name };
}

export async function slackCall<T extends object>(token: string, method: string, body: Record<string, unknown> = {}): Promise<T & { ok: true }> {
    const res = await fetch(`${slackApiBase()}/${method}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json; charset=utf-8', Authorization: `Bearer ${token}` },
        body: JSON.stringify(body),
        redirect: 'manual',
        signal: AbortSignal.timeout(15_000),
    });
    const data = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
    if (!res.ok || !data.ok) throw new Error(`Slack API error ${res.status}: ${data.error ?? 'no description'}`);
    return data as T & { ok: true };
}

/** Saves the app after checking the bot token against Slack (auth.test names the workspace). */
export async function setSlackApp(botToken: string, appToken: string): Promise<ISlackAppSettings> {
    let team: string;
    let teamId: string | null;
    try {
        const who = await slackCall<{ team?: string; team_id?: string }>(botToken, 'auth.test');
        team = who.team ?? 'Slack';
        teamId = who.team_id ?? null;
    } catch (err) {
        throw new ApiError('validation_error', `Slack refused the bot token: ${(err as Error).message}`, 400);
    }
    await db
        .updateTable('org_settings')
        .set({ slack_bot_token_enc: seal(botToken), slack_app_token_enc: seal(appToken), slack_team_name: team, slack_team_id: teamId })
        .where('id', '=', 1)
        .execute();
    return getSlackAppSettings();
}

/** The bot token's workspace from auth.test, stored for an app saved before migration 056; null when Slack names none. */
export async function backfillSlackTeamId(botToken: string): Promise<string | null> {
    const who = await slackCall<{ team_id?: string }>(botToken, 'auth.test');
    if (!who.team_id) return null;
    await db.updateTable('org_settings').set({ slack_team_id: who.team_id }).where('id', '=', 1).where('slack_team_id', 'is', null).execute();
    return who.team_id;
}

export async function clearSlackApp(): Promise<void> {
    await db.updateTable('org_settings').set({ slack_bot_token_enc: null, slack_app_token_enc: null, slack_team_name: null, slack_team_id: null }).where('id', '=', 1).execute();
}

export interface ISlackChat {
    token: string;
    /** The person's Slack member id; posting to it lands in their DM with the app. */
    channel: string;
}

/** The person's Slack DM, when Slack is their channel and they have talked to the app. */
export async function slackChatOf(userId: string): Promise<ISlackChat | null> {
    const u = await db.selectFrom('users').select(['notify_provider', 'slack_user_id']).where('id', '=', userId).executeTakeFirst();
    if (u?.notify_provider !== 'slack' || !u.slack_user_id) return null;
    const app = await slackApp();
    return app ? { token: app.botToken, channel: u.slack_user_id } : null;
}

/** The DM a person's own Slack messages come from, whatever their notification channel. */
export async function slackDmOf(userId: string): Promise<ISlackChat | null> {
    const u = await db.selectFrom('users').select('slack_user_id').where('id', '=', userId).executeTakeFirst();
    const app = u?.slack_user_id ? await slackApp() : null;
    return app && u?.slack_user_id ? { token: app.botToken, channel: u.slack_user_id } : null;
}

export async function sendSlackText(chat: ISlackChat, text: string): Promise<void> {
    for (let i = 0; i < text.length || i === 0; i += SLACK_MAX_CHARS) {
        // `mrkdwn: false`: replies carry paths and code with `*` and `_`.
        await slackCall(chat.token, 'chat.postMessage', { channel: chat.channel, text: text.slice(i, i + SLACK_MAX_CHARS) || '…', mrkdwn: false });
    }
}

export async function sendSlackApproval(chat: ISlackChat, approvalId: string, summary: string): Promise<void> {
    const text = summary.slice(0, SLACK_MAX_CHARS);
    await slackCall(chat.token, 'chat.postMessage', {
        channel: chat.channel,
        text,
        blocks: [
            { type: 'section', text: { type: 'plain_text', text } },
            {
                type: 'actions',
                elements: [
                    { type: 'button', style: 'primary', text: { type: 'plain_text', text: 'Approve' }, action_id: 'approve', value: approvalId },
                    { type: 'button', style: 'danger', text: { type: 'plain_text', text: 'Reject' }, action_id: 'reject', value: approvalId },
                ],
            },
        ],
    });
}
