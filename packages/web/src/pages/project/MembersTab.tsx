// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { useState } from 'react';
import Box from '@mui/material/Box';
import { PROJECT_ROLES, type ProjectRole } from '@atlas/shared';
import {
    useAddMember,
    useProjectMembers,
    useProjectRole,
    useRemoveMember,
    useSetProjectSharedRunners,
    useSetProjectTeam,
    useTeams,
    useUpdateMember,
    useUsers,
} from '../../hooks/useTeam.js';
import { useCurrentUser } from '../../hooks/useAuth.js';
import { useProject } from '../../hooks/useProjects.js';
import { COLOR } from '../../theme/colors.js';
import { SspartButton } from '@sspart/ui/button';
import { SspartAlert, SspartEmptyState } from '@sspart/ui/feedback';
import { SspartSelect, SspartSwitch } from '@sspart/ui/inputs';

import { SspartSimpleTable } from '@sspart/ui/simple-table';
import { SspartText, SspartStack, SspartCard } from '@sspart/ui/layout';

const ROLE_LABEL: Record<ProjectRole, string> = { admin: 'Admin', member: 'Member', viewer: 'Viewer' };

/**
 * Project Detail → Members: who works on this project and with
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
    const { data: project } = useProject(projectId);
    const { data: teams = [] } = useTeams();
    const setTeam = useSetProjectTeam(projectId);
    const setShared = useSetProjectSharedRunners(projectId);
    const isOrgAdmin = useCurrentUser()?.org_role === 'admin';
    const [userId, setUserId] = useState('');
    const [role, setRole] = useState<ProjectRole>('member');
    // A team member can still be added directly (to hold a higher role here).
    const candidates = users.filter((u) => u.org_role !== 'admin' && !members.some((m) => m.user_id === u.id && !m.team_id));
    const error = add.error ?? update.error ?? remove.error ?? setTeam.error ?? setShared.error;
    const teamId = project?.team_id ?? '';

    return (
        <SspartStack spacing={1.5}>
            <SspartText variant='body3' tone='secondary'>
                Org admins can open every project, so they are not listed here. Viewers and members see their own
                Tasks and runs; members also create and work Tasks; admins see everyone's work and also change project
                settings and members. People on the project's team hold
                their team role here; a direct role can raise it, and the higher one counts.
            </SspartText>
            {error && <SspartAlert tone="error">{error.message}</SspartAlert>}
            {canAdmin ? (
                <Box sx={{ maxWidth: 320 }}>
                    <SspartSelect
                        label="Team"
                        value={teams.some((t) => t.id === teamId) ? teamId : ''}
                        disabled={setTeam.isPending || !project}
                        hint="Everyone on the team holds their team role on this project."
                        onChange={(v) => setTeam.mutate(v || null)}
                        options={[{
                            value: "",
                            label: 'No team'
                        }, ...teams.map((t) => (
                            ({
                                value: t.id,
                                label: t.name
                            })
                        ))]} />
                </Box>
            ) : (
                project?.team_name && (
                    <SspartText variant='body3'>Team: {project.team_name}</SspartText>
                )
            )}
            {isOrgAdmin && project ? (
                // The switch's label pulls it 11px to the left, out of the column.
                <Box sx={{ pl: '11px' }}>
                    <SspartSwitch
                        size='small'
                        label="Allow shared runners"
                        checked={project.shared_runners}
                        disabled={setShared.isPending}
                        hint="Tasks whose owner has no runner free run on the org’s shared runners. That machine then receives only the secrets this project’s setup scripts use, and its pull requests are authored by the shared account. Other projects allowed on that machine can read its running jobs, including the Atlas token that acts as the Task’s owner until the run ends."
                        onChange={(on) => setShared.mutate(on)} />
                </Box>
            ) : (
                project?.shared_runners && <SspartText variant='body3'>Shared runners may run this project’s Tasks.</SspartText>
            )}
            {canAdmin && (
                <Box sx={{ display: 'flex', gap: 1, alignItems: 'center', flexWrap: 'wrap' }}>
                    <Box sx={{ minWidth: 260 }}>
                        <SspartSelect
                            id="add-member-person"
                            label="Person"
                            value={userId}
                            onChange={setUserId}
                            options={[...(candidates.length === 0 ? [{
                                value: "",
                                label: 'Everyone is already a member',
                                disabled: true
                            }] : []), ...candidates.map((u) => (
                                ({
                                    value: u.id,
                                    label: `${u.display_name} (${u.email})`
                                })
                            ))]} />
                    </Box>
                    <Box sx={{ minWidth: 140 }}>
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
                        disabled={!userId || add.isPending}
                        onClick={() => add.mutate({ userId, role }, { onSuccess: () => setUserId('') })}>
                        Add member
                    </SspartButton>
                </Box>
            )}
            {members.length === 0 ? (
                <SspartCard>
                    <SspartEmptyState
                        titleAs='p'
                        icon='users'
                        title="No members yet"
                        description="Add people or a team to share this project."
                        action={
                            canAdmin && (
                                <SspartButton onClick={() => document.getElementById('add-member-person')?.focus()}>
                                    Add member
                                </SspartButton>
                            )
                        } />
                </SspartCard>
            ) : (
                <SspartSimpleTable
                    label="Members"
                    rows={members}
                    getRowId={(m) => `${m.user_id}:${m.team_id ?? ''}`}
                    columns={[
                        {
                            field: 'display_name',
                            header: 'Person',
                            render: (m) => (
                                <>
                                    <SspartText variant='body3' weight={500}>
                                        {m.display_name}
                                        {m.status === 'deactivated' ? ' (deactivated)' : ''}
                                    </SspartText>
                                    <SspartText variant='caption' tone='secondary' as='p'>{m.email}</SspartText>
                                </>
                            ),
                        },
                        {
                            field: 'role',
                            header: 'Role',
                            render: (m) =>
                                m.team_id ? (
                                    <>
                                        {ROLE_LABEL[m.role]}
                                        <Box component="span" sx={{ color: COLOR.text.secondary }}>
                                            {' '}
                                            · via team {project?.team_name ?? ''}
                                        </Box>
                                    </>
                                ) : canAdmin ? (
                                    <SspartSelect
                                        value={m.role}
                                        onChange={(v) => update.mutate({ userId: m.user_id, role: v as ProjectRole })}
                                        aria-label={`Role for ${m.display_name}`}
                                        options={PROJECT_ROLES.map((r) => ({ value: r, label: ROLE_LABEL[r] }))}
                                    />
                                ) : (
                                    ROLE_LABEL[m.role]
                                ),
                        },
                    ]}
                    rowActions={
                        canAdmin
                            ? (m) =>
                                  m.team_id
                                      ? []
                                      : [
                                            {
                                                label: 'Remove',
                                                icon: 'trash',
                                                destructive: true,
                                                onClick: () => remove.mutate(m.user_id),
                                            },
                                        ]
                            : undefined
                    }
                />
            )}
        </SspartStack>
    );
}
