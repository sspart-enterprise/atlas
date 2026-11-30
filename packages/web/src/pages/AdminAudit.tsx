import { useMemo, useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import CircularProgress from '@mui/material/CircularProgress';
import Menu from '@mui/material/Menu';
import MenuItem from '@mui/material/MenuItem';
import Table from '@mui/material/Table';
import TableBody from '@mui/material/TableBody';
import TableCell from '@mui/material/TableCell';
import TableHead from '@mui/material/TableHead';
import TableRow from '@mui/material/TableRow';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import type { AuditAction } from '@atlas/shared';
import { api } from '../api/api.js';
import { PageHeader } from '../components/PageHeader.js';
import { EmptyState } from '../components/EmptyState.js';
import { useSetPageTitle } from '../components/shell/index.js';
import { useCurrentUser } from '../hooks/useAuth.js';
import { useAdminUsers, useAuditLog } from '../hooks/useTeam.js';
import { ATLAS_PALETTE, TYPOGRAPHY } from '../theme/tokens.js';
import { AdminLogStreaming } from './AdminLogStreaming.js';
import { NotFound } from './NotFound.js';

const ACTIONS: AuditAction[] = [
    'auth.login',
    'auth.login_failed',
    'auth.logout',
    'auth.password_change',
    'setup.complete',
    'user.create',
    'user.update',
    'member.add',
    'member.update',
    'member.remove',
    'team.create',
    'team.update',
    'team.delete',
    'team.member.add',
    'team.member.update',
    'team.member.remove',
    'project.team',
    'sso.update',
    'scim_token.create',
    'scim_token.revoke',
    'org.update',
    'license.update',
    'secret.update',
    'secret.reveal',
    'credential.create',
    'credential.update',
    'credential.delete',
    'credential.reveal',
    'project.create',
    'project.delete',
    'repo.add',
    'repo.remove',
    'agent.create',
    'agent.delete',
    'agent.prompt_update',
    'workflow.create',
    'workflow.update',
    'workflow.delete',
    'workflow.start',
    'workflow.stop',
    'run.delete',
    'cli_session.delete',
    'transcript.export',
    'guardrail.create',
    'guardrail.update',
    'guardrail.delete',
    'status.override',
    'budget.update',
    'email.update',
    'audit.export',
    'log_sink.create',
    'log_sink.update',
    'log_sink.delete',
    'log_sink.test',
    'config_repo.update',
    'config_repo.backup',
    'config_repo.restore',
    'oauth_app.update',
    'connection.add',
    'connection.remove',
];

/** Local-day bounds as instants: `to` is the midnight after `toDay`, so the last day is included whole. */
function dayRange(fromDay: string, toDay: string): { from?: string; to?: string } {
    const out: { from?: string; to?: string } = {};
    if (fromDay) out.from = new Date(`${fromDay}T00:00:00`).toISOString();
    if (toDay) {
        const d = new Date(`${toDay}T00:00:00`);
        d.setDate(d.getDate() + 1);
        out.to = d.toISOString();
    }
    return out;
}

/** Admin → Audit log: append-only, newest first, 50 at a time. */
export function AdminAudit() {
    useSetPageTitle('Audit log');
    const me = useCurrentUser();
    const [action, setAction] = useState('');
    const [fromDay, setFromDay] = useState('');
    const [toDay, setToDay] = useState('');
    const [menuAnchor, setMenuAnchor] = useState<HTMLElement | null>(null);
    const filter = useMemo(
        () => ({ ...(action ? { action } : {}), ...dayRange(fromDay, toDay) }),
        [action, fromDay, toDay],
    );
    // `min`/`max` are only hints and a date can be typed past them; the API would answer 400 (M6).
    const badRange = fromDay !== '' && toDay !== '' && toDay < fromDay;
    const { data, isLoading, error, hasNextPage, fetchNextPage, isFetchingNextPage } = useAuditLog(filter, !badRange);
    const entries = data?.pages.flatMap((p) => p.entries) ?? [];
    const { data: users } = useAdminUsers();
    const nameOf = (id: string | null) => (id ? (users?.find((u) => u.id === id)?.display_name ?? id) : 'System');

    if (me && me.org_role !== 'admin') return <NotFound />;
    return (
        <Box sx={{ px: { xs: 3, md: 8 }, py: 4 }}>
            <PageHeader
                icon="history"
                title="Audit log"
                subtitle="Sign-ins, people and membership changes, secrets, licences and runs. Nothing here can be edited or deleted."
                actions={
                    <Box sx={{ display: 'flex', gap: 2, alignItems: 'center' }}>
                        <TextField
                            select
                            size="small"
                            label="Action"
                            value={action}
                            onChange={(e) => setAction(e.target.value)}
                            sx={{ minWidth: 200 }}
                        >
                            <MenuItem value="">All actions</MenuItem>
                            {ACTIONS.map((a) => (
                                <MenuItem key={a} value={a}>
                                    {a}
                                </MenuItem>
                            ))}
                        </TextField>
                        <TextField
                            type="date"
                            size="small"
                            label="From"
                            value={fromDay}
                            onChange={(e) => setFromDay(e.target.value)}
                            slotProps={{ inputLabel: { shrink: true }, htmlInput: { max: toDay || undefined } }}
                        />
                        <TextField
                            type="date"
                            size="small"
                            label="To"
                            value={toDay}
                            onChange={(e) => setToDay(e.target.value)}
                            error={badRange}
                            helperText={badRange ? 'To is before From' : undefined}
                            slotProps={{ inputLabel: { shrink: true }, htmlInput: { min: fromDay || undefined } }}
                        />
                        <Button
                            variant="outlined"
                            disabled={badRange}
                            aria-haspopup="menu"
                            aria-expanded={menuAnchor ? true : undefined}
                            onClick={(e) => setMenuAnchor(e.currentTarget)}
                            startIcon={
                                <Box component="span" className="material-symbols-rounded" aria-hidden="true" sx={{ fontSize: 18 }}>
                                    download
                                </Box>
                            }
                        >
                            Download
                        </Button>
                        <Menu anchorEl={menuAnchor} open={Boolean(menuAnchor)} onClose={() => setMenuAnchor(null)}>
                            <MenuItem
                                component="a"
                                href={api.admin.auditExportUrl('csv', filter)}
                                download
                                onClick={() => setMenuAnchor(null)}
                            >
                                CSV
                            </MenuItem>
                            <MenuItem
                                component="a"
                                href={api.admin.auditExportUrl('json', filter)}
                                download
                                onClick={() => setMenuAnchor(null)}
                            >
                                JSON (NDJSON)
                            </MenuItem>
                        </Menu>
                    </Box>
                }
            />
            <AdminLogStreaming />
            {badRange ? (
                <Typography role="alert" sx={{ fontSize: 13, color: ATLAS_PALETTE.slate60 }}>
                    Pick a To date on or after the From date.
                </Typography>
            ) : error ? (
                <Typography role="alert" sx={{ fontSize: 13, color: ATLAS_PALETTE.slate60 }}>
                    {error.message}
                </Typography>
            ) : isLoading || !data ? (
                <Box sx={{ p: 6, display: 'flex', justifyContent: 'center' }}>
                    <CircularProgress size={32} sx={{ color: ATLAS_PALETTE.green }} />
                </Box>
            ) : entries.length === 0 && (action || fromDay || toDay) ? (
                <EmptyState
                    icon="filter_alt_off"
                    title="No audit entries match"
                    description="Change the filters or the date range."
                    actions={
                        <Button
                            variant="outlined"
                            onClick={() => {
                                setAction('');
                                setFromDay('');
                                setToDay('');
                            }}
                        >
                            Clear filters
                        </Button>
                    }
                />
            ) : entries.length === 0 ? (
                <Typography sx={{ fontSize: 13, color: ATLAS_PALETTE.slate60 }}>No audit entries.</Typography>
            ) : (
                <>
                    <Table size="small" aria-label="Audit log">
                        <TableHead>
                            <TableRow>
                                <TableCell>When</TableCell>
                                <TableCell>Who</TableCell>
                                <TableCell>Action</TableCell>
                                <TableCell>Target</TableCell>
                                <TableCell>Detail</TableCell>
                            </TableRow>
                        </TableHead>
                        <TableBody>
                            {entries.map((e) => (
                                <TableRow key={e.id}>
                                    <TableCell sx={{ fontFamily: TYPOGRAPHY.fontFamilyMono, fontSize: 12, whiteSpace: 'nowrap' }}>
                                        {new Date(e.created_at).toLocaleString()}
                                    </TableCell>
                                    <TableCell sx={{ fontSize: 13 }}>{nameOf(e.user_id)}</TableCell>
                                    <TableCell sx={{ fontFamily: TYPOGRAPHY.fontFamilyMono, fontSize: 12 }}>{e.action}</TableCell>
                                    <TableCell sx={{ fontFamily: TYPOGRAPHY.fontFamilyMono, fontSize: 12 }}>
                                        {e.target_type ? `${e.target_type} ${e.target_id ?? ''}` : ''}
                                    </TableCell>
                                    <TableCell sx={{ fontFamily: TYPOGRAPHY.fontFamilyMono, fontSize: 12, wordBreak: 'break-all' }}>
                                        {Object.keys(e.detail).length > 0 ? JSON.stringify(e.detail) : ''}
                                    </TableCell>
                                </TableRow>
                            ))}
                        </TableBody>
                    </Table>
                    {hasNextPage && (
                        <Box sx={{ display: 'flex', justifyContent: 'center', mt: 3 }}>
                            <Button variant="outlined" onClick={() => void fetchNextPage()} disabled={isFetchingNextPage}>
                                Load more
                            </Button>
                        </Box>
                    )}
                </>
            )}
        </Box>
    );
}
