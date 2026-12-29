// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, type JiraConfigUpdate, type JiraSourceInput } from '../api/api.js';

const KEY = ['me', 'jira'] as const;

export function useJiraConfig() {
    return useQuery({ queryKey: KEY, queryFn: () => api.jira.get() });
}

export function useUpdateJiraConfig() {
    const qc = useQueryClient();
    return useMutation({
        mutationFn: (data: JiraConfigUpdate) => api.jira.update(data),
        onSuccess: (cfg) => qc.setQueryData(KEY, cfg),
    });
}

export function useDisconnectJira() {
    const qc = useQueryClient();
    return useMutation({
        mutationFn: () => api.jira.disconnect(),
        onSuccess: (cfg) => qc.setQueryData(KEY, cfg),
    });
}

export function useRevealJiraToken() {
    return useMutation({ mutationFn: () => api.jira.revealToken() });
}

export function useTestJira() {
    return useMutation({ mutationFn: () => api.jira.test() });
}

/** With a `projectId`, syncs only that project's sources and Tasks. */
export function useSyncJira(projectId?: string) {
    const qc = useQueryClient();
    return useMutation({
        mutationFn: () => (projectId ? api.jira.syncProject(projectId) : api.jira.sync()),
        // A sync creates Tasks and notifications and stamps last_sync_*.
        onSettled: () => qc.invalidateQueries(),
    });
}

// ── Per-project sources (migration 010) ─────────────────────────────────────
// Keyed like useProjectRepos so a project's tab refetches on its own.
const sourcesKey = (projectId: string) => ['projects', projectId, 'jira-sources'] as const;

export function useProjectJiraSources(projectId: string) {
    return useQuery({
        queryKey: sourcesKey(projectId),
        queryFn: () => api.jiraSources.list(projectId),
    });
}

export function useCreateJiraSource(projectId: string) {
    const qc = useQueryClient();
    return useMutation({
        mutationFn: (data: JiraSourceInput) => api.jiraSources.create(projectId, data),
        onSuccess: () => qc.invalidateQueries({ queryKey: sourcesKey(projectId) }),
    });
}

export function useUpdateJiraSource(projectId: string) {
    const qc = useQueryClient();
    return useMutation({
        mutationFn: ({ id, data }: { id: number; data: Partial<JiraSourceInput> }) =>
            api.jiraSources.update(projectId, id, data),
        onSuccess: () => qc.invalidateQueries({ queryKey: sourcesKey(projectId) }),
    });
}

export function useDeleteJiraSource(projectId: string) {
    const qc = useQueryClient();
    return useMutation({
        mutationFn: (id: number) => api.jiraSources.remove(projectId, id),
        onSuccess: () => qc.invalidateQueries({ queryKey: sourcesKey(projectId) }),
    });
}

// ── A member's own query on a personal source (migration 044) ──────────────
const myQueryKey = (sourceId: number) => ['jira-sources', sourceId, 'my-query'] as const;

export function useMyJiraQuery(sourceId: number) {
    return useQuery({ queryKey: myQueryKey(sourceId), queryFn: () => api.jiraSources.myQuery(sourceId) });
}

export function useSetMyJiraQuery(sourceId: number) {
    const qc = useQueryClient();
    return useMutation({
        mutationFn: (q: { jql: string; workflow_id: string | null }) => api.jiraSources.setMyQuery(sourceId, q),
        onSuccess: (q) => qc.setQueryData(myQueryKey(sourceId), q),
    });
}

export function useDeleteMyJiraQuery(sourceId: number) {
    const qc = useQueryClient();
    return useMutation({
        mutationFn: () => api.jiraSources.deleteMyQuery(sourceId),
        onSuccess: () => qc.setQueryData(myQueryKey(sourceId), null),
    });
}

export function useTestMyJiraQuery(sourceId: number) {
    return useMutation({ mutationFn: (jql?: string) => api.jiraSources.testMyQuery(sourceId, jql) });
}
