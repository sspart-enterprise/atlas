// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { useMutation, useQuery } from '@tanstack/react-query';
import { api } from '../api/api.js';

/** The repos a credential can see, for the Add repo picker. Off until a credential is picked. */
export function useCredentialRepos(credentialId: string, projectId: string, q: string, enabled = true) {
    return useQuery({
        queryKey: ['credentials', credentialId, 'repos', projectId, q],
        queryFn: () => api.credentials.repos(credentialId, projectId, q),
        enabled: enabled && credentialId !== '',
        staleTime: 60_000,
        retry: false,
    });
}

export function useCredentials() {
    return useQuery({ queryKey: ['credentials'], queryFn: () => api.credentials.list() });
}

/**
 * On-demand reveal for one stored PAT. A mutation, not a query — the
 * plaintext must never land in the React Query cache. Mirrors
 * useRevealEnvironmentSecret / useRevealProjectEnv.
 */
export function useRevealCredentialToken() {
    return useMutation({
        mutationFn: (id: string) => api.credentials.revealToken(id),
    });
}
