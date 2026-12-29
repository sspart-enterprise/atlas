// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { z } from 'zod';
import type { ToolRegistration } from '../registrations.js';
import { defined, toToolResult } from './util.js';

// A09 — one-shot external notification (the AI-news scout's digest). The API
// logs it in the Notification Log; quiet hours hold it, and `event_key`
// applies the per-event toggle (services/external-notifications.ts).
export const NOTIFICATION_TOOLS: ToolRegistration[] = [
    {
        name: 'send_external_notification',
        title: 'Send an external notification',
        description:
            "Send one message (markdown) to the person's external channel (Telegram, Teams, Slack or Email). Held during quiet hours (`held: true`). With `event_key` (e.g. 'agent.daily-digest') the per-event toggle applies. Returns `sent`, `held`, `external_status`, `notification_id`.",
        group_name: 'NOTIFICATIONS',
        sort_order: 70,
        audience: 'all',
        risk: 'write',
        confirm: true,
        inputSchema: { message: z.string().min(1).max(4000), event_key: z.string().max(64).optional() },
        handler: async (a: { message: string; event_key?: string }, { client }) => toToolResult(await client.sendExternalNotification(defined(a))),
    },
    {
        name: 'list_notifications',
        title: 'List your notifications',
        description: 'Your recent in-app notifications, newest first (run finished, review needed, reminder fired…). `limit` ≤ 100 (default 20).',
        group_name: 'NOTIFICATIONS',
        sort_order: 71,
        audience: 'assistant',
        risk: 'read',
        inputSchema: { limit: z.number().int().min(1).max(100).optional() },
        handler: async ({ limit }: { limit?: number }, { client }) => toToolResult(await client.call('GET', `/api/notifications?in_app=true&limit=${limit ?? 20}`)),
    },
    {
        name: 'mark_notifications_read',
        title: 'Mark all notifications read',
        description: 'Mark every in-app notification of yours as read.',
        group_name: 'NOTIFICATIONS',
        sort_order: 72,
        audience: 'assistant',
        risk: 'write',
        inputSchema: {},
        handler: async (_args, { client }) => toToolResult(await client.call('POST', '/api/notifications/mark-all-read', {})),
    },
];
