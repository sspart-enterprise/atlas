// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { useQuery } from '@tanstack/react-query';
import type { IOnboardingStatus } from '@atlas/shared';
import { request } from '../api/api.js';

// Only the lazy Get started card imports this, so the call stays out of api.ts's shared chunk (F20).

/**
 * The Get started checklist, worked out from data on every read; polled every 15 s until all steps
 * are done. `enabled: false` once the person hid it: no polling for a card nobody sees (review M5).
 */
export function useOnboarding(enabled = true) {
    return useQuery({
        enabled,
        queryKey: ['onboarding'],
        queryFn: () => request<IOnboardingStatus>('/onboarding'),
        refetchInterval: (q) => (q.state.data?.steps.every((s) => s.done) ? false : 15_000),
    });
}
