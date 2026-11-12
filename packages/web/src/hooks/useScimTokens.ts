import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api/api.js';

const KEY = ['admin', 'scim-tokens'];

/** Admin → SSO: the active SCIM tokens (never their secrets). */
export function useScimTokens() {
    return useQuery({ queryKey: KEY, queryFn: () => api.admin.scimTokens.list() });
}

/** The answer carries the secret, shown once. */
export function useCreateScimToken() {
    const qc = useQueryClient();
    return useMutation({
        mutationFn: (label: string) => api.admin.scimTokens.create(label),
        onSuccess: () => void qc.invalidateQueries({ queryKey: KEY }),
    });
}

export function useRevokeScimToken() {
    const qc = useQueryClient();
    return useMutation({
        mutationFn: (id: string) => api.admin.scimTokens.revoke(id),
        onSuccess: () => void qc.invalidateQueries({ queryKey: KEY }),
    });
}
