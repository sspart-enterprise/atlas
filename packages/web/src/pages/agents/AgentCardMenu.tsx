// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { SspartRowMenu, type SspartMenuItem } from '@sspart/ui/overlays';

export interface AgentCardMenuActions {
    onOpen?: () => void;
    onEdit?: () => void;
    onDuplicate?: () => void;
    onPause?: () => void;
    onDelete?: () => void;
    onExport?: () => void;
    paused?: boolean;
}

/** `name`: the agent's, so a list of cards does not read as N identical "Agent actions" buttons. */
export function AgentCardMenu({ actions, name }: { actions: AgentCardMenuActions; name?: string }) {
    const { onOpen, onEdit, onDuplicate, onExport, onPause, onDelete, paused } = actions;
    const items: SspartMenuItem[] = [
        ...(onOpen ? [{ label: 'Open', icon: 'external' as const, onClick: onOpen }] : []),
        ...(onEdit ? [{ label: 'Edit', icon: 'edit' as const, onClick: onEdit }] : []),
        ...(onDuplicate ? [{ label: 'Duplicate', icon: 'copy' as const, onClick: onDuplicate }] : []),
        ...(onExport ? [{ label: 'Export zip', icon: 'download' as const, onClick: onExport }] : []),
        ...(onPause
            ? [{
                  label: paused ? 'Resume' : 'Pause',
                  icon: paused ? ('play' as const) : ('pause' as const),
                  onClick: onPause,
                  divider: true,
              }]
            : []),
        ...(onDelete
            ? [{ label: 'Delete', icon: 'trash' as const, tone: 'error' as const, onClick: onDelete, divider: true }]
            : []),
    ];
    return <SspartRowMenu label={name ? `Actions for ${name}` : 'Agent actions'} items={items} />;
}
