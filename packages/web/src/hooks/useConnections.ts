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
