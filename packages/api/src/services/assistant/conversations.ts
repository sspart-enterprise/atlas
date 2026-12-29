// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import type { IChatApproval, IChatConversation, IChatConversationDetail } from '@atlas/shared';
import { db } from '../../db/kysely-client.js';
import { broadcastSSE } from '../../routes/events.js';
import { ApiError } from '../../utils/errors.js';
import { setTimeout as sleep } from 'node:timers/promises';
import { runTurn, startTurn, toChatMessage, type ITurnInput } from './agent.js';
import { attachmentsByMessage, removeConversationFiles } from './attachments.js';
import { executeApproved, iso } from './tools.js';

// ADR 0050 — a person's conversations and the approvals waiting in them.

const CONVERSATION_COLS = ['id', 'title', 'source', 'created_at', 'updated_at'] as const;
const APPROVAL_COLS = ['id', 'conversation_id', 'tool_name', 'args', 'status', 'result', 'created_at'] as const;

const toApproval = (r: Omit<IChatApproval, 'created_at'> & { created_at: unknown }): IChatApproval => ({ ...r, created_at: iso(r.created_at) });
const toConversation = (r: Omit<IChatConversation, 'created_at' | 'updated_at'> & { created_at: unknown; updated_at: unknown }): IChatConversation => ({
    ...r,
    created_at: iso(r.created_at),
    updated_at: iso(r.updated_at),
});

async function list(userId: string): Promise<IChatConversation[]> {
    const rows = await db.selectFrom('chat_conversations').select(CONVERSATION_COLS).where('user_id', '=', userId).orderBy('updated_at', 'desc').execute();
    return rows.map(toConversation);
}

async function create(userId: string): Promise<IChatConversation> {
    return toConversation(await db.insertInto('chat_conversations').values({ user_id: userId }).returning(CONVERSATION_COLS).executeTakeFirstOrThrow());
}

/** The person's one Telegram, Slack or Teams thread, made on their first message. */
const THREAD_TITLE = { telegram: 'Telegram', slack: 'Slack', teams: 'Teams' } as const;

async function threadConversation(userId: string, source: keyof typeof THREAD_TITLE): Promise<string> {
    await db
        .insertInto('chat_conversations')
        .values({ user_id: userId, source, title: THREAD_TITLE[source] })
        .onConflict((oc) => oc.column('user_id').where('source', '=', source).doNothing())
        .execute();
    const row = await db.selectFrom('chat_conversations').select('id').where('user_id', '=', userId).where('source', '=', source).executeTakeFirstOrThrow();
    return row.id;
}
const telegramConversation = (userId: string) => threadConversation(userId, 'telegram');
const slackConversation = (userId: string) => threadConversation(userId, 'slack');
const teamsConversation = (userId: string) => threadConversation(userId, 'teams');

async function isOwnedBy(id: string, userId: string): Promise<boolean> {
    return !!(await db.selectFrom('chat_conversations').select('id').where('id', '=', id).where('user_id', '=', userId).executeTakeFirst());
}

async function get(id: string): Promise<IChatConversationDetail | null> {
    const conv = await db.selectFrom('chat_conversations').select(CONVERSATION_COLS).where('id', '=', id).executeTakeFirst();
    if (!conv) return null;
    const [messages, approvals] = await Promise.all([
        db.selectFrom('chat_messages').selectAll().where('conversation_id', '=', id).orderBy('id', 'asc').execute(),
        db.selectFrom('chat_approvals').select(APPROVAL_COLS).where('conversation_id', '=', id).orderBy('created_at', 'asc').execute(),
    ]);
    const files = await attachmentsByMessage(messages.filter((m) => m.role === 'user').map((m) => m.id));
    return { ...toConversation(conv), messages: messages.map((m) => toChatMessage(m, files)), approvals: approvals.map(toApproval) };
}

async function remove(id: string): Promise<void> {
    await db.deleteFrom('chat_conversations').where('id', '=', id).execute();
    removeConversationFiles(id);
}

/** Starts the turn and returns once it is claimed; the reply streams over SSE (and to Telegram for that thread). */
async function send(id: string, userId: string, text: string, onError: (err: unknown) => void, attachmentIds?: string[]): Promise<void> {
    const { reply } = await startTurn(id, userId, { kind: 'user', text, attachmentIds });
    reply.catch(onError);
}

/** An approval decided while the asking turn is still finishing waits for it. */
async function runTurnWhenFree(id: string, userId: string, input: ITurnInput): Promise<void> {
    // ponytail: polls every 2s for up to a minute; a queue per conversation if notes ever pile up.
    for (let i = 0; i < 30; i++) {
        try {
            await runTurn(id, userId, input);
            return;
        } catch (err) {
            if (!(err instanceof ApiError && err.status === 409)) throw err;
            await sleep(2000);
        }
    }
}

async function approvalOwner(approvalId: string): Promise<{ user_id: string; conversation_id: string } | undefined> {
    return db
        .selectFrom('chat_approvals as a')
        .innerJoin('chat_conversations as c', 'c.id', 'a.conversation_id')
        .select(['c.user_id', 'a.conversation_id'])
        .where('a.id', '=', approvalId)
        .executeTakeFirst();
}

/**
 * Approve runs the held call; either way the model is told, in a new turn, so
 * it reports back in the conversation's own channel. Only a pending approval
 * can be decided: the claim is one UPDATE, so a double click (or the web and
 * Telegram both) runs it once.
 */
async function decide(approvalId: string, userId: string, decision: 'approve' | 'reject'): Promise<IChatApproval> {
    const owner = await approvalOwner(approvalId);
    if (owner?.user_id !== userId) throw new ApiError('not_found', 'Approval not found', 404);
    const claimed = await db
        .updateTable('chat_approvals')
        .set({ status: decision === 'approve' ? 'approved' : 'rejected', decided_at: new Date().toISOString() })
        .where('id', '=', approvalId)
        .where('status', '=', 'pending')
        .returning(APPROVAL_COLS)
        .executeTakeFirst();
    if (!claimed) throw new ApiError('conflict', 'This approval was already decided', 409);
    const scope = { userId };
    const emit = (a: IChatApproval) => broadcastSSE({ type: 'chat_approval', conversationId: a.conversation_id, chatApproval: a }, scope);
    const approval = toApproval(claimed);
    emit(approval);
    void (async () => {
        let note: string;
        if (decision === 'approve') {
            const result = await executeApproved(approval, userId).catch((err: unknown) => `Error: ${(err as Error).message}`);
            const failed = result.startsWith('Error');
            const done = await db
                .updateTable('chat_approvals')
                .set({ status: failed ? 'failed' : 'done', result })
                .where('id', '=', approvalId)
                .returning(APPROVAL_COLS)
                .executeTakeFirstOrThrow();
            emit(toApproval(done));
            note = `The user approved ${approval.tool_name} (approval ${approval.id}). Result:\n${result}`;
        } else {
            note = `The user rejected ${approval.tool_name} (approval ${approval.id}); it did not run.`;
        }
        await runTurnWhenFree(approval.conversation_id, userId, { kind: 'note', text: note, toolName: approval.tool_name });
    })().catch(() => undefined);
    return approval;
}

export const conversationsService = { list, create, get, remove, isOwnedBy, send, decide, runTurnWhenFree, telegramConversation, slackConversation, teamsConversation };
