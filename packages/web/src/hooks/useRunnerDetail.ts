// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { runnerEnvApi } from '../api/runner-env.js';

// The runner page's hooks. A separate module from useRunners.ts, which the terminal
// dialogs share, so these stay in the lazy runner page's chunk (F20).

/** Polls every 5 s while a re-check is pending (the answer lands on the row), else every 10 s. */
export function useRunner(id: string, recheckPending: boolean) {
    return useQuery({
        queryKey: ['runners', 'detail', id],
        queryFn: () => runnerEnvApi.get(id),
        refetchInterval: recheckPending ? 5_000 : 10_000,
        retry: false,
    });
}

export function useUpdateOwnRunnerLabels(id: string) {
    const qc = useQueryClient();
    return useMutation({
        mutationFn: (labels: string[]) => runnerEnvApi.updateLabels(id, labels),
        onSuccess: () => void qc.invalidateQueries({ queryKey: ['runners'] }),
    });
}

export function useProbeRunner(id: string) {
    const qc = useQueryClient();
    return useMutation({
        mutationFn: () => runnerEnvApi.probe(id),
        onSuccess: () => void qc.invalidateQueries({ queryKey: ['runners', 'detail', id] }),
    });
}
