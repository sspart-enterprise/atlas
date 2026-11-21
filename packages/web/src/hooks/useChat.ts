import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
    IAssistantSettings,
    IChatApproval,
    IChatConversation,
    IChatConversationDetail,
    IChatMessage,
    SetAssistantSettingsInput,
} from '@atlas/shared';
import { request } from '../api/api.js';
import { subscribeToEvents } from './sse-hub.js';

// Atlas Assistant (ADR 0050). The calls live here, in the Chat and Admin
// pages' lazy chunks, not in api.ts's shared one (bundle budget), as Linear's do.
const send = <T>(method: string, path: string, body?: unknown) =>
    request<T>(path, body === undefined ? { method } : { method, body: JSON.stringify(body) });
const chatApi = {
    list: () => request<IChatConversation[]>('/chat/conversations'),
    get: (id: string) => request<IChatConversationDetail>(`/chat/conversations/${id}`),
    create: () => send<IChatConversation>('POST', '/chat/conversations', {}),
    remove: (id: string) => send<void>('DELETE', `/chat/conversations/${id}`),
    send: (id: string, content: string) =>
        send<{ ok: true }>('POST', `/chat/conversations/${id}/messages`, { content }),
    decide: (id: string, decision: 'approve' | 'reject') =>
        send<IChatApproval>('POST', `/chat/approvals/${id}`, { decision }),
    settings: () => request<IAssistantSettings>('/admin/assistant'),
    saveSettings: (input: SetAssistantSettingsInput) =>
        send<IAssistantSettings>('PUT', '/admin/assistant', input),
    clearKey: () => send<void>('DELETE', '/admin/assistant'),
    test: () => send<{ ok: boolean; message: string }>('POST', '/admin/assistant/test', {}),
};

const LIST = ['chat', 'conversations'] as const;
const detailKey = (id: string) => ['chat', 'conversations', id] as const;
const SETTINGS = ['admin', 'assistant'] as const;
const WAITING_POLL_MS = 3000;

export function useConversations() {
    return useQuery({ queryKey: LIST, queryFn: chatApi.list });
}

/**
 * One conversation, kept live from SSE: stored messages and approvals are
 * merged into the cache, and the reply being typed is returned as `streaming`.
 * While `waiting` for a reply it also refetches every few seconds: an event
 * sent before the tab's stream (re)connected is otherwise never seen.
 */
export function useConversation(id: string | null, waiting = false) {
    const qc = useQueryClient();
    const query = useQuery({
        queryKey: detailKey(id ?? ''),
        queryFn: () => chatApi.get(id ?? ''),
        enabled: !!id,
        refetchInterval: waiting ? WAITING_POLL_MS : false,
    });
    const [streaming, setStreaming] = useState('');

    useEffect(() => {
        setStreaming('');
        if (!id) return;
        return subscribeToEvents((e) => {
            if (e.conversationId !== id) return;
            if (e.type === 'chat_delta' && e.chatDelta) setStreaming((s) => s + e.chatDelta);
            if (e.type === 'chat_message' && e.chatMessage) {
                const m: IChatMessage = e.chatMessage;
                if (m.role === 'assistant') setStreaming('');
                qc.setQueryData<IChatConversationDetail>(detailKey(id), (d) =>
                    d && !d.messages.some((x) => x.id === m.id)
                        ? { ...d, messages: [...d.messages, m] }
                        : d
                );
                // `exact`: the list only, not this open thread (a prefix match would refetch it too).
                if (m.role === 'user') void qc.invalidateQueries({ queryKey: LIST, exact: true });
            }
            if (e.type === 'chat_approval' && e.chatApproval) {
                const a = e.chatApproval;
                qc.setQueryData<IChatConversationDetail>(detailKey(id), (d) =>
                    d
                        ? {
                              ...d,
                              approvals: d.approvals.some((x) => x.id === a.id)
                                  ? d.approvals.map((x) => (x.id === a.id ? a : x))
                                  : [...d.approvals, a],
                          }
                        : d
                );
            }
        });
    }, [id, qc]);

    return { ...query, streaming };
}

export function useCreateConversation() {
    const qc = useQueryClient();
    return useMutation({
        mutationFn: chatApi.create,
        onSuccess: () => qc.invalidateQueries({ queryKey: LIST }),
    });
}

export function useDeleteConversation() {
    const qc = useQueryClient();
    return useMutation({
        mutationFn: chatApi.remove,
        onSuccess: () => qc.invalidateQueries({ queryKey: LIST }),
    });
}

export function useSendChatMessage() {
    return useMutation({
        mutationFn: ({ id, content }: { id: string; content: string }) => chatApi.send(id, content),
    });
}

export function useDecideApproval() {
    return useMutation({
        mutationFn: ({ id, decision }: { id: string; decision: 'approve' | 'reject' }) =>
            chatApi.decide(id, decision),
    });
}

export function useAssistantSettings(enabled = true) {
    return useQuery({ queryKey: SETTINGS, queryFn: chatApi.settings, enabled });
}

export function useSaveAssistantSettings() {
    const qc = useQueryClient();
    return useMutation({
        mutationFn: chatApi.saveSettings,
        onSuccess: (s) => qc.setQueryData(SETTINGS, s),
    });
}

export function useClearAssistantKey() {
    const qc = useQueryClient();
    return useMutation({
        mutationFn: chatApi.clearKey,
        onSuccess: () => qc.invalidateQueries({ queryKey: SETTINGS }),
    });
}

export function useTestAssistant() {
    return useMutation({ mutationFn: chatApi.test });
}
