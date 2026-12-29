// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { useQuery } from '@tanstack/react-query';
import { api } from '../api/api.js';

/** A 403 for a non-admin is expected: the section hides itself, so no retry. */
export function useEvalScorecards() {
    return useQuery({
        queryKey: ['eval-scorecards'],
        queryFn: () => api.evals.scorecards(),
        retry: false,
    });
}

/** A stored scorecard never changes. */
export function useEvalScorecard(id: string | null) {
    return useQuery({
        queryKey: ['eval-scorecard', id],
        queryFn: () => api.evals.scorecard(id as string), // WHY: enabled only when id is set
        enabled: id !== null,
        staleTime: Infinity,
    });
}
