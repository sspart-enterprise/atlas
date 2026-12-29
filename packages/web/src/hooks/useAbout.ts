// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { useQuery } from '@tanstack/react-query';
import { api } from '../api/api.js';

/** The server build changes only on a deploy, so one fetch per session is plenty. */
export function useAbout() {
    return useQuery({ queryKey: ['about'], queryFn: () => api.about(), staleTime: Infinity });
}
