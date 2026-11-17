import { Suspense, useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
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
import { ATLAS_PALETTE, TYPOGRAPHY } from '../theme/tokens.js';
import { lazyNamed } from '../utils/lazyNamed.js';
import { NotFound } from './NotFound.js';
import { SettingsSection } from './settings/SettingsSection.js';

const BudgetDialog = lazyNamed(() => import('./BudgetDialog.js'), 'BudgetDialog');

const usd = (n: number) => `$${n.toFixed(2)}`;
const mono = { fontFamily: TYPOGRAPHY.fontFamilyMono, fontSize: 13 };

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
            <Box sx={{ p: 6, display: 'flex', justifyContent: 'center' }}>
                <CircularProgress size={32} sx={{ color: ATLAS_PALETTE.green }} />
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
        <Box sx={{ px: { xs: 3, md: 8 }, py: 4 }}>
            <PageHeader
                icon="target"
                title="Budgets"
                subtitle="Monthly spend caps. Over a cap, new work waits; running work finishes."
                actions={
                    <Button variant="contained" onClick={() => setEditing('new')}>
                        Add budget
                    </Button>
                }
            />
            {budgets.length === 0 ? (
                <EmptyState
                    icon="target"
                    title="No budgets yet"
                    description="Spend is not capped. Set an org, project or person budget to stop new work at a monthly limit."
                    actions={
                        <Button variant="contained" onClick={() => setEditing('new')}>
                            Add budget
                        </Button>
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
                                                        ml: 1,
                                                        bgcolor: ATLAS_PALETTE.dangerSoft,
                                                        color: ATLAS_PALETTE.dangerFg,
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
                                            <Button size="small" onClick={() => setEditing(b)}>
                                                Edit
                                            </Button>
                                            <Button
                                                size="small"
                                                color="error"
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
                                                }
                                            >
                                                Remove
                                            </Button>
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
