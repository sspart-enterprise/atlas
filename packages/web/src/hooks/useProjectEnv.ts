// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api/api.js';

// Batch-9 audit (enterprise-secrets read model). See
// hooks/useEnvironmentSecrets.ts for the same shape at global scope.

/** A row to save: a new value, or keep: an existing key whose stored value it keeps. */
export type EnvSaveRow = { key: string; value: string } | { key: string; keep: string };

// `repoId` set = that repo's own secrets (repo > project > shared); null = the project's.
const envKey = (projectId: string | null, repoId: string | null) =>
    repoId ? ['projects', projectId, 'repos', repoId, 'env'] : ['projects', projectId, 'env'];

export function useProjectEnv(projectId: string | null, enabled: boolean = true, repoId: string | null = null) {
    return useQuery({
        queryKey: envKey(projectId, repoId),
        // `enabled` below holds this until projectId is set.
        queryFn: () => api.projects.getEnv(projectId!, repoId),
        enabled: Boolean(projectId) && enabled,
    });
}

export function useSaveProjectEnv(projectId: string, repoId: string | null = null) {
    const qc = useQueryClient();
    return useMutation({
        mutationFn: (vars: EnvSaveRow[]) => api.projects.saveEnv(projectId, vars, repoId),
        onSuccess: (data) => {
            qc.setQueryData(envKey(projectId, repoId), data);
        },
    });
}

/**
 * On-demand reveal for one project env var. Returns a mutation — the
 * plaintext MUST NOT be cached. See useRevealEnvironmentSecret.
 */
export function useRevealProjectEnv(projectId: string, repoId: string | null = null) {
    return useMutation({
        mutationFn: (key: string) => api.projects.revealEnv(projectId, key, repoId),
    });
}
