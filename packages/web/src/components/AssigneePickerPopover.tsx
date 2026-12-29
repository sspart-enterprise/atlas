// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import type { SdlcRole } from '@atlas/shared';
import { useAgents } from '../hooks/useAgents.js';
import { useCurrentUser } from '../hooks/useAuth.js';
import { COLOR } from '../theme/colors.js';
import { agentSubtitle } from '../pages/agents/agentViewModel.js';
import { InitialAvatar } from './InitialAvatar.js';
import type { AgentSummary } from '../api/types.js';

import { SspartMenu } from '@sspart/ui/overlays';

interface Props {
    anchorEl: HTMLElement | null;
    open: boolean;
    onClose: () => void;
    assigneeAgentId: string | null;
    onAssign: (agentId: string | null) => void;
    /** Agents with this role_id are listed first under a "Suggested" header. */
    suggestedRole?: SdlcRole | undefined;
}

export function AssigneePickerPopover({
    anchorEl,
    open,
    onClose,
    assigneeAgentId,
    onAssign,
    suggestedRole,
}: Props) {
    const { data: agents = [] } = useAgents();
    const currentUser = useCurrentUser();
    const ownerName = currentUser?.display_name ?? '';
    const ownerAccent = currentUser?.accent_color ?? COLOR.text.primary;

    const activeAgents = agents.filter((w: AgentSummary) => w.status === 'active');
    const suggested = suggestedRole ? activeAgents.filter((w) => w.role_id === suggestedRole) : [];
    const others = activeAgents.filter((w) => !suggested.includes(w));

    const agentItem = (w: AgentSummary) => ({
        label: w.name,
        description: `AI · ${agentSubtitle(w)}`,
        icon: <InitialAvatar name={w.name} color={w.accent_color} size={22} />,
        selected: assigneeAgentId === w.id,
        onClick: () => onAssign(w.id),
    });

    return (
        <SspartMenu
            align="left"
            anchorEl={open ? anchorEl : null}
            onClose={onClose}
            items={[
                ...suggested.map((w, i) => ({
                    ...agentItem(w),
                    ...(i === 0 && { heading: 'Suggested' }),
                })),
                {
                    label: ownerName,
                    description: 'Owner',
                    icon: <InitialAvatar name={ownerName} color={ownerAccent} size={22} />,
                    selected: assigneeAgentId === null,
                    onClick: () => onAssign(null),
                    ...(suggested.length > 0 && { heading: 'Everyone else' }),
                },
                ...others.map(agentItem),
            ]}
        />
    );
}
