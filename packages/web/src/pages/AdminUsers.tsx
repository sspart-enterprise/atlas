import { useState } from 'react';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import CircularProgress from '@mui/material/CircularProgress';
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
import { useLicenseStatus } from '../hooks/useLicense.js';
import { useAdminUsers, useCreateUser, useUpdateUser } from '../hooks/useTeam.js';
import { ATLAS_PALETTE, TYPOGRAPHY } from '../theme/tokens.js';
import { NotFound } from './NotFound.js';
import { SettingsSection } from './settings/SettingsSection.js';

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
                <Stack spacing={2} sx={{ pt: 1 }}>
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
                    {create.error && <Alert severity="error">{create.error.message}</Alert>}
                </Stack>
            </DialogContent>
            <DialogActions>
                <Button onClick={close}>Cancel</Button>
                <Button
                    variant="contained"
                    onClick={submit}
                    disabled={
                        !email.trim() ||
                        !name.trim() ||
                        (password.length > 0 && password.length < 12) ||
                        create.isPending
                    }
                >
                    Add user
                </Button>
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
                    sx={{ mt: 1 }}
                />
                {update.error && (
                    <Alert severity="error" sx={{ mt: 2 }}>
                        {update.error.message}
                    </Alert>
                )}
            </DialogContent>
            <DialogActions>
                <Button onClick={onClose}>Cancel</Button>
                <Button
                    variant="contained"
                    disabled={password.length < 12 || update.isPending}
                    onClick={() => update.mutate({ id: u.id, password }, { onSuccess: onClose })}
                >
                    Set password
                </Button>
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
                <Typography sx={{ fontSize: 12, color: ATLAS_PALETTE.slate60 }}>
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
            <TableCell sx={{ fontSize: 12, fontFamily: TYPOGRAPHY.fontFamilyMono }}>
                {u.last_login_at ? new Date(u.last_login_at).toLocaleString() : 'Never'}
            </TableCell>
            <TableCell align="right" sx={{ whiteSpace: 'nowrap' }}>
                {u.has_password && (
                    <Button size="small" onClick={() => setSettingPassword(true)}>
                        Set password
                    </Button>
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
                    <Button
                        size="small"
                        color={active ? 'error' : 'primary'}
                        disabled={update.isPending}
                        onClick={() =>
                            update.mutate({ id: u.id, status: active ? 'deactivated' : 'active' })
                        }
                    >
                        {active ? 'Deactivate' : 'Reactivate'}
                    </Button>
                )}
                {update.error && (
                    <Typography sx={{ fontSize: 12, color: ATLAS_PALETTE.red }}>
                        {update.error.message}
                    </Typography>
                )}
            </TableCell>
        </TableRow>
    );
}

/** Admin → Users & seats: add, change role and reporting line, deactivate. Every change is audited. */
export function AdminUsers() {
    useSetPageTitle('Users');
    const me = useCurrentUser();
    const { data: users, isLoading } = useAdminUsers();
    const { data: license } = useLicenseStatus();
    const [adding, setAdding] = useState(false);

    if (me && me.org_role !== 'admin') return <NotFound />;
    if (!me || isLoading || !users) {
        return (
            <Box sx={{ p: 6, display: 'flex', justifyContent: 'center' }}>
                <CircularProgress size={32} sx={{ color: ATLAS_PALETTE.green }} />
            </Box>
        );
    }
    const seats = license?.detail;
    return (
        <Box sx={{ px: { xs: 3, md: 8 }, py: 4 }}>
            <PageHeader
                icon="group"
                title="Users"
                subtitle={
                    seats
                        ? `${seats.seats_used} of ${seats.seats} seats in use. Deactivating someone frees their seat; their history and Tasks stay.`
                        : 'Everyone who can sign in to this Atlas install.'
                }
                actions={
                    <Button variant="contained" onClick={() => setAdding(true)}>
                        Add user
                    </Button>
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
