// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { useState } from 'react';
import Box from '@mui/material/Box';
import { PROJECT_ROLES, type ITeamDetail, type IUser, type ProjectRole } from '@atlas/shared';
import { ConfirmActionModal } from '../components/ConfirmActionModal.js';
import { PageHeader } from '../components/PageHeader.js';
import { useSetPageTitle } from '../components/shell/index.js';
import { useCurrentUser } from '../hooks/useAuth.js';
import {
    useAdminTeams,
    useAdminUsers,
    useCreateTeam,
    useDeleteTeam,
    useRemoveTeamMember,
    useSetTeamMember,
    useUpdateTeam,
} from '../hooks/useTeam.js';
import { NotFound } from './NotFound.js';
import { SspartButton } from '@sspart/ui/button';
import { SspartAlert, SspartSpinner, SspartEmptyState } from '@sspart/ui/feedback';

import { SspartBadge } from '@sspart/ui/data';
import { SspartDialog } from '@sspart/ui/overlays';

import { SspartSelect, SspartTextField } from '@sspart/ui/inputs';

import { SspartSimpleTable } from '@sspart/ui/simple-table';
import { SspartText, SspartStack, SspartCard } from '@sspart/ui/layout';

import { TextLink } from '../components/RouterLink.js';

const ROLE_LABEL: Record<ProjectRole, string> = { admin: 'Admin', member: 'Member', viewer: 'Viewer' };

/** Create and edit share one dialog: a name and an optional IdP group. */
function TeamNameDialog({ team, open, onClose }: { team: ITeamDetail | null; open: boolean; onClose: () => void }) {
    const create = useCreateTeam();
    const update = useUpdateTeam();
    const [name, setName] = useState(team?.name ?? '');
    const [idpGroup, setIdpGroup] = useState(team?.idp_group ?? '');
    const busy = create.isPending || update.isPending;
    const error = create.error ?? update.error;
    const close = () => {
        create.reset();
        update.reset();
        onClose();
    };
    const submit = () => {
        const input = { name: name.trim(), idp_group: idpGroup.trim() || null };
        if (team) update.mutate({ id: team.id, ...input }, { onSuccess: close });
        else create.mutate(input, { onSuccess: close });
    };
    return (
        <SspartDialog
            open={open}
            onClose={close}
            title={team ? 'Edit team' : 'New team'}
            size="xs"
            actions={<>
                <SspartButton tone='neutral' variant='ghost' onClick={close}>Cancel</SspartButton>
                <SspartButton onClick={submit} disabled={!name.trim() || busy}>
                    {team ? 'Save' : 'Create team'}
                </SspartButton>
            </>}>
            <SspartStack spacing={1} sx={{ pt: 0.5 }}>
                <SspartTextField label="Team name" value={name} autoFocus required onChange={setName} />
                <SspartTextField
                    label="IdP group"
                    value={idpGroup}
                    hint={"People in this group join the team as Member when they sign in with SSO, and leave it when they leave the group. Use the exact value your IdP sends (Entra ID: the group's Object ID). People added by hand who are not in the group are removed at their next sign-in."}
                    onChange={setIdpGroup} />
                {error && <SspartAlert tone="error">{error.message}</SspartAlert>}
            </SspartStack>
        </SspartDialog>
    );
}

