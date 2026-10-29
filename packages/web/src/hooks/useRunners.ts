import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api/api.js';

// Spec §7.2: runners are personal (My runners); org admins also see every runner.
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
        mutationFn: ({ code, approve }: { code: string; approve: boolean }) => api.runners.approve(code, approve),
        onSuccess: () => void qc.invalidateQueries({ queryKey: ['runners'] }),
    });
}

/** Spec §7.5 `ATLAS_EXECUTION`: in runner mode terminals, folders and Run-now use the caller's runner. */
export function useRunnerMode(): boolean {
    const { data } = useQuery({ queryKey: ['auth', 'config'], queryFn: () => api.auth.config() });
    return data?.execution === 'runner';
}
