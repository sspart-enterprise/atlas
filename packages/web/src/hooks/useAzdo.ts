// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { IAzdoConnection, IAzdoProject, IAzdoQueryTestResult, IAzdoSource, IAzdoSyncResult, IAzdoUserQuery } from '@atlas/shared';
import { AtlasApiError, request, type AzdoSourceInput } from '../api/api.js';

// The Azure DevOps calls live here, in the Trackers card's lazy chunk (as useLinear.ts), not in api.ts's shared chunk.
const send = <T>(method: string, path: string, body?: unknown) =>
    request<T>(path, body === undefined ? { method } : { method, body: JSON.stringify(body) });
const get = <T>(path: string) => request<T>(path);
const q = encodeURIComponent;
const azdoApi = {
    connection: () => get<IAzdoConnection>('/azdo/connection'),
    setKey: (org_url: string, token: string) => send<IAzdoConnection>('PUT', '/azdo/connection', { org_url, token }),
    clearKey: () => send<void>('DELETE', '/azdo/connection'),
    projects: (projectId: string) => get<IAzdoProject[]>(`/projects/${projectId}/azdo-projects`),
    areas: (projectId: string, azdoProject: string) => get<string[]>(`/projects/${projectId}/azdo-areas?azdo_project=${q(azdoProject)}`),
    states: (projectId: string, azdoProject: string, types: string[]) =>
        get<string[]>(`/projects/${projectId}/azdo-states?azdo_project=${q(azdoProject)}&types=${q(types.join(','))}`),
    list: (projectId: string) => get<IAzdoSource[]>(`/projects/${projectId}/azdo-sources`),
    create: (projectId: string, data: AzdoSourceInput) => send<IAzdoSource>('POST', `/projects/${projectId}/azdo-sources`, data),
    update: (projectId: string, id: number, data: Partial<Omit<AzdoSourceInput, 'azdo_project_id'>>) =>
        send<IAzdoSource>('PATCH', `/projects/${projectId}/azdo-sources/${id}`, data),
    remove: (projectId: string, id: number) => send<void>('DELETE', `/projects/${projectId}/azdo-sources/${id}`),
    sync: (projectId: string) => send<IAzdoSyncResult>('POST', `/projects/${projectId}/azdo-sync`, {}),
    // A 404 is "no query yet".
    myQuery: (id: number) => get<IAzdoUserQuery>(`/azdo/sources/${id}/my-query`).catch((e: unknown) => (e instanceof AtlasApiError && e.status === 404 ? null : Promise.reject(e))),
    setMyQuery: (id: number, data: { wiql: string; workflow_id: string | null }) => send<IAzdoUserQuery>('PUT', `/azdo/sources/${id}/my-query`, data),
    deleteMyQuery: (id: number) => send<void>('DELETE', `/azdo/sources/${id}/my-query`),
    testMyQuery: (id: number, wiql: string) => send<IAzdoQueryTestResult>('POST', `/azdo/sources/${id}/my-query/test`, { wiql }),
};

// Azure DevOps Boards (ADR 0054): the org's one connection, and a project's area sources.
const CONNECTION = ['azdo', 'connection'] as const;
const sourcesKey = (projectId: string) => ['projects', projectId, 'azdo-sources'] as const;

export function useAzdoConnection() {
    return useQuery({ queryKey: CONNECTION, queryFn: azdoApi.connection });
}

export function useSetAzdoKey() {
    const qc = useQueryClient();
    return useMutation({
        mutationFn: ({ orgUrl, token }: { orgUrl: string; token: string }) => azdoApi.setKey(orgUrl, token),
        onSuccess: (c) => qc.setQueryData(CONNECTION, c),
    });
}

export function useClearAzdoKey() {
    const qc = useQueryClient();
    return useMutation({
        mutationFn: azdoApi.clearKey,
        onSuccess: () => qc.invalidateQueries({ queryKey: CONNECTION }),
    });
}

export function useAzdoProjects(projectId: string, enabled: boolean) {
    return useQuery({ queryKey: ['projects', projectId, 'azdo-projects'], queryFn: () => azdoApi.projects(projectId), enabled });
}

export function useAzdoAreas(projectId: string, azdoProject: string) {
    return useQuery({
        queryKey: ['projects', projectId, 'azdo-areas', azdoProject],
        queryFn: () => azdoApi.areas(projectId, azdoProject),
        enabled: Boolean(azdoProject),
    });
}

export function useAzdoStates(projectId: string, azdoProject: string, types: string[]) {
    return useQuery({
        queryKey: ['projects', projectId, 'azdo-states', azdoProject, types],
        queryFn: () => azdoApi.states(projectId, azdoProject, types),
        enabled: Boolean(azdoProject) && types.length > 0,
    });
}

export function useAzdoSources(projectId: string) {
    return useQuery({ queryKey: sourcesKey(projectId), queryFn: () => azdoApi.list(projectId) });
}

export function useCreateAzdoSource(projectId: string) {
    const qc = useQueryClient();
    return useMutation({
        mutationFn: (data: AzdoSourceInput) => azdoApi.create(projectId, data),
        onSuccess: () => qc.invalidateQueries({ queryKey: sourcesKey(projectId) }),
    });
}

export function useUpdateAzdoSource(projectId: string) {
    const qc = useQueryClient();
    return useMutation({
        mutationFn: ({ id, data }: { id: number; data: Partial<Omit<AzdoSourceInput, 'azdo_project_id'>> }) =>
            azdoApi.update(projectId, id, data),
        onSuccess: () => qc.invalidateQueries({ queryKey: sourcesKey(projectId) }),
    });
}

export function useDeleteAzdoSource(projectId: string) {
    const qc = useQueryClient();
    return useMutation({
        mutationFn: (id: number) => azdoApi.remove(projectId, id),
        onSuccess: () => qc.invalidateQueries({ queryKey: sourcesKey(projectId) }),
    });
}

export function useSyncAzdo(projectId: string) {
    const qc = useQueryClient();
    return useMutation({
        mutationFn: () => azdoApi.sync(projectId),
        // A sync creates Tasks and notifications and stamps last_sync_*.
        onSettled: () => qc.invalidateQueries(),
    });
}

// A member's own WIQL clause on a personal source.
const myQueryKey = (sourceId: number) => ['azdo-sources', sourceId, 'my-query'] as const;

export function useMyAzdoQuery(sourceId: number) {
    return useQuery({ queryKey: myQueryKey(sourceId), queryFn: () => azdoApi.myQuery(sourceId) });
}

export function useSetMyAzdoQuery(sourceId: number) {
    const qc = useQueryClient();
    return useMutation({
        mutationFn: (data: { wiql: string; workflow_id: string | null }) => azdoApi.setMyQuery(sourceId, data),
        onSuccess: (q) => qc.setQueryData(myQueryKey(sourceId), q),
    });
}

export function useDeleteMyAzdoQuery(sourceId: number) {
    const qc = useQueryClient();
    return useMutation({
        mutationFn: () => azdoApi.deleteMyQuery(sourceId),
        onSuccess: () => qc.setQueryData(myQueryKey(sourceId), null),
    });
}

export function useTestMyAzdoQuery(sourceId: number) {
    return useMutation({ mutationFn: (wiql: string) => azdoApi.testMyQuery(sourceId, wiql) });
}
