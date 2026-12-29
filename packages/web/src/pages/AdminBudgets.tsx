// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { Suspense, useState } from 'react';
import Box from '@mui/material/Box';
import type { IBudget } from '@atlas/shared';
import { PageHeader } from '../components/PageHeader.js';
import { useSetPageTitle } from '../components/shell/index.js';
import { useCurrentUser } from '../hooks/useAuth.js';
import { useBudgets, useSetBudget } from '../hooks/useBudgets.js';
import { useProjects } from '../hooks/useProjects.js';
import { useAdminUsers } from '../hooks/useTeam.js';
import { useToast } from '../hooks/useToast.js';
import { lazyNamed } from '../utils/lazyNamed.js';
import { NotFound } from './NotFound.js';
import { SettingsSection } from './settings/SettingsSection.js';
import { SspartButton } from '@sspart/ui/button';
import { SspartSpinner, SspartProgress, SspartEmptyState } from '@sspart/ui/feedback';
import { SspartBadge } from '@sspart/ui/data';
import { SspartSimpleTable } from '@sspart/ui/simple-table';

import { SspartCard } from '@sspart/ui/layout';

const BudgetDialog = lazyNamed(() => import('./BudgetDialog.js'), 'BudgetDialog');

const usd = (n: number) => `$${n.toFixed(2)}`;

/** Admin → Budgets: monthly spend caps for the org, a project or a person. */
export function AdminBudgets() {
    useSetPageTitle('Budgets');
    const me = useCurrentUser();
    const { data: budgets, isLoading } = useBudgets();
    const { data: projects = [] } = useProjects();
    const { data: users = [] } = useAdminUsers();
    const remove = useSetBudget();
    const toast = useToast();
    const [editing, setEditing] = useState<IBudget | 'new' | null>(null);

    if (me && me.org_role !== 'admin') return <NotFound />;
    if (!me || isLoading || !budgets) {
        return (
            <Box sx={{ p: 3, display: 'flex', justifyContent: 'center' }}>
                <SspartSpinner inline />
            </Box>
        );
    }

    const label = (b: IBudget) =>
        b.scope === 'org'
            ? 'Organisation'
            : b.scope === 'project'
              ? `Project · ${projects.find((p) => p.id === b.scope_id)?.name ?? b.scope_id}`
              : `User · ${users.find((u) => u.id === b.scope_id)?.display_name ?? b.scope_id}`;

    return (
        <Box sx={{ px: { xs: 1.5, md: 4 }, py: 2 }}>
            <PageHeader
                icon="target"
                title="Budgets"
                subtitle="Monthly spend caps. Over a cap, new work waits; running work finishes."
                actions={
                    <SspartButton onClick={() => setEditing('new')}>
                        Add budget
                    </SspartButton>
                }
            />
            {budgets.length === 0 ? (
                <SspartCard>
                    <SspartEmptyState
                        titleAs='p'
                        icon='target'
                        title="No budgets yet"
                        description="Spend is not capped. Set an org, project or person budget to stop new work at a monthly limit."
                        action={
                            <SspartButton onClick={() => setEditing('new')}>
                                Add budget
                            </SspartButton>
                        } />
                </SspartCard>
            ) : (
                <SettingsSection sx={{ p: 0, overflowX: 'auto' }}>
                    <SspartSimpleTable
                        label="Budgets"
                        rows={budgets}
                        columns={[
                            { field: 'for', header: 'For', render: label, value: label },
                            { field: 'monthly_usd', header: 'Monthly budget', render: (b) => usd(b.monthly_usd) },
                            {
                                field: 'spent_usd',
                                header: 'Spent this month',
                                minWidth: 220,
                                render: (b) => {
                                    const pct = Math.round((b.spent_usd / b.monthly_usd) * 100);
                                    const over = b.spent_usd >= b.monthly_usd;
                                    return (
                                        <>
                                            <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5, mb: 0.25 }}>
                                                {`${usd(b.spent_usd)} · ${pct}%`}
                                                {over && <SspartBadge tone="error">Over budget</SspartBadge>}
                                            </Box>
                                            <SspartProgress
                                                label={`${label(b)} spent`}
                                                hideLabel
                                                value={Math.min(pct, 100)}
                                                tone={over ? 'error' : 'brand'}
                                            />
                                        </>
                                    );
                                },
                            },
                        ]}
                        rowActions={(b) => [
                            { label: 'Edit', icon: 'edit', onClick: () => setEditing(b) },
                            {
                                label: 'Remove',
                                icon: 'trash',
                                destructive: true,
                                disabled: remove.isPending,
                                onClick: () =>
                                    remove.mutate(
                                        { scope: b.scope, scope_id: b.scope_id, monthly_usd: null },
                                        {
                                            onSuccess: () => toast.show({ message: 'Budget removed' }),
                                            onError: (err) =>
                                                toast.show({ message: 'Could not remove the budget', detail: err.message }),
                                        }
                                    ),
                            },
                        ]}
                    />
                </SettingsSection>
            )}
            {editing && (
                <Suspense fallback={null}>
                    <BudgetDialog
                        budget={editing === 'new' ? null : editing}
                        onClose={() => setEditing(null)}
                    />
                </Suspense>
            )}
        </Box>
    );
}
