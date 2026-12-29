// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, type GithubIssueSourceInput } from '../api/api.js';

// One set of hooks per issue tracker (GitHub Issues, GitLab Issues): the same
// routes and bodies under each host's path.
export function issueSourceHooks(tracker: 'github' | 'gitlab') {
    const client = tracker === 'gitlab' ? api.gitlabIssues : api.githubIssues;
    const key = (projectId: string) => ['projects', projectId, `${tracker}-issue-sources`] as const;
    return {
        useSources(projectId: string) {
            return useQuery({ queryKey: key(projectId), queryFn: () => client.list(projectId) });
        },
        useCreate(projectId: string) {
            const qc = useQueryClient();
            return useMutation({
                mutationFn: (data: GithubIssueSourceInput) => client.create(projectId, data),
                onSuccess: () => qc.invalidateQueries({ queryKey: key(projectId) }),
            });
        },
        useUpdate(projectId: string) {
            const qc = useQueryClient();
            return useMutation({
                mutationFn: ({
                    id,
                    data,
                }: {
                    id: number;
                    data: Partial<Omit<GithubIssueSourceInput, 'repo_id'>>;
                }) => client.update(projectId, id, data),
                onSuccess: () => qc.invalidateQueries({ queryKey: key(projectId) }),
            });
        },
        useDelete(projectId: string) {
            const qc = useQueryClient();
            return useMutation({
                mutationFn: (id: number) => client.remove(projectId, id),
                onSuccess: () => qc.invalidateQueries({ queryKey: key(projectId) }),
            });
        },
        useSync(projectId: string) {
            const qc = useQueryClient();
            return useMutation({
                mutationFn: () => client.sync(projectId),
                // A sync creates Tasks and notifications and stamps last_sync_*.
                onSettled: () => qc.invalidateQueries(),
            });
        },
    };
}

export const githubIssueHooks = issueSourceHooks('github');
