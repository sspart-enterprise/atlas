// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import type { IAssistantUsageRow } from '@atlas/shared';
import { sql } from 'kysely';
import { db } from '../../db/kysely-client.js';
import { lookupClaudePrices } from '../claude-model-pricing.js';

// ADR 0052 — tokens (and, for Claude models, dollars) per person per day, from
// the usage each reply recorded. A day is the person's own (their timezone).

export async function assistantUsage(days: number): Promise<IAssistantUsageRow[]> {
    const rows = await db
        .selectFrom('chat_messages as m')
        .innerJoin('chat_conversations as c', 'c.id', 'm.conversation_id')
        .innerJoin('users as u', 'u.id', 'c.user_id')
        .select([
            'u.id as user_id',
            'u.display_name as name',
            'm.model',
            sql<string>`to_char(m.created_at AT TIME ZONE coalesce(u.timezone, 'UTC'), 'YYYY-MM-DD')`.as('day'),
            sql<string>`sum(coalesce(m.input_tokens, 0))`.as('input_tokens'),
            sql<string>`sum(coalesce(m.output_tokens, 0))`.as('output_tokens'),
        ])
        .where('m.output_tokens', 'is not', null)
        .where('m.created_at', '>', sql<string>`now() - make_interval(days => ${days})`)
        .groupBy(['u.id', 'u.display_name', 'm.model', 'day'])
        .execute();
    // Rows per model fold into one per person and day; an unpriced model leaves the day's cost unknown.
    const byDay = new Map<string, IAssistantUsageRow>();
    for (const r of rows) {
        const input = Number(r.input_tokens);
        const output = Number(r.output_tokens);
        const price = r.model ? lookupClaudePrices(r.model) : null;
        const cost = price ? (input * price.input + output * price.output) / 1_000_000 : null;
        const key = `${r.user_id}|${r.day}`;
        const row = byDay.get(key);
        if (!row) {
            byDay.set(key, { user_id: r.user_id, name: r.name, day: r.day, input_tokens: input, output_tokens: output, cost_usd: cost });
        } else {
            row.input_tokens += input;
            row.output_tokens += output;
            row.cost_usd = row.cost_usd === null || cost === null ? null : row.cost_usd + cost;
        }
    }
    return [...byDay.values()].sort((a, b) => (a.day === b.day ? a.name.localeCompare(b.name) : a.day < b.day ? -1 : 1));
}
