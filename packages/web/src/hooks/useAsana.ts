// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { IAsanaConnection, IAsanaProject, IAsanaQueryTestResult, IAsanaSource, IAsanaSyncResult, IAsanaUserQuery } from '@atlas/shared';
import { AtlasApiError, request, type AsanaSourceInput } from '../api/api.js';

// The Asana calls live here, in the Trackers card's lazy chunk, as Linear's do (bundle budget).
const send = <T>(method: string, path: string, body?: unknown) =>
    request<T>(path, body === undefined ? { method } : { method, body: JSON.stringify(body) });
const get = <T>(path: string) => request<T>(path);
type AsanaSourcePatch = Partial<Pick<AsanaSourceInput, 'tags' | 'workflow_id' | 'repo_ids' | 'personal'>>;
const asanaApi = {
    connection: () => get<IAsanaConnection>('/asana/connection'),
    setToken: (body: { token: string; workspace_gid?: string }) => send<IAsanaConnection>('PUT', '/asana/connection', body),
    clearToken: () => send<void>('DELETE', '/asana/connection'),
    projects: (projectId: string) => get<IAsanaProject[]>(`/projects/${projectId}/asana-projects`),
    sections: (projectId: string, gid: string) => get<IAsanaProject[]>(`/projects/${projectId}/asana-projects/${encodeURIComponent(gid)}/sections`),
    list: (projectId: string) => get<IAsanaSource[]>(`/projects/${projectId}/asana-sources`),
    create: (projectId: string, data: AsanaSourceInput) => send<IAsanaSource>('POST', `/projects/${projectId}/asana-sources`, data),
    update: (projectId: string, id: number, data: AsanaSourcePatch) => send<IAsanaSource>('PATCH', `/projects/${projectId}/asana-sources/${id}`, data),
    remove: (projectId: string, id: number) => send<void>('DELETE', `/projects/${projectId}/asana-sources/${id}`),
    sync: (projectId: string) => send<IAsanaSyncResult>('POST', `/projects/${projectId}/asana-sync`, {}),
    sourceSections: (id: number) => get<IAsanaProject[]>(`/asana/sources/${id}/sections`),
    // A 404 is "no query yet".
    myQuery: (id: number) =>
        get<IAsanaUserQuery>(`/asana/sources/${id}/my-query`).catch((e: unknown) => (e instanceof AtlasApiError && e.status === 404 ? null : Promise.reject(e))),
    setMyQuery: (id: number, data: { filter: string; workflow_id: string | null }) => send<IAsanaUserQuery>('PUT', `/asana/sources/${id}/my-query`, data),
    deleteMyQuery: (id: number) => send<void>('DELETE', `/asana/sources/${id}/my-query`),
    testMyQuery: (id: number, filter: string) => send<IAsanaQueryTestResult>('POST', `/asana/sources/${id}/my-query/test`, { filter }),
};

// Asana (ADR 0053): the org's one connection, and a project's Asana-project sources.
const CONNECTION = ['asana', 'connection'] as const;
const sourcesKey = (projectId: string) => ['projects', projectId, 'asana-sources'] as const;

export function useAsanaConnection() {
    return useQuery({ queryKey: CONNECTION, queryFn: asanaApi.connection });
}

export function useSetAsanaToken() {
    const qc = useQueryClient();
    return useMutation({
        mutationFn: (body: { token: string; workspace_gid?: string }) => asanaApi.setToken(body),
        onSuccess: (c) => qc.setQueryData(CONNECTION, c),
    });
}

export function useClearAsanaToken() {
    const qc = useQueryClient();
    return useMutation({
        mutationFn: asanaApi.clearToken,
        onSuccess: () => qc.invalidateQueries({ queryKey: CONNECTION }),
    });
}

export function useAsanaProjects(projectId: string, enabled: boolean) {
    return useQuery({ queryKey: ['projects', projectId, 'asana-projects'], queryFn: () => asanaApi.projects(projectId), enabled });
}

export function useAsanaSections(projectId: string, gid: string) {
    return useQuery({
        queryKey: ['projects', projectId, 'asana-projects', gid, 'sections'],
        queryFn: () => asanaApi.sections(projectId, gid),
        enabled: gid !== '',
    });
}

export function useAsanaSources(projectId: string) {
    return useQuery({ queryKey: sourcesKey(projectId), queryFn: () => asanaApi.list(projectId) });
}

export function useCreateAsanaSource(projectId: string) {
    const qc = useQueryClient();
    return useMutation({
        mutationFn: (data: AsanaSourceInput) => asanaApi.create(projectId, data),
        onSuccess: () => qc.invalidateQueries({ queryKey: sourcesKey(projectId) }),
    });
}

export function useUpdateAsanaSource(projectId: string) {
    const qc = useQueryClient();
    return useMutation({
        mutationFn: ({ id, data }: { id: number; data: AsanaSourcePatch }) => asanaApi.update(projectId, id, data),
        onSuccess: () => qc.invalidateQueries({ queryKey: sourcesKey(projectId) }),
    });
}

export function useDeleteAsanaSource(projectId: string) {
    const qc = useQueryClient();
    return useMutation({
        mutationFn: (id: number) => asanaApi.remove(projectId, id),
        onSuccess: () => qc.invalidateQueries({ queryKey: sourcesKey(projectId) }),
    });
}

export function useSyncAsana(projectId: string) {
    const qc = useQueryClient();
    return useMutation({
        mutationFn: () => asanaApi.sync(projectId),
        // A sync creates Tasks and notifications and stamps last_sync_*.
        onSettled: () => qc.invalidateQueries(),
    });
}

// A member's own filter on a personal source.
const myQueryKey = (sourceId: number) => ['asana-sources', sourceId, 'my-query'] as const;

/** The personal source's sections, for the My query section picker. */
export function useAsanaSourceSections(sourceId: number) {
    return useQuery({ queryKey: ['asana-sources', sourceId, 'sections'], queryFn: () => asanaApi.sourceSections(sourceId) });
}

export function useMyAsanaQuery(sourceId: number) {
    return useQuery({ queryKey: myQueryKey(sourceId), queryFn: () => asanaApi.myQuery(sourceId) });
}

export function useSetMyAsanaQuery(sourceId: number) {
    const qc = useQueryClient();
    return useMutation({
        mutationFn: (data: { filter: string; workflow_id: string | null }) => asanaApi.setMyQuery(sourceId, data),
        onSuccess: (q) => qc.setQueryData(myQueryKey(sourceId), q),
    });
}

export function useDeleteMyAsanaQuery(sourceId: number) {
    const qc = useQueryClient();
    return useMutation({
        mutationFn: () => asanaApi.deleteMyQuery(sourceId),
        onSuccess: () => qc.setQueryData(myQueryKey(sourceId), null),
    });
}

export function useTestMyAsanaQuery(sourceId: number) {
    return useMutation({ mutationFn: (filter: string) => asanaApi.testMyQuery(sourceId, filter) });
}
