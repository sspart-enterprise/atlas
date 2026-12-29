// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import Box from '@mui/material/Box';
import {
    ISSUE_STATUSES,
    STATUS_LABELS,
    getValidNextStatuses,
    type IssueStatus,
    type IssueType,
} from '@atlas/shared';
import { STATUS_PALETTE } from '../theme/tokens.js';
import { COLOR } from '../theme/colors.js';

import { SspartMenu } from '@sspart/ui/overlays';

interface Props {
    anchorEl: HTMLElement | null;
    open: boolean;
    onClose: () => void;
    issueType: IssueType;
    current: IssueStatus;
    /** Called with override=false for valid forward/escape transitions and
     *  override=true for the Override section (any status). */
    onPick: (next: IssueStatus, override: boolean) => void;
}

function StatusDot({ status }: { status: IssueStatus }) {
    const cfg = STATUS_PALETTE[status];
    // Use the mid-tone `.dot` colour. The earlier pastel-bg + tonal-fg
    // border combo read as washy at this size — a single recognisable
    // hue reads cleanly on both light and dark dropdown surfaces.
    return (
        <Box
            sx={{
                width: 10,
                height: 10,
                borderRadius: '9999px',
                background: cfg?.dot ?? COLOR.neutral.mark,
                flexShrink: 0,
            }}
        />
    );
}

export function StatusPickerPopover({
    anchorEl,
    open,
    onClose,
    issueType,
    current,
    onPick,
}: Props) {
    const validNext =
        issueType === 'sub_task'
            ? getValidNextStatuses('sub_task', current)
            : getValidNextStatuses(issueType, current);
    const overrideOnly = ISSUE_STATUSES.filter(
        (s) => s !== current && !validNext.includes(s)
    ) as IssueStatus[];

    const item = (s: IssueStatus) => ({
        label: STATUS_LABELS[s],
        icon: <StatusDot status={s} />,
        selected: s === current,
    });

    return (
        <SspartMenu
            align="left"
            anchorEl={open ? anchorEl : null}
            onClose={onClose}
            items={[
                { ...item(current), heading: 'Move to' },
                ...validNext.map((s) => ({ ...item(s), onClick: () => onPick(s, false) })),
                ...overrideOnly.map((s, i) => ({
                    ...item(s),
                    ...(i === 0 && { heading: 'Override', divider: true }),
                    onClick: () => onPick(s, true),
                })),
            ]}
        />
    );
}
