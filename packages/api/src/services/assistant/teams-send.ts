// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import type { ITeamsAppSettings, SetTeamsAppInput } from '@atlas/shared';
import { db } from '../../db/kysely-client.js';
import { ApiError } from '../../utils/errors.js';
import { testApiBase } from '../git-providers/host-env.js';
import { publicOrigin } from '../principal.js';
import { open, seal } from '../user-preferences.js';

// ADR 0055 — the org's Azure Bot for Teams chat. Atlas gets a token for the
// Bot Connector with the app's client secret (client credentials, in the
// bot's tenant) and posts replies to the conversation's serviceUrl.

/** Teams takes about 28 KB per message; plain-text chunks stay well under. */
const TEAMS_MAX_CHARS = 4000;

export function teamsLoginBase(): string {
    return testApiBase('ATLAS_TEAMS_LOGIN_URL', 'http://127.0.0.1:6085') ?? 'https://login.microsoftonline.com';
}

export interface ITeamsApp {
    appId: string;
    password: string;
    tenantId: string;
}

export async function teamsApp(): Promise<ITeamsApp | null> {
    const r = await db.selectFrom('org_settings').select(['teams_app_id', 'teams_app_password_enc', 'teams_tenant_id']).where('id', '=', 1).executeTakeFirstOrThrow();
    const password = open(r.teams_app_password_enc);
    return r.teams_app_id && password && r.teams_tenant_id ? { appId: r.teams_app_id, password, tenantId: r.teams_tenant_id } : null;
}

export async function getTeamsAppSettings(): Promise<ITeamsAppSettings> {
    const r = await db.selectFrom('org_settings').select(['teams_app_id', 'teams_app_password_enc', 'teams_tenant_id']).where('id', '=', 1).executeTakeFirstOrThrow();
    return { configured: !!r.teams_app_password_enc, app_id: r.teams_app_id, tenant_id: r.teams_tenant_id, messaging_endpoint: `${publicOrigin()}/api/teams/messages` };
}

let cached: { appId: string; token: string; until: number } | null = null;

/** A Bot Connector token, reused until a minute before it expires. */
export async function botToken(app: ITeamsApp): Promise<string> {
    if (cached?.appId === app.appId && cached.until > Date.now()) return cached.token;
    const res = await fetch(`${teamsLoginBase()}/${encodeURIComponent(app.tenantId)}/oauth2/v2.0/token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ grant_type: 'client_credentials', client_id: app.appId, client_secret: app.password, scope: 'https://api.botframework.com/.default' }),
        signal: AbortSignal.timeout(15_000),
    });
    const data = (await res.json().catch(() => ({}))) as { access_token?: string; expires_in?: number; error_description?: string };
    if (!res.ok || !data.access_token) throw new Error(`Microsoft sign-in failed (${res.status}): ${(data.error_description ?? 'no description').split('\n')[0]}`);
    cached = { appId: app.appId, token: data.access_token, until: Date.now() + ((data.expires_in ?? 3600) - 60) * 1000 };
    return data.access_token;
}

export async function setTeamsApp(input: SetTeamsAppInput): Promise<ITeamsAppSettings> {
    cached = null;
    try {
        await botToken({ appId: input.app_id, password: input.app_password, tenantId: input.tenant_id });
    } catch (err) {
        throw new ApiError('validation_error', (err as Error).message, 400);
    }
    await db
        .updateTable('org_settings')
        .set({ teams_app_id: input.app_id, teams_app_password_enc: seal(input.app_password), teams_tenant_id: input.tenant_id })
        .where('id', '=', 1)
        .execute();
    return getTeamsAppSettings();
}

export async function clearTeamsApp(): Promise<void> {
    cached = null;
    await db.updateTable('org_settings').set({ teams_app_id: null, teams_app_password_enc: null, teams_tenant_id: null }).where('id', '=', 1).execute();
}

export interface ITeamsChat {
    app: ITeamsApp;
    serviceUrl: string;
    conversationId: string;
}

/** The person's personal chat with the bot, as last heard from. */
export async function teamsDmOf(userId: string): Promise<ITeamsChat | null> {
    const u = await db.selectFrom('users').select(['teams_conversation_id', 'teams_service_url']).where('id', '=', userId).executeTakeFirst();
    const app = u?.teams_conversation_id && u.teams_service_url ? await teamsApp() : null;
    return app && u?.teams_conversation_id && u.teams_service_url ? { app, serviceUrl: u.teams_service_url, conversationId: u.teams_conversation_id } : null;
}

/** That chat, when Teams is also the person's notification channel (where scheduled replies go). */
export async function teamsChatOf(userId: string): Promise<ITeamsChat | null> {
    const u = await db.selectFrom('users').select('notify_provider').where('id', '=', userId).executeTakeFirst();
    return u?.notify_provider === 'teams' ? teamsDmOf(userId) : null;
}

export async function teamsCall<T>(chat: Pick<ITeamsChat, 'app' | 'serviceUrl'>, path: string, body?: unknown): Promise<T> {
    const res = await fetch(`${chat.serviceUrl.replace(/\/+$/, '')}/${path}`, {
        method: body === undefined ? 'GET' : 'POST',
        headers: { Authorization: `Bearer ${await botToken(chat.app)}`, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        redirect: 'manual',
        signal: AbortSignal.timeout(15_000),
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`Teams API error ${res.status}: ${text.slice(0, 200) || 'no description'}`);
    return (text ? JSON.parse(text) : {}) as T;
}

const activities = (c: ITeamsChat) => `v3/conversations/${encodeURIComponent(c.conversationId)}/activities`;

export async function sendTeamsText(chat: ITeamsChat, text: string): Promise<void> {
    for (let i = 0; i < text.length || i === 0; i += TEAMS_MAX_CHARS) {
        await teamsCall(chat, activities(chat), { type: 'message', textFormat: 'plain', text: text.slice(i, i + TEAMS_MAX_CHARS) || '…' });
    }
}

/** An Adaptive Card whose buttons come back as a message activity with `value`. */
export async function sendTeamsApproval(chat: ITeamsChat, approvalId: string, summary: string): Promise<void> {
    await teamsCall(chat, activities(chat), {
        type: 'message',
        attachments: [
            {
                contentType: 'application/vnd.microsoft.card.adaptive',
                content: {
                    type: 'AdaptiveCard',
                    $schema: 'http://adaptivecards.io/schemas/adaptive-card.json',
                    version: '1.4',
                    body: [{ type: 'TextBlock', text: summary.slice(0, TEAMS_MAX_CHARS), wrap: true }],
                    actions: [
                        { type: 'Action.Submit', title: 'Approve', style: 'positive', data: { atlas_decision: 'approve', approval_id: approvalId } },
                        { type: 'Action.Submit', title: 'Reject', style: 'destructive', data: { atlas_decision: 'reject', approval_id: approvalId } },
                    ],
                },
            },
        ],
    });
}