function TeamCard({ team, users }: { team: ITeamDetail; users: IUser[] }) {
    const setMember = useSetTeamMember();
    const removeMember = useRemoveTeamMember();
    const del = useDeleteTeam();
    const [editing, setEditing] = useState(false);
    const [deleting, setDeleting] = useState(false);
    const [userId, setUserId] = useState('');
    const [role, setRole] = useState<ProjectRole>('member');
    const candidates = users.filter((u) => u.status === 'active' && !team.members.some((m) => m.user_id === u.id));
    const error = setMember.error ?? removeMember.error ?? del.error;

    return (
        <SspartCard data-testid={`team-${team.name}`}>
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5, mb: 1 }}>
                <Box sx={{ flex: 1 }}>
                    <SspartText variant='h6' as='h2'>
                        {team.name}
                    </SspartText>
                    {team.idp_group && (
                        <SspartText variant='body3' tone='secondary' data-testid="team-idp-group">
                            Synced from IdP group {team.idp_group}
                        </SspartText>
                    )}
                </Box>
                <SspartButton
                    tone='neutral'
                    variant='ghost'
                    size="small"
                    onClick={() => setEditing(true)}>
                    Edit
                </SspartButton>
                <SspartButton
                    tone='error'
                    variant='ghost'
                    size="small"
                    onClick={() => setDeleting(true)}>
                    Delete
                </SspartButton>
            </Box>
            {error && (
                <Box
                    sx={{
                        mb: 1
                    }}>
                    <SspartAlert tone="error">
                        {error.message}
                    </SspartAlert>
                </Box>
            )}

            <SspartText
                variant='body3'
                weight={600}
                sx={{
                    mb: 0.5
                }}>People</SspartText>
            {team.members.length === 0 ? (
                <SspartText
                    variant='body3'
                    tone='secondary'
                    sx={{
                        mb: 0.5
                    }}>No one on this team yet.</SspartText>
            ) : (
                <Box sx={{ mb: 1 }}>
                    <SspartSimpleTable
                        label={`${team.name} people`}
                        rows={team.members}
                        getRowId={(m) => m.user_id}
                        columns={[
                            {
                                field: 'display_name',
                                header: 'Person',
                                render: (m) => (
                                    <>
                                        <SspartText variant='body3' weight={500}>{m.display_name}</SspartText>
                                        <SspartText variant='caption' tone='secondary' as='p'>{m.email}</SspartText>
                                    </>
                                ),
                            },
                            {
                                field: 'role',
                                header: 'Role',
                                render: (m) => (
                                    <SspartSelect
                                        value={m.role}
                                        disabled={setMember.isPending}
                                        onChange={(v) =>
                                            setMember.mutate({ teamId: team.id, userId: m.user_id, role: v as ProjectRole })
                                        }
                                        aria-label={`Team role for ${m.display_name}`}
                                        options={PROJECT_ROLES.map((r) => ({ value: r, label: ROLE_LABEL[r] }))}
                                    />
                                ),
                            },
                        ]}
                        rowActions={(m) => [
                            {
                                label: 'Remove',
                                icon: 'trash',
                                destructive: true,
                                onClick: () => removeMember.mutate({ teamId: team.id, userId: m.user_id }),
                            },
                        ]}
                    />
                </Box>
            )}
            <Box sx={{ display: 'flex', gap: 1, alignItems: 'center', flexWrap: 'wrap', mb: 1.5 }}>
                <Box sx={{ minWidth: 240 }}>
                    <SspartSelect
                        label="Person"
                        value={userId}
                        onChange={setUserId}
                        options={[...(candidates.length === 0 ? [{
                            value: "",
                            label: 'Everyone is already on this team',
                            disabled: true
                        }] : []), ...candidates.map((u) => (
                            ({
                                value: u.id,
                                label: `${u.display_name} (${u.email})`
                            })
                        ))]} />
                </Box>
                <Box sx={{ minWidth: 130 }}>
                    <SspartSelect
                        label="Role"
                        value={role}
                        onChange={(v) => setRole(v as ProjectRole)}
                        options={PROJECT_ROLES.map((r) => (
                            ({
                                value: r,
                                label: ROLE_LABEL[r]
                            })
                        ))} />
                </Box>
                <SspartButton
                    tone='neutral'
                    variant='outline'
                    disabled={!userId || setMember.isPending}
                    onClick={() => setMember.mutate({ teamId: team.id, userId, role }, { onSuccess: () => setUserId('') })}>
                    Add to team
                </SspartButton>
            </Box>

            <SspartText
                variant='body3'
                weight={600}
                sx={{
                    mb: 0.5
                }}>Projects</SspartText>
            {team.projects.length === 0 ? (
                <SspartText variant='body3' tone='secondary'>
                    No projects yet. Pick this team on a project's Members tab.
                </SspartText>
            ) : (
                <Box sx={{ display: 'flex', gap: 0.5, flexWrap: 'wrap' }}>
                    {team.projects.map((p) => (
                        <TextLink key={p.id} to={`/projects/${p.id}?tab=members`} underline="none">
                            <SspartBadge>{p.name}</SspartBadge>
                        </TextLink>
                    ))}
                </Box>
            )}

            {editing && <TeamNameDialog team={team} open onClose={() => setEditing(false)} />}
            <ConfirmActionModal
                open={deleting}
                title={`Delete ${team.name}?`}
                body="Its people lose the access this team gave them. Its projects stay, with no team."
                confirmLabel="Delete team"
                tone="destructive"
                busy={del.isPending}
                onConfirm={() => del.mutate(team.id, { onSettled: () => setDeleting(false) })}
                onCancel={() => setDeleting(false)}
            />
        </SspartCard>
    );
}

/** Admin → Teams: people with a role, and the projects that inherit it. */
export function AdminTeams() {
    useSetPageTitle('Teams');
    const me = useCurrentUser();
    const { data: teams, isLoading } = useAdminTeams();
    const { data: users = [] } = useAdminUsers();
    const [creating, setCreating] = useState(false);

    if (me && me.org_role !== 'admin') return <NotFound />;
    if (!me || isLoading || !teams) {
        return (
            <Box sx={{ p: 3, display: 'flex', justifyContent: 'center' }}>
                <SspartSpinner inline />
            </Box>
        );
    }
    return (
        <Box sx={{ px: { xs: 1.5, md: 4 }, py: 2 }}>
            <PageHeader
                icon="category"
                title="Teams"
                subtitle="Everyone on a team holds their team role on every project of that team. A direct project role can raise it."
                actions={
                    <SspartButton onClick={() => setCreating(true)}>
                        New team
                    </SspartButton>
                }
            />
            {teams.length === 0 ? (
                <SspartCard>
                    <SspartEmptyState
                        titleAs='p'
                        icon='grid'
                        title="No teams yet"
                        description="A team shares its projects with its members, and can follow an IdP group."
                        action={
                            <SspartButton onClick={() => setCreating(true)}>
                                New team
                            </SspartButton>
                        } />
                </SspartCard>
            ) : (
                <SspartStack spacing={1.5}>
                    {teams.map((t) => (
                        <TeamCard key={t.id} team={t} users={users} />
                    ))}
                </SspartStack>
            )}
            {creating && <TeamNameDialog team={null} open onClose={() => setCreating(false)} />}
        </Box>
    );
}
