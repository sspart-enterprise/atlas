import { useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import CircularProgress from '@mui/material/CircularProgress';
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
import { useSetPageTitle } from '../components/shell/index.js';
import { useCurrentUser } from '../hooks/useAuth.js';
import { useAdminUsers, useAuditLog } from '../hooks/useTeam.js';
import { ATLAS_PALETTE, TYPOGRAPHY } from '../theme/tokens.js';
import { NotFound } from './NotFound.js';

const ACTIONS: AuditAction[] = [
    'auth.login',
    'auth.login_failed',
    'auth.logout',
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
];

/** Admin → Audit log: append-only, newest first, 50 at a time. */
export function AdminAudit() {
    useSetPageTitle('Audit log');
    const me = useCurrentUser();
    const [action, setAction] = useState('');
    const { data, isLoading, hasNextPage, fetchNextPage, isFetchingNextPage } = useAuditLog(action || undefined);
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
                        <Button
                            variant="outlined"
                            component="a"
                            href={api.admin.auditCsvUrl(action || undefined)}
                            download
                            startIcon={
                                <Box component="span" className="material-symbols-rounded" aria-hidden="true" sx={{ fontSize: 18 }}>
                                    download
                                </Box>
                            }
                        >
                            Export CSV
                        </Button>
                    </Box>
                }
            />
            {isLoading || !data ? (
                <Box sx={{ p: 6, display: 'flex', justifyContent: 'center' }}>
                    <CircularProgress size={32} sx={{ color: ATLAS_PALETTE.green }} />
                </Box>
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
