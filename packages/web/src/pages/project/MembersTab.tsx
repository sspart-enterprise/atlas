import { useState } from 'react';
import Box from '@mui/material/Box';
import FormControlLabel from '@mui/material/FormControlLabel';
import FormHelperText from '@mui/material/FormHelperText';
import MenuItem from '@mui/material/MenuItem';
import Stack from '@mui/material/Stack';
import Switch from '@mui/material/Switch';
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
    useSetProjectSharedRunners,
    useSetProjectTeam,
    useTeams,
    useUpdateMember,
    useUsers,
} from '../../hooks/useTeam.js';
import { useCurrentUser } from '../../hooks/useAuth.js';
import { useProject } from '../../hooks/useProjects.js';
import { COLOR } from '../../theme/colors.js';
import { EmptyState } from '../../components/EmptyState.js';
import { SspartButton } from '@sspart/ui/button';
import { SspartAlert } from '@sspart/ui/feedback';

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
        <Stack spacing={1.5}>
            <Typography sx={{ fontSize: 13, color: COLOR.text.secondary }}>
                Org admins can open every project, so they are not listed here. Viewers and members see their own
                Tasks and runs; members also create and work Tasks; admins see everyone's work and also change project
                settings and members. People on the project's team hold
                their team role here; a direct role can raise it, and the higher one counts.
            </Typography>
            {error && <SspartAlert tone="error">{error.message}</SspartAlert>}
            {canAdmin ? (
                <TextField
                    select
                    size="small"
                    label="Team"
                    value={teams.some((t) => t.id === teamId) ? teamId : ''}
                    disabled={setTeam.isPending || !project}
                    onChange={(e) => setTeam.mutate(e.target.value || null)}
                    helperText="Everyone on the team holds their team role on this project."
                    sx={{ maxWidth: 320 }}
                >
                    <MenuItem value="">No team</MenuItem>
                    {teams.map((t) => (
                        <MenuItem key={t.id} value={t.id}>
                            {t.name}
                        </MenuItem>
                    ))}
                </TextField>
            ) : (
                project?.team_name && (
                    <Typography sx={{ fontSize: 13 }}>Team: {project.team_name}</Typography>
                )
            )}
            {isOrgAdmin && project ? (
                <Box>
                    <FormControlLabel
                        control={
                            <Switch
                                checked={project.shared_runners}
                                disabled={setShared.isPending}
                                onChange={(e) => setShared.mutate(e.target.checked)}
                            />
                        }
                        label="Allow shared runners"
                    />
                    <FormHelperText sx={{ mt: 0 }}>
                        Tasks whose owner has no runner free run on the org’s shared runners. That machine then receives only the secrets
                        this project’s setup scripts use, and its pull requests are authored by the shared account. Other
                        projects allowed on that machine can read its running jobs, including the Atlas token that acts as the
                        Task’s owner until the run ends.
                    </FormHelperText>
                </Box>
            ) : (
                project?.shared_runners && <Typography sx={{ fontSize: 13 }}>Shared runners may run this project’s Tasks.</Typography>
            )}
            {canAdmin && (
                <Box sx={{ display: 'flex', gap: 1, alignItems: 'center', flexWrap: 'wrap' }}>
                    <TextField
                        select
                        size="small"
                        id="add-member-person"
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
                    <SspartButton
                        disabled={!userId || add.isPending}
                        onClick={() => add.mutate({ userId, role }, { onSuccess: () => setUserId('') })}>
                        Add member
                    </SspartButton>
                </Box>
            )}
            {members.length === 0 ? (
                <EmptyState
                    icon="group"
                    title="No members yet"
                    description="Add people or a team to share this project."
                    actions={
                        canAdmin && (
                            <SspartButton onClick={() => document.getElementById('add-member-person')?.focus()}>
                                Add member
                            </SspartButton>
                        )
                    }
                />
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
                            <TableRow
                                key={`${m.user_id}:${m.team_id ?? ''}`}
                                data-testid={m.team_id ? `team-member-row-${m.email}` : `member-row-${m.email}`}
                            >
                                <TableCell>
                                    <Typography sx={{ fontSize: 13, fontWeight: 500 }}>
                                        {m.display_name}
                                        {m.status === 'deactivated' ? ' (deactivated)' : ''}
                                    </Typography>
                                    <Typography sx={{ fontSize: 12, color: COLOR.text.secondary }}>{m.email}</Typography>
                                </TableCell>
                                <TableCell>
                                    {m.team_id ? (
                                        <Typography sx={{ fontSize: 13 }}>
                                            {ROLE_LABEL[m.role]}
                                            <Box component="span" sx={{ color: COLOR.text.secondary }}>
                                                {' '}
                                                · via team {project?.team_name ?? ''}
                                            </Box>
                                        </Typography>
                                    ) : canAdmin ? (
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
                                    {canAdmin && !m.team_id && (
                                        <SspartButton
                                            tone='error'
                                            variant='ghost'
                                            size="small"
                                            onClick={() => remove.mutate(m.user_id)}>
                                            Remove
                                        </SspartButton>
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
