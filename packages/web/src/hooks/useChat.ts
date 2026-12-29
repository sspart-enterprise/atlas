// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
    IAssistantDigest,
    IAssistantMemory,
    IAssistantSettings,
    IAssistantUsageRow,
    IChatAttachment,
    IChatApproval,
    IChatConversation,
    IChatConversationDetail,
    IChatMessage,
    ISlackAppSettings,
    ITeamsAppSettings,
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
    send: (id: string, content: string, attachmentIds?: string[]) =>
        send<{ ok: true }>('POST', `/chat/conversations/${id}/messages`, {
            content,
            ...(attachmentIds?.length ? { attachment_ids: attachmentIds } : {}),
        }),
    upload: (id: string, file: File) => {
        const fd = new FormData();
        fd.append('file', file);
        return request<IChatAttachment>(`/chat/conversations/${id}/attachments`, {
            method: 'POST',
            body: fd,
        });
    },
    decide: (id: string, decision: 'approve' | 'reject') =>
        send<IChatApproval>('POST', `/chat/approvals/${id}`, { decision }),
    settings: () => request<IAssistantSettings>('/admin/assistant'),
    saveSettings: (input: SetAssistantSettingsInput) =>
        send<IAssistantSettings>('PUT', '/admin/assistant', input),
    clearKey: () => send<void>('DELETE', '/admin/assistant'),
    test: () => send<{ ok: boolean; message: string }>('POST', '/admin/assistant/test', {}),
    usage: (days: number) => request<IAssistantUsageRow[]>(`/admin/assistant/usage?days=${days}`),
    slack: () => request<ISlackAppSettings>('/admin/assistant/slack'),
    saveSlack: (input: { bot_token: string; app_token: string }) =>
        send<ISlackAppSettings>('PUT', '/admin/assistant/slack', input),
    clearSlack: () => send<void>('DELETE', '/admin/assistant/slack'),
    teams: () => request<ITeamsAppSettings>('/admin/assistant/teams'),
    saveTeams: (input: { app_id: string; app_password: string; tenant_id: string }) =>
        send<ITeamsAppSettings>('PUT', '/admin/assistant/teams', input),
    clearTeams: () => send<void>('DELETE', '/admin/assistant/teams'),
    memory: () => request<IAssistantMemory>('/me/assistant-memory'),
    saveMemory: (body_md: string) => send<IAssistantMemory>('PUT', '/me/assistant-memory', { body_md }),
    digest: () => request<IAssistantDigest>('/me/assistant-digest'),
    saveDigest: (input: IAssistantDigest) => send<IAssistantDigest>('PUT', '/me/assistant-digest', input),
};

/** Where a chat file opens (images inline, others download). */
export const attachmentUrl = (id: string) => `/api/chat/attachments/${id}`;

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
        // exact: the deleted chat's detail sits under LIST and would refetch into a 404.
        onSuccess: () => qc.invalidateQueries({ queryKey: LIST, exact: true }),
    });
}

export function useSendChatMessage() {
    return useMutation({
        mutationFn: ({
            id,
            content,
            attachmentIds,
        }: {
            id: string;
            content: string;
            attachmentIds?: string[];
        }) => chatApi.send(id, content, attachmentIds),
    });
}

export function useUploadChatFile() {
    return useMutation({
        mutationFn: ({ id, file }: { id: string; file: File }) => chatApi.upload(id, file),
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

// ADR 0052 — usage, the Slack app, and a person's memory and digest.
const SLACK = ['admin', 'assistant', 'slack'] as const;
const MEMORY = ['me', 'assistant-memory'] as const;
const DIGEST = ['me', 'assistant-digest'] as const;

export function useAssistantUsage(days: number) {
    return useQuery({ queryKey: ['admin', 'assistant', 'usage', days], queryFn: () => chatApi.usage(days) });
}

export function useSlackApp() {
    return useQuery({ queryKey: SLACK, queryFn: chatApi.slack });
}

export function useSaveSlackApp() {
    const qc = useQueryClient();
    return useMutation({ mutationFn: chatApi.saveSlack, onSuccess: (s) => qc.setQueryData(SLACK, s) });
}

export function useClearSlackApp() {
    const qc = useQueryClient();
    return useMutation({
        mutationFn: chatApi.clearSlack,
        onSuccess: () => qc.invalidateQueries({ queryKey: SLACK }),
    });
}

export function useAssistantMemory() {
    return useQuery({ queryKey: MEMORY, queryFn: chatApi.memory });
}

export function useSaveAssistantMemory() {
    const qc = useQueryClient();
    return useMutation({ mutationFn: chatApi.saveMemory, onSuccess: (m) => qc.setQueryData(MEMORY, m) });
}

export function useAssistantDigest() {
    return useQuery({ queryKey: DIGEST, queryFn: chatApi.digest });
}

export function useSaveAssistantDigest() {
    const qc = useQueryClient();
    return useMutation({ mutationFn: chatApi.saveDigest, onSuccess: (d) => qc.setQueryData(DIGEST, d) });
}

// ADR 0055 — the org's Azure Bot for Teams chat.
const TEAMS = ['admin', 'assistant', 'teams'] as const;

export function useTeamsApp() {
    return useQuery({ queryKey: TEAMS, queryFn: chatApi.teams });
}

export function useSaveTeamsApp() {
    const qc = useQueryClient();
    return useMutation({ mutationFn: chatApi.saveTeams, onSuccess: (s) => qc.setQueryData(TEAMS, s) });
}

export function useClearTeamsApp() {
    const qc = useQueryClient();
    return useMutation({
        mutationFn: chatApi.clearTeams,
        onSuccess: () => qc.invalidateQueries({ queryKey: TEAMS }),
    });
}
