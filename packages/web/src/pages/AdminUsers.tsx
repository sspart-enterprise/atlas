// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { useState } from 'react';
import Box from '@mui/material/Box';
import type { IUser, OrgRole } from '@atlas/shared';
import { ConfirmActionModal } from '../components/ConfirmActionModal.js';
import { PageHeader } from '../components/PageHeader.js';
import { useSetPageTitle } from '../components/shell/index.js';
import { useCurrentUser } from '../hooks/useAuth.js';
import { useAdminUsers, useCreateUser, useUpdateUser } from '../hooks/useTeam.js';
import { NotFound } from './NotFound.js';
import { SettingsSection } from './settings/SettingsSection.js';
import { SspartButton } from '@sspart/ui/button';
import { SspartAlert, SspartSpinner } from '@sspart/ui/feedback';

import { SspartDialog } from '@sspart/ui/overlays';

import { SspartSelect, SspartTextField } from '@sspart/ui/inputs';

import { SspartSimpleTable } from '@sspart/ui/simple-table';
import { SspartText, SspartStack } from '@sspart/ui/layout';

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
        <SspartDialog
            open={open}
            onClose={close}
            title='Add user'
            actions={<>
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
            </>}>
            <SspartStack spacing={1} sx={{ pt: 0.5 }}>
                <SspartTextField label="Email" type="email" value={email} required onChange={setEmail} />
                <SspartTextField label="Name" value={name} required onChange={setName} />
                <SspartSelect
                    label="Org role"
                    value={role}
                    onChange={(v) => setRole(v as OrgRole)}
                    options={[{
                        value: "member",
                        label: 'Member'
                    }, {
                        value: "admin",
                        label: 'Admin'
                    }]} />
                <SspartTextField
                    label="Password (optional)"
                    type="password"
                    value={password}
                    hint={"Leave empty for an SSO account: it links on the person's first sign-in. At least 12 characters otherwise."}
                    onChange={setPassword} />
                {create.error && <SspartAlert tone="error">{create.error.message}</SspartAlert>}
            </SspartStack>
        </SspartDialog>
    );
}

/** A local (break-glass) account's new password; the person's other sessions end. */
function SetPasswordDialog({ u, onClose }: { u: IUser; onClose: () => void }) {
    const update = useUpdateUser();
    const [password, setPassword] = useState('');
    return (
        <SspartDialog
            open
            onClose={onClose}
            title={<>Set password for{' '}{u.display_name}</>}
            size="xs"
            actions={<>
                <SspartButton tone='neutral' variant='ghost' onClick={onClose}>Cancel</SspartButton>
                <SspartButton
                    disabled={password.length < 12 || update.isPending}
                    onClick={() => update.mutate({ id: u.id, password }, { onSuccess: onClose })}>
                    Set password
                </SspartButton>
            </>}>
            <Box sx={{ mt: 0.5 }}>
                <SspartTextField
                    autoFocus
                    type="password"
                    label="New password"
                    autoComplete="new-password"
                    value={password}
                    hint="At least 12 characters. They are signed out everywhere and sign in with this."
                    onChange={setPassword} />
            </Box>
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
        </SspartDialog>
    );
}

function UsersTable({ users, me }: { users: IUser[]; me: IUser }) {
    const update = useUpdateUser();
    const [settingPassword, setSettingPassword] = useState<IUser | null>(null);
    const [confirmSelfDemote, setConfirmSelfDemote] = useState(false);
    const busy = (u: IUser) => update.isPending && update.variables.id === u.id;
    return (
        <>
            {update.error && <SspartAlert tone="error">{update.error.message}</SspartAlert>}
            <SspartSimpleTable
                label="Users"
                rows={users}
                columns={[
                    {
                        field: 'display_name',
                        header: 'Person',
                        render: (u) => (
                            <>
                                <SspartText variant='body3' weight={500}>{u.display_name}</SspartText>
                                <SspartText variant='caption' tone='secondary' as='p'>{u.email}</SspartText>
                            </>
                        ),
                    },
                    {
                        field: 'org_role',
                        header: 'Org role',
                        minWidth: 130,
                        render: (u) => (
                            <SspartSelect
                                value={u.org_role}
                                disabled={busy(u)}
                                onChange={(v) => {
                                    const role = v as OrgRole;
                                    // Demoting yourself locks you out of Admin at once: ask first.
                                    if (u.id === me.id && role !== 'admin') setConfirmSelfDemote(true);
                                    else update.mutate({ id: u.id, org_role: role });
                                }}
                                aria-label={`Org role for ${u.display_name}`}
                                options={[
                                    { value: 'member', label: 'Member' },
                                    { value: 'admin', label: 'Admin' },
                                ]}
                            />
                        ),
                    },
                    {
                        field: 'manager_id',
                        header: 'Reports to',
                        minWidth: 170,
                        render: (u) => (
                            <SspartSelect
                                value={u.manager_id ?? ''}
                                disabled={busy(u)}
                                onChange={(v) => update.mutate({ id: u.id, manager_id: v || null })}
                                aria-label={`${u.display_name} reports to`}
                                options={[
                                    { value: '', label: 'No one' },
                                    ...users
                                        .filter((o) => o.id !== u.id)
                                        .map((o) => ({ value: o.id, label: o.display_name })),
                                ]}
                            />
                        ),
                    },
                    { field: 'has_password', header: 'Sign-in', render: (u) => (u.has_password ? 'Local' : 'SSO') },
                    { field: 'status', header: 'Status', render: (u) => (u.status === 'active' ? 'Active' : 'Deactivated') },
                    {
                        field: 'last_login_at',
                        header: 'Last sign-in',
                        render: (u) => (u.last_login_at ? new Date(u.last_login_at).toLocaleString() : 'Never'),
                    },
                ]}
                rowActions={(u) => [
                    ...(u.has_password
                        ? [{ label: 'Set password', icon: 'lock' as const, onClick: () => setSettingPassword(u) }]
                        : []),
                    ...(u.id === me.id
                        ? []
                        : u.status === 'active'
                          ? [
                                {
                                    label: 'Deactivate',
                                    icon: 'x' as const,
                                    destructive: true,
                                    disabled: busy(u),
                                    onClick: () => update.mutate({ id: u.id, status: 'deactivated' }),
                                },
                            ]
                          : [
                                {
                                    label: 'Reactivate',
                                    icon: 'refresh' as const,
                                    disabled: busy(u),
                                    onClick: () => update.mutate({ id: u.id, status: 'active' }),
                                },
                            ]),
                ]}
            />
            {settingPassword && <SetPasswordDialog u={settingPassword} onClose={() => setSettingPassword(null)} />}
            <ConfirmActionModal
                open={confirmSelfDemote}
                title="Remove your own admin role?"
                body="You lose access to Admin as soon as this saves. Only another admin can give it back."
                confirmLabel="Make me a member"
                tone="destructive"
                onCancel={() => setConfirmSelfDemote(false)}
                onConfirm={() => {
                    setConfirmSelfDemote(false);
                    update.mutate({ id: me.id, org_role: 'member' });
                }}
            />
        </>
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
                <UsersTable users={users} me={me} />
            </SettingsSection>
            <AddUserDialog open={adding} onClose={() => setAdding(false)} />
        </Box>
    );
}
