import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { ILinearConnection, ILinearSource, ILinearSyncResult, ILinearTeam } from '@atlas/shared';
import { request, type LinearSourceInput } from '../api/api.js';

// The Linear calls live here, in the Trackers card's lazy chunk, not in api.ts's
// shared chunk: every route's first visit pays for that one (bundle budget).
const send = <T>(method: string, path: string, body?: unknown) =>
    request<T>(path, body === undefined ? { method } : { method, body: JSON.stringify(body) });
const get = <T>(path: string) => request<T>(path);
const linearApi = {
    connection: () => get<ILinearConnection>('/linear/connection'),
    setKey: (api_key: string) => send<ILinearConnection>('PUT', '/linear/connection', { api_key }),
    clearKey: () => send<void>('DELETE', '/linear/connection'),
    teams: (projectId: string) => get<ILinearTeam[]>(`/projects/${projectId}/linear-teams`),
    list: (projectId: string) => get<ILinearSource[]>(`/projects/${projectId}/linear-sources`),
    create: (projectId: string, data: LinearSourceInput) => send<ILinearSource>('POST', `/projects/${projectId}/linear-sources`, data),
    update: (projectId: string, id: number, data: Partial<Omit<LinearSourceInput, 'team_id'>>) =>
        send<ILinearSource>('PATCH', `/projects/${projectId}/linear-sources/${id}`, data),
    remove: (projectId: string, id: number) => send<void>('DELETE', `/projects/${projectId}/linear-sources/${id}`),
    sync: (projectId: string) => send<ILinearSyncResult>('POST', `/projects/${projectId}/linear-sync`, {}),
};

// Linear (ADR 0046): the org's one connection, and a project's team sources.
const CONNECTION = ['linear', 'connection'] as const;
const sourcesKey = (projectId: string) => ['projects', projectId, 'linear-sources'] as const;

export function useLinearConnection() {
    return useQuery({ queryKey: CONNECTION, queryFn: linearApi.connection });
}

export function useSetLinearKey() {
    const qc = useQueryClient();
    return useMutation({
        mutationFn: (apiKey: string) => linearApi.setKey(apiKey),
        onSuccess: (c) => qc.setQueryData(CONNECTION, c),
    });
}

export function useClearLinearKey() {
    const qc = useQueryClient();
    return useMutation({
        mutationFn: linearApi.clearKey,
        onSuccess: () => qc.invalidateQueries({ queryKey: CONNECTION }),
    });
}

export function useLinearTeams(projectId: string, enabled: boolean) {
    return useQuery({ queryKey: ['projects', projectId, 'linear-teams'], queryFn: () => linearApi.teams(projectId), enabled });
}

export function useLinearSources(projectId: string) {
    return useQuery({ queryKey: sourcesKey(projectId), queryFn: () => linearApi.list(projectId) });
}

export function useCreateLinearSource(projectId: string) {
    const qc = useQueryClient();
    return useMutation({
        mutationFn: (data: LinearSourceInput) => linearApi.create(projectId, data),
        onSuccess: () => qc.invalidateQueries({ queryKey: sourcesKey(projectId) }),
    });
}

export function useUpdateLinearSource(projectId: string) {
    const qc = useQueryClient();
    return useMutation({
        mutationFn: ({ id, data }: { id: number; data: Partial<Omit<LinearSourceInput, 'team_id'>> }) =>
            linearApi.update(projectId, id, data),
        onSuccess: () => qc.invalidateQueries({ queryKey: sourcesKey(projectId) }),
    });
}

export function useDeleteLinearSource(projectId: string) {
    const qc = useQueryClient();
    return useMutation({
        mutationFn: (id: number) => linearApi.remove(projectId, id),
        onSuccess: () => qc.invalidateQueries({ queryKey: sourcesKey(projectId) }),
    });
}

export function useSyncLinear(projectId: string) {
    const qc = useQueryClient();
    return useMutation({
        mutationFn: () => linearApi.sync(projectId),
        // A sync creates Tasks and notifications and stamps last_sync_*.
        onSettled: () => qc.invalidateQueries(),
    });
}
