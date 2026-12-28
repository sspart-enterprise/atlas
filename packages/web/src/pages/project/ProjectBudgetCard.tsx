import { useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import type { IBudget } from '@atlas/shared';
import { useProjectBudget, useSetProjectBudget } from '../../hooks/useBudgets.js';
import { useCurrentUser } from '../../hooks/useAuth.js';
import { useProjectRole } from '../../hooks/useTeam.js';
import { useToast } from '../../hooks/useToast.js';
import { COLOR } from '../../theme/colors.js';
import { font } from '@sspart/core/tokens';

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
            <Typography sx={{ fontSize: 16, fontWeight: 600, color: COLOR.text.primary, mb: 0.25 }}>Monthly budget</Typography>
            <Typography sx={{ fontSize: 13, color: COLOR.text.secondary, mb: 1, lineHeight: 1.5 }}>
                New work in this project waits once its spend this month reaches this amount. Leave it empty for no cap.
            </Typography>
            {budget && (
                <Typography sx={{ fontSize: 13, fontFamily: font.mono, color: COLOR.text.primary, mb: 1 }}>
                    Spent this month: ${budget.spent_usd.toFixed(2)}
                </Typography>
            )}
            <Box sx={{ display: 'flex', gap: 0.5, alignItems: 'flex-start' }}>
                <TextField
                    label="Monthly budget (USD)"
                    type="number"
                    size="small"
                    value={draft}
                    onChange={(e) => setDraft(e.target.value)}
                    error={!valid || error !== null}
                    helperText={!valid ? 'A positive amount, or empty for no cap' : error}
                    disabled={set.isPending}
                    slotProps={{ htmlInput: { min: 0, step: 'any' } }}
                    sx={{ minWidth: 280 }}
                />
                {/* The Setup tab has other cards with a Save button; the name tells them apart. */}
                <Button
                    variant="contained"
                    aria-label="Save budget"
                    onClick={save}
                    disabled={draft === saved || !valid || set.isPending}
                >
                    Save
                </Button>
            </Box>
        </Box>
    );
}
