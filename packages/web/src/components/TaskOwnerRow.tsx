// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { useState, type MouseEvent } from 'react';
import { useProjectMembers, useUsers } from '../hooks/useTeam.js';
import { COLOR } from '../theme/colors.js';
import { AgentChip } from './AgentChip.js';
import { InfoRow } from './InfoPanel.js';
import { SspartIcon } from '@sspart/ui/icon';

import { SspartMenu } from '@sspart/ui/overlays';
import { SspartText } from '@sspart/ui/layout';

interface Props {
    projectId: string;
    ownerUserId: string | null | undefined;
    /** Omit for people who may not reassign (project admins). */
    onChange?: ((userId: string) => Promise<unknown>) | undefined;
}

/** The Task owner rail row; a people picker for project admins. */
export function TaskOwnerRow({ projectId, ownerUserId, onChange }: Props) {
    const [opened, setOpened] = useState(false);
    const { data: people = [] } = useUsers();
    const { data: members = [] } = useProjectMembers(opened ? projectId : undefined);
    const owner = people.find((u) => u.id === ownerUserId);

    // Mirrors the API's eligibility check (tasks.ts assertOwnerEligible):
    // active org admins, or project members/admins — never viewers.
    const workers = new Set(members.filter((m) => m.role !== 'viewer').map((m) => m.user_id));
    const candidates = people.filter(
        (u) => u.status === 'active' && (u.org_role === 'admin' || workers.has(u.id))
    );

    const row = (open?: (e: MouseEvent<HTMLElement>) => void) => (
        <InfoRow
            label="Task owner"
            clickable={Boolean(open)}
            onClick={
                open &&
                ((e) => {
                    setOpened(true);
                    open(e);
                })
            }
        >
            {owner ? (
                <AgentChip
                    agent={{ name: owner.display_name, accent_color: owner.accent_color }}
                    size="sm"
                    layout="stacked"
                />
            ) : (
                <SspartText variant='caption' tone='secondary' as='p'>
                    No owner
                </SspartText>
            )}
            {onChange && (
                <SspartIcon
                    name='down'
                    size={16}
                    style={{
                        color: COLOR.text.secondary
                    }} />
            )}
        </InfoRow>
    );

    if (!onChange) return row();
    return (
        <SspartMenu
            align="left"
            trigger={row}
            items={candidates.map((u) => ({
                label: u.display_name,
                selected: u.id === ownerUserId,
                onClick: () => {
                    if (u.id !== ownerUserId) void onChange(u.id).catch(() => undefined);
                },
            }))}
        />
    );
}
