import { useQuery } from '@tanstack/react-query';
import type { IOnboardingStatus } from '@atlas/shared';
import { request } from '../api/api.js';

// Only the lazy Get started card imports this, so the call stays out of api.ts's shared chunk (F20).

/** The Get started checklist, worked out from data on every read; polled every 15 s until all steps are done. */
export function useOnboarding() {
    return useQuery({
        queryKey: ['onboarding'],
        queryFn: () => request<IOnboardingStatus>('/onboarding'),
        refetchInterval: (q) => (q.state.data?.steps.every((s) => s.done) ? false : 15_000),
    });
}
