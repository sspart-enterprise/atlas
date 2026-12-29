// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import Box from '@mui/material/Box';
import { COLOR } from '../../theme/colors.js';
import { SspartButton } from '@sspart/ui/button';
import { SspartText } from '@sspart/ui/layout';

interface Props {
    /** Number of currently-selected catalog agents. */
    count: number;
    /** True while a bulk install is in flight (disables the actions). */
    busy: boolean;
    onClear: () => void;
    onSelectAll: () => void;
    onAdd: () => void;
}

/**
 * Sticky action bar for bulk-installing marketplace agents. Renders nothing
 * until at least one agent is selected, then floats at the bottom of the
 * marketplace with the count + Select all / Clear / Add selected actions.
 */
export function BulkInstallBar({ count, busy, onClear, onSelectAll, onAdd }: Props) {
    if (count === 0) return null;

    return (
        <Box
            sx={{
                position: 'sticky',
                bottom: 16,
                zIndex: 10,
                mt: 2,
                mx: 'auto',
                maxWidth: 640,
                display: 'flex',
                flexWrap: 'wrap',
                alignItems: 'center',
                gap: 0.75,
                px: 1.5,
                py: 0.75,
                borderRadius: 2,
                bgcolor: COLOR.bg.elevated,
                border: `1px solid ${COLOR.border.base}`,
                boxShadow: COLOR.shadow.lg,
            }}
        >
            <SspartText
                variant='body3'
                weight={600}
                sx={{
                    flex: 1
                }}>
                {count} selected
            </SspartText>
            <SspartButton size="small" variant="ghost" tone="neutral" onClick={onSelectAll} disabled={busy}>
                Select all
            </SspartButton>
            <SspartButton size="small" variant="ghost" tone="neutral" onClick={onClear} disabled={busy}>
                Clear
            </SspartButton>
            <SspartButton size="small" onClick={onAdd} disabled={busy} loading={busy}>
                {busy ? 'Adding…' : 'Add selected'}
            </SspartButton>
        </Box>
    );
}
