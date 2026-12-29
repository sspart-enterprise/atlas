// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { useState } from 'react';
import Box from '@mui/material/Box';
import type { IBudget } from '@atlas/shared';
import { useProjectBudget, useSetProjectBudget } from '../../hooks/useBudgets.js';
import { useCurrentUser } from '../../hooks/useAuth.js';
import { useProjectRole } from '../../hooks/useTeam.js';
import { useToast } from '../../hooks/useToast.js';
import { SspartButton } from '@sspart/ui/button';
import { SspartTextField } from '@sspart/ui/inputs';

import { SspartText } from '@sspart/ui/layout';

/** Project → Setup → Monthly budget. Only a project admin sees it, so no one else fetches it. */
export function ProjectBudgetCard({ projectId }: { projectId: string }) {
    const me = useCurrentUser();
    const { canAdmin } = useProjectRole(projectId);
    return me && canAdmin ? <Loaded projectId={projectId} /> : null;
}

function Loaded({ projectId }: { projectId: string }) {
    const { data: budget, isLoading } = useProjectBudget(projectId);
    if (isLoading || budget === undefined) return null;
    return <Form key={budget?.monthly_usd ?? 'none'} projectId={projectId} budget={budget} />;
}

function Form({ projectId, budget }: { projectId: string; budget: IBudget | null }) {
    const set = useSetProjectBudget(projectId);
    const toast = useToast();
    const saved = budget ? String(budget.monthly_usd) : '';
    const [draft, setDraft] = useState(saved);
    const [error, setError] = useState<string | null>(null);
    const usd = draft.trim() === '' ? null : Number(draft);
    const valid = usd === null || usd > 0;

    function save() {
        setError(null);
        set.mutate(usd, {
            onSuccess: () => toast.show({ message: 'Project budget saved' }),
            onError: (e) => setError(e.message),
        });
    }

    return (
        <Box sx={{ mb: 2.5 }}>
            <SspartText
                variant='h6'
                as='p'
                sx={{
                    mb: 0.25
                }}>Monthly budget</SspartText>
            <SspartText
                variant='body3'
                tone='secondary'
                sx={{
                    mb: 1
                }}>
                New work in this project waits once its spend this month reaches this amount. Leave it empty for no cap.
            </SspartText>
            {budget && (
                <SspartText
                    variant='body3'
                    mono
                    sx={{
                        mb: 1
                    }}>
                    Spent this month: ${budget.spent_usd.toFixed(2)}
                </SspartText>
            )}
            <Box sx={{ display: 'flex', gap: 0.5, alignItems: 'flex-start' }}>
                <Box sx={{ minWidth: 280 }}>
                    <SspartTextField
                        label="Monthly budget (USD)"
                        type="number"
                        value={draft}
                        disabled={set.isPending}
                        error={!valid ? 'A positive amount, or empty for no cap' : error}
                        onChange={setDraft}
                        min={0}
                        step='any' />
                </Box>
                {/* The Setup tab has other cards with a Save button; the name tells them apart. */}
                <SspartButton
                    aria-label="Save budget"
                    onClick={save}
                    disabled={draft === saved || !valid || set.isPending}>
                    Save
                </SspartButton>
            </Box>
        </Box>
    );
}
