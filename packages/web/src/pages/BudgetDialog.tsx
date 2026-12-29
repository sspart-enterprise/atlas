// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { useState } from 'react';
import type { BudgetScope, IBudget } from '@atlas/shared';
import { useSetBudget } from '../hooks/useBudgets.js';
import { useProjects } from '../hooks/useProjects.js';
import { useAdminUsers } from '../hooks/useTeam.js';
import { useToast } from '../hooks/useToast.js';
import { SspartButton } from '@sspart/ui/button';
import { SspartAlert } from '@sspart/ui/feedback';
import { SspartDialog } from '@sspart/ui/overlays';

import { SspartSelect, SspartTextField } from '@sspart/ui/inputs';

import { SspartStack } from '@sspart/ui/layout';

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
        <SspartDialog
            open
            onClose={onClose}
            title={budget ? 'Edit budget' : 'Add budget'}
            size="xs"
            actions={<>
                <SspartButton tone='neutral' variant='ghost' onClick={onClose}>Cancel</SspartButton>
                <SspartButton onClick={save} disabled={!valid || set.isPending}>
                    Save
                </SspartButton>
            </>}>
            <SspartStack spacing={1} sx={{ pt: 0.5 }}>
                <SspartSelect
                    label="For"
                    value={scope}
                    disabled={budget !== null}
                    onChange={(v) => {
                        setScope(v as BudgetScope);
                        setScopeId('');
                    }}
                    options={(Object.keys(SCOPE_LABEL) as BudgetScope[]).map((s) => (
                        ({
                            value: s,
                            label: SCOPE_LABEL[s]
                        })
                    ))} />
                {scope === 'project' && (
                    <SspartSelect
                        label="Project"
                        value={scopeId}
                        disabled={budget !== null}
                        onChange={setScopeId}
                        options={projects.map((p) => (
                            ({
                                value: p.id,
                                label: p.name
                            })
                        ))} />
                )}
                {scope === 'user' && (
                    <SspartSelect
                        label="User"
                        value={scopeId}
                        disabled={budget !== null}
                        onChange={setScopeId}
                        options={users.map((u) => (
                            ({
                                value: u.id,
                                label: u.display_name
                            })
                        ))} />
                )}
                <SspartTextField
                    label="Monthly budget (USD)"
                    type="number"
                    value={amount}
                    onChange={setAmount}
                    min={0}
                    step='any' />
                {set.error && <SspartAlert tone="error">{set.error.message}</SspartAlert>}
            </SspartStack>
        </SspartDialog>
    );
}
