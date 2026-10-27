import { useState } from 'react';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import MenuItem from '@mui/material/MenuItem';
import Stack from '@mui/material/Stack';
import Table from '@mui/material/Table';
import TableBody from '@mui/material/TableBody';
import TableCell from '@mui/material/TableCell';
import TableHead from '@mui/material/TableHead';
import TableRow from '@mui/material/TableRow';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import { PROJECT_ROLES, type ProjectRole } from '@atlas/shared';
import {
    useAddMember,
    useProjectMembers,
    useProjectRole,
    useRemoveMember,
    useUpdateMember,
    useUsers,
} from '../../hooks/useTeam.js';
import { ATLAS_PALETTE } from '../../theme/tokens.js';

const ROLE_LABEL: Record<ProjectRole, string> = { admin: 'Admin', member: 'Member', viewer: 'Viewer' };

/**
 * Project Detail → Members (spec §5.1, §9): who works on this project and with
 * which role. Project admins (and org admins, who hold admin everywhere) add,
 * change and remove; everyone else reads.
 */
export function MembersTab({ projectId }: { projectId: string }) {
    const { data: members = [] } = useProjectMembers(projectId);
    const { data: users = [] } = useUsers();
    const { canAdmin } = useProjectRole(projectId);
    const add = useAddMember(projectId);
    const update = useUpdateMember(projectId);
    const remove = useRemoveMember(projectId);
    const [userId, setUserId] = useState('');
    const [role, setRole] = useState<ProjectRole>('member');
    const candidates = users.filter((u) => u.org_role !== 'admin' && !members.some((m) => m.user_id === u.id));
    const error = add.error ?? update.error ?? remove.error;

    return (
        <Stack spacing={3}>
            <Typography sx={{ fontSize: 13, color: ATLAS_PALETTE.slate60 }}>
                Org admins can open every project, so they are not listed here. Viewers read everything; members also
                create and work Tasks; admins also change project settings and members.
            </Typography>
            {error && <Alert severity="error">{error.message}</Alert>}
            {canAdmin && (
                <Box sx={{ display: 'flex', gap: 2, alignItems: 'center', flexWrap: 'wrap' }}>
                    <TextField
                        select
                        size="small"
                        label="Person"
                        value={userId}
                        onChange={(e) => setUserId(e.target.value)}
                        sx={{ minWidth: 260 }}
                    >
                        {candidates.length === 0 && (
                            <MenuItem value="" disabled>
                                Everyone is already a member
                            </MenuItem>
                        )}
                        {candidates.map((u) => (
                            <MenuItem key={u.id} value={u.id}>
                                {u.display_name} ({u.email})
                            </MenuItem>
                        ))}
                    </TextField>
                    <TextField
                        select
                        size="small"
                        label="Role"
                        value={role}
                        onChange={(e) => setRole(e.target.value as ProjectRole)}
                        sx={{ minWidth: 140 }}
                    >
                        {PROJECT_ROLES.map((r) => (
                            <MenuItem key={r} value={r}>
                                {ROLE_LABEL[r]}
                            </MenuItem>
                        ))}
                    </TextField>
                    <Button
                        variant="contained"
                        disabled={!userId || add.isPending}
                        onClick={() => add.mutate({ userId, role }, { onSuccess: () => setUserId('') })}
                    >
                        Add member
                    </Button>
                </Box>
            )}
            {members.length === 0 ? (
                <Typography sx={{ fontSize: 13, color: ATLAS_PALETTE.slate60 }}>No members yet.</Typography>
            ) : (
                <Table size="small" aria-label="Members">
                    <TableHead>
                        <TableRow>
                            <TableCell>Person</TableCell>
                            <TableCell>Role</TableCell>
                            <TableCell />
                        </TableRow>
                    </TableHead>
                    <TableBody>
                        {members.map((m) => (
                            <TableRow key={m.user_id} data-testid={`member-row-${m.email}`}>
                                <TableCell>
                                    <Typography sx={{ fontSize: 13, fontWeight: 500 }}>
                                        {m.display_name}
                                        {m.status === 'deactivated' ? ' (deactivated)' : ''}
                                    </Typography>
                                    <Typography sx={{ fontSize: 12, color: ATLAS_PALETTE.slate60 }}>{m.email}</Typography>
                                </TableCell>
                                <TableCell>
                                    {canAdmin ? (
                                        <TextField
                                            select
                                            size="small"
                                            value={m.role}
                                            onChange={(e) =>
                                                update.mutate({ userId: m.user_id, role: e.target.value as ProjectRole })
                                            }
                                            slotProps={{ htmlInput: { 'aria-label': `Role for ${m.display_name}` } }}
                                        >
                                            {PROJECT_ROLES.map((r) => (
                                                <MenuItem key={r} value={r}>
                                                    {ROLE_LABEL[r]}
                                                </MenuItem>
                                            ))}
                                        </TextField>
                                    ) : (
                                        <Typography sx={{ fontSize: 13 }}>{ROLE_LABEL[m.role]}</Typography>
                                    )}
                                </TableCell>
                                <TableCell align="right">
                                    {canAdmin && (
                                        <Button size="small" color="error" onClick={() => remove.mutate(m.user_id)}>
                                            Remove
                                        </Button>
                                    )}
                                </TableCell>
                            </TableRow>
                        ))}
                    </TableBody>
                </Table>
            )}
        </Stack>
    );
}
