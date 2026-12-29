// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import type { IssuePriority } from '@atlas/shared';
import { SspartMenu } from '@sspart/ui/overlays';
import { priorityLabel } from './PriorityChip.js';

interface Props {
    anchorEl: HTMLElement | null;
    open: boolean;
    onClose: () => void;
    current: IssuePriority | undefined;
    onPick: (next: IssuePriority) => void;
}

const OPTIONS: IssuePriority[] = ['low', 'normal', 'high', 'urgent'];

export function PriorityPickerPopover({ anchorEl, open, onClose, current, onPick }: Props) {
    return (
        <SspartMenu
            align="left"
            anchorEl={open ? anchorEl : null}
            onClose={onClose}
            items={OPTIONS.map((p) => ({
                label: priorityLabel(p),
                selected: current === p,
                onClick: () => onPick(p),
            }))}
        />
    );
}
