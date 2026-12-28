import { useState } from 'react';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import MenuItem from '@mui/material/MenuItem';
import Stack from '@mui/material/Stack';
import TextField from '@mui/material/TextField';
import type { BudgetScope, IBudget } from '@atlas/shared';
import { useSetBudget } from '../hooks/useBudgets.js';
import { useProjects } from '../hooks/useProjects.js';
import { useAdminUsers } from '../hooks/useTeam.js';
import { useToast } from '../hooks/useToast.js';
import { SspartButton } from '@sspart/ui/button';
import { SspartAlert } from '@sspart/ui/feedback';

const SCOPE_LABEL: Record<BudgetScope, string> = { org: 'Organisation', project: 'Project', user: 'User' };

/** Admin → Budgets: add a budget, or change the amount of one (its target stays). */
export function BudgetDialog({ budget, onClose }: { budget: IBudget | null; onClose: () => void }) {
    const set = useSetBudget();
    const toast = useToast();
    const { data: projects = [] } = useProjects();
    const { data: users = [] } = useAdminUsers();
    const [scope, setScope] = useState<BudgetScope>(budget?.scope ?? 'org');
    const [scopeId, setScopeId] = useState(budget?.scope_id ?? '');
    const [amount, setAmount] = useState(budget ? String(budget.monthly_usd) : '');
    const usd = Number(amount);
    const valid = amount.trim() !== '' && usd > 0 && (scope === 'org' || scopeId !== '');

    const save = () =>
        set.mutate(
            { scope, scope_id: scope === 'org' ? null : scopeId, monthly_usd: usd },
            {
                onSuccess: () => {
                    toast.show({ message: 'Budget saved' });
                    onClose();
                },
            },
        );

    return (
        <Dialog open onClose={onClose} fullWidth maxWidth="xs">
            <DialogTitle>{budget ? 'Edit budget' : 'Add budget'}</DialogTitle>
            <DialogContent>
                <Stack spacing={1} sx={{ pt: 0.5 }}>
                    <TextField
                        select
                        label="For"
                        value={scope}
                        disabled={budget !== null}
                        onChange={(e) => {
                            setScope(e.target.value as BudgetScope);
                            setScopeId('');
                        }}
                    >
                        {(Object.keys(SCOPE_LABEL) as BudgetScope[]).map((s) => (
                            <MenuItem key={s} value={s}>
                                {SCOPE_LABEL[s]}
                            </MenuItem>
                        ))}
                    </TextField>
                    {scope === 'project' && (
                        <TextField select label="Project" value={scopeId} disabled={budget !== null} onChange={(e) => setScopeId(e.target.value)}>
                            {projects.map((p) => (
                                <MenuItem key={p.id} value={p.id}>
                                    {p.name}
                                </MenuItem>
                            ))}
                        </TextField>
                    )}
                    {scope === 'user' && (
                        <TextField select label="User" value={scopeId} disabled={budget !== null} onChange={(e) => setScopeId(e.target.value)}>
                            {users.map((u) => (
                                <MenuItem key={u.id} value={u.id}>
                                    {u.display_name}
                                </MenuItem>
                            ))}
                        </TextField>
                    )}
                    <TextField
                        label="Monthly budget (USD)"
                        type="number"
                        value={amount}
                        onChange={(e) => setAmount(e.target.value)}
                        slotProps={{ htmlInput: { min: 0, step: 'any' } }}
                    />
                    {set.error && <SspartAlert tone="error">{set.error.message}</SspartAlert>}
                </Stack>
            </DialogContent>
            <DialogActions>
                <SspartButton tone='neutral' variant='ghost' onClick={onClose}>Cancel</SspartButton>
                <SspartButton onClick={save} disabled={!valid || set.isPending}>
                    Save
                </SspartButton>
            </DialogActions>
        </Dialog>
    );
}
