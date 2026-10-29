import { useState } from 'react';
import Box from '@mui/material/Box';
import Menu from '@mui/material/Menu';
import MenuItem from '@mui/material/MenuItem';
import Typography from '@mui/material/Typography';
import { useProjectMembers, useUsers } from '../hooks/useTeam.js';
import { ATLAS_PALETTE } from '../theme/tokens.js';
import { AgentChip } from './AgentChip.js';
import { InfoRow } from './InfoPanel.js';

interface Props {
    projectId: string;
    ownerUserId: string | null | undefined;
    /** Omit for people who may not reassign (spec §5.1: project admins). */
    onChange?: ((userId: string) => Promise<unknown>) | undefined;
}

/** The Task owner rail row; a people picker for project admins. */
export function TaskOwnerRow({ projectId, ownerUserId, onChange }: Props) {
    const [anchor, setAnchor] = useState<HTMLElement | null>(null);
    const { data: people = [] } = useUsers();
    const { data: members = [] } = useProjectMembers(anchor ? projectId : undefined);
    const owner = people.find((u) => u.id === ownerUserId);

    // Mirrors the API's eligibility check (tasks.ts assertOwnerEligible):
    // active org admins, or project members/admins — never viewers.
    const workers = new Set(members.filter((m) => m.role !== 'viewer').map((m) => m.user_id));
    const candidates = people.filter(
        (u) => u.status === 'active' && (u.org_role === 'admin' || workers.has(u.id))
    );

    return (
        <>
            <InfoRow
                label="Task owner"
                clickable={Boolean(onChange)}
                onClick={onChange ? (e) => setAnchor(e.currentTarget as HTMLElement) : undefined}
            >
                {owner ? (
                    <AgentChip
                        agent={{ name: owner.display_name, accent_color: owner.accent_color }}
                        size="sm"
                        layout="stacked"
                    />
                ) : (
                    <Typography sx={{ fontSize: 12.5, color: ATLAS_PALETTE.slate40 }}>
                        No owner
                    </Typography>
                )}
                {onChange && (
                    <Box
                        component="span"
                        className="material-symbols-rounded"
                        aria-hidden="true"
                        sx={{ fontSize: 16, color: ATLAS_PALETTE.slate40 }}
                    >
                        arrow_drop_down
                    </Box>
                )}
            </InfoRow>
            {anchor && onChange && (
                <Menu anchorEl={anchor} open onClose={() => setAnchor(null)}>
                    {candidates.map((u) => (
                        <MenuItem
                            key={u.id}
                            selected={u.id === ownerUserId}
                            onClick={() => {
                                setAnchor(null);
                                if (u.id !== ownerUserId)
                                    void onChange(u.id).catch(() => undefined);
                            }}
                            sx={{ fontSize: 13 }}
                        >
                            {u.display_name}
                        </MenuItem>
                    ))}
                </Menu>
            )}
        </>
    );
}
