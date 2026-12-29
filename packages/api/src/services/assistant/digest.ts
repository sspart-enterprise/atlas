// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import type { IAssistantDigest } from '@atlas/shared';
import { db } from '../../db/kysely-client.js';
import { remindersService } from '../reminders.js';

// ADR 0052 — the morning digest is a daily reminder that asks the assistant
// (`system_kind = 'digest'`), so it fires, pauses and runs in the person's
// timezone like any other reminder.

const LABEL = 'Morning digest';
const DIGEST_PROMPT =
    'Give me my morning digest. Use get_dashboard, then list_agent_runs for runs that failed since yesterday and search_reminders for what is due today. ' +
    'Say in a few short lines: what needs me, what failed, approvals or reviews waiting on me, and reminders today. If nothing needs me, say so in one line.';
const DEFAULT_TIME = '08:00';

async function current(userId: string) {
    return db
        .selectFrom('reminders')
        .select(['id', 'status', 'schedule_value'])
        .where('user_id', '=', userId)
        .where('system_kind', '=', 'digest')
        .where('status', 'in', ['active', 'paused'])
        .executeTakeFirst();
}

export async function getDigest(userId: string): Promise<IAssistantDigest> {
    const r = await current(userId);
    return { enabled: r?.status === 'active', time_of_day: r?.schedule_value ?? DEFAULT_TIME };
}

export async function setDigest(userId: string, input: IAssistantDigest): Promise<IAssistantDigest> {
    const r = await current(userId);
    if (!input.enabled) {
        if (r) await remindersService.cancel(r.id);
    } else if (r) {
        await remindersService.update(r.id, { schedule: { kind: 'daily', time_of_day: input.time_of_day }, status: 'active' });
    } else {
        await remindersService.create({
            user_id: userId,
            label: LABEL,
            body: DIGEST_PROMPT,
            schedule: { kind: 'daily', time_of_day: input.time_of_day },
            action: 'assistant',
            system_kind: 'digest',
        });
    }
    return getDigest(userId);
}
