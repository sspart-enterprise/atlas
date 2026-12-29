// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { useQuery } from '@tanstack/react-query';
import { api } from '../api/api.js';

export function useDashboard() {
    return useQuery({
        queryKey: ['dashboard'],
        queryFn: () => api.counts.dashboard(),
    });
}
