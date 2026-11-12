import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { CreateLogSinkInput, UpdateLogSinkInput } from '@atlas/shared';
import { api } from '../api/api.js';

const KEY = ['admin', 'log-sinks'];

// Polled so health, last delivered and the waiting count move without SSE.
export function useLogSinks() {
    return useQuery({ queryKey: KEY, queryFn: () => api.admin.logSinks.list(), refetchInterval: 10_000 });
}

function useInvalidating<V, R>(fn: (v: V) => Promise<R>) {
    const qc = useQueryClient();
    return useMutation({ mutationFn: fn, onSuccess: () => void qc.invalidateQueries({ queryKey: KEY }) });
}

export const useCreateLogSink = () => useInvalidating((d: CreateLogSinkInput) => api.admin.logSinks.create(d));
export const useUpdateLogSink = () =>
    useInvalidating((v: { id: string; data: UpdateLogSinkInput }) => api.admin.logSinks.update(v.id, v.data));
export const useDeleteLogSink = () => useInvalidating((id: string) => api.admin.logSinks.remove(id));
export const useTestLogSink = () => useInvalidating((id: string) => api.admin.logSinks.test(id));
export const useActOnDeadLetters = () =>
    useInvalidating((v: { id: string; action: 'retry' | 'discard' }) => api.admin.logSinks.actOnDeadLetters(v.id, v.action));

export function useLogSinkDeadLetters(id: string | null) {
    return useQuery({
        queryKey: [...KEY, id, 'dead-letters'],
        queryFn: () => api.admin.logSinks.deadLetters(id as string), // enabled guards null
        enabled: id !== null,
    });
}
