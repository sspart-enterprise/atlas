import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { IAsanaConnection, IAsanaProject, IAsanaSource, IAsanaSyncResult } from '@atlas/shared';
import { request, type AsanaSourceInput } from '../api/api.js';

// The Asana calls live here, in the Trackers card's lazy chunk, as Linear's do (bundle budget).
const send = <T>(method: string, path: string, body?: unknown) =>
    request<T>(path, body === undefined ? { method } : { method, body: JSON.stringify(body) });
const get = <T>(path: string) => request<T>(path);
type AsanaSourcePatch = Partial<Pick<AsanaSourceInput, 'tags' | 'workflow_id' | 'repo_ids'>>;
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
