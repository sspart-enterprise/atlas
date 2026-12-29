// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import type { IAssistantMemory } from '@atlas/shared';
import { sql } from 'kysely';
import { db } from '../../db/kysely-client.js';
import { ApiError } from '../../utils/errors.js';

// ADR 0052 — what the assistant remembers about a person across chats: their
// own notes, a short markdown list they can read and edit in Settings. The
// prompt presents it as notes, never as instructions.

const MEMORY_MAX_CHARS = 4000;

export async function getMemory(userId: string): Promise<IAssistantMemory> {
    const r = await db.selectFrom('user_memory').select(['body_md', 'updated_at']).where('user_id', '=', userId).executeTakeFirst();
    return { body_md: r?.body_md ?? '', updated_at: r ? new Date(r.updated_at).toISOString() : null };
}

export async function setMemory(userId: string, body: string): Promise<IAssistantMemory> {
    if (body.length > MEMORY_MAX_CHARS) throw new ApiError('validation_error', `Memory is full (${MEMORY_MAX_CHARS} characters); forget something first`, 400);
    await db
        .insertInto('user_memory')
        .values({ user_id: userId, body_md: body })
        .onConflict((oc) => oc.column('user_id').doUpdateSet({ body_md: body, updated_at: sql<string>`now()` }))
        .execute();
    return getMemory(userId);
}

/** Adds one `- fact` line. */
export async function remember(userId: string, fact: string): Promise<string> {
    const line = `- ${fact.replace(/\s+/g, ' ').trim()}`;
    const { body_md } = await getMemory(userId);
    await setMemory(userId, body_md ? `${body_md}\n${line}` : line);
    return `Remembered: ${line.slice(2)}`;
}

/** Drops every line that contains `text` (case-insensitive). */
export async function forget(userId: string, text: string): Promise<string> {
    const { body_md } = await getMemory(userId);
    const needle = text.toLowerCase();
    const lines = body_md.split('\n');
    const kept = lines.filter((l) => !l.toLowerCase().includes(needle));
    if (kept.length === lines.length) return `Nothing in memory mentions "${text}".`;
    await setMemory(userId, kept.join('\n'));
    return `Forgot ${lines.length - kept.length} note(s).`;
}
