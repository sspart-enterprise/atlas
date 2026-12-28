import { Suspense, useState } from 'react';
import Box from '@mui/material/Box';
import Chip from '@mui/material/Chip';
import CircularProgress from '@mui/material/CircularProgress';
import LinearProgress from '@mui/material/LinearProgress';
import Table from '@mui/material/Table';
import TableBody from '@mui/material/TableBody';
import TableCell from '@mui/material/TableCell';
import TableHead from '@mui/material/TableHead';
import TableRow from '@mui/material/TableRow';
import type { IBudget } from '@atlas/shared';
import { PageHeader } from '../components/PageHeader.js';
import { EmptyState } from '../components/EmptyState.js';
import { useSetPageTitle } from '../components/shell/index.js';
import { useCurrentUser } from '../hooks/useAuth.js';
import { useBudgets, useSetBudget } from '../hooks/useBudgets.js';
import { useProjects } from '../hooks/useProjects.js';
import { useAdminUsers } from '../hooks/useTeam.js';
import { useToast } from '../hooks/useToast.js';
import { COLOR } from '../theme/colors.js';
import { font } from '@sspart/core/tokens';
import { lazyNamed } from '../utils/lazyNamed.js';
import { NotFound } from './NotFound.js';
import { SettingsSection } from './settings/SettingsSection.js';
import { SspartButton } from '@sspart/ui/button';

const BudgetDialog = lazyNamed(() => import('./BudgetDialog.js'), 'BudgetDialog');

const usd = (n: number) => `$${n.toFixed(2)}`;
const mono = { fontFamily: font.mono, fontSize: 13 };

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
                <CircularProgress size={32} sx={{ color: COLOR.brand.fg }} />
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
                <EmptyState
                    icon="target"
                    title="No budgets yet"
                    description="Spend is not capped. Set an org, project or person budget to stop new work at a monthly limit."
                    actions={
                        <SspartButton onClick={() => setEditing('new')}>
                            Add budget
                        </SspartButton>
                    }
                />
            ) : (
                <SettingsSection sx={{ p: 0, overflowX: 'auto' }}>
                    <Table size="small" aria-label="Budgets">
                        <TableHead>
                            <TableRow>
                                <TableCell>For</TableCell>
                                <TableCell>Monthly budget</TableCell>
                                <TableCell>Spent this month</TableCell>
                                <TableCell sx={{ width: 160 }} />
                                <TableCell />
                            </TableRow>
                        </TableHead>
                        <TableBody>
                            {budgets.map((b) => {
                                const pct = Math.round((b.spent_usd / b.monthly_usd) * 100);
                                return (
                                    <TableRow key={b.id}>
                                        <TableCell>{label(b)}</TableCell>
                                        <TableCell sx={mono}>{usd(b.monthly_usd)}</TableCell>
                                        <TableCell>
                                            <Box
                                                component="span"
                                                sx={mono}
                                            >{`${usd(b.spent_usd)} · ${pct}%`}</Box>
                                            {b.spent_usd >= b.monthly_usd && (
                                                <Chip
                                                    label="Over budget"
                                                    size="small"
                                                    sx={{
                                                        ml: 0.5,
                                                        bgcolor: COLOR.error.bg,
                                                        color: COLOR.error.text,
                                                    }}
                                                />
                                            )}
                                        </TableCell>
                                        <TableCell>
                                            <LinearProgress
                                                variant="determinate"
                                                value={Math.min(pct, 100)}
                                                aria-label={`${label(b)} spent`}
                                                color={
                                                    b.spent_usd >= b.monthly_usd
                                                        ? 'error'
                                                        : 'primary'
                                                }
                                            />
                                        </TableCell>
                                        <TableCell align="right" sx={{ whiteSpace: 'nowrap' }}>
                                            <SspartButton tone='neutral' variant='ghost' size="small" onClick={() => setEditing(b)}>
                                                Edit
                                            </SspartButton>
                                            <SspartButton
                                                tone='error'
                                                variant='ghost'
                                                size="small"
                                                disabled={remove.isPending}
                                                onClick={() =>
                                                    remove.mutate(
                                                        {
                                                            scope: b.scope,
                                                            scope_id: b.scope_id,
                                                            monthly_usd: null,
                                                        },
                                                        {
                                                            onSuccess: () =>
                                                                toast.show({
                                                                    message: 'Budget removed',
                                                                }),
                                                            onError: (err) =>
                                                                toast.show({
                                                                    message:
                                                                        'Could not remove the budget',
                                                                    detail: err.message,
                                                                }),
                                                        }
                                                    )
                                                }>
                                                Remove
                                            </SspartButton>
                                        </TableCell>
                                    </TableRow>
                                );
                            })}
                        </TableBody>
                    </Table>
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
