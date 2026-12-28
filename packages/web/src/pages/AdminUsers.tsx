import { useState } from 'react';
import Box from '@mui/material/Box';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import MenuItem from '@mui/material/MenuItem';
import Stack from '@mui/material/Stack';
import Table from '@mui/material/Table';
import TableBody from '@mui/material/TableBody';
import TableCell from '@mui/material/TableCell';
import TableHead from '@mui/material/TableHead';
import TableRow from '@mui/material/TableRow';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import type { IUser, OrgRole } from '@atlas/shared';
import { ConfirmActionModal } from '../components/ConfirmActionModal.js';
import { PageHeader } from '../components/PageHeader.js';
import { useSetPageTitle } from '../components/shell/index.js';
import { useCurrentUser } from '../hooks/useAuth.js';
import { useAdminUsers, useCreateUser, useUpdateUser } from '../hooks/useTeam.js';
import { COLOR } from '../theme/colors.js';
import { font } from '@sspart/core/tokens';
import { NotFound } from './NotFound.js';
import { SettingsSection } from './settings/SettingsSection.js';
import { SspartButton } from '@sspart/ui/button';

import { SspartAlert, SspartSpinner } from '@sspart/ui/feedback';

function AddUserDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
    const create = useCreateUser();
    const [email, setEmail] = useState('');
    const [name, setName] = useState('');
    const [role, setRole] = useState<OrgRole>('member');
    const [password, setPassword] = useState('');
    const close = () => {
        create.reset();
        setEmail('');
        setName('');
        setRole('member');
        setPassword('');
        onClose();
    };
    const submit = () =>
        create.mutate(
            {
                email: email.trim(),
                display_name: name.trim(),
                org_role: role,
                ...(password ? { password } : {}),
            },
            { onSuccess: close }
        );
    return (
        <Dialog open={open} onClose={close} fullWidth maxWidth="sm">
            <DialogTitle>Add user</DialogTitle>
            <DialogContent>
                <Stack spacing={1} sx={{ pt: 0.5 }}>
                    <TextField
                        label="Email"
                        type="email"
                        value={email}
                        onChange={(e) => setEmail(e.target.value)}
                        required
                    />
                    <TextField
                        label="Name"
                        value={name}
                        onChange={(e) => setName(e.target.value)}
                        required
                    />
                    <TextField
                        select
                        label="Org role"
                        value={role}
                        onChange={(e) => setRole(e.target.value as OrgRole)}
                    >
                        <MenuItem value="member">Member</MenuItem>
                        <MenuItem value="admin">Admin</MenuItem>
                    </TextField>
                    <TextField
                        label="Password (optional)"
                        type="password"
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        helperText="Leave empty for an SSO account: it links on the person's first sign-in. At least 12 characters otherwise."
                    />
                    {create.error && <SspartAlert tone="error">{create.error.message}</SspartAlert>}
                </Stack>
            </DialogContent>
            <DialogActions>
                <SspartButton tone='neutral' variant='ghost' onClick={close}>Cancel</SspartButton>
                <SspartButton
                    onClick={submit}
                    disabled={
                        !email.trim() ||
                        !name.trim() ||
                        (password.length > 0 && password.length < 12) ||
                        create.isPending
                    }>
                    Add user
                </SspartButton>
            </DialogActions>
        </Dialog>
    );
}

/** A local (break-glass) account's new password; the person's other sessions end. */
function SetPasswordDialog({ u, onClose }: { u: IUser; onClose: () => void }) {
    const update = useUpdateUser();
    const [password, setPassword] = useState('');
    return (
        <Dialog open onClose={onClose} fullWidth maxWidth="xs">
            <DialogTitle>Set password for {u.display_name}</DialogTitle>
            <DialogContent>
                <TextField
                    autoFocus
                    fullWidth
                    type="password"
                    label="New password"
                    autoComplete="new-password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    helperText="At least 12 characters. They are signed out everywhere and sign in with this."
                    sx={{ mt: 0.5 }}
                />
                {update.error && (
                    <Box
                        sx={{
                            mt: 1
                        }}>
                        <SspartAlert tone="error">
                            {update.error.message}
                        </SspartAlert>
                    </Box>
                )}
            </DialogContent>
            <DialogActions>
                <SspartButton tone='neutral' variant='ghost' onClick={onClose}>Cancel</SspartButton>
                <SspartButton
                    disabled={password.length < 12 || update.isPending}
                    onClick={() => update.mutate({ id: u.id, password }, { onSuccess: onClose })}>
                    Set password
                </SspartButton>
            </DialogActions>
        </Dialog>
    );
}

