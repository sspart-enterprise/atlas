// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { UpdateRunnerInput } from '@atlas/shared';
import { api } from '../api/api.js';

// Runners are personal (My runners); org admins also see every runner.
// Polled: a runner's status changes on its own socket, not on anything this page does.
const POLL_MS = 10_000;

export function useRunners(scope: 'mine' | 'all') {
    return useQuery({
        queryKey: ['runners', scope],
        queryFn: () => (scope === 'all' ? api.runners.all() : api.runners.mine()),
        refetchInterval: POLL_MS,
    });
}

export function useRevokeRunner() {
    const qc = useQueryClient();
    return useMutation({
        mutationFn: (id: string) => api.runners.revoke(id),
        onSuccess: () => void qc.invalidateQueries({ queryKey: ['runners'] }),
    });
}

export function useRunnerConnectRequest(code: string) {
    return useQuery({
        queryKey: ['runners', 'connect', code],
        queryFn: () => api.runners.connectRequest(code),
        enabled: code.trim().length >= 8,
        retry: false,
    });
}

export function useApproveRunner() {
    const qc = useQueryClient();
    return useMutation({
        mutationFn: ({ code, approve, shared }: { code: string; approve: boolean; shared?: { labels: string[] } | undefined }) =>
            api.runners.approve(code, approve, shared),
        // Not the connect-code lookup: the code is spent, and refetching it would only 404.
        onSuccess: () =>
            void qc.invalidateQueries({ queryKey: ['runners'], predicate: (q) => q.queryKey[1] !== 'connect' }),
    });
}

/** Admin → Runners: an org admin edits a runner's labels and Tasks at once. */
export function useUpdateRunner() {
    const qc = useQueryClient();
    return useMutation({
        mutationFn: ({ id, data }: { id: string; data: UpdateRunnerInput }) => api.runners.update(id, data),
        onSuccess: () => void qc.invalidateQueries({ queryKey: ['runners'] }),
    });
}

/** `ATLAS_EXECUTION`: in runner mode terminals, folders and Run-now use the caller's runner. */
export function useRunnerMode(): boolean {
    const { data } = useQuery({ queryKey: ['auth', 'config'], queryFn: () => api.auth.config() });
    return data?.execution === 'runner';
}
