// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import type { ReactNode } from 'react';
import { describe, expect, it } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { http, HttpResponse } from 'msw';
import type { IChatApproval, IChatConversationDetail, IChatMessage, SSEEvent } from '@atlas/shared';
import { server } from '../test-setup.js';
import { useConversation } from './useChat.js';

const BASE = 'http://localhost:3000/api';

function push(e: SSEEvent) {
    (window as Window & { __pushSse?: (e: object) => void }).__pushSse?.(e);
}

const msg = (over: Partial<IChatMessage>): IChatMessage => ({
    id: 1,
    conversation_id: 'c1',
    role: 'user',
    content: 'hi',
    tool_calls: null,
    tool_name: null,
    created_at: '2026-01-01T00:00:00.000Z',
    ...over,
});

const approval = (over: Partial<IChatApproval>): IChatApproval => ({
    id: 'a1',
    conversation_id: 'c1',
    tool_name: 'run_script',
    args: { command: 'ls' },
    status: 'pending',
    result: null,
    created_at: '2026-01-01T00:00:01.000Z',
    ...over,
});

const detail: IChatConversationDetail = {
    id: 'c1',
    title: 'Chat',
    source: 'web',
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
    messages: [msg({})],
    approvals: [],
};

function setup(id: string | null) {
    const qc = new QueryClient({
        defaultOptions: { queries: { retry: false, gcTime: Infinity } },
    });
    server.use(http.get(`${BASE}/chat/conversations/c1`, () => HttpResponse.json(detail)));
    qc.setQueryData(['chat', 'conversations'], []);
    const wrapper = ({ children }: { children: ReactNode }) => (
        <QueryClientProvider client={qc}>{children}</QueryClientProvider>
    );
    const hook = renderHook(({ cid }: { cid: string | null }) => useConversation(cid), {
        wrapper,
        initialProps: { cid: id },
    });
    return { qc, hook };
}

describe('useConversation', () => {
    it('does nothing without an id', () => {
        const { hook } = setup(null);
        act(() => push({ type: 'chat_delta', conversationId: '', chatDelta: 'x' }));
        expect(hook.result.current.streaming).toBe('');
        expect(hook.result.current.fetchStatus).toBe('idle');
    });

    it('streams deltas, ignores other conversations, and clears on an assistant message', async () => {
        const { hook } = setup('c1');
        await waitFor(() => expect(hook.result.current.data?.messages).toHaveLength(1));
        act(() => push({ type: 'chat_delta', conversationId: 'c2', chatDelta: 'nope' }));
        act(() => push({ type: 'chat_delta', conversationId: 'c1', chatDelta: 'Hel' }));
        act(() => push({ type: 'chat_delta', conversationId: 'c1', chatDelta: 'lo' }));
        act(() => push({ type: 'chat_delta', conversationId: 'c1' }));
        expect(hook.result.current.streaming).toBe('Hello');
        act(() =>
            push({
                type: 'chat_message',
                conversationId: 'c1',
                chatMessage: msg({ id: 2, role: 'assistant', content: 'Hello' }),
            })
        );
        expect(hook.result.current.streaming).toBe('');
        expect(hook.result.current.data?.messages.map((m) => m.id)).toEqual([1, 2]);
    });

    it('dedupes a message it already has and refreshes the list on a user message', async () => {
        const { hook, qc } = setup('c1');
        await waitFor(() => expect(hook.result.current.data?.messages).toHaveLength(1));
        act(() => push({ type: 'chat_message', conversationId: 'c1', chatMessage: msg({}) }));
        expect(hook.result.current.data?.messages).toHaveLength(1);
        expect(qc.getQueryState(['chat', 'conversations'])?.isInvalidated).toBe(true);
        // The list prefix also refetches the open thread; let that settle.
        await waitFor(() => expect(qc.isFetching()).toBe(0));
        // A tool message neither clears streaming nor refreshes the list.
        act(() => push({ type: 'chat_delta', conversationId: 'c1', chatDelta: 'typing' }));
        act(() =>
            push({
                type: 'chat_message',
                conversationId: 'c1',
                chatMessage: msg({ id: 3, role: 'tool', tool_name: 'x' }),
            })
        );
        expect(hook.result.current.streaming).toBe('typing');
        const cached = () =>
            qc.getQueryData<IChatConversationDetail>(['chat', 'conversations', 'c1']);
        expect(cached()?.messages).toHaveLength(2);
        // Event types without their payload are ignored.
        act(() => push({ type: 'chat_message', conversationId: 'c1' }));
        act(() => push({ type: 'chat_approval', conversationId: 'c1' }));
        expect(cached()?.messages).toHaveLength(2);
    });

    it('adds a new approval and replaces an existing one', async () => {
        const { hook, qc } = setup('c1');
        await waitFor(() => expect(hook.result.current.data).toBeDefined());
        act(() => push({ type: 'chat_approval', conversationId: 'c1', chatApproval: approval({}) }));
        act(() =>
            push({
                type: 'chat_approval',
                conversationId: 'c1',
                chatApproval: approval({ id: 'a2', tool_name: 'other' }),
            })
        );
        act(() =>
            push({
                type: 'chat_approval',
                conversationId: 'c1',
                chatApproval: approval({ status: 'done', result: 'ok' }),
            })
        );
        await waitFor(() =>
            expect(hook.result.current.data?.approvals.map((a) => [a.id, a.status])).toEqual([
                ['a1', 'done'],
                ['a2', 'pending'],
            ])
        );
        expect(qc.getQueryData(['chat', 'conversations', 'c1'])).toBe(hook.result.current.data);
    });

    it('leaves an uncached conversation alone', () => {
        server.use(
            http.get(`${BASE}/chat/conversations/c9`, () => new Promise<never>(() => undefined))
        );
        const { hook, qc } = setup('c9');
        act(() =>
            push({ type: 'chat_message', conversationId: 'c9', chatMessage: msg({ id: 5 }) })
        );
        act(() => push({ type: 'chat_approval', conversationId: 'c9', chatApproval: approval({}) }));
        expect(qc.getQueryData(['chat', 'conversations', 'c9'])).toBeUndefined();
        expect(hook.result.current.data).toBeUndefined();
    });

    it('resets streaming when the id changes', async () => {
        const { hook } = setup('c1');
        act(() => push({ type: 'chat_delta', conversationId: 'c1', chatDelta: 'abc' }));
        expect(hook.result.current.streaming).toBe('abc');
        hook.rerender({ cid: null });
        await waitFor(() => expect(hook.result.current.streaming).toBe(''));
    });
});
