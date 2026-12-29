// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { IUser } from '@atlas/shared';
import { api, type LoginInput, type SetupInput } from '../api/api.js';

export const CURRENT_USER_KEY = ['auth', 'me'] as const;

export function useSetupStatus() {
    return useQuery({
        queryKey: ['setup', 'status'],
        queryFn: () => api.setup.status(),
        staleTime: Infinity,
    });
}

export function useAuthConfig() {
    return useQuery({ queryKey: ['auth', 'config'], queryFn: () => api.auth.config() });
}

/** The signed-in session's query; AuthGate reads its error to spot a 401. */
export function useMeQuery(enabled = true) {
    return useQuery({
        queryKey: CURRENT_USER_KEY,
        queryFn: () => api.auth.me(),
        enabled,
        staleTime: Infinity,
        refetchOnMount: false,
    });
}

export function useCurrentUser(): IUser | undefined {
    return useMeQuery().data;
}

export function useLogin() {
    const qc = useQueryClient();
    return useMutation({
        mutationFn: (data: LoginInput) => api.auth.login(data),
        onSuccess: (user) => {
            qc.setQueryData(CURRENT_USER_KEY, user);
        },
    });
}

/** Replaces the caller's own password; the server ends their other sessions. */
export function useChangePassword() {
    const qc = useQueryClient();
    return useMutation({
        mutationFn: (data: { current_password: string; new_password: string }) => api.auth.changePassword(data),
        onSuccess: () => qc.invalidateQueries({ queryKey: CURRENT_USER_KEY }),
    });
}

export function useLogout() {
    const qc = useQueryClient();
    return useMutation({
        mutationFn: () => api.auth.logout(),
        // Nothing cached belongs to the next person who signs in.
        onSettled: () => qc.removeQueries(),
    });
}

export function useCompleteSetup() {
    const qc = useQueryClient();
    return useMutation({
        mutationFn: (data: SetupInput) => api.setup.complete(data),
        onSuccess: (user) => {
            qc.setQueryData(['setup', 'status'], { needs_setup: false });
            qc.setQueryData(CURRENT_USER_KEY, user);
        },
    });
}
