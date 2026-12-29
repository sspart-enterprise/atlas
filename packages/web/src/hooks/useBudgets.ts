// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { BudgetScope } from '@atlas/shared';
import { api } from '../api/api.js';

// A budget change can hold or release queued work, so the queue refetches too.
function useInvalidateBudgets() {
    const qc = useQueryClient();
    return () => {
        void qc.invalidateQueries({ queryKey: ['budgets'] });
        void qc.invalidateQueries({ queryKey: ['workflow-queue'] });
    };
}

export function useBudgets() {
    return useQuery({ queryKey: ['budgets'], queryFn: () => api.budgets.list() });
}

export function useSetBudget() {
    const invalidate = useInvalidateBudgets();
    return useMutation({
        mutationFn: (body: { scope: BudgetScope; scope_id: string | null; monthly_usd: number | null }) => api.budgets.set(body),
        onSuccess: invalidate,
    });
}

export function useProjectBudget(projectId: string) {
    return useQuery({ queryKey: ['budgets', 'project', projectId], queryFn: () => api.budgets.project(projectId) });
}

export function useSetProjectBudget(projectId: string) {
    const invalidate = useInvalidateBudgets();
    return useMutation({
        mutationFn: (monthlyUsd: number | null) => api.budgets.setProject(projectId, monthlyUsd),
        onSuccess: invalidate,
    });
}
