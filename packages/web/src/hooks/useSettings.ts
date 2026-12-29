// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { api, type UpdateConfigRepoInput, type UpdateEmailInput, type UpdateOrgSettingsInput, type UpdateSsoInput } from '../api/api.js';

// Org settings are session-stable in MOST fields — they only change via
// useUpdateOrgSettings below, which writes the cache in place.
//
// The exception is `ai_enabled`, which the API derives at request time
// from `process.env['ATLAS_AI_ENABLED']` (see
// `packages/api/src/routes/settings.ts:18`). If the Owner edits the
// root `.env` and restarts the API, the cached `ai_enabled: false`
// from before the restart would persist forever — the SimulatedBadge
// in the top bar stays stuck "on" until the user hard-reloads the tab.
//
// Fix: refetch on window focus. Cost is one cheap GET per tab focus,
// which paints over the env-restart staleness without thrashing on
// cold-load (`refetchOnMount: false` still de-dupes the 4 mounts that
// happen during the initial render). Mutations still keep the cache
// authoritative for the owner-controlled fields.
export function useSettings() {
    return useQuery({
        queryKey: ['settings'],
        queryFn: () => api.settings.get(),
        retry: false,
        staleTime: Infinity,
        gcTime: Infinity,
        // The QueryClient default is `refetchOnMount: 'always'`, which would
        // override staleTime and re-fetch every time a new component mounts
        // (RouteGuard + AppShell + HeaderStatus + page = 4 mounts on cold load).
        // We want one fetch per session, not one per mount.
        refetchOnMount: false,
        // Refetch when the tab regains focus — picks up `ai_enabled`
        // changes after an env edit + API restart without forcing a
        // browser hard-reload.
        refetchOnWindowFocus: true,
        refetchOnReconnect: false,
    });
}

export function useUpdateOrgSettings() {
    const qc = useQueryClient();
    return useMutation({
        mutationFn: (data: UpdateOrgSettingsInput) => api.settings.updateOrg(data),
        onSuccess: (settings) => {
            qc.setQueryData(['settings'], settings);
        },
    });
}

/** Admin → SSO: PUT /admin/sso returns the org settings, so the cache stays exact. */
export function useUpdateSso() {
    const qc = useQueryClient();
    return useMutation({
        mutationFn: (data: UpdateSsoInput) => api.admin.updateSso(data),
        onSuccess: (settings) => {
            qc.setQueryData(['settings'], settings);
        },
    });
}

/** Admin → Email: the org's SMTP settings (the password is never returned, only `password_set`). */
export function useEmailSettings() {
    return useQuery({ queryKey: ['admin', 'email'], queryFn: () => api.admin.email.get(), retry: false });
}

export function useUpdateEmailSettings() {
    const qc = useQueryClient();
    return useMutation({
        mutationFn: (data: UpdateEmailInput) => api.admin.email.update(data),
        onSuccess: (settings) => {
            qc.setQueryData(['admin', 'email'], settings);
        },
    });
}

/** Sends a test email to the signed-in admin using the saved settings. */
export function useSendTestEmail() {
    return useMutation({ mutationFn: () => api.admin.email.test() });
}

/** Admin → Config repo: where the server's configuration is backed up (ADR 0056). */
export function useConfigRepo() {
    return useQuery({ queryKey: ['admin', 'config-repo'], queryFn: () => api.admin.configRepo.get(), retry: false });
}

export function useUpdateConfigRepo() {
    const qc = useQueryClient();
    return useMutation({
        mutationFn: (data: UpdateConfigRepoInput) => api.admin.configRepo.update(data),
        onSuccess: (saved) => qc.setQueryData(['admin', 'config-repo'], saved),
    });
}

export function useBackupConfigRepo() {
    const qc = useQueryClient();
    return useMutation({
        mutationFn: () => api.admin.configRepo.backup(),
        onSuccess: (saved) => qc.setQueryData(['admin', 'config-repo'], saved),
        // A failed push is recorded on the row too.
        onError: () => void qc.invalidateQueries({ queryKey: ['admin', 'config-repo'] }),
    });
}

/** Restores the backup over this server's configuration; everything cached may be stale after. */
export function useRestoreConfigRepo() {
    const qc = useQueryClient();
    return useMutation({
        mutationFn: () => api.admin.configRepo.restore(),
        onSettled: () => void qc.invalidateQueries(),
    });
}
