// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import Box from '@mui/material/Box';
import type { CloneStatus } from '@atlas/shared';
import { COLOR } from '../theme/colors.js';
import { font } from '@sspart/core/tokens';

// A repo's clone state is its OWN status domain — deliberately not routed
// through `StatusChip`/`STATUS_PALETTE`, whose `ready` means "a Task is ready
// to be worked". Same word, unrelated machine: a cloned repo would inherit the
// Task-ready label and styling, and `cloning` / `pending` would fall through to
// `DEFAULT_STATUS_PALETTE_ENTRY`.
//
// Status colours, not brand ones, so `ready` and `cloning` can be told apart.
const CLONE_STATUS_CONFIG: Record<CloneStatus, { label: string; bg: string; color: string }> = {
    // successFg, not success: #46A56A on this fill is 2.6:1, under WCAG AA's 4.5:1.
    ready: { label: 'Ready', bg: 'rgba(70,165,106,.16)', color: COLOR.success.text },
    cloning: { label: 'Cloning', bg: 'rgba(79,70,229,.12)', color: COLOR.brand.fg },
    pending: { label: 'Pending', bg: COLOR.neutral.bg, color: COLOR.text.secondary },
    error: { label: 'Error', bg: 'rgba(179,58,48,.16)', color: COLOR.error.fg },
};

interface Props {
    status: CloneStatus;
    size?: 'sm' | 'md';
}

export function CloneStatusChip({ status, size = 'sm' }: Props) {
    const cfg = CLONE_STATUS_CONFIG[status] ?? CLONE_STATUS_CONFIG.pending;
    return (
        <Box
            component="span"
            aria-label={cfg.label}
            sx={{
                display: 'inline-flex',
                alignItems: 'center',
                height: size === 'sm' ? 20 : 22,
                px: size === 'sm' ? '7px' : '9px',
                borderRadius: '9999px',
                background: cfg.bg,
                color: cfg.color,
                fontSize: 11,
                fontWeight: 600,
                fontFamily: font.family,
                letterSpacing: '0.01em',
                whiteSpace: 'nowrap',
                flexShrink: 0,
            }}
        >
            {cfg.label}
        </Box>
    );
}
