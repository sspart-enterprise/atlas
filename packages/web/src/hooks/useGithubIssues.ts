import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, type GithubIssueSourceInput } from '../api/api.js';

const key = (projectId: string) => ['projects', projectId, 'github-issue-sources'] as const;

export function useGithubIssueSources(projectId: string) {
    return useQuery({ queryKey: key(projectId), queryFn: () => api.githubIssues.list(projectId) });
}

export function useCreateGithubIssueSource(projectId: string) {
    const qc = useQueryClient();
    return useMutation({
        mutationFn: (data: GithubIssueSourceInput) => api.githubIssues.create(projectId, data),
        onSuccess: () => qc.invalidateQueries({ queryKey: key(projectId) }),
    });
}

export function useUpdateGithubIssueSource(projectId: string) {
    const qc = useQueryClient();
    return useMutation({
        mutationFn: ({ id, data }: { id: number; data: Partial<Omit<GithubIssueSourceInput, 'repo_id'>> }) =>
            api.githubIssues.update(projectId, id, data),
        onSuccess: () => qc.invalidateQueries({ queryKey: key(projectId) }),
    });
}

export function useDeleteGithubIssueSource(projectId: string) {
    const qc = useQueryClient();
    return useMutation({
        mutationFn: (id: number) => api.githubIssues.remove(projectId, id),
        onSuccess: () => qc.invalidateQueries({ queryKey: key(projectId) }),
    });
}

export function useSyncGithubIssues(projectId: string) {
    const qc = useQueryClient();
    return useMutation({
        mutationFn: () => api.githubIssues.sync(projectId),
        // A sync creates Tasks and notifications and stamps last_sync_*.
        onSettled: () => qc.invalidateQueries(),
    });
}
