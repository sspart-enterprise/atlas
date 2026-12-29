// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import Box from '@mui/material/Box';
import { SspartIcon } from '@sspart/ui/icon';
import type { IssueType } from '@atlas/shared';
import { COLOR } from '../theme/colors.js';
import { SspartTooltip } from '@sspart/ui/feedback';

const CONFIG = {
    task: {
        label: 'Task',
        icon: 'flag',
        color: COLOR.brand.fg,
        bg: COLOR.brand.bg,
    },
    sub_task: {
        label: 'Sub-task',
        icon: 'check-circle',
        color: COLOR.success.fg,
        bg: COLOR.success.bg,
    },
} as const;

interface Props {
    kind: IssueType;
    size?: number | undefined;
}

export function KindIcon({ kind, size = 16 }: Props) {
    const cfg = CONFIG[kind];
    return (
        <SspartTooltip title={cfg.label} placement="top">
            <Box
                component="span"
                sx={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    width: size + 8,
                    height: size + 8,
                    borderRadius: '6px',
                    background: cfg.bg,
                    color: cfg.color,
                    flexShrink: 0,
                    cursor: 'help',
                }}
                // aria-label is prohibited on a role-less span (axe
                // aria-prohibited-attr); as an image it names the glyph.
                role="img"
                aria-label={cfg.label}
            >
                <SspartIcon name={cfg.icon} size={size} />
            </Box>
        </SspartTooltip>
    );
}
