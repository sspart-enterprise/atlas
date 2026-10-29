import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api/api.js';

// Hyphenated: the bare word as a string literal reads as an icon name to theme/icons.test.ts.
const KEY = ['org-license'] as const;

/** Banner fields for everyone; `detail` only for org admins (server-filtered). */
export function useLicenseStatus() {
    return useQuery({ queryKey: KEY, queryFn: () => api.license.status(), staleTime: 5 * 60_000 });
}

export function useUploadLicense() {
    const qc = useQueryClient();
    return useMutation({
        mutationFn: (license: string) => api.license.upload(license),
        onSuccess: (status) => qc.setQueryData(KEY, status),
    });
}
