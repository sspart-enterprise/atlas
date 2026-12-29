// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { z } from 'zod';
import { ReminderActionSchema, ReminderChannelSchema, ReminderScheduleSchema, SnoozeReminderSchema } from '@atlas/shared';
import type { IApiClient } from '../api-client.js';
import type { ToolRegistration } from '../registrations.js';
import { defined, toToolResult } from './util.js';

// Reminders fire from the minute tick as external + in-app notifications.
// Daily, weekly and cron schedules run in the person's time zone.

const ID = { id: z.number().int().positive() };
const SCHEDULE_HELP =
    "`schedule`: { kind:'once', at:<ISO> } | { kind:'daily', time_of_day:'HH:MM' } | { kind:'weekly', weekdays:[1..7], time_of_day:'HH:MM' } | { kind:'cron', expr }. `channel`: 'notification' (in-app, default), 'external' or 'both'. `action`: 'notify' (default) or 'assistant' (only the Atlas Assistant may set it: the fire sends `body` to the assistant as the person's message, e.g. a weekly summary request, and delivers the reply).";

type Schedule = Parameters<IApiClient['setReminder']>[0]['schedule'];
type Channel = Parameters<IApiClient['setReminder']>[0]['channel'];
type Action = 'notify' | 'assistant';

export const REMINDER_TOOLS: ToolRegistration[] = [
    {
        name: 'create_reminder',
        title: 'Create a reminder',
        description: `Required: \`label\`, \`schedule\`. Optional: \`body\`, \`channel\`, \`action\`. ${SCHEDULE_HELP} Returns the reminder with \`id\` and \`next_fire_at\`.`,
        group_name: 'REMINDERS',
        sort_order: 60,
        audience: 'all',
        risk: 'write',
        inputSchema: {
            label: z.string().min(1).max(200),
            schedule: ReminderScheduleSchema,
            body: z.string().optional(),
            channel: ReminderChannelSchema.optional(),
            action: ReminderActionSchema.optional(),
            created_by_agent_id: z.string().nullable().optional(),
        },
        handler: async (a: { label: string; schedule: Schedule; body?: string; channel?: Channel; action?: Action; created_by_agent_id?: string | null }, { client }) =>
            toToolResult(
                await client.setReminder({
                    label: a.label,
                    body: a.body ?? '',
                    schedule: a.schedule,
                    channel: a.channel ?? 'notification',
                    ...(a.action ? { action: a.action } : {}),
                    created_by_agent_id: a.created_by_agent_id ?? null,
                }),
            ),
    },
    {
        name: 'update_reminder',
        title: 'Edit a reminder',
        description: `Patch \`label\`, \`body\`, \`schedule\`, \`channel\` or \`action\` of an active or paused reminder; a new schedule recomputes \`next_fire_at\`. ${SCHEDULE_HELP}`,
        group_name: 'REMINDERS',
        sort_order: 61,
        audience: 'all',
        risk: 'write',
        inputSchema: {
            ...ID,
            label: z.string().min(1).max(200).optional(),
            body: z.string().optional(),
            schedule: ReminderScheduleSchema.optional(),
            channel: ReminderChannelSchema.optional(),
            action: ReminderActionSchema.optional(),
        },
        handler: async ({ id, ...patch }: { id: number; label?: string; body?: string; schedule?: Schedule; channel?: Channel; action?: Action }, { client }) =>
            toToolResult(await client.updateReminder(id, defined(patch))),
    },
    {
        name: 'pause_reminder',
        title: 'Pause a reminder',
        description: 'Stop a reminder firing without cancelling it.',
        group_name: 'REMINDERS',
        sort_order: 62,
        audience: 'all',
        risk: 'write',
        inputSchema: ID,
        handler: async ({ id }: { id: number }, { client }) => toToolResult(await client.updateReminder(id, { status: 'paused' })),
    },
    {
        name: 'resume_reminder',
        title: 'Resume a reminder',
        description: 'Start a paused reminder again; slots missed while paused are not replayed.',
        group_name: 'REMINDERS',
        sort_order: 63,
        audience: 'all',
        risk: 'write',
        inputSchema: ID,
        handler: async ({ id }: { id: number }, { client }) => toToolResult(await client.updateReminder(id, { status: 'active' })),
    },
    {
        name: 'snooze_reminder',
        title: 'Snooze a reminder',
        description: 'Fire again `minutes` from now (1–43200), then return to the schedule. Revives a completed one-shot; a cancelled one cannot be snoozed.',
        group_name: 'REMINDERS',
        sort_order: 64,
        audience: 'all',
        risk: 'write',
        inputSchema: { ...ID, minutes: SnoozeReminderSchema.shape.minutes },
        handler: async ({ id, minutes }: { id: number; minutes: number }, { client }) => toToolResult(await client.snoozeReminder(id, minutes)),
    },
    {
        name: 'cancel_reminder',
        title: 'Cancel a reminder',
        description: 'Stop a reminder for good; the row stays for audit.',
        group_name: 'REMINDERS',
        sort_order: 65,
        audience: 'all',
        risk: 'write',
        inputSchema: ID,
        handler: async ({ id }: { id: number }, { client }) => toToolResult(await client.cancelReminder(id)),
    },
    {
        name: 'search_reminders',
        title: 'List reminders',
        description: "Reminders by `next_fire_at`, including finished ones. Optional filters: `status` ('active' | 'paused' | 'cancelled' | 'completed'), `channel`, `since` (ISO).",
        group_name: 'REMINDERS',
        sort_order: 66,
        audience: 'all',
        risk: 'read',
        inputSchema: {
            status: z.enum(['active', 'paused', 'cancelled', 'completed']).optional(),
            channel: ReminderChannelSchema.optional(),
            since: z.string().datetime().optional(),
        },
        handler: async (filter: Parameters<IApiClient['listReminders']>[0] & Record<string, unknown>, { client }) =>
            toToolResult(await client.listReminders(defined(filter))),
    },
];