function UserRow({ u, me, users }: { u: IUser; me: IUser; users: IUser[] }) {
    const update = useUpdateUser();
    const [settingPassword, setSettingPassword] = useState(false);
    const [confirmSelfDemote, setConfirmSelfDemote] = useState(false);
    const active = u.status === 'active';
    return (
        <TableRow data-testid={`user-row-${u.email}`}>
            <TableCell>
                <Typography sx={{ fontSize: 13, fontWeight: 500 }}>{u.display_name}</Typography>
                <Typography sx={{ fontSize: 12, color: COLOR.text.secondary }}>
                    {u.email}
                </Typography>
            </TableCell>
            <TableCell>
                <TextField
                    select
                    size="small"
                    value={u.org_role}
                    disabled={update.isPending}
                    onChange={(e) => {
                        const role = e.target.value as OrgRole;
                        // Demoting yourself locks you out of Admin at once: ask first.
                        if (u.id === me.id && role !== 'admin') setConfirmSelfDemote(true);
                        else update.mutate({ id: u.id, org_role: role });
                    }}
                    slotProps={{ htmlInput: { 'aria-label': `Org role for ${u.display_name}` } }}
                >
                    <MenuItem value="member">Member</MenuItem>
                    <MenuItem value="admin">Admin</MenuItem>
                </TextField>
            </TableCell>
            <TableCell>
                <TextField
                    select
                    size="small"
                    value={u.manager_id ?? ''}
                    disabled={update.isPending}
                    onChange={(e) =>
                        update.mutate({ id: u.id, manager_id: e.target.value || null })
                    }
                    slotProps={{ htmlInput: { 'aria-label': `${u.display_name} reports to` } }}
                    sx={{ minWidth: 140 }}
                >
                    <MenuItem value="">No one</MenuItem>
                    {users
                        .filter((o) => o.id !== u.id)
                        .map((o) => (
                            <MenuItem key={o.id} value={o.id}>
                                {o.display_name}
                            </MenuItem>
                        ))}
                </TextField>
            </TableCell>
            <TableCell sx={{ fontSize: 13 }}>{u.has_password ? 'Local' : 'SSO'}</TableCell>
            <TableCell sx={{ fontSize: 13 }}>{active ? 'Active' : 'Deactivated'}</TableCell>
            <TableCell sx={{ fontSize: 12, fontFamily: font.mono }}>
                {u.last_login_at ? new Date(u.last_login_at).toLocaleString() : 'Never'}
            </TableCell>
            <TableCell align="right" sx={{ whiteSpace: 'nowrap' }}>
                {u.has_password && (
                    <SspartButton
                        tone='neutral'
                        variant='ghost'
                        size="small"
                        onClick={() => setSettingPassword(true)}>
                        Set password
                    </SspartButton>
                )}
                {settingPassword && (
                    <SetPasswordDialog u={u} onClose={() => setSettingPassword(false)} />
                )}
                <ConfirmActionModal
                    open={confirmSelfDemote}
                    title="Remove your own admin role?"
                    body="You lose access to Admin as soon as this saves. Only another admin can give it back."
                    confirmLabel="Make me a member"
                    tone="destructive"
                    onCancel={() => setConfirmSelfDemote(false)}
                    onConfirm={() => {
                        setConfirmSelfDemote(false);
                        update.mutate({ id: u.id, org_role: 'member' });
                    }}
                />
                {u.id !== me.id && (
                    <SspartButton
                        tone={active ? 'error' : 'brand'}
                        variant='ghost'
                        size="small"
                        disabled={update.isPending}
                        onClick={() =>
                            update.mutate({ id: u.id, status: active ? 'deactivated' : 'active' })
                        }>
                        {active ? 'Deactivate' : 'Reactivate'}
                    </SspartButton>
                )}
                {update.error && (
                    <Typography sx={{ fontSize: 12, color: COLOR.error.fg }}>
                        {update.error.message}
                    </Typography>
                )}
            </TableCell>
        </TableRow>
    );
}

/** Admin → Users: add, change role and reporting line, deactivate. Every change is audited. */
export function AdminUsers() {
    useSetPageTitle('Users');
    const me = useCurrentUser();
    const { data: users, isLoading } = useAdminUsers();
    const [adding, setAdding] = useState(false);

    if (me && me.org_role !== 'admin') return <NotFound />;
    if (!me || isLoading || !users) {
        return (
            <Box sx={{ p: 3, display: 'flex', justifyContent: 'center' }}>
                <SspartSpinner inline />
            </Box>
        );
    }
    return (
        <Box sx={{ px: { xs: 1.5, md: 4 }, py: 2 }}>
            <PageHeader
                icon="group"
                title="Users"
                subtitle="Everyone who can sign in to this Atlas install. Deactivating someone keeps their history and Tasks."
                actions={
                    <SspartButton onClick={() => setAdding(true)}>
                        Add user
                    </SspartButton>
                }
            />
            <SettingsSection sx={{ p: 0, overflowX: 'auto' }}>
                <Table size="small" aria-label="Users" sx={{ '& th': { whiteSpace: 'nowrap' } }}>
                    <TableHead>
                        <TableRow>
                            <TableCell>Person</TableCell>
                            <TableCell>Org role</TableCell>
                            <TableCell>Reports to</TableCell>
                            <TableCell>Sign-in</TableCell>
                            <TableCell>Status</TableCell>
                            <TableCell>Last sign-in</TableCell>
                            <TableCell />
                        </TableRow>
                    </TableHead>
                    <TableBody>
                        {users.map((u) => (
                            <UserRow key={u.id} u={u} me={me} users={users} />
                        ))}
                    </TableBody>
                </Table>
            </SettingsSection>
            <AddUserDialog open={adding} onClose={() => setAdding(false)} />
        </Box>
    );
}
