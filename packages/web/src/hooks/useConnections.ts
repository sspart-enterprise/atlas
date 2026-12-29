// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { OAuthProvider } from '@atlas/shared';
import { api, type UpdateOAuthAppsInput } from '../api/api.js';

// ADR 0057 — the caller's own OAuth connections, and the org's OAuth apps.
const KEY = ['me', 'connections'] as const;

export function useConnections() {
    return useQuery({ queryKey: KEY, queryFn: () => api.connections.list() });
}

/** Whether the caller's Atlassian account is connected (counts as a Jira connection). */
export function useAtlassianConnected(): boolean {
    const { data } = useConnections();
    return !!data?.find((c) => c.provider === 'atlassian')?.connected;
}

/** Whether the caller's GitHub account is connected. */
export function useGithubConnected(): boolean {
    const { data } = useConnections();
    return !!data?.find((c) => c.provider === 'github')?.connected;
}

/** Whether the caller's Azure DevOps account is connected (personal Azure DevOps queries run on it). */
export function useAzdoConnected(): boolean {
    const { data } = useConnections();
    return !!data?.find((c) => c.provider === 'azure_devops')?.connected;
}

/** Whether the caller's Linear account is connected (personal Linear filters run on it). */
export function useLinearConnected(): boolean {
    const { data } = useConnections();
    return !!data?.find((c) => c.provider === 'linear')?.connected;
}

/** Whether the caller's Asana account is connected (personal Asana filters run on it). */
export function useAsanaConnected(): boolean {
    const { data } = useConnections();
    return !!data?.find((c) => c.provider === 'asana')?.connected;
}

export function useMyGithubRepos(q: string, enabled: boolean) {
    return useQuery({
        queryKey: ['me', 'connections', 'github', 'repos', q],
        queryFn: () => api.connections.githubRepos(q),
        enabled,
        staleTime: 60_000,
        retry: false,
    });
}

export function useDisconnect() {
    const qc = useQueryClient();
    return useMutation({
        mutationFn: (provider: OAuthProvider) => api.connections.disconnect(provider),
        onSuccess: () => qc.invalidateQueries({ queryKey: KEY }),
    });
}

export function useOAuthApps() {
    return useQuery({ queryKey: ['admin', 'oauth-apps'], queryFn: () => api.admin.oauthApps.get(), retry: false });
}

export function useUpdateOAuthApps() {
    const qc = useQueryClient();
    return useMutation({
        mutationFn: (data: UpdateOAuthAppsInput) => api.admin.oauthApps.update(data),
        onSuccess: (saved) => {
            qc.setQueryData(['admin', 'oauth-apps'], saved);
            void qc.invalidateQueries({ queryKey: KEY });
        },
    });
}
